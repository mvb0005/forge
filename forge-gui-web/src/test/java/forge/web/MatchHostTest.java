package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.ToIntFunction;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;

import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;

import forge.game.Game;
import forge.game.card.Card;
import forge.game.event.GameEventSnapshotRestored;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.undo.GameHistory;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.input.InputPassPriority;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import forge.player.PlayerControllerHuman;
import forge.util.ThreadUtil;

/**
 * How a match ends, on real matches started through the host. Needs forge-gui/res; point APPDATA/LOCALAPPDATA at a
 * scratch folder.
 */
public class MatchHostTest {
    private static final Path REPO = Path.of("..").toAbsolutePath().normalize();
    /** Both bots stay valid targets: with a single one left the engine picks it, and nothing can get stuck. */
    private static final String BOARD = String.join("\n", "turn=3", "activeplayer=p0", "activephase=MAIN1",
            "p0life=20", "p0hand=Lightning Bolt", "p0library=Mountain;Mountain;Mountain", "p0battlefield=Mountain",
            "p1life=20", "p1hand=", "p1library=Island;Island;Island", "p1battlefield=Island",
            "p2life=20", "p2hand=", "p2library=Island;Island;Island", "p2battlefield=Island");
    /** Every hand and library card has a name of its own, and only you can cast anything. */
    private static final String SECRETS = String.join("\n", "turn=3", "activeplayer=p0", "activephase=MAIN1",
            "p0life=20", "p0hand=Lightning Bolt;Serra Angel", "p0library=Wind Drake;Air Elemental;Counterspell", "p0battlefield=Mountain",
            "p1life=20", "p1hand=Giant Spider", "p1library=Craw Wurm;Hill Giant;Giant Growth", "p1battlefield=",
            "p2life=20", "p2hand=Scathe Zombies", "p2library=Healing Salve;Grizzly Bears;Shock", "p2battlefield=");
    private static final Set<String> STAT_EVENTS = Set.of("deck", "hand", "turn", "draw", "drawn", "cast", "enter", "leave", "drop",
            "counter", "fizzle", "damage", "life", "drain", "end");
    private MatchHost host;
    private ResultsSender sender = new ResultsSender(null);
    private String matchId;
    private String ticket;
    private CountDownLatch release = new CountDownLatch(1);

    @BeforeClass
    public void initModel() {
        GuiBase.setInterface(new WebMain.HeadlessGui(REPO.resolve("forge-gui") + File.separator));
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, true);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            prefs.setPref(FPref.UI_RECORD_REPLAYS, false);
            prefs.setPref(FPref.UI_MATCHES_PER_GAME, "1");
            prefs.setPref(FPref.UI_SHOW_ACTIONABLE_HIGHLIGHTS, true); // as WebMain does
            return null;
        });
    }

    @AfterMethod
    public void letGo() {
        sender = new ResultsSender(null);
        release.countDown();
        release = new CountDownLatch(1);
    }

    /** The seat's browser: keeps what it is sent. */
    private static class Browser implements ClientChannel {
        final List<JsonObject> sent = new CopyOnWriteArrayList<>();
        volatile int closed; // the code, 0 while open

        @Override
        public void send(JsonObject m) {
            sent.add(m.deepCopy());
        }

        @Override
        public void close(int code, String reason) {
            closed = code;
        }

        int card(String name) {
            for (JsonObject m : sent) {
                if (m.has("cards")) {
                    for (JsonElement e : m.getAsJsonArray("cards")) {
                        JsonObject c = e.getAsJsonObject();
                        if (c.has("name") && !c.get("name").isJsonNull() && name.equals(c.get("name").getAsString())) {
                            return c.get("id").getAsInt();
                        }
                    }
                }
            }
            return -1;
        }

        boolean prompted(String text) {
            return sent.stream().anyMatch(m -> m.get("t").getAsString().equals("prompt") && m.toString().contains(text));
        }

        JsonObject last(String type) {
            JsonObject found = null;
            for (JsonObject m : sent) {
                found = m.get("t").getAsString().equals(type) ? m : found;
            }
            return found;
        }

        boolean got(String type) {
            return sent.stream().anyMatch(m -> m.get("t").getAsString().equals(type));
        }
    }

    /** You with a Lightning Bolt and a Mountain in your main phase, and two bots; waits for your first prompt. */
    private Browser start() throws Exception {
        return start(BOARD, new Browser(), null);
    }

    private Browser start(String board, Browser spectator, String tracker) throws Exception {
        host = new MatchHost(REPO, sender);
        JsonObject spec = new JsonObject();
        spec.addProperty("version", 1);
        spec.addProperty("stateText", board);
        if (tracker != null) {
            spec.addProperty("resultsUrl", tracker + "/results");
            spec.addProperty("replayUrl", tracker + "/replays");
        }
        JsonObject started = host.start(spec);
        matchId = started.get("matchId").getAsString();
        JsonArray seats = started.getAsJsonArray("seats");
        Browser b = new Browser();
        host.onConnect(spectator, started.get("watchTicket").getAsString(), null);
        ticket = seats.get(0).getAsJsonObject().get("ticket").getAsString();
        host.onConnect(b, ticket, null);
        until("the game never asked for priority", () -> b.card("Lightning Bolt") >= 0 && b.prompted("Priority"));
        return b;
    }

    private static void until(String what, BooleanSupplier done) throws InterruptedException {
        for (int i = 0; i < 1000 && !done.getAsBoolean(); i++) {
            Thread.sleep(20);
        }
        assertTrue(done.getAsBoolean(), what);
    }

    private boolean finished() {
        return host.status().get("state").getAsString().equals("finished");
    }

    private JsonObject result() throws InterruptedException {
        until("the match is still playing: " + host.status(), this::finished);
        return host.status().getAsJsonObject("result");
    }

    /** Whatever ended the match, its stat events open with the decks, the hands and the turn, and close with one end. */
    private static void assertWhole(JsonObject r) {
        List<String> types = new ArrayList<>();
        r.getAsJsonArray("events").forEach(e -> types.add(e.getAsJsonObject().get("t").getAsString()));
        assertEquals(types.subList(0, 7), List.of("deck", "deck", "deck", "hand", "hand", "hand", "turn"), types.toString());
        assertEquals(types.indexOf("end"), types.size() - 1, types.toString());
    }

    private static JsonObject client(String t) {
        JsonObject m = new JsonObject();
        m.addProperty("t", t);
        return m;
    }

    /** What Matt's table was doing on 2026-12-25: a target had been asked for, and the player had gone. */
    @Test
    public void endingWhileATargetIsAskedFor() throws Exception {
        Browser b = start();
        JsonObject cast = client("selectCard");
        cast.addProperty("cardId", b.card("Lightning Bolt"));
        host.onMessage(b, cast);
        until("no target was asked for", () -> b.prompted("target"));
        assertTrue(host.end(matchId));
        JsonObject r = result();
        assertEquals(r.get("status").getAsString(), "ended");
        assertWhole(r);
        assertFalse(r.has("winner"), r.toString());
        assertTrue(b.got("gameOver"));
    }

    /** Your page opened twice at once: the second socket takes the seat while the first is still being greeted. */
    @Test
    public void ofTwoSocketsAtOnceTheOneLeftOpenHearsTheGame() throws Exception {
        start();
        Browser second = new Browser();
        Browser first = new Browser() {
            @Override
            public void send(JsonObject m) {
                super.send(m);
                if (m.get("t").getAsString().equals("hello")) {
                    host.onConnect(second, ticket, null);
                }
            }
        };
        host.onConnect(first, ticket, null);
        assertEquals(first.closed, MatchHost.SEAT_REPLACED);
        assertEquals(second.closed, 0);
        JsonObject cast = client("selectCard");
        cast.addProperty("cardId", second.card("Lightning Bolt"));
        host.onMessage(second, cast);
        until("the open socket doesn't hear the game", () -> second.prompted("target"));
        assertTrue(host.end(matchId));
        result();
    }

    /** It's a bot's turn, and you could respond at each bot's end step, against the clock. */
    private Browser startResponding() throws Exception {
        WebGuiGame.respondSeconds = 1;
        Browser b = start(BOARD.replace("activeplayer=p0", "activeplayer=p1"), new Browser(), null);
        until("no respond timer: " + b.last("prompt"), () -> timer(b) != null);
        return b;
    }

    /** The seconds in the last `timer` message, null when there is none running. */
    private static Integer timer(Browser b) {
        JsonObject t = b.last("timer");
        return t == null || t.get("seconds").isJsonNull() ? null : t.get("seconds").getAsInt();
    }

    private String step() {
        Game g = host.match().getGame();
        return g.getPhaseHandler().getTurn() + " " + g.getPhaseHandler().getPhase();
    }

    @Test
    public void theRespondTimerWaitsForAPlayerWhoIsAway() throws Exception {
        try {
            Browser b = startResponding();
            String asked = step();
            host.onDisconnect(b);
            Thread.sleep(2500);
            assertEquals(step(), asked, "priority was passed for a player who wasn't there");
            Browser back = new Browser();
            host.onConnect(back, ticket, null);
            assertTrue(back.prompted("Priority"));
            assertEquals(timer(back), Integer.valueOf(1), "a whole new timer");
            until("the timer didn't run on", () -> !step().equals(asked));
            assertTrue(host.end(matchId));
            result();
        } finally {
            WebGuiGame.respondSeconds = 10;
        }
    }

    @Test
    public void aPromptThatComesWhileAPlayerIsAwayIsTimedOnceTheyAreBack() throws Exception {
        try {
            Browser b = startResponding();
            String asked = step();
            host.onMessage(b, client("ok"));
            host.onDisconnect(b);
            until("the game didn't go on to the next question", () -> !step().equals(asked));
            Thread.sleep(3000);
            String next = step();
            Thread.sleep(1500);
            assertEquals(step(), next, "priority was passed for a player who wasn't there");
            Browser back = new Browser();
            host.onConnect(back, ticket, null);
            assertEquals(timer(back), Integer.valueOf(1));
            assertTrue(host.end(matchId));
            result();
        } finally {
            WebGuiGame.respondSeconds = 10;
        }
    }

    @Test
    public void aTimerYouStoppedStaysStoppedWhenYouComeBack() throws Exception {
        try {
            Browser b = startResponding();
            String asked = step();
            host.onMessage(b, client("moreTime"));
            until("the timer didn't stop", () -> timer(b) == null);
            host.onDisconnect(b);
            Browser back = new Browser();
            host.onConnect(back, ticket, null);
            Thread.sleep(1500);
            assertFalse(back.got("timer"));
            assertEquals(step(), asked);
            assertTrue(host.end(matchId));
            result();
        } finally {
            WebGuiGame.respondSeconds = 10;
        }
    }

    /** At the next phase change, on the game thread. */
    private void atNextPhase(Browser b, Runnable r) {
        host.match().getGame().subscribeToEvents(new Object() {
            @Subscribe
            public void onPhase(GameEventTurnPhase e) {
                if (ThreadUtil.isGameThread()) {
                    r.run();
                }
            }
        });
        host.onMessage(b, client("ok"));
    }

    @Test
    public void anErrorOnTheGameThreadClosesTheMatch() throws Exception {
        Browser b = start();
        atNextPhase(b, () -> {
            throw new StackOverflowError("a test");
        });
        JsonObject r = result();
        assertEquals(r.get("status").getAsString(), "abandoned");
        assertWhole(r);
        assertFalse(r.has("winner"), r.toString());
        assertEquals(r.get("summary").getAsString(), "The game stopped after an error in the game server");
        assertTrue(r.getAsJsonArray("log").size() > 0);
        assertTrue(b.got("gameOver"));
        assertFalse(host.end(matchId), "it is over already");
    }

    @Test
    public void aStuckGameThreadCannotKeepAnEndedMatch() throws Exception {
        Browser b = start();
        CountDownLatch stuck = new CountDownLatch(1);
        atNextPhase(b, () -> {
            stuck.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        stuck.await();
        host.closeStuck(Duration.ZERO);
        assertFalse(finished(), "a match nobody ended plays on, however long its game thread thinks");
        HostedMatch match = host.match();
        Game game = match.getGame();
        assertTrue(host.end(matchId));
        host.closeStuck(Duration.ofMinutes(1));
        assertFalse(finished(), "the game thread gets its time to end it");
        host.closeStuck(Duration.ZERO);
        assertTrue(finished());
        JsonObject r = result().deepCopy();
        assertEquals(r.get("status").getAsString(), "ended");
        assertTrue(b.got("gameOver"));
        assertWhole(r);

        release.countDown(); // it comes back after all: its own ending changes nothing
        until("the game never ended", game::isGameOver);
        Thread.sleep(500);
        assertEquals(result(), r);
    }

    /** The tracker's side of a delivery: what it took, and how often each path was asked. */
    private static final class Tracker implements AutoCloseable {
        /** Reads the request and drops the connection, as a tracker that is killed does. */
        static final int DROPS = -1;
        final Map<String, byte[]> taken = new ConcurrentHashMap<>();
        final List<String> asked = new CopyOnWriteArrayList<>();
        private final HttpServer server;

        Tracker(int port, ToIntFunction<String> answer) throws Exception {
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
            server.createContext("/", x -> {
                String path = x.getRequestURI().getPath();
                byte[] body = x.getRequestBody().readAllBytes();
                asked.add(path);
                int status = answer.applyAsInt(path);
                if (status == 204) {
                    taken.put(path, body);
                }
                if (status != DROPS) {
                    x.sendResponseHeaders(status, -1);
                }
                x.close();
            });
            server.start();
        }

        int port() {
            return server.getAddress().getPort();
        }

        long tries(String path) {
            return asked.stream().filter(path::equals).count();
        }

        @Override
        public void close() {
            server.stop(0);
        }
    }

    private static ResultsSender impatient(Duration giveUp) {
        return new ResultsSender(null, Duration.ofMillis(20), Duration.ofMillis(50), giveUp);
    }

    /** A match that posts to that port and has ended. */
    private JsonObject over(int port) throws Exception {
        start(BOARD, new Browser(), "http://127.0.0.1:" + port);
        assertTrue(host.end(matchId));
        return result();
    }

    private void assertDelivered(Tracker tracker, JsonObject r) throws Exception {
        until("the table never closed; asked " + tracker.asked, () -> host.closes(Duration.ZERO));
        assertEquals(tracker.taken.keySet(), Set.of("/results", "/replays/" + matchId));
        assertEquals(JsonParser.parseString(new String(tracker.taken.get("/results"), StandardCharsets.UTF_8))
                .getAsJsonObject().getAsJsonArray("events"), r.getAsJsonArray("events"));
        try (GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(tracker.taken.get("/replays/" + matchId)))) {
            assertTrue(new String(in.readAllBytes(), StandardCharsets.UTF_8).contains(matchId));
        }
    }

    @Test
    public void aTableWaitsForATrackerThatIsDown() throws Exception {
        int port;
        try (ServerSocket free = new ServerSocket(0)) {
            port = free.getLocalPort();
        }
        sender = impatient(Duration.ofMinutes(5));
        JsonObject r = over(port);
        Thread.sleep(1000); // some twenty tries: it used to stop after five
        assertFalse(host.closes(Duration.ZERO), "it has the only copy of the replay");
        try (Tracker tracker = new Tracker(port, path -> 204)) {
            assertDelivered(tracker, r);
        }
    }

    @Test
    public void aResultWithoutItsReplayIsntEnough() throws Exception {
        CountDownLatch room = new CountDownLatch(1);
        sender = impatient(Duration.ofMinutes(5));
        try (Tracker tracker = new Tracker(0, path -> path.startsWith("/replays") && room.getCount() > 0 ? 503 : 204)) {
            JsonObject r = over(tracker.port());
            until("the replay was never tried again", () -> tracker.tries("/replays/" + matchId) > 6);
            assertTrue(tracker.taken.containsKey("/results"));
            assertFalse(host.closes(Duration.ZERO));
            room.countDown();
            assertDelivered(tracker, r);
            assertEquals(tracker.tries("/results"), 1);
        }
    }

    @Test
    public void aTrackerThatDiesWhileItIsSentToGetsItAgain() throws Exception {
        sender = impatient(Duration.ofMinutes(5));
        Set<String> dropped = ConcurrentHashMap.newKeySet();
        try (Tracker tracker = new Tracker(0, path -> dropped.add(path) ? Tracker.DROPS : 204)) {
            assertDelivered(tracker, over(tracker.port()));
            assertEquals(dropped.size(), 2);
        }
    }

    @Test
    public void aTableStopsWaitingInTheEnd() throws Exception {
        sender = impatient(Duration.ofMillis(300));
        try (Tracker tracker = new Tracker(0, path -> 503)) {
            over(tracker.port());
            until("it waits for good", () -> host.closes(Duration.ZERO));
            assertTrue(tracker.tries("/replays/" + matchId) > 1);
        }
    }

    @Test
    public void whatTheTrackerRefusesIsNotSentAgain() throws Exception {
        sender = impatient(Duration.ofMinutes(5));
        try (Tracker tracker = new Tracker(0, path -> path.startsWith("/replays") ? 400 : 204)) {
            over(tracker.port());
            until("it waits for a replay nobody will take", () -> host.closes(Duration.ZERO));
            assertEquals(tracker.tries("/replays/" + matchId), 1);
        }
    }

    @Test
    public void aChangedSecretIsSaidOnceAndTriedAgain() throws Exception {
        CountDownLatch right = new CountDownLatch(1);
        sender = impatient(Duration.ofHours(24));
        PrintStream err = System.err;
        ByteArrayOutputStream said = new ByteArrayOutputStream();
        System.setErr(new PrintStream(said, true, StandardCharsets.UTF_8));
        try (Tracker tracker = new Tracker(0, path -> right.getCount() > 0 ? 401 : 204)) {
            JsonObject r = over(tracker.port());
            until("it stopped trying", () -> tracker.tries("/results") > 6 && tracker.tries("/replays/" + matchId) > 6);
            assertFalse(host.closes(Duration.ZERO));
            right.countDown();
            assertDelivered(tracker, r);
        } finally {
            System.setErr(err);
        }
        String log = said.toString(StandardCharsets.UTF_8);
        assertEquals(log.split("HTTP 401", -1).length - 1, 1, log);
        assertTrue(log.contains("refuses this table's control secret"), log);
    }

    @Test
    public void aTableStaysForALastLook() throws Exception {
        start();
        assertFalse(host.closes(Duration.ZERO), "its match is on");
        assertTrue(host.end(matchId));
        result();
        until("nothing to deliver, and it stays", () -> host.closes(Duration.ZERO));
        assertFalse(host.closes(Duration.ofMinutes(1)));
    }

    /** The stat events name hands and draws: the tracker gets them, and nobody at the table nor the replay does. */
    @Test
    public void statEventsReachTheTrackerAndNobodyElse() throws Exception {
        Map<String, byte[]> posted = new ConcurrentHashMap<>();
        HttpServer tracker = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        tracker.createContext("/", x -> {
            posted.put(x.getRequestURI().getPath(), x.getRequestBody().readAllBytes());
            x.sendResponseHeaders(204, -1);
            x.close();
        });
        tracker.start();
        try {
            Browser spectator = new Browser();
            Browser b = start(SECRETS, spectator, "http://127.0.0.1:" + tracker.getAddress().getPort());
            Game game = host.match().getGame();
            Player ann = game.getRegisteredPlayers().get(1);
            int mountain = game.getRegisteredPlayers().get(0).getCardsIn(ZoneType.Battlefield).get(0).getId();
            JsonObject cast = client("selectCard");
            cast.addProperty("cardId", b.card("Lightning Bolt"));
            host.onMessage(b, cast);
            until("no target was asked for", () -> b.prompted("target"));
            JsonObject at = client("selectPlayer");
            at.addProperty("playerId", ann.getId());
            host.onMessage(b, at);
            until("the mana was never asked for", () -> b.prompted("Pay Mana Cost"));
            CountDownLatch annDrew = new CountDownLatch(1);
            game.subscribeToEvents(new Object() {
                @Subscribe
                public void onPhase(GameEventTurnPhase e) {
                    // hold the game here: what a bot can't cast it discards at its end of turn, and then everyone knows it
                    if (ThreadUtil.isGameThread() && game.getPhaseHandler().getTurn() == 4 && game.getPhaseHandler().is(PhaseType.MAIN1)) {
                        annDrew.countDown();
                        try {
                            release.await();
                        } catch (InterruptedException ex) {
                            Thread.currentThread().interrupt();
                        }
                    }
                }
            });
            until("you never had to discard", () -> {
                if (!b.prompted("discard")) {
                    host.onMessage(b, client("ok"));
                }
                return b.prompted("discard");
            });
            for (JsonObject m : spectator.sent) {
                assertFalse(m.toString().contains("Serra Angel"), m.toString());
            }
            JsonObject discard = client("selectCard");
            discard.addProperty("cardId", b.card("Serra Angel"));
            host.onMessage(b, discard);
            host.onMessage(b, client("ok"));
            assertTrue(annDrew.await(20, TimeUnit.SECONDS), "Ann never had her turn");
            assertTrue(host.end(matchId));
            host.closeStuck(Duration.ZERO);
            JsonObject r = result();
            assertWhole(r);
            Browser late = new Browser(); // back at the table after the end
            host.onConnect(late, host.status().get("watchTicket").getAsString(), null);
            assertTrue(late.got("ended"));
            until("not everything reached the tracker: " + posted.keySet(), () -> posted.size() == 2);

            JsonArray events = JsonParser.parseString(new String(posted.get("/results"), StandardCharsets.UTF_8))
                    .getAsJsonObject().getAsJsonArray("events");
            assertEquals(events, r.getAsJsonArray("events"));
            String all = events.toString();
            assertTrue(all.contains("{\"t\":\"hand\",\"seat\":1,\"cards\":[\"Giant Spider\"]"), all);
            assertTrue(all.contains("{\"t\":\"draw\",\"seat\":1,\"card\":\"Craw Wurm\""), all);
            JsonObject bolt = null;
            for (JsonElement e : events) {
                bolt = e.getAsJsonObject().get("t").getAsString().equals("cast") ? e.getAsJsonObject() : bolt;
            }
            assertEquals(bolt.get("mana").getAsInt(), 1, bolt.toString());
            assertEquals(bolt.get("by").toString(), "{\"" + mountain + "\":1}");
            assertEquals(bolt.get("from").getAsString(), "hand");
            assertTrue(all.contains("{\"t\":\"drop\",\"seat\":0,\"card\":\"Serra Angel\""), all);

            for (JsonObject m : b.sent) {
                assertNoEvents(m);
                for (String secret : List.of("Giant Spider", "Craw Wurm", "Hill Giant", "Giant Growth", "Scathe Zombies", "Healing Salve", "Grizzly Bears", "Shock")) {
                    assertFalse(m.toString().contains(secret), secret + " in " + m);
                }
            }
            for (Browser w : List.of(spectator, late)) {
                for (JsonObject m : w.sent) {
                    assertNoEvents(m);
                    for (String secret : List.of("Giant Spider", "Craw Wurm", "Hill Giant", "Wind Drake", "Air Elemental", "Scathe Zombies", "Healing Salve")) {
                        assertFalse(m.toString().contains(secret), secret + " in " + m);
                    }
                }
            }
            String replay = new String(new GZIPInputStream(new ByteArrayInputStream(posted.get("/replays/" + matchId))).readAllBytes(), StandardCharsets.UTF_8);
            String[] lines = replay.split("\n");
            assertTrue(lines[lines.length - 1].contains("\"result\":{"), "the replay ends with the result");
            for (String line : lines) {
                assertNoEvents(JsonParser.parseString(line));
            }
        } finally {
            tracker.stop(0);
        }
    }

    // ------------------------------------------------------------------ paying by hand, then Auto

    /** With Cloudgoat Ranger ({3}{W}{W}): payable, if a land pays for the Signet. */
    private static final String SIGNET = "Island;Island;Island;Plains;Azorius Signet";

    private static String paying(String spell, String battlefield) {
        return BOARD.replace("p0hand=Lightning Bolt", "p0hand=Lightning Bolt;" + spell)
                .replace("p0battlefield=Mountain", "p0battlefield=" + battlefield);
    }

    private Player me() {
        return host.match().getGame().getRegisteredPlayers().get(0);
    }

    private void click(Browser b, String name) {
        // the last untapped one of that name, wherever it is
        Card c = me().getCardsIn(Set.of(ZoneType.Hand, ZoneType.Battlefield)).stream()
                .filter(x -> x.getName().equals(name) && x.isUntapped()).reduce((x, y) -> y).orElseThrow();
        host.onMessage(b, select(c));
    }

    private static JsonObject select(Card c) {
        JsonObject m = client("selectCard");
        m.addProperty("cardId", c.getId());
        return m;
    }

    /** Waits until this much is left to pay, and the buttons are up again after it. */
    private void owes(Browser b, String spell, String cost) throws InterruptedException {
        until(spell + " should cost " + cost + " now: " + b.last("prompt"), () -> {
            String prompt = b.last("prompt").get("message").getAsString();
            return prompt.startsWith(spell) && prompt.endsWith("Pay Mana Cost: " + cost);
        });
        Thread.sleep(200);
    }

    private Browser cast(String spell, String cost, String battlefield) throws Exception {
        Browser b = start(paying(spell, battlefield), new Browser(), null);
        click(b, spell);
        owes(b, spell, cost);
        return b;
    }

    private void tap(Browser b, String land, String spell, String left) throws InterruptedException {
        click(b, land);
        owes(b, spell, left);
    }

    private static boolean autoIsOn(Browser b) {
        return b.last("buttons").getAsJsonObject("ok").get("enabled").getAsBoolean();
    }

    private long tapped() {
        return me().getCardsIn(ZoneType.Battlefield).stream().filter(Card::isTapped).count();
    }

    /** Auto finds nothing for the rest: it is still owed, and what was paid is not in the pool to pay it with. */
    private void autoFails(Browser b, String spell, String left, int floating) throws InterruptedException {
        for (int i = 0; i < 3; i++) {
            host.onMessage(b, client("ok"));
            if (i == 0) {
                until("Auto can't pay the rest, and stayed on", () -> !autoIsOn(b));
            }
            Thread.sleep(300); // it goes out while Auto still works, and comes back on if the rest looks payable
            assertEquals(me().getManaPool().totalMana(), floating, "mana in the pool after Auto " + (i + 1));
            assertTrue(host.match().getGame().getStack().isEmpty(), spell + " was cast without being paid for");
            owes(b, spell, left);
        }
        assertFalse(autoIsOn(b), "Auto can't pay the rest");
    }

    private void cancelled(Browser b, String spell, int floating, int stillTapped) throws InterruptedException {
        host.onMessage(b, client("cancel"));
        until(spell + " never came back to the hand", () -> b.last("prompt").get("message").getAsString().startsWith("Priority")
                && me().getCardsIn(ZoneType.Hand).stream().anyMatch(c -> c.getName().equals(spell)));
        assertEquals(me().getManaPool().totalMana(), floating);
        assertEquals(tapped(), stillTapped);
    }

    private JsonObject castEvent(String spell) throws InterruptedException {
        until(spell + " was never cast", () -> !host.match().getGame().getStack().isEmpty());
        assertEquals(me().getManaPool().totalMana(), 0);
        assertTrue(host.end(matchId));
        host.closeStuck(Duration.ZERO);
        for (JsonElement e : result().getAsJsonArray("events")) {
            JsonObject o = e.getAsJsonObject();
            if (o.get("t").getAsString().equals("cast") && o.get("card").getAsString().equals(spell)) {
                return o;
            }
        }
        throw new AssertionError("no cast event for " + spell);
    }

    private Browser signet() throws Exception {
        return cast("Cloudgoat Ranger", "{3}{W}{W}", SIGNET);
    }

    /** All lands tapped by hand leave nothing for the Signet's {1}: Auto gave the four mana back and still asked for {W}. */
    @Test
    public void autoAfterTappingEverythingByHandGivesNothingBack() throws Exception {
        Browser b = signet();
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{W}{W}");
        tap(b, "Plains", "Cloudgoat Ranger", "{W}");
        autoFails(b, "Cloudgoat Ranger", "{W}", 0);
        cancelled(b, "Cloudgoat Ranger", 0, 0);
    }

    /** As it happened: the Signet clicked first, and its own payment cancelled. */
    @Test
    public void autoAfterACancelledSignetGivesNothingBack() throws Exception {
        Browser b = signet();
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{W}{W}");
        tap(b, "Plains", "Cloudgoat Ranger", "{W}");
        tap(b, "Azorius Signet", "Azorius Signet", "{1}");
        host.onMessage(b, client("cancel"));
        owes(b, "Cloudgoat Ranger", "{W}");
        assertEquals(tapped(), 4, "the Signet untaps");
        autoFails(b, "Cloudgoat Ranger", "{W}", 0);
        cancelled(b, "Cloudgoat Ranger", 0, 0);
    }

    /** Auto taps the Plains itself before it gets stuck: that stays paid too, and comes back with the rest. */
    @Test
    public void whatAutoPaidBeforeItGotStuckStaysPaid() throws Exception {
        Browser b = signet();
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{W}{W}");
        autoFails(b, "Cloudgoat Ranger", "{W}", 0);
        assertEquals(tapped(), 4);
        cancelled(b, "Cloudgoat Ranger", 0, 0);
    }

    @Test
    public void autoWithAFilterLandLeftGivesNothingBack() throws Exception {
        Browser b = cast("Goblin Chainwhirler", "{R}{R}{R}", "Mountain;Mountain;Cascade Bluffs");
        tap(b, "Mountain", "Goblin Chainwhirler", "{R}{R}");
        tap(b, "Mountain", "Goblin Chainwhirler", "{R}");
        autoFails(b, "Goblin Chainwhirler", "{R}", 0);
        cancelled(b, "Goblin Chainwhirler", 0, 0);
    }

    /** A land tapped before the cast: its mana goes back to the pool on Cancel, once, and the land stays tapped. */
    @Test
    public void floatingManaComesBackOnce() throws Exception {
        Browser b = start(paying("Cloudgoat Ranger", SIGNET), new Browser(), null);
        click(b, "Island");
        until("the Island never floated", () -> me().getManaPool().totalMana() == 1);
        click(b, "Cloudgoat Ranger");
        owes(b, "Cloudgoat Ranger", "{3}{W}{W}");
        JsonObject blue = client("useMana");
        blue.addProperty("color", "U");
        host.onMessage(b, blue);
        owes(b, "Cloudgoat Ranger", "{2}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{W}{W}");
        tap(b, "Plains", "Cloudgoat Ranger", "{W}");
        autoFails(b, "Cloudgoat Ranger", "{W}", 0);
        cancelled(b, "Cloudgoat Ranger", 1, 1);
    }

    @Test
    public void autoPaysTheRestAfterALandTappedByHand() throws Exception {
        Browser b = signet();
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}{W}");
        assertTrue(autoIsOn(b));
        host.onMessage(b, client("ok"));
        assertEquals(castEvent("Cloudgoat Ranger").get("mana").getAsInt(), 5);
    }

    @Test
    public void aSignetPaidForByALandPaysTheSpell() throws Exception {
        Browser b = signet();
        tap(b, "Plains", "Cloudgoat Ranger", "{3}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}");
        tap(b, "Azorius Signet", "Azorius Signet", "{1}");
        click(b, "Island");
        assertEquals(castEvent("Cloudgoat Ranger").get("mana").getAsInt(), 5);
    }

    @Test
    public void cancelAfterASignetGivesItsLandBackToo() throws Exception {
        Browser b = signet();
        tap(b, "Plains", "Cloudgoat Ranger", "{3}{W}");
        tap(b, "Azorius Signet", "Azorius Signet", "{1}");
        tap(b, "Island", "Cloudgoat Ranger", "{2}");
        assertEquals(tapped(), 3);
        cancelled(b, "Cloudgoat Ranger", 0, 0);
    }

    @Test
    public void autoPaysThroughAFilterLand() throws Exception {
        Browser b = cast("Goblin Chainwhirler", "{R}{R}{R}", "Mountain;Mountain;Cascade Bluffs");
        tap(b, "Mountain", "Goblin Chainwhirler", "{R}{R}");
        host.onMessage(b, client("ok"));
        assertEquals(castEvent("Goblin Chainwhirler").get("mana").getAsInt(), 3);
    }

    // ------------------------------------------------------------------ what is lit (playable)

    /** Waits until exactly these cards of yours are lit, by name. */
    private void lit(Browser b, String... names) throws InterruptedException {
        List<String> want = Stream.of(names).sorted().toList();
        until("lit: " + litNow(b) + ", not " + want, () -> litNow(b).equals(want));
        Thread.sleep(200);
        assertEquals(litNow(b), want);
    }

    private List<String> litNow(Browser b) {
        List<Integer> ids = new ArrayList<>();
        if (b.got("playable")) {
            b.last("playable").getAsJsonArray("cardIds").forEach(e -> ids.add(e.getAsInt()));
        }
        return me().getCardsIn(Set.of(ZoneType.Hand, ZoneType.Battlefield, ZoneType.Command)).stream()
                .filter(c -> ids.contains(c.getId())).map(Card::getName).sorted().toList();
    }

    @Test
    public void whatYouCanCastNowIsLit() throws Exception {
        Browser b = start(paying("Cloudgoat Ranger;Mind Stone;Mountain", "Mountain"), new Browser(), null);
        lit(b, "Lightning Bolt", "Mountain");
        host.onMessage(b, select(me().getCardsIn(ZoneType.Hand).stream().filter(Card::isLand).findFirst().orElseThrow()));
        lit(b, "Lightning Bolt", "Mind Stone");
        Browser back = new Browser();
        host.onConnect(back, ticket, null);
        lit(back, "Lightning Bolt", "Mind Stone");
        click(back, "Mind Stone");
        owes(back, "Mind Stone", "{2}");
        lit(back, "Mountain", "Mountain");
        cancelled(back, "Mind Stone", 0, 0);
        lit(back, "Lightning Bolt", "Mind Stone");
    }

    @Test
    public void aCommanderIsLitOnlyWhenItsTaxCanBePaid() throws Exception {
        String board = paying("Mind Stone", "Mountain;Mountain;Mountain;%sAzorius Signet")
                + "\np0command=Krenko, Mob Boss|IsCommander|Id:1\np0commandercast=1:1";
        lit(start(board.formatted(""), new Browser(), null), "Lightning Bolt", "Mind Stone");
        assertTrue(host.end(matchId));
        lit(start(board.formatted("Mountain;Mountain;"), new Browser(), null), "Krenko, Mob Boss", "Lightning Bolt", "Mind Stone");
    }

    @Test
    public void whatCanStillPayIsLit() throws Exception {
        Browser b = signet();
        lit(b, "Azorius Signet", "Island", "Island", "Island", "Plains");
        tap(b, "Plains", "Cloudgoat Ranger", "{3}{W}");
        lit(b, "Azorius Signet", "Island", "Island", "Island");
        tap(b, "Island", "Cloudgoat Ranger", "{2}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{1}{W}");
        tap(b, "Island", "Cloudgoat Ranger", "{W}");
        lit(b, "Azorius Signet");
        host.onMessage(b, client("ok"));
        until("Auto can't pay the rest, and stayed on", () -> !autoIsOn(b));
        lit(b, "Azorius Signet");
        cancelled(b, "Cloudgoat Ranger", 0, 0);
        lit(b, "Cloudgoat Ranger");
    }

    /** No event list, and nothing shaped like one of its events, at any depth. */
    private static void assertNoEvents(JsonElement at) {
        if (at.isJsonArray()) {
            at.getAsJsonArray().forEach(MatchHostTest::assertNoEvents);
        } else if (at.isJsonObject()) {
            JsonObject o = at.getAsJsonObject();
            assertFalse(o.has("events"), o.toString());
            assertFalse(o.has("t") && o.get("t").isJsonPrimitive() && STAT_EVENTS.contains(o.get("t").getAsString()), o.toString());
            o.entrySet().forEach(e -> assertNoEvents(e.getValue()));
        }
    }

    // ------------------------------------------------------------------ while an undo runs

    private GameHistory history() {
        return host.match().getGame().getUndoManager().history();
    }

    private boolean atPriority() {
        return ((PlayerControllerHuman) me().getController()).getInputQueue().getInput() instanceof InputPassPriority;
    }

    /** Plays the Island, takes it back, and stops the game thread in the middle of that rewind until {@code release}. */
    private Browser heldInARewind() throws Exception {
        Browser b = start(BOARD.replace("p0hand=Lightning Bolt", "p0hand=Lightning Bolt;Island"), new Browser(), null);
        click(b, "Island");
        until("no point after the land", () -> history().points().size() == 2 && atPriority());
        CountDownLatch inside = new CountDownLatch(1);
        CountDownLatch go = release;
        host.match().getGame().subscribeToEvents(new Object() {
            @Subscribe
            public void onRestore(GameEventSnapshotRestored e) throws InterruptedException {
                if (e.start()) {
                    inside.countDown();
                    go.await(20, TimeUnit.SECONDS);
                }
            }
        });
        JsonObject undo = client("undoTo");
        undo.addProperty("id", history().points().get(0).id());
        host.onMessage(b, undo);
        assertTrue(inside.await(20, TimeUnit.SECONDS), "the rewind never started");
        return b;
    }

    private void rewoundAndUntouched(Browser b) throws InterruptedException {
        until("no priority after the undo", () -> b.got("notice") && atPriority());
        WebEdt.invokeAndWait(() -> { });
        Game g = host.match().getGame();
        assertEquals(g.getPhaseHandler().getPhase(), PhaseType.MAIN1);
        assertEquals(g.getPhaseHandler().getTurn(), 3);
        assertEquals(me().getCardsIn(ZoneType.Hand).size(), 2);
        assertTrue(atPriority());
        assertEquals(history().points().size(), 1);
    }

    @Test
    public void okDuringARewindDoesNotReachTheRestoredGame() throws Exception {
        Browser b = heldInARewind();
        for (int i = 0; i < 5; i++) {
            host.onMessage(b, client("ok"));
        }
        WebEdt.invokeAndWait(() -> { });
        release.countDown();
        rewoundAndUntouched(b);
    }

    @Test
    public void aTriggersAnswerDuringARewindIsDropped() throws Exception {
        Browser b = heldInARewind();
        CountDownLatch busy = new CountDownLatch(1);
        WebEdt.invokeLater(() -> {
            try {
                busy.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        JsonObject yes = client("trigger");
        yes.addProperty("id", 1);
        yes.addProperty("answer", "yes");
        host.onMessage(b, yes);
        release.countDown();
        until("no priority after the undo", this::atPriority);
        busy.countDown();
        rewoundAndUntouched(b);
        assertFalse(b.sent.stream().anyMatch(m -> m.toString().contains("\"flash\"")), "it was looked at, and refused");
        host.onMessage(b, yes);
        until("after the undo it is looked at again", () -> b.sent.stream().anyMatch(m -> m.toString().contains("\"flash\"")));
    }

    @Test
    public void aReconnectDuringARewindHearsItRunAndEnd() throws Exception {
        Browser b = heldInARewind();
        assertTrue(b.last("undo").getAsJsonObject("request").get("running").getAsBoolean());
        Browser again = new Browser();
        host.onConnect(again, ticket, null);
        JsonObject request = again.last("undo").getAsJsonObject("request");
        assertTrue(request.get("running").getAsBoolean());
        assertEquals(request.get("turn").getAsInt(), 3);
        host.onMessage(again, client("ok"));
        release.countDown();
        rewoundAndUntouched(again);
        until("the undo never ended for the new window", () -> !again.last("undo").has("request"));
        assertTrue(again.last("buttons").getAsJsonObject("ok").get("enabled").getAsBoolean());
        host.onMessage(again, client("ok")); // and the table listens again
        until("OK does nothing after the undo", () -> host.match().getGame().getPhaseHandler().getPhase() != PhaseType.MAIN1);
    }

    @Test
    public void aRewindLetsGoOfAQuestionAboutTheGameBeforeIt() throws Exception {
        Browser b = start(BOARD.replace("p0hand=Lightning Bolt", "p0hand=Lightning Bolt;Island"), new Browser(), null);
        click(b, "Island");
        until("no point after the land", () -> history().points().size() == 2 && atPriority());
        PlayerControllerHuman h = (PlayerControllerHuman) me().getController();
        InputPassPriority input = (InputPassPriority) h.getInputQueue().getInput();
        CountDownLatch answered = new CountDownLatch(1);
        WebEdt.invokeLater(() -> {
            h.getGui().one("Which ability?", List.of("One", "Two"));
            answered.countDown();
        });
        until("nothing was asked", () -> b.got("ask"));
        // another seat's leaving can let an undo go ahead without WebEdt, which waits in the question
        history().request(history().points().get(0).id());
        input.restartPrompt();
        assertTrue(answered.await(20, TimeUnit.SECONDS), "WebEdt still waits for an answer about the game before the undo");
        rewoundAndUntouched(b);
    }

    @Test
    public void okDuringARewindIsDroppedNotQueued() throws Exception {
        Browser b = heldInARewind();
        CountDownLatch busy = new CountDownLatch(1);
        WebEdt.invokeLater(() -> {
            try {
                busy.await(20, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        for (int i = 0; i < 5; i++) {
            host.onMessage(b, client("ok")); // they wait behind the busy thread until the game is back
        }
        release.countDown();
        until("no priority after the undo", this::atPriority);
        busy.countDown();
        rewoundAndUntouched(b);
    }

    // ------------------------------------------------------------------ the socket

    /** The server's Sec-WebSocket-Extensions answer to this offer, null if it has none. */
    private static String extensions(int port, String offer) throws Exception {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(10_000);
            s.getOutputStream().write(("GET /ws?ticket=none HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                    + "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                    + (offer == null ? "" : "Sec-WebSocket-Extensions: " + offer + "\r\n") + "\r\n").getBytes(StandardCharsets.US_ASCII));
            BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
            String line = in.readLine();
            assertTrue(line.contains(" 101 "), line);
            String found = null;
            while (!(line = in.readLine()).isEmpty()) {
                if (line.toLowerCase().startsWith("sec-websocket-extensions:")) {
                    found = line.substring(line.indexOf(':') + 1).trim();
                }
            }
            return found;
        }
    }

    @Test
    public void theSocketIsCompressedWithOneWindowForTheConnection() throws Exception {
        int port;
        try (ServerSocket free = new ServerSocket(0)) {
            port = free.getLocalPort();
        }
        new WebServer(port, null, new MatchHost(REPO, sender), null).start();
        String browser = extensions(port, "permessage-deflate; client_max_window_bits");
        assertTrue(browser != null && browser.startsWith("permessage-deflate"), String.valueOf(browser));
        assertFalse(browser.contains("no_context_takeover"), browser);
        assertEquals(extensions(port, null), null, "a client that doesn't ask gets plain frames");
    }

    /** The largest answers name every token of a huge board; a plain frame of 30,000 bytes is some 5,000 ids. */
    @Test
    public void aLongMessageStillGetsThrough() throws Exception {
        start();
        int port;
        try (ServerSocket free = new ServerSocket(0)) {
            port = free.getLocalPort();
        }
        new WebServer(port, null, host, null).start();
        StringBuilder got = new StringBuilder();
        java.net.http.WebSocket ws = java.net.http.HttpClient.newHttpClient().newWebSocketBuilder().buildAsync(
                java.net.URI.create("ws://127.0.0.1:" + port + "/ws?ticket=" + ticket), new java.net.http.WebSocket.Listener() {
                    @Override
                    public java.util.concurrent.CompletionStage<?> onText(java.net.http.WebSocket w, CharSequence data, boolean last) {
                        synchronized (got) {
                            got.append(data);
                        }
                        w.request(1);
                        return null;
                    }
                }).join();
        ws.sendText("{\"t\":\"ping\",\"id\":77,\"pad\":\"" + "x".repeat(30_000) + "\"}", true).join();
        until("no pong", () -> {
            synchronized (got) {
                return got.indexOf("{\"t\":\"pong\",\"id\":77") >= 0;
            }
        });
        ws.abort();
    }
}
