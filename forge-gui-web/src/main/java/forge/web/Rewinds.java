package forge.web;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;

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
    // the open request, guarded by this
    private int reqId;
    private Player by;
    private final Set<Player> waiting = new LinkedHashSet<>();
    private boolean approved;
    private final Map<Integer, Integer> statMarks = new java.util.HashMap<>(); // point id -> card stat events then

    private Rewinds(Game game) {
        this.game = game;
        this.history = game.getUndoManager().history();
        history.enable(p -> !p.getController().isAI(), this::pointTaken, this::rewound);
        history.onCost(this::cost);
    }

    synchronized void seat(Player p, WebGuiGame session) {
        seats.put(p, session);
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
        if (history.points().stream().noneMatch(p -> p.id() == id)) {
            return;
        }
        synchronized (this) {
            if (reqId != 0 && approved) {
                return; // one is already on its way
            }
            reqId = id;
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
        tellAll(state());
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
        tellAll(state());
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

    /** Game thread, from the history: the game is back at {@code p} (null: that point was gone). */
    private void rewound(GameHistory.Point p) {
        List<WebGuiGame> told;
        Integer mark = null;
        synchronized (this) {
            clear();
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
        }
        tellAll(state());
    }

    private void cost(GameHistory.Cost c) {
        WebGuiGame any;
        synchronized (this) {
            any = seats.values().stream().findFirst().orElse(null);
        }
        if (any != null) {
            any.rewindCost(c);
        }
    }

    private void clear() {
        reqId = 0;
        by = null;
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
        GameHistory.Point p = history.points().stream().filter(x -> x.id() == reqId).findFirst().orElse(null);
        if (p != null) {
            r.addProperty("turn", p.turn());
            r.addProperty("phase", p.phase());
            r.addProperty("active", p.activeId());
            r.addProperty("priority", p.priorityId());
        }
        JsonArray w = new JsonArray();
        waiting.forEach(x -> w.add(x.getId()));
        r.add("waiting", w);
        r.addProperty("approved", approved);
        if (approved) {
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
