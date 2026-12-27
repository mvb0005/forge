package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.net.InetSocketAddress;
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
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.HostedMatch;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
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
    private String matchId;
    private CountDownLatch release = new CountDownLatch(1);

    @BeforeClass
    public void initModel() {
        GuiBase.setInterface(new WebMain.HeadlessGui(REPO.resolve("forge-gui") + File.separator));
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, true);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            prefs.setPref(FPref.UI_RECORD_REPLAYS, false);
            prefs.setPref(FPref.UI_MATCHES_PER_GAME, "1");
            return null;
        });
    }

    @AfterMethod
    public void letGo() {
        release.countDown();
        release = new CountDownLatch(1);
    }

    /** The seat's browser: keeps what it is sent. */
    private static final class Browser implements ClientChannel {
        final List<JsonObject> sent = new CopyOnWriteArrayList<>();

        @Override
        public void send(JsonObject m) {
            sent.add(m.deepCopy());
        }

        @Override
        public void close(int code, String reason) {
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

        boolean got(String type) {
            return sent.stream().anyMatch(m -> m.get("t").getAsString().equals(type));
        }
    }

    /** You with a Lightning Bolt and a Mountain in your main phase, and two bots; waits for your first prompt. */
    private Browser start() throws Exception {
        return start(BOARD, new Browser(), null);
    }

    private Browser start(String board, Browser spectator, String tracker) throws Exception {
        host = new MatchHost(REPO, new ResultsSender(null));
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
        host.onConnect(b, seats.get(0).getAsJsonObject().get("ticket").getAsString(), null);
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
}
