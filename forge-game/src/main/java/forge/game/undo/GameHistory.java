package forge.game.undo;

import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.event.GameEventSnapshotRestored;
import forge.game.phase.PhaseHandler;
import forge.game.player.Player;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Predicate;

/**
 * The game's history as points to rewind to, for every player and across turns (unlike {@link UndoManager}'s quick
 * undo, which stops at barriers). A point is taken at the top of the priority loop whenever the log has grown since
 * the last one. The first kept point holds the whole state, every later one only what changed since the point before
 * it, so a point costs about what changed. Off until {@link #enable}; game thread only, except where noted.
 */
public final class GameHistory {
    /** Where a point is: the turn and step, whose turn it is and who was about to act (player ids). */
    public record Point(int id, int turn, String phase, int activeId, int priorityId, int logSize) {}

    /**
     * What a rewind cost, step by step in nanoseconds: {@code waited} from the request to its start (someone's choice, an
     * AI's turn to think), then the rewind itself. {@code points} kept before it, {@code undone} of them taken back,
     * {@code objects} restored, {@code known} objects the recorder held before. {@code refresh} is cutting the log, the
     * views and the events; {@code told} is the listener's own work.
     */
    public record Cost(Point to, int points, int undone, int objects, int known, long waited, long compose, long restore, long refresh,
                       long seed, long told) {}

    /**
     * What taking a point cost, step by step in nanoseconds: {@code capture} reads the {@code objects} that changed,
     * {@code squash} joins the point before it to it when only steps went by, {@code fold} rebuilds the oldest state from
     * the {@code folded} oldest points when the history is over its budget. {@code kept} points stay, the first of them a
     * whole state of {@code oldest} objects; the history's estimated bytes were {@code before} the fold and are {@code after} now.
     */
    public record Taken(Point point, int objects, int folded, int kept, int oldest, long before, long after,
                        long capture, long squash, long fold) {}

    private record Entry(Point point, GameMemento memento, long bytes) {}

    private final GameMemento.Recorder rec = new GameMemento.Recorder();
    private final List<Entry> entries = new ArrayList<>();   // oldest first; [0] is a full state, the rest changes
    /**
     * Heap for the history: an eighth of the maximum. A point costs about 0.1 MB early in a 4-player Commander game and
     * up to 1 MB late (mostly the layer tables the engine rebuilds after every action), so this keeps the last several
     * turns there and far more in a 1v1 game. Past it, the oldest points fold away.
     */
    private long budget = Runtime.getRuntime().maxMemory() / 8;
    private boolean enabled;
    private int nextId = 1;
    private int lastLog = -1;
    private long bytes;
    private long taken, takenNanos, slowestNanos;
    private int folded;
    private volatile int pending;
    private volatile long requestedAt;
    private volatile Consumer<Point> onPoint = p -> { };
    private volatile Consumer<Point> onRewound = p -> { };
    private volatile Consumer<Cost> onCost = c -> { };
    private volatile Consumer<Taken> onTaken = t -> { };
    private volatile Consumer<Boolean> onRunning = on -> { };
    private volatile Predicate<Player> asks = p -> true;

    /**
     * Turns the history on. A point is taken only when one of the players {@code asks} accepts is about to act: a
     * point reads the whole game (100 to 600 ms on a late 4-player board), so the web takes them for people only, as
     * upstream's quick undo did at every human prompt. What the AI did in between is still undone with the point.
     */
    public void enable(Predicate<Player> asks, Consumer<Point> onPoint, Consumer<Point> onRewound) {
        this.asks = asks;
        this.onPoint = onPoint;
        this.onRewound = onRewound;
        enabled = true;
    }

    /** Game thread: called after every rewind, once {@code onRewound} has returned. */
    public void onCost(Consumer<Cost> listener) { onCost = listener; }

    /** Game thread: called after every point, holding no lock. */
    public void onTaken(Consumer<Taken> listener) { onTaken = listener; }

    /** For tests: the heap for the history. */
    public synchronized void budget(long bytes) { budget = bytes; }

    /** Game thread: called with true as a requested rewind starts, and with false when it is over, however it went. */
    public void onRunning(Consumer<Boolean> listener) { onRunning = listener; }

    public boolean enabled() { return enabled; }

    /** Any thread: the points, oldest first. */
    public synchronized List<Point> points() {
        final List<Point> out = new ArrayList<>(entries.size());
        for (Entry e : entries) { out.add(e.point()); }
        return out;
    }

    public synchronized long bytes() { return bytes; }

    /** Points folded away over the budget so far. */
    public synchronized int folded() { return folded; }

    /** Points taken so far, the game-thread time they took and the slowest one (nanoseconds). */
    public synchronized String stats() {
        return taken + " points, " + takenNanos / 1_000_000 + " ms in all, slowest " + slowestNanos / 1_000_000 + " ms, "
                + entries.size() + " kept in " + bytes / 1_000_000 + " MB";
    }

    /** Game thread. Forgets every point (the next one holds the whole state again): nothing before now can be rewound to. */
    public void forget() {
        synchronized (this) {
            entries.clear();
            bytes = 0;
        }
        pending = 0;
        rec.reset();
        lastLog = -1;
    }

    /** Any thread: rewind to point {@code id} at the next safe point (the top of the priority loop). */
    public void request(int id) {
        requestedAt = System.nanoTime();
        pending = id;
    }
    public void cancelRequest() { pending = 0; }
    public boolean hasPending() { return pending != 0; }

    /** The top of the priority loop, before state-based actions: rewinds if asked, else takes a point if the log grew. */
    public void atPriority(Game game) {
        if (!enabled || game.isSimulationCopy()) { return; }
        final int want = pending;
        if (want != 0) {
            pending = 0;
            onRunning.accept(true);
            try {
                if (!rewind(game, want)) { onRewound.accept(null); }
            } finally {
                onRunning.accept(false);
            }
            return;
        }
        final Player acting = game.getPhaseHandler().getPriorityPlayer();
        if (acting == null || !asks.test(acting)) { return; }
        final int log = game.getGameLog().size();
        if (log == lastLog) { return; }
        lastLog = log;
        final GameMemento m;
        final long t0 = System.nanoTime();
        try {
            m = entries.isEmpty() ? rec.capture(game) : rec.captureChanges(game);
        } catch (RuntimeException | OutOfMemoryError ex) {
            System.err.println("History: could not take a point: " + ex);
            return;
        }
        final PhaseHandler ph = game.getPhaseHandler();
        final Point p = new Point(nextId++, ph.getTurn(), ph.getPhase() == null ? "" : ph.getPhase().name(),
                id(ph.getPlayerTurn()), id(ph.getPriorityPlayer()), log);
        final boolean onlySteps = !entries.isEmpty() && onlySteps(game, entries.get(entries.size() - 1).point().logSize(), log);
        final Taken cost;
        synchronized (this) {
            final long captured = System.nanoTime(), ns = captured - t0;
            taken++;
            takenNanos += ns;
            slowestNanos = Math.max(slowestNanos, ns);
            final Entry e = new Entry(p, m, m.estimatedBytes());
            entries.add(e);
            bytes += e.bytes();
            // nothing but steps went by since the last point: this one is the moment before the next action instead
            if (onlySteps) { squash(entries.size() - 2); }
            final long squashed = System.nanoTime(), before = bytes;
            final int had = entries.size();
            // over budget: fold the oldest quarter at once (folding rebuilds the oldest state, too slow for every point)
            if (bytes > budget && entries.size() > 2) { fold(game, Math.max(2, entries.size() / 4)); }
            cost = new Taken(p, m.objectCount(), had - entries.size(), entries.size(), entries.get(0).memento().objectCount(),
                    before, bytes, ns, squashed - captured, System.nanoTime() - squashed);
        }
        onPoint.accept(p);
        onTaken.accept(cost);
    }

    /** Game thread. Puts the game back as it was at point {@code id} and forgets the points after it. */
    public boolean rewind(Game game, int id) {
        final GameMemento state;
        final Point target;
        final int points, undone, known = rec.registrySize();
        final long t0 = System.nanoTime(), waited = requestedAt == 0 ? 0 : t0 - requestedAt;
        requestedAt = 0;
        synchronized (this) {
            int k = -1;
            for (int i = 0; i < entries.size(); i++) { if (entries.get(i).point().id() == id) { k = i; break; } }
            if (k < 0) { return false; }
            target = entries.get(k).point();
            final List<GameMemento> parts = new ArrayList<>(k + 1);
            for (int i = 0; i <= k; i++) { parts.add(entries.get(i).memento()); }
            state = GameMemento.compose(parts);
            points = entries.size();
            undone = points - k - 1;
            while (entries.size() > k + 1) { bytes -= entries.remove(entries.size() - 1).bytes(); }
        }
        final long composed = System.nanoTime();
        game.fireEvent(new GameEventSnapshotRestored(true));
        state.restore();
        final long restored = System.nanoTime();
        game.getGameLog().truncateTo(target.logSize());
        UndoManager.refreshViews(game);
        game.fireEvent(new GameEventSnapshotRestored(false));
        if (!state.problems.isEmpty()) { System.err.println("History: rewind problems: " + state.problems); }
        final long refreshed = System.nanoTime();
        rec.seed(state);
        final long seeded = System.nanoTime();
        lastLog = game.getGameLog().size();
        onRewound.accept(target);
        onCost.accept(new Cost(target, points, undone, state.objectCount(), known, waited, composed - t0, restored - composed,
                refreshed - restored, seeded - refreshed, System.nanoTime() - seeded));
        return true;
    }

    /** Folds the oldest {@code n} points into the last of them: the others can't be rewound to any more. */
    private void fold(Game game, int n) {
        final List<GameMemento> parts = new ArrayList<>(n);
        long freed = 0;
        for (int i = 0; i < n; i++) {
            parts.add(entries.get(i).memento());
            freed += entries.get(i).bytes();
        }
        final Point last = entries.get(n - 1).point();
        folded += n - 1;
        entries.subList(0, n).clear();
        final GameMemento m = GameMemento.composeReachable(parts, game);
        final Entry e = new Entry(last, m, m.estimatedBytes());
        entries.add(0, e);
        bytes += e.bytes() - freed;
    }

    /** Folds point {@code i} into the next one: it can't be rewound to any more, and its memory is freed. */
    private void squash(int i) {
        final Entry a = entries.remove(i), b = entries.remove(i);
        final GameMemento m = GameMemento.compose(List.of(a.memento(), b.memento()));
        final Entry e = new Entry(b.point(), m, m.estimatedBytes());
        entries.add(i, e);
        bytes += e.bytes() - a.bytes() - b.bytes();
    }

    /** True if the log between {@code from} and {@code to} only says which step or turn began. */
    private static boolean onlySteps(Game game, int from, int to) {
        final List<GameLogEntry> log = game.getGameLog().getAllEntries();
        for (int i = Math.max(0, from); i < Math.min(to, log.size()); i++) {
            final GameLogEntryType t = log.get(i).type();
            if (t != GameLogEntryType.PHASE && t != GameLogEntryType.TURN) { return false; }
        }
        return true;
    }

    private static int id(Player p) { return p == null ? -1 : p.getId(); }
}
