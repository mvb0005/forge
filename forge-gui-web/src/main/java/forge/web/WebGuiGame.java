package forge.web;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import forge.LobbyPlayer;
import forge.card.MagicColor;
import forge.card.mana.ManaAtom;
import forge.deck.CardPool;
import forge.game.Game;
import forge.game.GameEndReason;
import forge.game.GameEntity;
import forge.game.GameEntityView;
import forge.game.GameLog;
import forge.game.GameLogEntry;
import forge.game.GameObject;
import forge.game.GameOutcome;
import forge.game.GameState;
import forge.game.GameView;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.combat.Combat;
import forge.game.event.GameEvent;
import forge.game.event.GameEventAttackersDeclared;
import forge.game.event.GameEventBlockersDeclared;
import forge.game.event.GameEventCombatEnded;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.event.GameEventSpellRemovedFromStack;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.DelayedReveal;
import forge.game.player.IHasIcon;
import forge.game.player.Player;
import forge.game.undo.GameHistory;
import forge.game.zone.ZoneType;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityView;
import forge.game.trigger.WrappedAbility;
import forge.gamemodes.match.AbstractGuiGame;
import forge.gamemodes.match.Selection;
import forge.trackable.TrackableObject;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.YieldController;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.gamemodes.match.YieldUpdate;
import forge.gamemodes.match.NextGameDecision;
import forge.gamemodes.match.input.Input;
import forge.gamemodes.match.input.InputAttack;
import forge.gamemodes.match.input.InputConfirm;
import forge.gamemodes.match.input.InputLockUI;
import forge.gamemodes.match.input.InputPassPriority;
import forge.gamemodes.match.input.InputPayMana;
import forge.gamemodes.match.input.InputSelectEntitiesFromList;
import forge.gamemodes.match.input.InputSelectTargets;
import forge.gui.interfaces.IGuiGame;
import forge.interfaces.IGameController;
import forge.item.PaperCard;
import forge.localinstance.skin.FSkinProp;
import forge.player.AutoYieldStore.TriggerDecision;
import forge.player.PlayerControllerHuman;
import forge.player.PlayerZoneUpdate;
import forge.trackable.TrackableCollection;
import forge.util.FSerializableFunction;
import forge.util.ITriggerEvent;
import forge.util.ThreadUtil;
import forge.web.assist.Assists;
import forge.web.assist.Samples;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The human seat's IGuiGame. Projects the game into protocol DTOs (diffed and coalesced),
 * turns every blocking GUI call into an {@code ask}, and routes client actions to the game controller.
 */
public final class WebGuiGame extends AbstractGuiGame implements WebGameSession {
    static final long FLUSH_INTERVAL_NANOS = TimeUnit.MILLISECONDS.toNanos(33);
    /**
     * Seconds a player has to respond when they hold priority on someone else's turn or with something on the
     * stack; then the server passes for them (0: no timer). Their own turn's priority and the combat steps in
     * {@link #UNTIMED} stay untimed, and no choice (targets, attackers, blockers) is ever made for them. Set from
     * {@code --respond-seconds}.
     */
    static volatile int respondSeconds = 10;
    /** The combat steps where people do combat math: attacks seen, blocks seen, first strike dealt. Never timed. */
    private static final Set<PhaseType> UNTIMED = EnumSet.of(PhaseType.COMBAT_DECLARE_ATTACKERS,
            PhaseType.COMBAT_DECLARE_BLOCKERS, PhaseType.COMBAT_FIRST_STRIKE_DAMAGE);
    private static final ScheduledExecutorService RESPOND = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "Respond timer");
        t.setDaemon(true);
        return t;
    });
    // guarded by io
    private ScheduledFuture<?> respondTimer;
    private boolean respondHeld; // the open prompt is timed, but nobody is at the seat: the timer waits for them
    private PassAhead passAhead; // set once this seat has seen its game
    private String aheadKey; // what the last `ahead` said, so an unchanged one isn't sent again (io held)
    private JsonObject lastAhead; // resent on reconnect (io held)
    private JsonObject lastThreat; // what the top of the stack does to this seat, resent on reconnect (io held)
    private Runnable respondPass;
    private volatile InputPassPriority skipping; // the priority prompt passNow is passing, whose buttons aren't sent
    private volatile boolean holdPriority; // ask after this seat's own spells and abilities too
    final StackPace pace = new StackPace(); // the pause on each stack item passed on without asking
    private volatile int ownPassed = -1; // the stack item of ours passNow last passed on
    // the rest of autopass state is guarded by io
    private Yields.Running yielding;
    private boolean userStopped; // the seat ended its yield itself: no "stopped" reason
    private String stopped; // why the last yield ended early, until the prompt after the one it stopped at
    private String stoppedPrompt;
    private long stoppedStep;
    private String autopassKey;
    private JsonObject lastAutopass;
    private PlayerControllerHuman prefsSet;
    private final Map<String, Integer> triggerIds = new HashMap<>(); // an optional trigger's key -> its id on the wire (io held)
    private final Map<Integer, OptionalTriggers.Always> always = new LinkedHashMap<>(); // the "always" answers, by that id (io held)
    private String alwaysKey; // what the last `triggers` said (io held)

    static final ScheduledExecutorService FLUSHER = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "Web state flush");
        t.setDaemon(true);
        return t;
    });

    private final HostedMatch match;
    private final ViewProjector proj = new ViewProjector(this);

    // everything below that is not volatile is guarded by io, which also orders every outgoing message
    private final Object io = new Object();
    private final Set<ClientChannel> channels = ConcurrentHashMap.newKeySet();
    private WebGuiGame spectator;
    /** The match's replay, on its table session (docs/REPLAYS.md D-R6), which sees every card anyone may see. */
    private Recorder recorder;
    private TableView tableView;
    private boolean gameOverRecorded;
    /** Table only: the cards each human seat's own messages refer to, kept in the replay's states. */
    private final Map<Integer, Set<CardView>> seatCards = new HashMap<>();
    /** A human seat's session when the match records: its own messages go into the table's replay as this seat's. */
    private WebGuiGame table;
    private int tableSeat;
    private boolean capturing;
    private JsonObject captured;
    private boolean forceFull = true;
    private boolean resendAfterFull = true;
    private long seq;
    private String sentGame;
    private String sentStack;
    private String sentCombat;
    private int sentLog;
    private GameLogEntry sentLogEnd; // the last entry sent, null when the log was empty
    private final Map<Integer, String> sentPlayers = new HashMap<>();
    private final Map<Integer, String> sentCards = new HashMap<>();
    private final Map<Integer, CardView> knownCards = new ConcurrentHashMap<>();
    private final Set<CardView> askCards = new HashSet<>();
    private final Set<CardView> revealCards = new HashSet<>();
    private final Set<CardView> selectCards = new LinkedHashSet<>();
    private final Map<String, JsonObject> highlighted = new LinkedHashMap<>();
    private final Set<CardView> highlightCards = new HashSet<>();
    private final Set<GameEntityView> highlightEntities = new LinkedHashSet<>();
    private JsonObject lastPrompt;
    private CardView promptCard;
    private JsonObject lastButtons;
    private JsonObject lastSelectables;
    private List<Integer> selectPlayers = List.of();
    private int selectMin;
    private int selectMax;
    private JsonObject lastPlayable;
    private volatile Set<CardView> mayPayFor = Set.of(); // at this priority, only the filter count's say (FilterMana)
    private JsonObject lastReveal;

    private final Object schedLock = new Object();
    private boolean flushScheduled;
    private volatile long lastFlush;
    private volatile boolean disposed;

    private final ReentrantLock askLock = new ReentrantLock(true);
    private volatile OpenAsk open;
    private int askSeq;

    private final Assists assists = Assists.standard();
    private final BoardFacts facts;
    private volatile Telemetry telemetry;
    // latches of the game threads waiting in awaitInput for the human. Usually one; paying mana can nest a second
    // (InputPayMana runs the mana ability on another game-pool thread, which may ask again). WebEdt owns the game
    // while every one of them is waiting.
    private final List<CountDownLatch> parked = new CopyOnWriteArrayList<>();
    private volatile boolean concedePending;
    private Game concedeHooked; // guarded by io

    // stats, guarded by io
    private long flushCount;
    private long flushNanos;
    private final Samples flushTimes = new Samples();
    private long stateCount;
    private long stateBytes;
    private long stateMaxBytes;

    // An undo is rewinding the game, and how many have started.
    private volatile boolean rewinding;
    private volatile int rewinds;
    /** What a player does to the game, as opposed to talking about undo, conceding or a setting. */
    private static final Set<String> INPUT = Set.of("ok", "cancel", "selectCard", "selectPlayer", "useMana", "alphaStrike", "answer",
            "reorderHand", "yield", "unyield", "passAhead", "unpassAhead", "moreTime", "trigger", "undoTo");

    private static final class OpenAsk {
        final int id;
        final JsonObject msg;
        final CompletableFuture<JsonElement> answer = new CompletableFuture<>();

        OpenAsk(int id, JsonObject msg) {
            this.id = id;
            this.msg = msg;
        }
    }

    BoardFacts facts() {
        return facts;
    }

    public WebGuiGame(HostedMatch match) {
        this(match, new BoardFacts());
    }

    WebGuiGame(HostedMatch match, BoardFacts facts) {
        this.match = match;
        this.facts = facts;
    }

    void telemetry(Telemetry t) {
        telemetry = t;
    }

    void watch(WebGuiGame s) {
        spectator = s;
    }

    /**
     * The top card of p's library, when this session may see it: Courser of Kruphix reveals it to everyone,
     * Vizier of the Menagerie to its controller. Spectators see it when every player may; the table session (the
     * replay) when any seat may, and each seat's version of the card says what that seat saw. Null otherwise, so a
     * hidden top's id is never sent.
     */
    CardView libraryTop(PlayerView p) {
        CardView top = null;
        for (CardView c : p.getCards(forge.game.zone.ZoneType.Library)) {
            top = c;
            break;
        }
        if (top == null) {
            return null;
        }
        if (hasLocalPlayers()) {
            return mayView(top) ? top : null;
        }
        GameView gv = getGameView();
        if (gv == null) {
            return null;
        }
        boolean any = false;
        boolean every = true;
        for (PlayerView q : gv.getPlayers()) {
            boolean v = top.canBeShownTo(q);
            any |= v;
            every &= v;
        }
        return (tableView != null ? any : every) ? top : null;
    }

    @Override
    public boolean mayView(CardView c) {
        if (c == null) {
            return false;
        }
        if (!hasLocalPlayers()) {
            forge.game.zone.ZoneType z = c.getZone();
            if (z == null) {
                return true;
            }
            return switch (z) {
                case Ante, Command, Battlefield, Graveyard, Flashback, Stack, Junkyard -> true;
                case Exile, Merged -> !c.isFaceDown();
                default -> false;
            };
        }
        return super.mayView(c);
    }

    @Override
    public IGuiGame gui() {
        return this;
    }

    // ---------------------------------------------------------------- connection

    @Override
    public void onConnect(ClientChannel ch) {
        synchronized (io) {
            if (hasLocalPlayers()) {
                channels.clear();
            }
            channels.add(ch);
            forceFull = true;
            resendAfterFull = false;
            flushLocked();
            resendAfterFull = true;
            assists.current().forEach(ch::send);
            for (JsonObject m : new JsonObject[] {lastPrompt, lastButtons, lastSelectables, lastPlayable}) {
                if (m != null) {
                    ch.send(m);
                }
            }
            if (respondHeld || respondTimer != null && respondTimer.cancel(false)) {
                scheduleRespondLocked(respondSeconds * 1000L); // from the start: they have the table to read again
            }
            if (!highlighted.isEmpty()) {
                JsonObject h = msg("highlight");
                JsonArray a = new JsonArray();
                highlighted.values().forEach(a::add);
                h.add("entities", a);
                h.addProperty("on", true);
                ch.send(h);
            }
            if (lastReveal != null) {
                ch.send(lastReveal);
            }
            OpenAsk a = open;
            if (a != null) {
                ch.send(a.msg);
            }
            if (lastAutopass != null) {
                ch.send(lastAutopass);
            }
            if (!always.isEmpty()) {
                ch.send(triggersLocked());
            }
            if (lastAhead != null) {
                ch.send(lastAhead);
            }
            if (lastThreat != null) {
                ch.send(lastThreat);
            }
        }
        Rewinds r = disposed ? null : rewinds();
        if (r != null) {
            r.tell(ch);
        }
    }

    void onDisconnect(ClientChannel ch) {
        boolean gone;
        synchronized (io) {
            channels.remove(ch);
            gone = channels.isEmpty();
            if (gone && respondTimer != null && respondTimer.cancel(false)) {
                respondTimer = null;
                respondHeld = true;
            }
        }
        Rewinds r = gone && !disposed ? rewinds() : null;
        if (r != null) {
            r.left(seat(match.getGame()));
        }
    }

    boolean hasChannel(ClientChannel ch) {
        return channels.contains(ch);
    }

    void dispose() {
        disposed = true;
        synchronized (io) {
            if (respondTimer != null) {
                respondTimer.cancel(false);
                respondTimer = null;
            }
        }
        OpenAsk a = open;
        if (a != null) {
            a.answer.complete(null);
        }
        synchronized (io) {
            if (flushCount > 0) {
                System.out.printf("Web stats: %d flushes, avg %.2f ms, p95 %.2f ms, max %.2f ms; %d state messages, avg %d B, max %d B; assist computes: %s; board facts %s%n",
                        flushCount, flushNanos / 1e6 / flushCount, flushTimes.p95Nanos() / 1e6, flushTimes.maxNanos() / 1e6,
                        stateCount, stateCount == 0 ? 0 : stateBytes / stateCount, stateMaxBytes, assists.stats(), facts.stats());
            }
        }
    }

    private static JsonObject msg(String t) {
        JsonObject o = new JsonObject();
        o.addProperty("t", t);
        return o;
    }

    private void sendLocked(JsonObject m) {
        if (capturing) {
            captured = m;
            return;
        }
        if (recorder != null) {
            recorder.add(m.toString());
        }
        String t = m.get("t").getAsString();
        if (table != null && !t.equals("state") && !t.equals("timer")) {
            Set<CardView> refs = new HashSet<>(askCards);
            refs.addAll(revealCards);
            refs.addAll(selectCards);
            refs.addAll(highlightCards);
            if (promptCard != null) {
                refs.add(promptCard);
            }
            table.seatMessage(tableSeat, m, refs);
        }
        for (ClientChannel ch : channels) {
            ch.send(m);
        }
    }

    /** Seat name -> {Discord avatar URL, Discord user id} (either may be null), from the match spec. */
    private Map<String, String[]> faces = Map.of();

    void faces(Map<String, String[]> byName) {
        faces = Map.copyOf(byName);
    }

    String[] face(String name) {
        return name == null ? null : faces.get(name);
    }

    /** Makes this the match's table session: never connected, it records the replay. Seat names in seat order. */
    void table(Recorder r, List<String> seatNames) {
        synchronized (io) {
            recorder = r;
            tableView = new TableView(proj, seatNames);
        }
    }

    /** This human seat's own messages go into the table session's replay as seat {@code index}'s. */
    void recordInto(WebGuiGame t, int index) {
        synchronized (io) {
            table = t;
            tableSeat = index;
        }
    }

    Recorder recorder() {
        return recorder;
    }

    // Table only: the board at the first main phase of every turn, as a GameState (D-R8: play from here)
    private Game boardsOf;
    private final Object boardSaver = new Object() {
        @Subscribe
        public void onPhase(GameEventTurnPhase e) {
            // "dev" is the phase change made while a saved board is being loaded, before its cards are in place
            if (e.phase() == PhaseType.MAIN1 && !"dev".equals(e.phaseDesc())) {
                saveBoard();
            }
        }
    };

    // A seat's combat numbers follow the combat, not only its own prompts: auto-pass, pass ahead and yields skip
    // most of those, and a watcher in a pod gets none during others' combat.
    private Game combatOf;
    private final Object combatWatcher = new Object() {
        @Subscribe
        public void onAttackers(GameEventAttackersDeclared e) {
            refreshAssists();
        }

        @Subscribe
        public void onBlockers(GameEventBlockersDeclared e) {
            refreshAssists();
        }

        @Subscribe
        public void onPhase(GameEventTurnPhase e) {
            refreshAssists();
        }

        @Subscribe
        public void onCombatEnded(GameEventCombatEnded e) {
            refreshAssists();
        }
    };

    private synchronized void watchCombatOf(Game g) {
        if (combatOf != g) {
            combatOf = g;
            g.subscribeToEvents(combatWatcher);
        }
    }

    private void updateFacts(Game game) {
        try {
            facts.update(game);
        } catch (RuntimeException e) {
            System.err.println("Board facts failed: " + e);
        }
    }

    /** On the game thread (where the events fire): the board facts, and the assists, sent if they changed. */
    private void refreshAssists() {
        if (disposed || !ThreadUtil.isGameThread()) {
            return;
        }
        Game game = match.getGame();
        Player seat = seat(game);
        if (seat == null) {
            return;
        }
        Object input = seat.getController() instanceof PlayerControllerHuman h ? h.getInputQueue().getInput() : null;
        List<JsonObject> out;
        updateFacts(game);
        try {
            out = assists.update(game, seat, Assists.decisionKey(game, seat, input));
        } catch (RuntimeException e) {
            System.err.println("Assist refresh failed: " + e);
            return;
        }
        if (out.isEmpty()) {
            dirty(); // a fact may have changed on its own
            return;
        }
        synchronized (io) {
            flushLocked();
            out.forEach(this::sendLocked);
        }
    }

    private synchronized void saveBoardsOf(Game g) {
        if (boardsOf != g) {
            boardsOf = g;
            g.subscribeToEvents(boardSaver);
        }
    }

    /** On the game thread. The saved board's players are in the game's order, which is the seats' (names say whose). */
    private void saveBoard() {
        Game g = boardsOf;
        try {
            GameState gs = new GameState();
            gs.initFromGame(g);
            JsonObject b = new JsonObject();
            b.addProperty("turn", g.getPhaseHandler().getTurn());
            JsonArray names = new JsonArray();
            for (Player p : g.getPlayers()) {
                names.add(p.getName());
            }
            b.add("players", names);
            b.addProperty("state", alreadyInPlay(gs.toString()));
            synchronized (io) {
                flushLocked();
                b.addProperty("seq", seq);
                recorder.board(b);
            }
        } catch (RuntimeException e) {
            System.err.println("Saving the board failed: " + e);
        }
    }

    private static final Pattern BATTLEFIELD = Pattern.compile("(?m)^(p\\d+battlefield=)(.+)$");

    /** Marks every permanent NoETBTrigs: it entered long ago, so loading the board mustn't run its enter triggers
     * or ask its "as it enters" choices again (those are saved, as ChosenType and the like). */
    static String alreadyInPlay(String state) {
        Matcher m = BATTLEFIELD.matcher(state);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(sb, Matcher.quoteReplacement(m.group(1) + String.join(";",
                    Arrays.stream(m.group(2).split(";")).map(c -> c + "|NoETBTrigs").toList())));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    /** Table only: one seat's message, after a state that holds every card it refers to. */
    private void seatMessage(int seat, JsonObject m, Set<CardView> refs) {
        synchronized (io) {
            if (recorder == null) {
                return;
            }
            seatCards.put(seat, refs);
            flushLocked();
            if (m.get("t").getAsString().equals("gameOver") && !gameOverRecorded) {
                gameOverRecorded = true;
                recorder.add(m.toString());
            }
            recorder.add(seat, m.toString());
        }
    }

    /** A full state of the board as this seat sees it now, sent and recorded nowhere (a replay's last line). */
    String snapshot() {
        synchronized (io) {
            capturing = true;
            captured = null;
            boolean wasFull = forceFull;
            boolean resend = resendAfterFull;
            forceFull = true;
            resendAfterFull = false;
            try {
                flushLocked();
            } finally {
                capturing = false;
                resendAfterFull = resend;
                forceFull = wasFull || captured != null;
            }
            return captured == null ? null : captured.toString();
        }
    }

    /** Flushes state first, so every id in m is already known to the client. */
    private void sendUi(JsonObject m) {
        synchronized (io) {
            flushLocked();
            sendLocked(m);
        }
    }

    /** A message for this seat's clients (a milestone, sent to every seat from the match). */
    void deliver(JsonObject m) {
        sendUi(m);
    }

    /** This seat's game's pass-ahead coordinator, with this seat on it; null before the game or for a spectator. */
    private PassAhead passAhead() {
        Game g = match.getGame();
        Player s = seat(g);
        if (s == null) {
            return null;
        }
        PassAhead p = PassAhead.of(g);
        p.seat(s, this);
        passAhead = p;
        return p;
    }

    /** Where this seat is in the priority round (PassAhead), when it changes. Never says anything about other seats. */
    void sendAhead() {
        PassAhead p = passAhead;
        Player s = p == null || disposed ? null : seat(match.getGame());
        if (s == null) {
            return;
        }
        PassAhead.State st = p.state(s);
        JsonObject a = msg("ahead");
        a.addProperty("round", st.round());
        a.addProperty("open", st.open());
        a.addProperty("passed", st.passed());
        // A closed offer stays closed across rounds: the round number only matters while you may pass.
        String key = st.open() || st.passed() ? a.toString() : "closed";
        synchronized (io) {
            if (key.equals(aheadKey)) {
                return;
            }
            aheadKey = key;
            lastAhead = a;
            // live only: a replay has no one to pass ahead
            for (ClientChannel ch : channels) {
                ch.send(a);
            }
        }
    }

    /** Someone acted before priority reached this seat, so its pass ahead no longer counts; say what they did. */
    void aheadCancelled(String why, Integer stackId) {
        JsonObject n = msg("notice");
        n.addProperty("level", "info");
        n.addProperty("title", "Pass cancelled");
        n.addProperty("message", "Your pass was cancelled: " + why + ". Respond again?");
        if (stackId != null) {
            n.addProperty("stackId", stackId);
        }
        sendUi(n);
    }

    private void notice(String level, String title, String message) {
        JsonObject n = msg("notice");
        n.addProperty("level", level);
        n.addProperty("title", title == null ? "" : title);
        n.addProperty("message", message == null ? "" : message);
        sendUi(n);
    }

    // ---------------------------------------------------------------- state sync

    private void dirty() {
        if (disposed) {
            return;
        }
        WebGuiGame spec = spectator;
        if (spec != null) {
            spec.dirty();
        }
        WebGuiGame t = table;
        if (t != null) {
            t.dirty();
        }
        synchronized (schedLock) {
            if (flushScheduled) {
                return;
            }
            flushScheduled = true;
        }
        long wait = Math.max(0, FLUSH_INTERVAL_NANOS - (System.nanoTime() - lastFlush));
        FLUSHER.schedule(() -> {
            synchronized (schedLock) {
                flushScheduled = false;
            }
            flush();
        }, wait, TimeUnit.NANOSECONDS);
    }

    void flush() {
        synchronized (io) {
            flushLocked();
        }
    }

    private void flushLocked() {
        GameView gv = getGameView();
        if (gv == null || channels.isEmpty() && recorder == null && !capturing) {
            return;
        }
        long t0 = System.nanoTime();
        lastFlush = t0;
        GameLog gl = gv.getGameLog();
        List<GameLogEntry> log = gl == null ? List.of() : gl.getAllEntries();
        // Entries we sent are gone: the engine took back what they tell (an undo, an AI's cast that failed), maybe
        // adding others since. The game may still be on its way back, and a watcher gets no other word of it.
        boolean logCut = log.size() < sentLog || sentLog > 0 && log.get(sentLog - 1) != sentLogEnd;
        boolean full = forceFull || logCut;
        JsonObject m = msg("state");
        try {
            JsonObject game = proj.game(gv);
            String gs = game.toString();
            boolean gameChanged = full || !gs.equals(sentGame);

            List<JsonObject> players = new ArrayList<>();
            Map<Integer, String> newPlayers = new HashMap<>();
            Set<CardView> cards = new LinkedHashSet<>();
            for (PlayerView p : gv.getPlayers()) {
                JsonObject po = proj.player(p, cards);
                String ps = po.toString();
                if (full || !ps.equals(sentPlayers.get(p.getId()))) {
                    players.add(po);
                    newPlayers.put(p.getId(), ps);
                }
            }
            for (PlayerView p : gv.getPlayers()) {
                if (p.getCommanders() != null) {
                    cards.addAll(p.getCommanders());
                }
            }
            ViewProjector.stackCards(gv, cards);
            cards.addAll(askCards);
            cards.addAll(revealCards);
            cards.addAll(selectCards);
            cards.addAll(highlightCards);
            if (promptCard != null) {
                cards.add(promptCard);
            }
            seatCards.values().forEach(cards::addAll);

            List<JsonObject> changed = new ArrayList<>();
            Map<Integer, String> newCards = new HashMap<>();
            Set<Integer> seen = new HashSet<>();
            for (CardView c : cards) {
                if (c == null || !seen.add(c.getId())) {
                    continue;
                }
                JsonObject co = tableView != null ? tableView.card(c, gv) : proj.card(c);
                String cs = co.toString();
                if (full || !cs.equals(sentCards.get(c.getId()))) {
                    changed.add(co);
                    newCards.put(c.getId(), cs);
                }
                knownCards.put(c.getId(), c);
            }
            List<Integer> removed = new ArrayList<>();
            if (!full) {
                for (Integer id : sentCards.keySet()) {
                    if (!seen.contains(id)) {
                        removed.add(id);
                    }
                }
            }

            String st = proj.stack(gv).toString();
            boolean stackChanged = full || !st.equals(sentStack);
            JsonElement combat = proj.combat(gv);
            String cbs = combat.toString();
            boolean combatChanged = full || !cbs.equals(sentCombat);

            int logFrom = Math.max(full ? 0 : sentLog, log.size() - ViewProjector.LOG_LIMIT);

            if (!gameChanged && players.isEmpty() && changed.isEmpty() && removed.isEmpty() && !stackChanged && !combatChanged
                    && !full && logFrom >= log.size()) {
                recordFlush(t0);
                return;
            }

            m.addProperty("seq", ++seq);
            m.addProperty("full", full);
            if (gameChanged) {
                m.add("game", game);
                sentGame = gs;
            }
            if (!players.isEmpty() || full) {
                JsonArray a = new JsonArray();
                players.forEach(a::add);
                m.add("players", a);
            }
            if (!changed.isEmpty() || full) {
                JsonArray a = new JsonArray();
                changed.forEach(a::add);
                m.add("cards", a);
            }
            if (!removed.isEmpty()) {
                JsonArray a = new JsonArray();
                removed.forEach(a::add);
                m.add("removedCards", a);
            }
            if (stackChanged) {
                m.add("stack", com.google.gson.JsonParser.parseString(st));
                sentStack = st;
            }
            if (combatChanged) {
                m.add("combat", combat);
                sentCombat = cbs;
            }
            if (full || logFrom < log.size()) {
                JsonArray a = new JsonArray();
                for (int i = logFrom; i < log.size(); i++) {
                    a.add(ViewProjector.logEntry(log.get(i)));
                }
                m.add("logAppend", a);
                if (full) {
                    m.addProperty("logReset", true);
                }
            }
            sentLog = log.size();
            sentLogEnd = log.isEmpty() ? null : log.get(log.size() - 1);
            if (full) {
                sentPlayers.clear();
                sentCards.clear();
                knownCards.keySet().retainAll(seen);
            }
            sentPlayers.putAll(newPlayers);
            sentCards.putAll(newCards);
            for (Integer id : removed) {
                sentCards.remove(id);
                knownCards.remove(id);
            }
            forceFull = false;
        } catch (RuntimeException e) {
            // the game thread mutates the views while we read them; try again shortly
            System.err.println("State flush failed, retrying: " + e);
            dirty();
            return;
        }
        String json = m.toString();
        recordFlush(t0);
        stateCount++;
        stateBytes += json.length();
        stateMaxBytes = Math.max(stateMaxBytes, json.length());
        Telemetry t = telemetry;
        if (t != null) {
            Telemetry.safely(() -> t.state(json.length()));
        }
        sendLocked(m);
        if (full && resendAfterFull) {
            // the client drops its open ask and reveal on a full state
            if (lastReveal != null) {
                sendLocked(lastReveal);
            }
            OpenAsk a = open;
            if (a != null) {
                sendLocked(a.msg);
            }
        }
    }

    private void recordFlush(long t0) {
        long dt = System.nanoTime() - t0;
        flushCount++;
        flushNanos += dt;
        flushTimes.add(dt);
        Telemetry t = telemetry;
        if (t != null) {
            Telemetry.safely(() -> t.flush(dt, getGameView().getTurn(), knownCards.size()));
        }
    }

    // ---------------------------------------------------------------- decision points

    /** The game thread waits here for each of the human's inputs: the main decision point. */
    @Override
    public void awaitInput(CountDownLatch done) throws InterruptedException {
        concedeIfPending();
        decisionPoint();
        parked.add(done);
        try {
            concedeIfPending(); // asked for since the check above, when this thread wasn't waiting yet
            waitFor(done::await);
        } finally {
            parked.remove(done);
            synchronized (io) {
                if (!selectPlayers.isEmpty()) {
                    selectPlayers = List.of();
                    sendSelectablesLocked();
                }
            }
        }
    }

    private interface Wait<E extends Exception> {
        void run() throws E;
    }

    /** Waits for the player, and tells telemetry so: the time until the next such wait is the game's. */
    private <E extends Exception> void waitFor(Wait<E> player) throws E {
        Telemetry t = telemetry;
        AtomicReference<Object> prompt = new AtomicReference<>();
        if (t != null) {
            Telemetry.safely(() -> prompt.set(t.prompted(turn())));
        }
        try {
            player.run();
        } finally {
            if (t != null) {
                Telemetry.safely(() -> t.answered(prompt.get(), turn()));
            }
        }
    }

    private int turn() {
        GameView gv = getGameView();
        return gv == null ? 0 : gv.getTurn();
    }

    /**
     * Runs the assist producers and works out the clickable players for what the engine is asking
     * the human now. Only reads the game when this thread owns it: a game thread (in awaitInput or an
     * ask), or WebEdt while every game thread is parked in awaitInput (the human's input changes the game
     * on WebEdt then, and only WebEdt releases those latches) and no mana ability is running for the
     * current input on another game thread. Anywhere else it does nothing.
     */
    private void decisionPoint() {
        if (disposed) {
            return;
        }
        Game game = match.getGame();
        Player seat = seat(game);
        if (seat == null) {
            return;
        }
        Object input = seat.getController() instanceof PlayerControllerHuman h ? h.getInputQueue().getInput() : null;
        if (!ThreadUtil.isGameThread()) {
            List<CountDownLatch> waiting = List.copyOf(parked);
            if (!WebEdt.isEdt() || waiting.isEmpty() || waiting.stream().anyMatch(l -> l.getCount() == 0)
                    || (input instanceof InputPayMana pm && pm.isActivatingManaAbility())) {
                return;
            }
        }
        List<JsonObject> out;
        List<Integer> players;
        updateFacts(game);
        updateAlways(seat);
        try {
            out = assists.update(game, seat, Assists.decisionKey(game, seat, input));
            players = selectablePlayers(game, input);
        } catch (RuntimeException e) {
            System.err.println("Decision point failed: " + e);
            return;
        }
        synchronized (io) {
            flushLocked();
            if (!players.equals(selectPlayers)) {
                selectPlayers = players;
                sendSelectablesLocked();
            }
            out.forEach(this::sendLocked);
        }
    }

    private Player seat(Game game) {
        if (game == null) {
            return null;
        }
        for (PlayerView pv : getLocalPlayers()) {
            Player p = game.getPlayer(pv);
            if (p != null) {
                return p;
            }
        }
        return null;
    }

    private static final Field TARGETS_SA = targetsField("sa");
    private static final Field TARGETS_FILTER = targetsField("filter");
    private static final Field TARGETS_MUST_FILTERED = targetsField("mustTargetFiltered");

    private static Field targetsField(String name) {
        try {
            Field f = InputSelectTargets.class.getDeclaredField(name);
            f.setAccessible(true);
            return f;
        } catch (Exception e) {
            System.err.println("InputSelectTargets." + name + " not readable, player targets won't be offered: " + e);
            return null;
        }
    }

    /**
     * Players a click does something for in the current input. Forge has no GUI call for this
     * (setSelectables only takes cards), so it's read from the input. InputSelectTargets keeps its
     * spell ability and filter private: they're read reflectively and its onPlayerSelected checks repeated.
     */
    @SuppressWarnings("unchecked")
    private static List<Integer> selectablePlayers(Game game, Object input) {
        List<Integer> out = new ArrayList<>();
        if (input instanceof InputSelectEntitiesFromList<?> in) {
            for (GameEntity e : in.getValidChoices()) {
                if (e instanceof Player pl) {
                    out.add(pl.getId());
                }
            }
        } else if (input instanceof InputSelectTargets in && TARGETS_SA != null && TARGETS_FILTER != null && TARGETS_MUST_FILTERED != null) {
            try {
                SpellAbility sa = (SpellAbility) TARGETS_SA.get(in);
                Predicate<GameObject> filter = (Predicate<GameObject>) TARGETS_FILTER.get(in);
                if (sa == null || (boolean) TARGETS_MUST_FILTERED.get(in)) {
                    return out;
                }
                Card host = sa.getHostCard();
                for (Player pl : game.getPlayers()) {
                    if (pl.hasLost() || !sa.canTarget(pl) || (filter != null && !filter.test(pl))
                            || (sa.isSpell() && host.isAura() && !pl.canBeAttached(host, sa))) {
                        continue;
                    }
                    out.add(pl.getId());
                }
            } catch (IllegalAccessException e) {
                return out;
            }
        } else if (input instanceof InputAttack) {
            Combat combat = game.getCombat();
            if (combat != null) {
                for (GameEntity d : combat.getDefenders()) {
                    if (d instanceof Player pl) {
                        out.add(pl.getId());
                    }
                }
            }
        }
        return out;
    }

    // ---------------------------------------------------------------- client messages

    @Override
    public void onClientMessage(JsonObject m) {
        String t = str(m, "t", "");
        if (t.equals("answer")) {
            OpenAsk a = open;
            int id;
            try {
                id = m.get("id").getAsInt();
            } catch (Exception e) {
                System.err.println("Ignoring answer without a numeric id");
                return;
            }
            if (a != null && a.id == id) {
                JsonElement v = m.get("value");
                a.answer.complete(v == null ? JsonNull.INSTANCE : v);
            } else {
                System.err.println("Ignoring answer to ask " + id);
            }
            return;
        }
        IGameController ctrl = getGameController();
        if (ctrl == null) {
            return;
        }
        switch (t) {
            case "moreTime" -> moreTime();
            case "yield", "unyield", "holdPriority" -> yieldCommand(t, m);
            case "trigger" -> triggerCommand(m);
            case "passAhead", "unpassAhead" -> {
                PassAhead p = passAhead();
                Player s = p == null ? null : seat(match.getGame());
                if (s == null) {
                    return;
                }
                if (t.equals("unpassAhead")) {
                    p.unpass(s);
                } else if (!m.has("round") || !p.pass(s, m.get("round").getAsLong())) {
                    flashIncorrectAction(); // that round is over: what they passed on has changed
                }
                sendAhead();
            }
            case "selectCard" -> {
                CardView c = knownCards.get(m.get("cardId").getAsInt());
                if (c == null) {
                    flashIncorrectAction();
                    return;
                }
                List<CardView> others = null;
                if (m.has("others") && m.get("others").isJsonArray()) {
                    others = new ArrayList<>();
                    for (JsonElement e : m.getAsJsonArray("others")) {
                        CardView o = knownCards.get(e.getAsInt());
                        if (o != null && o != c) {
                            others.add(o);
                        }
                    }
                }
                ctrl.selectCard(c, others, trigger(m));
            }
            case "selectPlayer" -> {
                PlayerView p = player(m.get("playerId").getAsInt());
                if (p != null) {
                    ctrl.selectPlayer(p, trigger(m));
                }
            }
            case "ok" -> ctrl.selectButtonOk();
            case "cancel" -> {
                // While passing, Cancel on the engine's "Yielding until …" prompt is Stop; on a real decision (a
                // discard, targets) it is that decision's Cancel.
                Object input = ctrl instanceof PlayerControllerHuman h ? h.getInputQueue().getInput() : null;
                boolean stop;
                synchronized (io) {
                    stop = yielding != null && ctrl instanceof PlayerControllerHuman && (input == null || input instanceof InputPassPriority || input instanceof InputLockUI);
                    userStopped = stop;
                }
                if (stop) {
                    ((PlayerControllerHuman) ctrl).getYieldController().clearActiveYieldAndDispatch();
                } else {
                    ctrl.selectButtonCancel();
                }
            }
            case "useMana" -> {
                byte b = switch (str(m, "color", "")) {
                    case "W" -> MagicColor.WHITE;
                    case "U" -> MagicColor.BLUE;
                    case "B" -> MagicColor.BLACK;
                    case "R" -> MagicColor.RED;
                    case "G" -> MagicColor.GREEN;
                    case "C" -> (byte) ManaAtom.COLORLESS;
                    default -> 0;
                };
                if (b != 0) {
                    ctrl.useMana(b);
                }
            }
            case "undoPoints", "undoTo", "undoAnswer", "undoWithdraw" -> {
                Rewinds r = rewinds();
                Player s = seat(match.getGame());
                if (r == null) {
                    return;
                }
                switch (t) {
                    case "undoPoints" -> sendUi(r.points());
                    case "undoTo" -> r.ask(s, m.get("id").getAsInt());
                    case "undoAnswer" -> r.answer(s, m.get("id").getAsInt(), m.has("accept") && m.get("accept").getAsBoolean());
                    default -> r.withdraw(s);
                }
            }
            case "alphaStrike" -> ctrl.alphaStrike();
            case "concede" -> concedeNow();
            case "reorderHand" -> {
                CardView c = knownCards.get(m.get("cardId").getAsInt());
                if (c != null) {
                    ctrl.reorderHand(c, m.get("index").getAsInt());
                }
            }
            default -> System.err.println("Unknown client message " + t);
        }
    }

    private volatile boolean endPending;

    /**
     * The host ends the match for everyone. Like a concede it only touches the game while the game thread is
     * parked; otherwise the game thread does it at its next phase change or its next wait for a player. The host
     * calls this on every seat, so whichever has a question open lets go of it.
     */
    void endForHost() {
        endOrWait();
        dropAskIfOver();
    }

    private void endOrWait() {
        GameView gv = getGameView();
        if (gv == null || gv.isGameOver()) {
            return;
        }
        Game g = gv.getGame();
        if (g != null && !gameThreadParked()) {
            synchronized (io) {
                if (concedeHooked != g) {
                    g.subscribeToEvents(concedeHook);
                    concedeHooked = g;
                }
            }
            endPending = true;
            if (gameThreadParked()) { // it began to wait meanwhile
                concedeIfPending();
            }
            return;
        }
        endNow();
    }

    /** Every human concedes and the game is over; then every human's waiting input lets go, as when a game ends. */
    private void endNow() {
        GameView gv = getGameView();
        Game g = gv == null ? null : gv.getGame();
        if (g == null || g.isGameOver()) {
            return;
        }
        for (Player p : g.getRegisteredPlayers()) {
            if (p.getController() instanceof PlayerControllerHuman && !p.hasLost()) {
                p.concede();
            }
        }
        if (!g.isGameOver()) {
            g.setGameOver(GameEndReason.AllHumansLost);
        }
        for (Player p : g.getRegisteredPlayers()) {
            if (p.getController() instanceof PlayerControllerHuman pch) {
                pch.getInputQueue().onGameOver(true);
            }
        }
    }

    private boolean gameIsOver() {
        GameView gv = getGameView();
        Game g = gv == null ? null : gv.getGame();
        return g != null && g.isGameOver();
    }

    /** A question nobody will answer now: its game is over. The game thread goes on with the default. */
    private void dropAskIfOver() {
        OpenAsk a;
        synchronized (io) {
            a = open;
        }
        if (a != null && gameIsOver()) {
            a.answer.complete(null);
        }
    }

    private void concedeNow() {
        GameView gv = getGameView();
        if (gv == null || gv.isGameOver()) {
            return;
        }
        Game g = gv.getGame();
        // Conceding mutates the player lists, so it must not race the game thread (that crashed the match
        // during AI turns). Concede now only while the game thread is parked on us; otherwise the game thread
        // does it at its next phase change or its next wait for us.
        if (g != null && !gameThreadParked()) {
            synchronized (io) {
                if (concedeHooked != g) {
                    g.subscribeToEvents(concedeHook);
                    concedeHooked = g;
                }
            }
            concedePending = true;
            if (gameThreadParked()) {
                concedeIfPending();
            }
            return;
        }
        concedeOnThisThread();
    }

    private boolean gameThreadParked() {
        List<CountDownLatch> waiting = List.copyOf(parked);
        boolean inAwait = !waiting.isEmpty() && waiting.stream().noneMatch(l -> l.getCount() == 0);
        synchronized (io) {
            return inAwait || open != null;
        }
    }

    private void concedeIfPending() {
        boolean end;
        boolean concede;
        synchronized (io) { // one thread does it: the game's, or WebEdt while that one waits
            end = endPending;
            concede = concedePending && !end;
            endPending = false;
            concedePending = false;
        }
        if (end) {
            endNow();
        } else if (concede) {
            concedeOnThisThread();
        }
        if (end || concede) {
            dropAskIfOver();
        }
    }

    private final Object concedeHook = new Object() {
        @Subscribe
        public void onPhase(GameEventTurnPhase e) {
            concedeIfPending();
        }
    };

    private void concedeOnThisThread() {
        GameView gv = getGameView();
        if (gv == null || gv.isGameOver()) {
            return;
        }
        for (IGameController c : getOriginalGameControllers()) {
            c.concede();
        }
        Game conceded = gv.getGame();
        if (conceded != null && !conceded.isGameOver()) {
            Rewinds.of(conceded).conceded();
        }
        // With only AIs left the game would play on without anyone watching; end it the way AbstractGuiGame.concede
        // does. Another human still in the game keeps playing.
        Game g = gv.getGame();
        if (g != null) {
            g.getAction().invoke(() -> {
                if (!g.isGameOver() && g.getPlayers().stream().noneMatch(p -> !p.getController().isAI() && !p.hasLost())) {
                    g.setGameOver(GameEndReason.AllHumansLost);
                }
                dropAskIfOver();
            });
        }
    }

    private PlayerView player(int id) {
        GameView gv = getGameView();
        if (gv == null) {
            return null;
        }
        for (PlayerView p : gv.getPlayers()) {
            if (p.getId() == id) {
                return p;
            }
        }
        return null;
    }

    private static String str(JsonObject o, String k, String d) {
        JsonElement e = o.get(k);
        return e != null && e.isJsonPrimitive() ? e.getAsString() : d;
    }

    private static ITriggerEvent trigger(JsonObject m) {
        int button = m.has("button") && m.get("button").isJsonPrimitive() ? m.get("button").getAsInt() : 1;
        return new ITriggerEvent() {
            @Override public int getButton() { return button; }
            @Override public int getX() { return 0; }
            @Override public int getY() { return 0; }
        };
    }

    // ---------------------------------------------------------------- asks

    private JsonObject newAsk(String kind) {
        JsonObject o = msg("ask");
        o.addProperty("id", 0);
        o.addProperty("kind", kind);
        return o;
    }

    /** Blocks the calling thread until the client answers. Null means no answer will ever come (the game is over). */
    private JsonElement ask(JsonObject body, Collection<CardView> cards) {
        if (disposed || gameIsOver()) {
            return null;
        }
        askLock.lock();
        try {
            decisionPoint();
            OpenAsk a;
            synchronized (io) {
                if (disposed || rewinding) {
                    return null;
                }
                body.addProperty("id", ++askSeq);
                a = new OpenAsk(askSeq, body);
                askCards.clear();
                for (CardView c : cards) {
                    if (c != null) {
                        askCards.add(c);
                    }
                }
                flushLocked();
                open = a;
                sendLocked(body);
            }
            if (ThreadUtil.isGameThread()) {
                concedeIfPending();
            }
            dropAskIfOver(); // it may have ended since the check above; not checked under io, which an ending game may want
            Telemetry t = WebEdt.isEdt() ? telemetry : null;
            try {
                if (t != null) {
                    t.asking(true);
                }
                waitFor(a.answer::get);
                return a.answer.get();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return null;
            } catch (Exception e) {
                return null;
            } finally {
                if (t != null) {
                    t.asking(false);
                }
                synchronized (io) {
                    open = null;
                    askCards.clear();
                }
            }
        } finally {
            askLock.unlock();
        }
    }

    private <T> String label(T item, FSerializableFunction<T, String> display) {
        if (display != null) {
            try {
                return display.apply(item);
            } catch (Exception ignored) {
            }
        }
        if (item instanceof CardView cv) {
            return mayView(cv) ? cv.getCurrentState().getName() : "Hidden card";
        }
        if (item instanceof PlayerView pv) {
            return pv.getName();
        }
        if (item instanceof Byte b) {
            return MagicColor.toLongString(b);
        }
        return String.valueOf(item);
    }

    private <T> JsonArray items(List<T> list, FSerializableFunction<T, String> display, List<CardView> cardsOut) {
        JsonArray a = new JsonArray();
        for (int i = 0; i < list.size(); i++) {
            T item = list.get(i);
            JsonObject o = new JsonObject();
            o.addProperty("i", i);
            o.addProperty("label", label(item, display));
            o.add("ref", ViewProjector.ref(item));
            if (item instanceof CardView cv) {
                cardsOut.add(cv);
            }
            a.add(o);
        }
        return a;
    }

    /** Distinct indices in [0,n) with min <= count <= max, or null when the answer is unusable. */
    private static List<Integer> indices(JsonElement ans, int n, int min, int max) {
        if (ans == null || !ans.isJsonArray()) {
            return null;
        }
        List<Integer> out = new ArrayList<>();
        try {
            for (JsonElement e : ans.getAsJsonArray()) {
                int i = e.getAsInt();
                if (i < 0 || i >= n || out.contains(i)) {
                    return null;
                }
                out.add(i);
            }
        } catch (Exception e) {
            return null;
        }
        return out.size() < min || out.size() > max ? null : out;
    }

    private static List<Integer> firstN(int n) {
        List<Integer> l = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            l.add(i);
        }
        return l;
    }

    private <T> List<Integer> choose(String title, String message, int min, int max, List<T> choices, List<Integer> selected,
                                     FSerializableFunction<T, String> display) {
        int n = choices.size();
        int hi = max < 0 ? n : Math.min(max, n);
        int lo = Math.min(Math.max(0, min), hi);
        JsonObject body = newAsk("choose");
        body.addProperty("title", title == null ? "" : title);
        body.addProperty("message", message == null ? "" : message);
        body.addProperty("min", lo);
        body.addProperty("max", hi);
        List<CardView> cards = new ArrayList<>();
        body.add("items", items(choices, display, cards));
        JsonArray sel = new JsonArray();
        selected.forEach(sel::add);
        body.add("selected", sel);
        List<Integer> got = indices(ask(body, cards), n, lo, hi);
        if (got != null) {
            return got;
        }
        if (selected.size() >= lo && selected.size() <= hi) {
            return selected;
        }
        return firstN(lo);
    }

    private static <T> List<T> pick(List<T> from, List<Integer> idx) {
        List<T> out = new ArrayList<>(idx.size());
        for (int i : idx) {
            out.add(from.get(i));
        }
        return out;
    }

    private void sendReveal(String title, Iterable<CardView> cards) {
        JsonObject r = msg("reveal");
        r.addProperty("title", title == null ? "" : title);
        JsonArray ids = new JsonArray();
        synchronized (io) {
            revealCards.clear();
            if (cards != null) {
                for (CardView c : cards) {
                    if (c != null) {
                        revealCards.add(c);
                        ids.add(c.getId());
                    }
                }
            }
            r.add("cardIds", ids);
            flushLocked();
            lastReveal = ids.isEmpty() ? null : r;
            sendLocked(r);
        }
    }

    @Override
    public boolean clickToSelectFromLibrary() {
        return false;
    }

    @Override
    public <T> List<T> many(String title, String topCaption, int min, int max, List<T> sourceChoices, List<T> destChoices, CardView c) {
        // A subset of cards is a choose ask, returned in click order. Ordering every card, or the
        // unlimited (-1) reorder (scry, surveil, opening hand, contraptions), stays the order dialog.
        if (max >= 1 && sourceChoices != null && !sourceChoices.isEmpty()
                && !(min >= sourceChoices.size() && max >= sourceChoices.size())) {
            boolean cards = true;
            for (T item : sourceChoices) {
                if (!(item instanceof CardView)) {
                    cards = false;
                    break;
                }
            }
            if (cards) {
                return getChoices(title, min, max, sourceChoices);
            }
        }
        return super.many(title, topCaption, min, max, sourceChoices, destChoices, c);
    }

    @Override
    public <T> List<T> getChoices(String message, int min, int max, List<T> choices, List<T> selected, FSerializableFunction<T, String> display) {
        if (choices == null || choices.isEmpty()) {
            return new ArrayList<>();
        }
        if (min == -1 && max == -1) {
            // AbstractGuiGame.reveal: nothing to choose, just show
            List<CardView> cards = new ArrayList<>();
            List<String> labels = new ArrayList<>();
            for (T t : choices) {
                if (t instanceof CardView cv) {
                    cards.add(cv);
                } else {
                    labels.add(label(t, display));
                }
            }
            if (!cards.isEmpty()) {
                sendReveal(message, cards);
            }
            if (!labels.isEmpty()) {
                notice("info", message, String.join(", ", labels));
            }
            return new ArrayList<>();
        }
        List<Integer> sel = new ArrayList<>();
        if (selected != null) {
            for (T t : selected) {
                int i = choices.indexOf(t);
                if (i >= 0 && !sel.contains(i)) {
                    sel.add(i);
                }
            }
        }
        return pick(choices, choose(message, "", min, max, choices, sel, display));
    }

    @Override
    public <T> OrderResult<T> order(String title, String top, int remainingObjectsMin, int remainingObjectsMax, List<T> sourceChoices,
                                    List<T> destChoices, CardView referenceCard, boolean sideboardingMode, boolean showRememberCheckbox) {
        List<T> items = new ArrayList<>();
        if (destChoices != null) {
            items.addAll(destChoices);
        }
        items.addAll(sourceChoices);
        int n = sourceChoices.size();
        int d = items.size() - n;
        int max = remainingObjectsMin < 0 ? n : Math.max(0, Math.min(n, n - remainingObjectsMin));
        int min = remainingObjectsMax < 0 ? 0 : Math.max(0, Math.min(n, n - remainingObjectsMax));
        min = Math.min(min, max) + d;
        max += d;
        if (items.isEmpty()) {
            return new OrderResult<>(new ArrayList<>(), false);
        }
        JsonObject body = newAsk("order");
        body.addProperty("title", title == null ? "" : title);
        body.addProperty("message", top == null ? "" : top);
        body.addProperty("min", min);
        body.addProperty("max", max);
        List<CardView> cards = new ArrayList<>();
        JsonArray rows = items(items, null, cards);
        // Abilities to put on the stack: each row names its source card, which may already be in a graveyard.
        boolean stack = false;
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) instanceof SpellAbilityView sa) {
                stack = true;
                if (sa.getHostCard() != null) {
                    rows.get(i).getAsJsonObject().add("ref", ViewProjector.ref("card", sa.getHostCard().getId()));
                    cards.add(sa.getHostCard());
                }
            }
        }
        body.add("items", rows);
        body.addProperty("stack", stack);
        body.add("cardId", ViewProjector.id(referenceCard));
        if (referenceCard != null) {
            cards.add(referenceCard);
        }
        List<Integer> got = indices(ask(body, cards), items.size(), min, max);
        return new OrderResult<>(pick(items, got != null ? got : firstN(min)), false);
    }

    /**
     * The cards the engine shows the chooser before a choice (DelayedReveal): a hand, the top of a library. Not a
     * whole library being searched: the choice already lists what can be found, and showing every card of the deck
     * (fetching a land) says nothing more.
     */
    private void revealBeforeChoice(DelayedReveal r) {
        if (r == null || r.getCards().isEmpty()) {
            return;
        }
        if (r.getZone().contains(ZoneType.Library) && r.getOwner() != null) {
            Game g = match.getGame();
            Player owner = g == null ? null : g.getPlayer(r.getOwner());
            if (owner != null && r.getCards().size() >= owner.getCardsIn(ZoneType.Library).size()) {
                return;
            }
        }
        sendReveal(r.getMessagePrefix(), r.getCards());
    }

    @Override
    public GameEntityView chooseSingleEntityForEffect(String title, List<? extends GameEntityView> optionList, DelayedReveal delayedReveal, boolean isOptional) {
        revealBeforeChoice(delayedReveal);
        if (optionList == null || optionList.isEmpty()) {
            return null;
        }
        List<GameEntityView> list = new ArrayList<>(optionList);
        List<Integer> got = choose(title, "", isOptional ? 0 : 1, 1, list, Collections.emptyList(), null);
        return got.isEmpty() ? null : list.get(got.get(0));
    }

    @Override
    public List<GameEntityView> chooseEntitiesForEffect(String title, List<? extends GameEntityView> optionList, int min, int max, DelayedReveal delayedReveal) {
        revealBeforeChoice(delayedReveal);
        if (optionList == null || optionList.isEmpty()) {
            return new ArrayList<>();
        }
        List<GameEntityView> list = new ArrayList<>(optionList);
        return pick(list, choose(title, "", min, max, list, Collections.emptyList(), null));
    }

    /**
     * Only the movable cards are sent, never the rest of the pile: ids stay with a card as it changes zones, so the
     * ids of a library in order would show where the cards you know are. The answer puts each on the top or the bottom.
     */
    @Override
    public List<CardView> manipulateCardList(String title, Iterable<CardView> cards, Iterable<CardView> manipulable, boolean toTop, boolean toBottom, boolean toAnywhere) {
        List<CardView> all = new ArrayList<>();
        cards.forEach(all::add);
        Map<Integer, CardView> movable = new LinkedHashMap<>();
        if (manipulable != null) {
            manipulable.forEach(c -> movable.put(c.getId(), c));
        }
        List<CardView> rest = new ArrayList<>(all);
        rest.removeIf(c -> movable.containsKey(c.getId()));
        JsonObject body = newAsk("arrange");
        body.addProperty("title", title == null ? "" : title);
        JsonArray ids = new JsonArray();
        movable.keySet().forEach(ids::add);
        body.add("cardIds", ids);
        body.add("manipulableIds", ids.deepCopy());
        body.addProperty("rest", rest.size());
        body.addProperty("toTop", toTop);
        body.addProperty("toBottom", toBottom);
        body.addProperty("toAnywhere", toAnywhere);
        JsonElement ans = ask(body, movable.values());
        try {
            JsonObject o = ans.getAsJsonObject();
            List<CardView> out = new ArrayList<>();
            for (JsonElement e : o.getAsJsonArray("top")) {
                out.add(movable.remove(e.getAsInt()));
            }
            out.addAll(rest);
            for (JsonElement e : o.getAsJsonArray("bottom")) {
                out.add(movable.remove(e.getAsInt()));
            }
            if (movable.isEmpty() && !out.contains(null)) {
                return out;
            }
        } catch (RuntimeException ignored) {
            // not {top, bottom}, or no answer (the match was torn down): the pile stays as it is
        }
        return all;
    }

    @Override
    public Map<CardView, Integer> assignCombatDamage(CardView attacker, List<CardView> blockers, int damage, GameEntityView defender, boolean overrideOrder, boolean maySkip) {
        JsonObject body = newAsk("damage");
        body.addProperty("attackerId", attacker.getId());
        JsonArray bids = new JsonArray();
        blockers.forEach(b -> bids.add(b.getId()));
        body.add("blockerIds", bids);
        body.addProperty("damage", damage);
        body.add("defender", ViewProjector.ref(defender));
        body.addProperty("overrideOrder", overrideOrder);
        body.addProperty("maySkip", maySkip);
        List<CardView> cards = new ArrayList<>(blockers);
        cards.add(attacker);
        if (defender instanceof CardView dc) {
            cards.add(dc);
        }
        JsonElement ans = ask(body, cards);
        if (ans != null && ans.isJsonNull() && maySkip) {
            return null;
        }
        if (ans != null && ans.isJsonObject()) {
            Map<CardView, Integer> out = new HashMap<>();
            String defKey = defender instanceof CardView dc ? "card:" + dc.getId() : defender instanceof PlayerView dp ? "player:" + dp.getId() : null;
            int sum = 0;
            boolean ok = true;
            try {
                for (Map.Entry<String, JsonElement> e : ans.getAsJsonObject().entrySet()) {
                    int v = e.getValue().getAsInt();
                    if (v < 0) {
                        ok = false;
                        break;
                    }
                    if (v == 0) {
                        continue;
                    }
                    CardView target = null;
                    boolean found = false;
                    for (CardView b : blockers) {
                        if (e.getKey().equals("card:" + b.getId())) {
                            target = b;
                            found = true;
                        }
                    }
                    if (!found && e.getKey().equals(defKey)) {
                        found = true; // null key = the defender, as PlayerControllerHuman expects
                    }
                    if (!found) {
                        ok = false;
                        break;
                    }
                    out.merge(target, v, Integer::sum);
                    sum += v;
                }
            } catch (Exception ex) {
                ok = false;
            }
            if (ok && sum == damage) {
                return out;
            }
        }
        Map<CardView, Integer> dflt = new HashMap<>();
        dflt.put(blockers.isEmpty() ? null : blockers.get(0), damage);
        return dflt;
    }

    @Override
    public Map<Object, Integer> assignGenericAmount(CardView effectSource, Map<Object, Integer> target, int amount, boolean atLeastOne, String amountLabel) {
        List<Object> keys = new ArrayList<>(target.keySet());
        JsonObject body = newAsk("amount");
        body.add("sourceCardId", ViewProjector.id(effectSource));
        body.addProperty("amount", amount);
        body.addProperty("atLeastOne", atLeastOne);
        body.addProperty("label", amountLabel == null ? "" : amountLabel);
        List<CardView> cards = new ArrayList<>();
        body.add("items", items(keys, null, cards));
        if (effectSource != null) {
            cards.add(effectSource);
        }
        JsonElement ans = ask(body, cards);
        if (ans != null && ans.isJsonObject()) {
            Map<Object, Integer> out = new LinkedHashMap<>();
            keys.forEach(k -> out.put(k, 0));
            int sum = 0;
            boolean ok = true;
            try {
                for (Map.Entry<String, JsonElement> e : ans.getAsJsonObject().entrySet()) {
                    int i = Integer.parseInt(e.getKey());
                    int v = e.getValue().getAsInt();
                    if (i < 0 || i >= keys.size() || v < 0) {
                        ok = false;
                        break;
                    }
                    out.put(keys.get(i), v);
                    sum += v;
                }
            } catch (Exception ex) {
                ok = false;
            }
            if (ok && atLeastOne) {
                for (int v : out.values()) {
                    if (v < 1) {
                        ok = false;
                    }
                }
            }
            if (ok && sum == amount) {
                return out;
            }
        }
        Map<Object, Integer> dflt = new LinkedHashMap<>();
        int n = keys.size();
        for (int i = 0; i < n; i++) {
            dflt.put(keys.get(i), amount / n + (i < amount % n ? 1 : 0));
        }
        return dflt;
    }

    @Override
    public SpellAbilityView getAbilityToPlay(CardView hostCard, List<SpellAbilityView> abilities, ITriggerEvent triggerEvent) {
        if (abilities.isEmpty()) {
            return null;
        }
        if (abilities.size() == 1 && (triggerEvent == null || !abilities.get(0).promptIfOnlyPossibleAbility())) {
            return triggerEvent == null || abilities.get(0).canPlay() ? abilities.get(0) : null;
        }
        JsonObject body = newAsk("ability");
        body.addProperty("cardId", hostCard.getId());
        JsonArray items = new JsonArray();
        for (int i = 0; i < abilities.size(); i++) {
            SpellAbilityView sa = abilities.get(i);
            JsonObject o = new JsonObject();
            o.addProperty("i", i);
            String s = sa.toString();
            o.addProperty("label", s.contains("\n") ? s.substring(0, s.indexOf('\n')) : s);
            o.add("ref", JsonNull.INSTANCE);
            o.addProperty("enabled", sa.canPlay());
            items.add(o);
        }
        body.add("items", items);
        JsonElement ans = ask(body, List.of(hostCard));
        try {
            if (ans != null && !ans.isJsonNull()) {
                int i = ans.getAsInt();
                if (i >= 0 && i < abilities.size() && abilities.get(i).canPlay()) {
                    return abilities.get(i);
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private int optionAsk(String kind, String title, String message, CardView card, List<String> options, int defaultIndex) {
        JsonObject body = newAsk(kind);
        body.addProperty("title", title == null ? "" : title);
        body.addProperty("message", message == null ? "" : message);
        if (kind.equals("confirm")) {
            body.add("cardId", ViewProjector.id(card));
        }
        JsonArray opts = new JsonArray();
        options.forEach(opts::add);
        body.add("options", opts);
        body.addProperty("defaultIndex", defaultIndex);
        JsonElement ans = ask(body, card == null ? List.of() : List.of(card));
        try {
            if (ans != null && !ans.isJsonNull()) {
                int i = ans.getAsInt();
                if (i >= 0 && i < options.size()) {
                    return i;
                }
            }
        } catch (Exception ignored) {
        }
        return defaultIndex;
    }

    @Override
    public boolean confirm(CardView c, String question, boolean defaultIsYes, List<String> options) {
        List<String> opts = options == null || options.isEmpty() ? InputConfirm.defaultOptions : options;
        int dflt = defaultIsYes || opts.size() < 2 ? 0 : 1;
        return optionAsk("confirm", c == null ? "" : label(c, null), question, c, opts, dflt) == 0;
    }

    @Override
    public boolean showConfirmDialog(String message, String title, String yesButtonText, String noButtonText, boolean defaultYes) {
        return optionAsk("confirm", title, message, null, List.of(yesButtonText, noButtonText), defaultYes ? 0 : 1) == 0;
    }

    @Override
    public int showOptionDialog(String message, String title, FSkinProp icon, List<String> options, int defaultOption) {
        if (options == null || options.isEmpty()) {
            return -1;
        }
        return optionAsk("option", title, message, null, options, Math.max(0, Math.min(defaultOption, options.size() - 1)));
    }

    @Override
    public String showInputDialog(String message, String title, FSkinProp icon, String initialInput, List<String> inputOptions, boolean isNumeric) {
        JsonObject body = newAsk("input");
        body.addProperty("title", title == null ? "" : title);
        body.addProperty("message", message == null ? "" : message);
        body.addProperty("initial", initialInput == null ? "" : initialInput);
        if (inputOptions == null) {
            body.add("options", JsonNull.INSTANCE);
        } else {
            JsonArray opts = new JsonArray();
            inputOptions.forEach(opts::add);
            body.add("options", opts);
        }
        body.addProperty("numeric", isNumeric);
        JsonElement ans = ask(body, List.of());
        if (ans == null) {
            return initialInput;
        }
        if (ans.isJsonNull()) {
            return null;
        }
        try {
            String s = ans.getAsString();
            if (inputOptions != null && !inputOptions.contains(s)) {
                return initialInput;
            }
            if (isNumeric) {
                Integer.parseInt(s.trim());
                s = s.trim();
            }
            return s;
        } catch (Exception e) {
            return initialInput;
        }
    }

    @Override
    public void message(String message, String title) {
        notice("info", title, message);
    }

    @Override
    public void showErrorDialog(String message, String title) {
        notice("error", title, message);
    }

    @Override
    public List<PaperCard> sideboard(CardPool sideboard, CardPool main, String message) {
        return main.toFlatList();
    }

    // ---------------------------------------------------------------- non-blocking UI

    @Override
    protected void updateCurrentPlayer(PlayerView player) {
    }

    @Override
    public void setGameView(GameView gameView0) {
        super.setGameView(gameView0);
        WebGuiGame spec = spectator;
        // A seat taken over from the spectator brings the view the spectator already has. Copying a view onto
        // itself (AbstractGuiGame.setGameView) leaves stale card views behind: cards on the battlefield that
        // still say they're in a hand.
        if (spec != null && (gameView0 == null || spec.getGameView() != gameView0)) {
            spec.setGameView(gameView0);
        }
        WebGuiGame t = table;
        if (t != null && (gameView0 == null || t.getGameView() != gameView0)) {
            t.setGameView(gameView0);
        }
        if (tableView != null && gameView0 != null && gameView0.getGame() != null) {
            saveBoardsOf(gameView0.getGame());
        }
        if (tableView == null && gameView0 != null && gameView0.getGame() != null) {
            watchCombatOf(gameView0.getGame());
        }
        if (gameView0 == null) {
            synchronized (io) {
                forceFull = true;
            }
        }
        dirty();
    }

    @Override
    public void openView(TrackableCollection<PlayerView> myPlayers) {
        rewinds(); // the game's history starts with its first priority
        passAhead(); // it says when this seat gets priority, from the first time on
        dirty();
    }

    /** This seat's game's undo coordinator, with this seat on it; null before the game or for a spectator. */
    private Rewinds rewinds() {
        Game g = match.getGame();
        Player s = seat(g);
        if (s == null) {
            return null;
        }
        Rewinds r = Rewinds.of(g);
        r.seat(s, this);
        return r;
    }

    /** Someone is at this seat's table (a rewind asks only seats that can answer). */
    boolean atTable() {
        return !channels.isEmpty();
    }

    /** The game was rewound to {@code p} (null: the point was gone): drop what this seat knew of the state it left. */
    void rewound(GameHistory.Point p) {
        synchronized (io) {
            respondHeld = false;
            if (respondTimer != null) {
                respondTimer.cancel(false);
                respondTimer = null;
                JsonObject t = msg("timer");
                t.add("seconds", JsonNull.INSTANCE);
                sendLocked(t);
            }
            yielding = null;
            stopped = null;
            stoppedPrompt = null;
            lastThreat = null;
            forceFull = true;
        }
        pace.restart();
        Player s = seat(match.getGame());
        if (p != null && s != null && s.getController() instanceof PlayerControllerHuman h) {
            h.getYieldController().clearActiveYieldAndDispatch();
        }
        if (p == null) {
            notice("info", "Undo", "That point is no longer in the game's history.");
        } else {
            // a prompt bounced for the rewind is over without a next one (restartPrompt skips this): show waiting,
            // unless this seat is asked again first
            awaitNextInput();
            notice("info", "Rewound", "The game went back to turn " + p.turn() + ".");
        }
    }

    /** Game thread: a rewind starts or is over. */
    void rewinding(boolean on) {
        rewinding = on;
        if (!on) {
            return;
        }
        rewinds++;
        // The game thread is at priority, so an ask still open was a click's (which ability?), and WebEdt waits in it for
        // an answer about a game that is gone.
        OpenAsk a;
        synchronized (io) {
            a = open;
        }
        if (a != null) {
            a.answer.complete(null);
        }
    }

    /** Any thread: marks a message as it arrives, for {@link #tooLate}. */
    int arrival() {
        int n = rewinds;
        return rewinding ? -1 : n;
    }

    /** The message was meant for the game as it was before a rewind, or came during one: it must not touch this one. */
    boolean tooLate(String type, int arrival) {
        return INPUT.contains(type) && (rewinding || arrival != rewinds);
    }

    /** Null when nothing listens (tests). */
    Telemetry telemetry() {
        return telemetry;
    }

    @Override
    public void afterGameEnd() {
        super.afterGameEnd();
        Game g = match.getGame();
        if (g != null) {
            PassAhead.forget(g);
            Rewinds.forget(g);
        }
        OpenAsk a = open;
        if (a != null) {
            a.answer.complete(null);
        }
    }

    @Override
    public void showPromptMessage(PlayerView playerView, String message, CardView card) {
        cancelWaitingTimer();
        InputPassPriority now = passNow();
        skipping = now;
        if (now != null) {
            // Passed without asking: the client never sees this prompt (or its buttons), so its bar doesn't flicker.
            armRespondTimer();
            sendAutopass(null);
            return;
        }
        JsonObject p = msg("prompt");
        p.add("playerId", ViewProjector.id(playerView));
        p.addProperty("message", message == null ? "" : message);
        p.add("cardId", ViewProjector.id(card));
        synchronized (io) {
            lastPrompt = p;
            promptCard = card;
            flushLocked();
            sendLocked(p);
        }
        // inputs re-prompt after every click that changes them (e.g. a blocker assigned)
        decisionPoint();
        armRespondTimer();
        sendAutopass(message);
    }

    /**
     * A priority prompt this seat answers without being asked, passed on WebEdt (where clicks run): a pass ahead
     * reaching it, or its own spell or ability just put on the stack (unless it holds priority). Null otherwise.
     */
    private InputPassPriority passNow() {
        Game game = match.getGame();
        PassAhead ahead = disposed ? null : passAhead();
        Player seat = ahead == null ? null : seat(game);
        if (seat == null || !(seat.getController() instanceof PlayerControllerHuman h)
                || !(h.getInputQueue().getInput() instanceof InputPassPriority pp)) {
            return null;
        }
        // take() first: a pass ahead that reached us is used either way. Your own item on top passes only the first
        // time: back on top after someone else's response resolved, you're asked (that response may need an answer).
        if (!ahead.take(seat)) {
            if (holdPriority || !Stops.ownTop(game, seat) || game.getStack().peek().getId() == ownPassed) {
                return null;
            }
            ownPassed = game.getStack().peek().getId();
        }
        WebEdt.invokeLater(() -> {
            if (!disposed && h.getInputQueue().getInput() == pp) {
                pp.passPriority();
            }
        });
        return pp;
    }

    @Override
    public void updateAutoPassPrompt() {
        super.updateAutoPassPrompt();
        sendAutopass(null);
    }

    @Override
    public void refreshYieldUi(PlayerView player) {
        sendAutopass(null);
    }

    /**
     * This seat's yield ("pass until …"), its hold setting, and why a yield ended early, when any of them changes
     * (the `autopass` message). Runs where the yield changes: the game thread for an interrupt or a reached target
     * (so the game is as the interrupt left it), WebEdt for the seat's own commands. prompt: the prompt just sent.
     */
    private void sendAutopass(String prompt) {
        Game g = match.getGame();
        Player seat = disposed ? null : seat(g);
        if (seat == null || !(seat.getController() instanceof PlayerControllerHuman h)) {
            return;
        }
        seatDefaults(h);
        Yields.Running now = Yields.running(h.getYieldController(), g, seat);
        long step = g.getPhaseHandler().getTurn() * 100L + (g.getPhaseHandler().getPhase() == null ? 0 : g.getPhaseHandler().getPhase().ordinal());
        synchronized (io) {
            Yields.Running was = yielding;
            yielding = now;
            if (was != null && now == null) {
                stopped = userStopped || Yields.reached(was, g) ? null : Yields.why(g, seat);
                stoppedPrompt = null;
                stoppedStep = step;
                if (stopped != null && stopped.isEmpty()) {
                    stopped = null;
                }
            } else if (stopped != null && (now != null || step != stoppedStep || (prompt != null && stoppedPrompt != null && !prompt.equals(stoppedPrompt)))) {
                stopped = null;
            } else if (stopped != null && prompt != null) {
                stoppedPrompt = prompt;
            }
            if (now == null) {
                userStopped = false;
            }
            JsonObject a = msg("autopass");
            if (now == null) {
                a.add("yield", JsonNull.INSTANCE);
            } else {
                JsonObject y = new JsonObject();
                y.addProperty("kind", now.kind());
                y.addProperty("label", now.label());
                if (now.owner() != null) {
                    y.addProperty("playerId", now.owner().getId());
                }
                a.add("yield", y);
            }
            a.addProperty("hold", holdPriority);
            if (stopped != null) {
                a.addProperty("stopped", stopped);
                if (!g.getStack().isEmpty()) {
                    a.addProperty("stackId", g.getStack().peek().getId());
                }
            }
            String key = a.toString();
            if (key.equals(autopassKey)) {
                return;
            }
            autopassKey = key;
            lastAutopass = a;
            flushLocked();
            sendLocked(a);
        }
    }

    /** This seat's own interrupt settings, once per controller (a seat taken over gets a new one). */
    private void seatDefaults(PlayerControllerHuman h) {
        if (prefsSet != h) {
            Yields.seatDefaults(h.getYieldController());
            prefsSet = h;
        }
    }

    /** "Pass until …" from the client: start a yield of this kind, end the running one, or hold priority. */
    private void yieldCommand(String t, JsonObject m) {
        Game g = match.getGame();
        Player seat = seat(g);
        if (seat == null || !(seat.getController() instanceof PlayerControllerHuman h)) {
            return;
        }
        seatDefaults(h);
        switch (t) {
            case "yield" -> {
                Player who = m.has("playerId") ? g.getPlayer(m.get("playerId").getAsInt()) : null;
                YieldUpdate u = Yields.start(str(m, "kind", ""), g, seat, who);
                if (u == null) {
                    flashIncorrectAction();
                    return;
                }
                h.sendYieldUpdate(u);
            }
            case "unyield" -> {
                synchronized (io) {
                    userStopped = true;
                }
                h.getYieldController().clearActiveYieldAndDispatch();
            }
            case "holdPriority" -> holdPriority = m.has("on") && m.get("on").getAsBoolean();
            default -> { }
        }
        sendAutopass(null);
    }

    /**
     * "Always yes" or "always no" to the optional trigger being asked about (which answers it too), or "ask again" for
     * one answered so before. The engine remembers it and doesn't ask for that ability any more, those already on the
     * stack included; whatever else the trigger needs (a target, a cost) is still asked.
     */
    private void triggerCommand(JsonObject m) {
        if (!(getGameController() instanceof PlayerControllerHuman h) || !m.has("id")) {
            return;
        }
        int id = m.get("id").getAsInt();
        String answer = str(m, "answer", "");
        if (answer.equals("ask")) {
            OptionalTriggers.Always a;
            synchronized (io) {
                a = always.remove(id);
            }
            if (a != null) {
                h.getYieldController().setTriggerDecision(a.key(), TriggerDecision.ASK, true);
                sendTriggers();
            }
            return;
        }
        boolean yes = answer.equals("yes");
        WrappedAbility w = OptionalTriggers.asked(h.getInputQueue().getInput());
        String key = w == null ? null : OptionalTriggers.key(w);
        synchronized (io) {
            if (key == null || !yes && !answer.equals("no") || !Integer.valueOf(id).equals(triggerIds.get(key))) {
                key = null; // that question is over: the open one, if any, is another
            } else {
                always.put(id, new OptionalTriggers.Always(key, w.getHostCard().getName(), w.getTrigger().toString(), yes, Set.of(w.getHostCard().getId())));
            }
        }
        if (key == null) {
            flashIncorrectAction();
            return;
        }
        h.getYieldController().setTriggerDecision(key, yes ? TriggerDecision.ACCEPT : TriggerDecision.DECLINE, true);
        sendTriggers();
        // not the controller's setTriggerDecision: it only presses the button when the trigger is on top of the stack
        if (yes) {
            h.selectButtonOk();
        } else {
            h.selectButtonCancel();
        }
    }

    /** Which of the seat's cards its "always" answers are about, as the board is now (decision points only). */
    private void updateAlways(Player seat) {
        Map<Integer, OptionalTriggers.Always> was;
        synchronized (io) {
            if (always.isEmpty()) {
                return;
            }
            was = Map.copyOf(always);
        }
        Map<Integer, Set<Integer>> now = new HashMap<>();
        try {
            was.forEach((id, a) -> now.put(id, OptionalTriggers.cards(seat, a.key())));
        } catch (RuntimeException e) {
            System.err.println("Finding the cards with a remembered trigger failed: " + e);
            return;
        }
        synchronized (io) {
            now.forEach((id, cards) -> always.computeIfPresent(id, (k, a) -> a.on(cards)));
        }
        sendTriggers();
    }

    /** The `triggers` message, when it changes. */
    private void sendTriggers() {
        synchronized (io) {
            flushLocked();
            JsonObject t = triggersLocked();
            if (!t.toString().equals(alwaysKey)) {
                alwaysKey = t.toString();
                sendLocked(t);
            }
        }
    }

    // io held
    private JsonObject triggersLocked() {
        JsonArray list = new JsonArray();
        always.forEach((id, a) -> {
            JsonObject o = new JsonObject();
            o.addProperty("id", id);
            o.addProperty("card", a.card());
            o.addProperty("text", a.text());
            o.addProperty("yes", a.yes());
            JsonArray ids = new JsonArray();
            a.cards().stream().filter(knownCards::containsKey).forEach(ids::add);
            o.add("cardIds", ids);
            list.add(o);
        });
        JsonObject t = msg("triggers");
        t.add("always", list);
        return t;
    }

    /**
     * Every prompt ends the last timer; one that is priority while responding starts a new one. When it runs
     * out and that same prompt is still open, priority passes as if OK were clicked (on WebEdt, where clicks run).
     * Never when someone else's spell or ability is about to wipe or targets this seat's things: take your time.
     * While nobody is connected to the seat it waits, and starts from the beginning when they are back
     * (docs/MULTIPLAYER.md D-M6: nothing is decided for a player who is away).
     */
    private void armRespondTimer() {
        int seconds = respondSeconds;
        PlayerControllerHuman human = null;
        InputPassPriority priority = null;
        Game game = match.getGame();
        Player seat = disposed ? null : seat(game);
        Threats.Threat threat = seat == null ? null : Threats.of(game, seat); // the game waits on this seat's prompt
        if (seat != null && seat.getController() instanceof PlayerControllerHuman h
                && h.getInputQueue().getInput() instanceof InputPassPriority pp && pp != skipping) {
            boolean responding = !game.getStack().isEmpty() || game.getPhaseHandler().getPlayerTurn() != seat;
            if (seconds > 0 && responding && !UNTIMED.contains(game.getPhaseHandler().getPhase())
                    && (threat == null || !threat.any())) {
                human = h;
                priority = pp;
            }
        }
        sendThreat(threat);
        synchronized (io) {
            boolean wasArmed = respondTimer != null;
            respondHeld = false;
            if (respondTimer != null) {
                respondTimer.cancel(false);
                respondTimer = null;
            }
            if (priority == null) {
                if (wasArmed) {
                    JsonObject t = msg("timer");
                    t.add("seconds", JsonNull.INSTANCE);
                    sendLocked(t);
                }
                return;
            }
            PlayerControllerHuman h = human;
            InputPassPriority pp = priority;
            respondPass = () -> WebEdt.invokeLater(() -> {
                if (!disposed && h.getInputQueue().getInput() == pp) {
                    pp.passPriority();
                }
            });
            scheduleRespondLocked(seconds * 1000L);
        }
    }

    /**
     * Something new is on top of the stack (game thread, before anyone passes). If it threatens this seat, say so now,
     * and make the seat's next priority a prompt even when it has nothing to cast: OK is the acknowledgement, so a wipe
     * or removal never resolves unseen. Upstream's "auto-pass respects interrupts", for this one interrupt.
     */
    void stackGrew() {
        Game game = match.getGame();
        Player seat = disposed ? null : seat(game);
        if (seat == null) {
            return;
        }
        SpellAbilityStackInstance top = game.getStack().peek();
        if (top != null && !top.isTrigger()) {
            pace.restart(); // a response; triggers that make more triggers go on at the pace they had
        }
        Threats.Threat threat = Threats.of(game, seat);
        sendThreat(threat);
        if (threat != null && threat.any() && seat.getController() instanceof PlayerControllerHuman h) {
            askNext(h.getYieldController());
        }
    }

    /** Ends a yield, and makes the next priority a prompt even when the engine finds nothing to do. */
    private static void askNext(YieldController yc) {
        yc.setPref(FPref.YIELD_AUTO_PASS_RESPECTS_INTERRUPTS, "true");
        try {
            yc.applyInterrupt();
        } finally {
            yc.setPref(FPref.YIELD_AUTO_PASS_RESPECTS_INTERRUPTS, Yields.SEAT_DEFAULTS.get(FPref.YIELD_AUTO_PASS_RESPECTS_INTERRUPTS));
        }
    }

    /**
     * This seat gets priority (game thread, just before the engine decides whether it has anything to do). When only a
     * filter source might pay for something, it is asked (FilterMana). Never during a yield, nor outside its stops.
     */
    void priorityComing() {
        mayPayFor = Set.of();
        Game game = match.getGame();
        Player seat = disposed ? null : seat(game);
        if (seat == null || !(seat.getController() instanceof PlayerControllerHuman h)) {
            return;
        }
        boolean skipPause = pace.priority(game.getStack().isEmpty());
        h.getYieldController().setPref(FPref.YIELD_SKIP_RESOLVE_DELAY, String.valueOf(skipPause));
        if (!h.getYieldController().shouldAutoYield() // the engine's next step: it ends a yield that got where it was going
                && wouldAsk(game, seat, game.getStack().isEmpty())) {
            mayPayFor = FilterMana.mayPayFor(seat);
            if (!mayPayFor.isEmpty()) {
                askNext(h.getYieldController());
            }
        }
    }

    /** On the game thread this is the engine passing for the seat without asking, after its own pause (StackPace). */
    @Override
    public void awaitNextInput() {
        if (ThreadUtil.isGameThread()) {
            pace.passed();
        }
        super.awaitNextInput();
    }

    /** The `threat` message: the permanents of this seat's the top item would take, when it changes. */
    private void sendThreat(Threats.Threat threat) {
        JsonObject t = msg("threat");
        if (threat != null && threat.any()) {
            t.addProperty("stackId", threat.stackId());
            JsonArray ids = new JsonArray();
            threat.cards().forEach(c -> ids.add(c.getId()));
            t.add("cardIds", ids);
            t.addProperty("targeting", threat.targeting());
        } else if (lastThreat == null) {
            return;
        }
        synchronized (io) {
            if (lastThreat != null && lastThreat.equals(t)) {
                return;
            }
            lastThreat = t.has("stackId") ? t : null;
            sendLocked(t);
        }
    }

    // io held
    private void scheduleRespondLocked(long ms) {
        respondHeld = channels.isEmpty();
        if (respondHeld) {
            respondTimer = null;
            return;
        }
        respondTimer = RESPOND.schedule(respondPass, ms, TimeUnit.MILLISECONDS);
        JsonObject t = msg("timer");
        t.addProperty("seconds", (ms + 999) / 1000);
        sendLocked(t);
    }

    /** "In response": the player is answering. Stops the running timer, if any; OK still passes. */
    private void moreTime() {
        synchronized (io) {
            if (respondTimer == null || !respondTimer.cancel(false)) {
                return;
            }
            respondTimer = null;
            JsonObject t = msg("timer");
            t.add("seconds", JsonNull.INSTANCE);
            sendLocked(t);
        }
    }

    @Override
    public void updateButtons(PlayerView owner, String label1, String label2, boolean enable1, boolean enable2, boolean focus1) {
        InputPassPriority skipped = skipping;
        if (skipped != null && getGameController() instanceof PlayerControllerHuman h && h.getInputQueue().getInput() == skipped) {
            return; // the prompt these buttons belong to is being passed (passNow)
        }
        JsonObject b = msg("buttons");
        b.add("playerId", ViewProjector.id(owner));
        JsonObject ok = new JsonObject();
        ok.addProperty("label", label1 == null ? "" : label1);
        ok.addProperty("enabled", enable1);
        b.add("ok", ok);
        JsonObject cancel = new JsonObject();
        cancel.addProperty("label", label2 == null ? "" : label2);
        cancel.addProperty("enabled", enable2);
        b.add("cancel", cancel);
        b.addProperty("focusOk", focus1);
        Input input = getGameController() instanceof PlayerControllerHuman h ? h.getInputQueue().getInput() : null;
        WrappedAbility w = OptionalTriggers.asked(input);
        PhaseType next = enable1 && input instanceof InputPassPriority ? NextStep.of(match.getGame()) : null;
        if (next != null) {
            b.addProperty("next", next.name());
        }
        synchronized (io) {
            if (w != null) {
                b.addProperty("trigger", triggerIds.computeIfAbsent(OptionalTriggers.key(w), k -> triggerIds.size() + 1));
            }
            lastButtons = b;
            flushLocked();
            sendLocked(b);
        }
    }

    private void sendSelectables(int min, int max) {
        synchronized (io) {
            selectMin = min;
            selectMax = max;
            sendSelectablesLocked();
        }
    }

    private void sendSelectablesLocked() {
        JsonObject s = msg("selectables");
        JsonArray ids = new JsonArray();
        selectCards.forEach(c -> ids.add(c.getId()));
        s.add("cardIds", ids);
        JsonArray pids = new JsonArray();
        selectPlayers.forEach(pids::add);
        s.add("playerIds", pids);
        s.addProperty("min", selectMin);
        s.addProperty("max", selectMax);
        lastSelectables = ids.isEmpty() && pids.isEmpty() ? null : s;
        flushLocked();
        sendLocked(s);
    }

    /**
     * The engine's one call for what the prompt marks (upstream folded selectables, highlights and weak selectables
     * into it). The table still gets the same messages: selectables (cards with min/max), highlight on/off for what
     * changed in the chosen set, and playable for the cards worth acting on. Players to pick come from
     * selectablePlayers, at decision points (a target prompt's selection has no cards), and are cleared after each input.
     */
    @Override
    public void setSelection(Selection next) {
        super.setSelection(next);
        List<GameEntityView> chosen = new ArrayList<>();
        for (TrackableObject o : next.chosen()) {
            if (o instanceof GameEntityView e) {
                chosen.add(e);
            }
        }
        List<GameEntityView> off = new ArrayList<>();
        List<GameEntityView> on = new ArrayList<>();
        synchronized (io) {
            Set<String> keep = new HashSet<>();
            for (GameEntityView e : chosen) {
                JsonElement r = ViewProjector.ref(e);
                if (r.isJsonObject()) {
                    String key = r.toString();
                    keep.add(key);
                    if (!highlighted.containsKey(key)) {
                        on.add(e);
                    }
                }
            }
            for (GameEntityView e : highlightEntities) {
                if (!keep.contains(ViewProjector.ref(e).toString())) {
                    off.add(e);
                }
            }
            boolean had = !selectCards.isEmpty() || lastSelectables != null;
            selectCards.clear();
            for (CardView c : next.cards()) {
                if (c != null) {
                    selectCards.add(c);
                }
            }
            if (had || !selectCards.isEmpty()) {
                selectMin = next.min();
                selectMax = next.max();
                sendSelectablesLocked();
            }
        }
        sendHighlight(off, false);
        sendHighlight(on, true);
        Set<CardView> playable = new HashSet<>(next.actionable());
        if (getGameController() instanceof PlayerControllerHuman h && h.getInputQueue().getInput() instanceof InputPassPriority) {
            playable.addAll(mayPayFor);
        }
        sendPlayable(playable);
    }

    private void sendHighlight(List<? extends GameEntityView> list, boolean b) {
        JsonObject h = msg("highlight");
        JsonArray a = new JsonArray();
        synchronized (io) {
            for (GameEntityView e : list) {
                JsonElement r = ViewProjector.ref(e);
                if (!r.isJsonObject()) {
                    continue;
                }
                a.add(r);
                String key = r.toString();
                if (b) {
                    highlighted.put(key, r.getAsJsonObject());
                    highlightEntities.add(e);
                    if (e instanceof CardView cv) {
                        highlightCards.add(cv);
                    }
                } else {
                    highlighted.remove(key);
                    highlightEntities.remove(e);
                    if (e instanceof CardView cv) {
                        highlightCards.remove(cv);
                    }
                }
            }
            if (a.isEmpty()) {
                return;
            }
            h.add("entities", a);
            h.addProperty("on", b);
            flushLocked();
            sendLocked(h);
        }
    }

    private void sendPlayable(Iterable<CardView> cards) {
        JsonObject p = msg("playable");
        JsonArray ids = new JsonArray();
        Set<Integer> seen = new HashSet<>();
        if (cards != null) {
            for (CardView c : cards) {
                if (c != null && seen.add(c.getId())) {
                    ids.add(c.getId());
                }
            }
        }
        p.add("cardIds", ids);
        synchronized (io) {
            if (ids.isEmpty() && lastPlayable == null) {
                return;
            }
            lastPlayable = ids.isEmpty() ? null : p;
            flushLocked();
            sendLocked(p);
        }
    }

    @Override
    public void showRevealedCards(Iterable<CardView> cards) {
        sendReveal("", cards);
    }

    @Override
    public void hideRevealedCards() {
        synchronized (io) {
            if (lastReveal == null) {
                return;
            }
        }
        sendReveal("", null);
    }

    @Override
    public void flashIncorrectAction() {
        notice("flash", "", "");
    }

    @Override
    public void alertUser() {
    }

    private volatile JsonObject outcome;

    /** Winner, turn, summary and log. Frozen when the game ends, so the play log can outlive the match. */
    JsonObject outcome() {
        JsonObject saved = outcome;
        return saved != null ? saved : readOutcome();
    }

    private JsonObject readOutcome() {
        JsonObject o = new JsonObject();
        try {
            GameView gv = getGameView();
            if (gv == null) {
                return o;
            }
            o.addProperty("gameOver", gv.isGameOver());
            String winner = ViewProjector.winner(gv);
            if (winner != null) {
                o.addProperty("winner", winner);
            }
            o.addProperty("turn", gv.getTurn());
            o.addProperty("summary", summary(gv, winner));
            GameLog gl = gv.getGameLog();
            JsonArray log = new JsonArray();
            if (gl != null) {
                // the whole game: the tracker keeps it as the game's history
                for (GameLogEntry e : gl.getAllEntries()) {
                    log.add(e.toString());
                }
            }
            o.add("log", log);
        } catch (RuntimeException e) {
            e.printStackTrace();
        }
        return o;
    }

    private static String summary(GameView gv, String winner) {
        if (winner != null) {
            return winner + " won on turn " + gv.getTurn();
        }
        GameOutcome outcome = gv.getGame() == null ? null : gv.getGame().getOutcome();
        return outcome != null && outcome.getWinCondition() == GameEndReason.Draw ? "The game is a draw"
                : "The game ended on turn " + gv.getTurn() + " without a winner";
    }

    @Override
    public void finishGame() {
        JsonObject saved = readOutcome();
        saved.addProperty("gameOver", true);
        outcome = saved;
        GameView gv = getGameView();
        JsonObject g = msg("gameOver");
        String winner = gv == null ? null : ViewProjector.winner(gv);
        g.addProperty("winner", winner);
        g.addProperty("summary", gv == null ? "" : summary(gv, winner));
        sendUi(g);
        WebGuiGame spec = spectator;
        if (spec != null) {
            spec.sendUi(g);
        }
        WebEdt.invokeLater(() -> {
            for (IGameController c : getOriginalGameControllers()) {
                c.nextGameDecision(NextGameDecision.QUIT);
            }
        });
    }

    /** Where an empty stack still asks you (the engine passes for you anyway when you have nothing to do): Stops. */
    @Override
    public boolean isUiSetToSkipPhase(PlayerView playerTurn, PhaseType phase) {
        Game g = match.getGame();
        Player seat = seat(g);
        if (seat == null) {
            return true;
        }
        // A yield's target step needs no exception: an opponent's end step is always a stop, and reaching your next
        // turn only ends the yield (AUTOPASS.md Q-A7).
        return !Stops.stopsAt(g, seat, playerTurn == null ? null : g.getPlayer(playerTurn), phase);
    }

    /** Whether priority would ask this seat now (PassAhead): not while it yields, and only in its stops when the stack is empty. */
    boolean wouldAsk(Game g, Player seat, boolean stackEmpty) {
        if (getGameController() instanceof PlayerControllerHuman h && h.getYieldController().isYieldActive()) {
            return false;
        }
        return !stackEmpty || Stops.stopsAt(g, seat, g.getPhaseHandler().getPlayerTurn(), g.getPhaseHandler().getPhase());
    }

    @Override
    public void showCombat() {
        dirty();
    }

    @Override
    public void updatePhase(boolean saveState) {
        dirty();
    }

    @Override
    public void updateTurn(PlayerView player) {
        dirty();
    }

    @Override
    public void updatePlayerControl() {
        dirty();
    }

    @Override
    public void updateStack() {
        dirty();
        endStackYieldIfEmpty();
    }

    @Override
    public void notifyStackAddition(GameEventSpellAbilityCast event) {
        dirty();
    }

    @Override
    public void notifyStackRemoval(GameEventSpellRemovedFromStack event) {
        dirty();
    }

    /**
     * Upstream ends "until the stack resolves" only at this seat's next priority; end it as the stack empties, so the
     * table doesn't say "Passing" meanwhile.
     */
    private void endStackYieldIfEmpty() {
        Game g = match.getGame();
        if (g != null && g.getStack().isEmpty() && getGameController() instanceof PlayerControllerHuman h
                && h.getYieldController().autoPassUntilStackEmpty()) {
            h.getYieldController().setAutoPassUntilStackEmpty(false, false);
            sendAutopass(null);
        }
    }

    @Override
    public void handleLandPlayed(CardView land) {
        dirty();
    }

    @Override
    public void handleGameEvent(GameEvent event) {
        dirty();
    }

    @Override
    public void updateZones(Iterable<PlayerZoneUpdate> zonesToUpdate) {
        dirty();
    }

    @Override
    public void updateCards(Iterable<CardView> cards) {
        dirty();
    }

    @Override
    public void refreshCardDetails(Iterable<CardView> cards) {
        dirty();
    }

    @Override
    public void refreshField() {
        dirty();
    }

    @Override
    public void updateManaPool(Iterable<PlayerView> manaPoolUpdate) {
        dirty();
    }

    @Override
    public void updateLives(Iterable<PlayerView> livesUpdate) {
        dirty();
    }

    @Override
    public void updateShards(Iterable<PlayerView> shardsUpdate) {
        dirty();
    }

    @Override
    public void updateDependencies() {
        dirty();
    }

    @Override
    public void setPanelSelection(CardView hostCard) {
    }

    @Override
    public void setCard(CardView card) {
    }

    @Override
    public void setPlayerAvatar(LobbyPlayer player, IHasIcon ihi) {
    }

    HostedMatch hostedMatch() {
        return match;
    }
}
