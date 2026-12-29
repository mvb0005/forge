package forge.web;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import forge.game.undo.GameHistory;
import forge.web.assist.Samples;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/**
 * How the table runs and how it feels to its players, as one JSON line per event on stdout (PROTOCOL.md "Telemetry").
 * What browsers send is untrusted: every line is built from known fields, and holds no text a player could choose.
 * Nothing here may disturb a game: no method throws, and none reads the game.
 */
class Telemetry {
    static final int MAX_MESSAGE_BYTES = 4096;
    static final int EVENTS_A_MINUTE = 30;
    static final int PINGS_A_MINUTE = 30;
    private static final long MINUTE = TimeUnit.MINUTES.toNanos(1);
    private static final long SLOW_POINT = TimeUnit.SECONDS.toNanos(1);
    private static final long MAX_ID = (1L << 53) - 1;
    private static final int MAX_FAILURES_LOGGED = 20;

    /** A field's checked value, or null to leave it out. */
    private interface Field {
        JsonPrimitive read(JsonPrimitive v);
    }

    private static final Field MS = upTo(TimeUnit.HOURS.toMillis(1));
    private static final Field SECONDS = upTo(TimeUnit.DAYS.toSeconds(7));
    private static final Field COUNT = upTo(100_000);
    private static final Field CLOSE_CODE = upTo(4999);
    private static final Field CLOCK = upTo(4_102_444_800_000L); // 2100
    private static final Field FLAG = v -> v.isBoolean() ? v : null;
    private static final Field BUILD = matching("[A-Za-z0-9._-]{1,20}", null);
    private static final Field ERROR_NAME = matching("[A-Za-z]{0,40}(Error|Exception)", "other");
    private static final Field ERROR_AT = matching("(?!.*[0-9a-fA-F]{32})[A-Za-z0-9_-]{1,60}(\\.[A-Za-z0-9_-]{1,8}){1,2}:\\d{1,7}:\\d{1,7}", null);
    private static final Set<String> CLIENT_TYPES = Set.of("selectCard", "selectPlayer", "ok", "cancel", "moreTime", "passAhead",
            "unpassAhead", "yield", "unyield", "holdPriority", "trigger", "answer", "useMana", "undoPoints", "undoTo", "undoAnswer",
            "undoWithdraw", "concede", "alphaStrike", "reorderHand", "takeOver");
    private static final Field CLIENT_TYPE = v -> !v.isString() ? null
            : CLIENT_TYPES.contains(v.getAsString()) ? v : new JsonPrimitive("other");

    private static final Map<String, Map<String, Field>> EVENTS = Map.of(
            "fe.load", fields("load_ms", MS, "state_ms", MS, "build", BUILD, "w", COUNT, "h", COUNT, "discord", FLAG),
            "fe.ws_close", fields("code", CLOSE_CODE, "open_s", SECONDS, "hidden", FLAG),
            "fe.ws_open", fields("down_s", SECONDS, "attempts", COUNT),
            "fe.min", fields("clicks", COUNT, "click_p50_ms", MS, "click_p95_ms", MS, "no_reply", COUNT, "rtt_p95_ms", MS, "long_ms", MS),
            "fe.slow", fields("ms", MS, "type", CLIENT_TYPE, "turn", COUNT),
            "fe.err", fields("name", ERROR_NAME, "at", ERROR_AT, "build", BUILD));

    private static Map<String, Field> fields(Object... namesAndFields) {
        Map<String, Field> m = new LinkedHashMap<>();
        m.put("at_ms", CLOCK);
        for (int i = 0; i < namesAndFields.length; i += 2) {
            m.put((String) namesAndFields[i], (Field) namesAndFields[i + 1]);
        }
        return m;
    }

    private static Field upTo(long max) {
        return v -> {
            if (!v.isNumber() || !Double.isFinite(v.getAsDouble())) {
                return null;
            }
            return new JsonPrimitive(Math.max(0, Math.min(max, Math.round(v.getAsDouble()))));
        };
    }

    private static Field matching(String regex, String otherwise) {
        Pattern p = Pattern.compile(regex);
        return v -> {
            if (!v.isString()) {
                return null;
            }
            if (v.getAsString().length() <= 100 && p.matcher(v.getAsString()).matches()) {
                return v;
            }
            return otherwise == null ? null : new JsonPrimitive(otherwise);
        };
    }

    private static final class Socket {
        int seat;
        final long opened;

        Socket(int seat, long opened) {
            this.seat = seat;
            this.opened = opened;
        }
    }

    /** What a seat may still send this minute. Kept by seat, so reconnecting doesn't refill it. */
    private static final class Budget {
        long since;
        int events;
        int pings;
    }

    private final Consumer<String> out;
    private final LongSupplier nanos;
    private final LongSupplier heapBytes;
    private final Consumer<Runnable> edt;
    private final ScheduledExecutorService timer;

    // everything below is guarded by this; nothing is printed or sent, and no other lock taken, while holding it
    private final Map<ClientChannel, Socket> sockets = new HashMap<>();
    private final Map<Integer, Budget> budgets = new HashMap<>();
    private int dropped;
    private Object match; // the one being played
    private ScheduledFuture<?> ticking;
    private boolean measuring;
    private long minuteStart;
    private Samples flushes = new Samples();
    private long stateMax;
    private int turn;
    private int cards;
    private boolean probing;
    private long probedAt;
    private boolean asking; // WebEdt waits for a player's answer
    private long lagMax;
    private int prompts; // of the match, open at any seat: while there is one, the time is the player's
    private boolean working; // the game, since the last of them was answered
    private long workingSince;
    private int workingTurn;
    private Samples waits = new Samples();
    private long waitInTurnMax;
    private long staticsMax;
    private long pointMax;
    private long foldMax;

    Telemetry() {
        this(line -> {
            System.out.print(line + "\n"); // in one write: the JVM's own [gc] lines go to stdout too
            System.out.flush();
        }, System::nanoTime, () -> Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory(), WebEdt::invokeLater,
                Executors.newSingleThreadScheduledExecutor(r -> {
                    Thread t = new Thread(r, "Telemetry");
                    t.setDaemon(true);
                    return t;
                }));
    }

    /** For tests: with no timer they call {@link #tick}. */
    Telemetry(Consumer<String> out, LongSupplier nanos, LongSupplier heapBytes, Consumer<Runnable> edt, ScheduledExecutorService timer) {
        this.out = out;
        this.nanos = nanos;
        this.heapBytes = heapBytes;
        this.edt = edt;
        this.timer = timer;
    }

    private static final AtomicInteger FAILURES = new AtomicInteger();

    /** A measurement that fails must not stop the game. Says only what failed: the message could quote a browser. */
    static void safely(Runnable r) {
        try {
            r.run();
        } catch (RuntimeException e) {
            if (FAILURES.incrementAndGet() <= MAX_FAILURES_LOGGED) {
                StackTraceElement[] at = e.getStackTrace();
                System.err.println("Telemetry failed: " + e.getClass().getName() + (at.length > 0 ? " at " + at[0] : ""));
            }
        }
    }

    private static JsonObject event(String ev) {
        JsonObject o = new JsonObject();
        o.addProperty("ev", ev);
        o.addProperty("msg", ev);
        return o;
    }

    // ---------------------------------------------------------------- sockets

    void opened(ClientChannel ch, int seat) {
        safely(() -> {
            synchronized (this) {
                sockets.put(ch, new Socket(seat, nanos.getAsLong()));
            }
            JsonObject o = event("tm.ws_open");
            o.addProperty("seat", seat);
            out.accept(o.toString());
        });
    }

    /** A spectator took over a seat. */
    void moved(ClientChannel ch, int seat) {
        safely(() -> {
            synchronized (this) {
                Socket s = sockets.get(ch);
                if (s != null) {
                    s.seat = seat;
                }
            }
        });
    }

    void closed(ClientChannel ch) {
        safely(() -> {
            JsonObject o = event("tm.ws_close");
            synchronized (this) {
                Socket s = sockets.remove(ch);
                if (s == null) {
                    return; // it never had a seat here
                }
                o.addProperty("seat", s.seat);
                o.addProperty("open_s", TimeUnit.NANOSECONDS.toSeconds(nanos.getAsLong() - s.opened));
            }
            if (ch.closeCode() > 0) {
                o.addProperty("code", ch.closeCode());
            }
            out.accept(o.toString());
        });
    }

    // ---------------------------------------------------------------- what browsers send

    /** Takes a browser's `ping` or `telemetry`; false for any other message. On the network thread. */
    boolean received(ClientChannel ch, String t, JsonObject msg) {
        switch (t) {
            case "ping" -> safely(() -> ping(ch, msg));
            case "telemetry" -> safely(() -> events(ch, msg));
            default -> {
                return false;
            }
        }
        return true;
    }

    private void ping(ClientChannel ch, JsonObject msg) {
        if (!(msg.get("id") instanceof JsonPrimitive id) || !id.isNumber()) {
            return;
        }
        double n = id.getAsDouble();
        if (!(n >= 0 && n <= MAX_ID) || n != Math.rint(n)) {
            return;
        }
        synchronized (this) {
            Socket s = sockets.get(ch);
            if (s == null || ++budget(s.seat).pings > PINGS_A_MINUTE) {
                return;
            }
        }
        JsonObject pong = new JsonObject();
        pong.addProperty("t", "pong");
        pong.addProperty("id", (long) n);
        ch.send(pong);
    }

    private void events(ClientChannel ch, JsonObject msg) {
        JsonArray events = msg.get("events") instanceof JsonArray a ? a : new JsonArray();
        boolean tooBig = msg.toString().getBytes(StandardCharsets.UTF_8).length > MAX_MESSAGE_BYTES;
        for (JsonElement e : events) {
            Map<String, Field> known = !tooBig && e instanceof JsonObject o && o.get("ev") instanceof JsonPrimitive ev && ev.isString()
                    ? EVENTS.get(ev.getAsString()) : null;
            int seat;
            synchronized (this) {
                Socket s = sockets.get(ch);
                if (s == null) {
                    return;
                }
                if (known == null || budget(s.seat).events >= EVENTS_A_MINUTE) {
                    dropped++;
                    continue;
                }
                budget(s.seat).events++;
                seat = s.seat;
            }
            JsonObject from = e.getAsJsonObject();
            JsonObject line = event(from.get("ev").getAsString());
            line.addProperty("seat", seat);
            known.forEach((name, field) -> {
                JsonPrimitive v = from.get(name) instanceof JsonPrimitive p ? field.read(p) : null;
                if (v != null) {
                    line.add(name, v);
                }
            });
            out.accept(line.toString());
        }
    }

    private Budget budget(int seat) {
        long now = nanos.getAsLong();
        Budget b = budgets.get(seat);
        if (b == null || now - b.since >= MINUTE) {
            b = new Budget();
            b.since = now;
            budgets.put(seat, b);
        }
        return b;
    }

    // ---------------------------------------------------------------- the match

    /** On WebEdt, before the match is set up there. */
    void started(Instant start) {
        safely(() -> {
            Object started = new Object();
            synchronized (this) {
                match = started;
                prompts = 0;
                working = false;
            }
            JsonObject o = event("tm.match");
            o.addProperty("start", start.toString());
            o.addProperty("status", "playing");
            out.accept(o.toString());
            edt.accept(() -> safely(() -> measure(started))); // once WebEdt has set the match up, which isn't lag
        });
    }

    private synchronized void measure(Object started) {
        if (match != started) {
            return;
        }
        measuring = true;
        turn = 0;
        cards = 0;
        dropped = 0;
        lagMax = 0;
        nextMinute();
        if (timer != null && ticking == null) {
            ticking = timer.scheduleWithFixedDelay(this::tick, 1, 1, TimeUnit.SECONDS);
        }
    }

    void ended(Instant start, Instant end, String status) {
        safely(() -> {
            synchronized (this) {
                match = null;
                measuring = false;
                if (ticking != null) {
                    ticking.cancel(false);
                    ticking = null;
                }
            }
            JsonObject o = event("tm.match");
            o.addProperty("start", start.toString());
            o.addProperty("end", end.toString());
            o.addProperty("status", status);
            out.accept(o.toString());
        });
    }

    /** One client's (or the replay's) state was worked out: how long it took, and the board it covers. */
    synchronized void flush(long tookNanos, int turn, int cards) {
        this.cards = flushes.count() == 0 ? cards : Math.max(this.cards, cards);
        this.turn = turn;
        flushes.add(tookNanos);
    }

    /** An undo is done: where its time went. */
    void rewound(GameHistory.Cost c) {
        safely(() -> {
            JsonObject o = event("tm.rewind");
            o.addProperty("turn", c.to().turn());
            o.addProperty("points", c.points());
            o.addProperty("undone", c.undone());
            o.addProperty("objects", c.objects());
            o.addProperty("known", c.known());
            o.addProperty("waited_ms", ms(c.waited()));
            o.addProperty("compose_ms", ms(c.compose()));
            o.addProperty("restore_ms", ms(c.restore()));
            o.addProperty("refresh_ms", ms(c.refresh()));
            o.addProperty("seed_ms", ms(c.seed()));
            o.addProperty("told_ms", ms(c.told()));
            o.addProperty("total_ms", ms(c.compose() + c.restore() + c.refresh() + c.seed() + c.told()));
            out.accept(o.toString());
        });
    }

    /** A point to undo to was taken. Most cost little and say nothing; one that folded the history or was slow does. */
    void pointTaken(GameHistory.Taken c) {
        safely(() -> {
            long total = c.capture() + c.squash() + c.fold();
            synchronized (this) {
                pointMax = Math.max(pointMax, c.capture() + c.squash());
                if (c.folded() > 0) {
                    foldMax = Math.max(foldMax, c.fold());
                }
            }
            if (c.folded() == 0 && total < SLOW_POINT) {
                return;
            }
            JsonObject o = event("tm.point");
            o.addProperty("turn", c.point().turn());
            o.addProperty("objects", c.objects());
            o.addProperty("folded", c.folded());
            o.addProperty("kept", c.kept());
            o.addProperty("oldest", c.oldest());
            o.addProperty("before_mb", c.before() >> 20);
            o.addProperty("after_mb", c.after() >> 20);
            o.addProperty("capture_ms", ms(c.capture()));
            o.addProperty("squash_ms", ms(c.squash()));
            o.addProperty("fold_ms", ms(c.fold()));
            o.addProperty("total_ms", ms(total));
            out.accept(o.toString());
        });
    }

    /** The game worked out its static abilities once. */
    synchronized void staticsChecked(long tookNanos) {
        staticsMax = Math.max(staticsMax, tookNanos);
    }

    /** The game waits for a player from now on, on turn {@code turn}. Returns what {@link #answered} wants back. */
    synchronized Object prompted(int turn) {
        if (prompts++ == 0 && working) {
            working = false;
            if (measuring) {
                long took = nanos.getAsLong() - workingSince;
                waits.add(took);
                if (turn == workingTurn) {
                    waitInTurnMax = Math.max(waitInTurnMax, took);
                }
            }
        }
        return match;
    }

    /** That wait is over. One of an earlier match says nothing about this one. */
    synchronized void answered(Object prompt, int turn) {
        if (prompt == match && prompts > 0 && --prompts == 0) {
            working = true;
            workingSince = nanos.getAsLong();
            workingTurn = turn;
        }
    }

    synchronized void state(int bytes) {
        stateMax = Math.max(stateMax, bytes);
    }

    /** Every second of a match: sends a no-op through WebEdt, and once a minute says how the minute was. */
    void tick() {
        safely(() -> {
            boolean probe = false;
            String line = null;
            synchronized (this) {
                if (!measuring) {
                    return;
                }
                long now = nanos.getAsLong();
                if (probing && !asking) {
                    lagMax = Math.max(lagMax, now - probedAt); // still waiting: a stuck WebEdt shows up too
                } else if (!probing) {
                    probe = true;
                    probing = true;
                    probedAt = now;
                }
                if (now - minuteStart >= MINUTE) {
                    line = table();
                    lagMax = 0;
                    dropped = 0;
                    nextMinute();
                }
            }
            if (probe) {
                edt.accept(this::probed);
            }
            if (line != null) {
                out.accept(line);
            }
        });
    }

    /** WebEdt starts or stops waiting for a player's answer to a question a click opened: their thinking isn't lag. */
    synchronized void asking(boolean on) {
        long now = nanos.getAsLong();
        if (probing && on) {
            lagMax = Math.max(lagMax, now - probedAt);
        }
        probedAt = now;
        asking = on;
    }

    private synchronized void probed() {
        lagMax = Math.max(lagMax, nanos.getAsLong() - probedAt);
        probing = false;
    }

    private void nextMinute() {
        minuteStart = nanos.getAsLong();
        flushes = new Samples();
        stateMax = 0;
        waits = new Samples();
        waitInTurnMax = 0;
        staticsMax = 0;
        pointMax = 0;
        foldMax = 0;
    }

    private String table() {
        JsonObject o = event("tm.table");
        o.addProperty("turn", turn);
        o.addProperty("cards", cards);
        o.addProperty("sockets", sockets.size());
        o.addProperty("flushes", flushes.count());
        o.addProperty("flush_p95_ms", ms(flushes.p95Nanos()));
        o.addProperty("flush_max_ms", ms(flushes.maxNanos()));
        o.addProperty("state_max_b", stateMax);
        o.addProperty("heap_mb", heapBytes.getAsLong() >> 20);
        o.addProperty("edt_lag_max_ms", ms(lagMax));
        o.addProperty("dropped", dropped);
        o.addProperty("waits", waits.count());
        o.addProperty("wait_p50_ms", ms(waits.p50Nanos()));
        o.addProperty("wait_p95_ms", ms(waits.p95Nanos()));
        o.addProperty("wait_max_ms", ms(waits.maxNanos()));
        o.addProperty("wait_in_turn_max_ms", ms(waitInTurnMax));
        o.addProperty("statics_max_ms", ms(staticsMax));
        o.addProperty("point_max_ms", ms(pointMax));
        o.addProperty("fold_max_ms", ms(foldMax));
        return o.toString();
    }

    /** To a tenth: most flushes take under a millisecond. */
    private static double ms(long nanos) {
        return Math.round(nanos / 1e5) / 10.0;
    }
}
