package forge.web;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.Consumer;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.player.Player;
import forge.game.undo.GameHistory;
import forge.gamemodes.match.input.InputPassPriority;
import forge.player.PlayerControllerHuman;

/**
 * Undo (docs/UNDO.md): rewinding the game to a point of its history. A seat picks a point; every other human seat
 * still in the game and at the table must accept (bots always do), then the game rewinds at its next priority. A
 * human answering priority is bounced back into the loop for it; one making another choice is waited for.
 */
final class Rewinds {
    private static final Map<Game, Rewinds> GAMES = Collections.synchronizedMap(new WeakHashMap<>());

    /** The game's coordinator; the first call turns the game's history on. */
    static Rewinds of(Game game) {
        synchronized (GAMES) {
            Rewinds r = GAMES.get(game);
            if (r == null) {
                r = new Rewinds(game);
                GAMES.put(game, r);
            }
            return r;
        }
    }

    static void forget(Game game) {
        GAMES.remove(game);
    }

    private final Game game;
    private final GameHistory history;
    private final Map<Player, WebGuiGame> seats = new LinkedHashMap<>();
    private volatile WebGuiGame first; // of the seats: it knows the table's telemetry
    // the open request, guarded by this
    private int reqId;
    private Player by;
    private final Set<Player> waiting = new LinkedHashSet<>();
    private boolean approved;
    private boolean running;
    private GameHistory.Point to; // the request's point: the history itself is locked while a rewind reads it
    // Held while the request is worked out and sent, so the last thing a seat hears is where it is now. Taken before this.
    private final Object telling = new Object();
    private final Map<Integer, Integer> statMarks = new java.util.HashMap<>(); // point id -> card stat events then

    private Rewinds(Game game) {
        this.game = game;
        this.history = game.getUndoManager().history();
        history.enable(p -> !p.getController().isAI(), this::pointTaken, this::rewound);
        history.onRunning(this::running);
        history.onCost(c -> tell(t -> t.rewound(c)));
        history.onTaken(c -> tell(t -> t.pointTaken(c)));
        // before the first point: it holds the listener too, and a rewind puts back what it holds
        game.getAction().onStaticsChecked(nanos -> tell(t -> t.staticsChecked(nanos)));
    }

    synchronized void seat(Player p, WebGuiGame session) {
        seats.put(p, session);
        if (first == null) {
            first = session;
        }
    }

    /** The points to pick from, newest first, each with what happened after it (the log up to the next point). */
    JsonObject points() {
        List<GameHistory.Point> pts = history.points();
        List<GameLogEntry> log = game.getGameLog().getAllEntries();
        JsonObject m = new JsonObject();
        m.addProperty("t", "undoPoints");
        JsonArray a = new JsonArray();
        for (int i = pts.size() - 1; i >= 0; i--) {
            GameHistory.Point p = pts.get(i);
            int to = Math.min(log.size(), i + 1 < pts.size() ? pts.get(i + 1).logSize() : log.size());
            JsonObject o = new JsonObject();
            o.addProperty("id", p.id());
            o.addProperty("turn", p.turn());
            o.addProperty("phase", p.phase());
            o.addProperty("active", p.activeId());
            o.addProperty("priority", p.priorityId());
            JsonArray after = new JsonArray();
            for (int j = Math.min(p.logSize(), to); j < to; j++) {
                GameLogEntryType type = log.get(j).type();
                if (type != GameLogEntryType.PHASE && type != GameLogEntryType.TURN) {
                    after.add(ViewProjector.logEntry(log.get(j)));
                }
            }
            o.add("after", after);
            a.add(o);
        }
        m.add("points", a);
        return m;
    }

    /** {@code who} asks to rewind to point {@code id}. */
    void ask(Player who, int id) {
        GameHistory.Point point = history.points().stream().filter(p -> p.id() == id).findFirst().orElse(null);
        if (point == null) {
            return;
        }
        synchronized (this) {
            if (reqId != 0 && approved) {
                return; // one is already on its way
            }
            reqId = id;
            to = point;
            by = who;
            approved = false;
            waiting.clear();
            for (Map.Entry<Player, WebGuiGame> e : seats.entrySet()) {
                Player p = e.getKey();
                if (p != who && !p.hasLost() && p.getController() instanceof PlayerControllerHuman && e.getValue().atTable()) {
                    waiting.add(p);
                }
            }
        }
        settle();
    }

    void answer(Player who, int id, boolean accept) {
        synchronized (this) {
            if (reqId != id || approved || !waiting.contains(who)) {
                return;
            }
            if (accept) {
                waiting.remove(who);
            } else {
                clear();
            }
        }
        if (!accept) {
            tellAll(declined(who));
        }
        settle();
    }

    /** The asker withdraws (only before everyone accepted). */
    void withdraw(Player who) {
        synchronized (this) {
            if (reqId == 0 || by != who || approved) {
                return;
            }
            clear();
        }
        settle();
    }

    /** Game thread: a seat conceded. Its concession can't be taken back, so neither can anything before it. */
    void conceded() {
        history.forget();
        synchronized (this) {
            clear();
            statMarks.clear();
        }
        tellState();
    }

    /** A seat left the table or the game: it no longer has a say. */
    void left(Player who) {
        synchronized (this) {
            if (!waiting.remove(who)) {
                return;
            }
        }
        settle();
    }

    private void settle() {
        boolean go;
        synchronized (this) {
            go = reqId != 0 && !approved && waiting.isEmpty();
            if (go) {
                approved = true;
                history.request(reqId);
            }
        }
        if (go) {
            bounce();
        }
        tellState();
    }

    /** A human answering priority goes back to the top of the loop, where the rewind happens. */
    private void bounce() {
        for (Player p : game.getPlayers()) {
            if (p.getController() instanceof PlayerControllerHuman h && h.getInputQueue().getInput() instanceof InputPassPriority inp) {
                inp.restartPrompt();
            }
        }
    }

    /** Game thread, from the history. */
    private void pointTaken(GameHistory.Point p) {
        int mark = CardStatLog.mark(game);
        synchronized (this) {
            statMarks.put(p.id(), mark);
        }
    }

    /**
     * Game thread, from the history: a rewind starts, or is over. In between no seat's input counts
     * ({@link WebGuiGame#tooLate}).
     */
    private void running(boolean on) {
        List<WebGuiGame> told;
        synchronized (this) {
            if (!on && !running) {
                return; // rewound() has said so
            }
            running = on;
            if (!on) {
                clear();
            }
            told = new ArrayList<>(seats.values());
        }
        told.forEach(s -> s.rewinding(on));
        tellState();
    }

    /** Game thread, from the history: the game is back at {@code p} (null: that point was gone). */
    private void rewound(GameHistory.Point p) {
        List<WebGuiGame> told;
        Integer mark = null;
        synchronized (this) {
            clear();
            running = false;
            told = new ArrayList<>(seats.values());
            if (p != null) {
                mark = statMarks.get(p.id());
                statMarks.keySet().removeIf(id -> id > p.id());
            }
        }
        if (mark != null) {
            CardStatLog.rewound(game, mark); // rewound plays don't count towards the tracker's card stats
        }
        if (p != null) {
            PassAhead.of(game).rewound();
        }
        for (WebGuiGame s : told) {
            s.rewound(p);
            s.rewinding(false);
        }
        tellState();
    }

    /** Takes no lock: the game calls it after every static recalculation. */
    private void tell(Consumer<Telemetry> what) {
        WebGuiGame any = first;
        Telemetry t = any == null ? null : any.telemetry();
        if (t != null) {
            Telemetry.safely(() -> what.accept(t));
        }
    }

    private void clear() {
        reqId = 0;
        by = null;
        to = null;
        approved = false;
        waiting.clear();
    }

    /** Where the open request is: {@code {t:"undo"}} alone when there is none. */
    synchronized JsonObject state() {
        JsonObject m = new JsonObject();
        m.addProperty("t", "undo");
        if (reqId == 0) {
            return m;
        }
        JsonObject r = new JsonObject();
        r.addProperty("id", reqId);
        r.addProperty("by", by.getId());
        r.addProperty("turn", to.turn());
        r.addProperty("phase", to.phase());
        r.addProperty("active", to.activeId());
        r.addProperty("priority", to.priorityId());
        JsonArray w = new JsonArray();
        waiting.forEach(x -> w.add(x.getId()));
        r.add("waiting", w);
        r.addProperty("approved", approved);
        if (running) {
            r.addProperty("running", true);
        } else if (approved) {
            // someone in a choice other than priority holds the game thread: the rewind waits for them
            for (Player x : game.getPlayers()) {
                if (x.getController() instanceof PlayerControllerHuman h && h.getInputQueue().getInput() != null
                        && !(h.getInputQueue().getInput() instanceof InputPassPriority)) {
                    r.addProperty("waitingOn", x.getId());
                    break;
                }
            }
        }
        m.add("request", r);
        return m;
    }

    private static JsonObject declined(Player who) {
        JsonObject n = new JsonObject();
        n.addProperty("t", "notice");
        n.addProperty("level", "info");
        n.addProperty("title", "Undo declined");
        n.addProperty("message", who.getName() + " declined the undo.");
        return n;
    }

    private void tellState() {
        synchronized (telling) {
            tellAll(state());
        }
    }

    /** A browser that has just connected: where the open request is, a rewind that is running included. */
    void tell(ClientChannel ch) {
        synchronized (telling) {
            ch.send(state());
        }
    }

    private void tellAll(JsonObject m) {
        List<WebGuiGame> told;
        synchronized (this) {
            told = new ArrayList<>(seats.values());
        }
        for (WebGuiGame s : told) {
            s.deliver(m);
        }
    }
}
