package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.function.BooleanSupplier;

import org.testng.annotations.AfterMethod;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import forge.game.Game;
import forge.game.event.GameEventTurnPhase;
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
        host = new MatchHost(REPO, new ResultsSender(null));
        JsonObject spec = new JsonObject();
        spec.addProperty("version", 1);
        spec.addProperty("stateText", BOARD);
        JsonObject started = host.start(spec);
        matchId = started.get("matchId").getAsString();
        JsonArray seats = started.getAsJsonArray("seats");
        Browser b = new Browser();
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
        JsonArray events = r.getAsJsonArray("events");
        assertEquals(events.get(events.size() - 1).getAsJsonObject().get("t").getAsString(), "end");

        release.countDown(); // it comes back after all: its own ending changes nothing
        until("the game never ended", game::isGameOver);
        Thread.sleep(500);
        assertEquals(result(), r);
    }
}
