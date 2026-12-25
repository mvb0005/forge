package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

import org.apache.commons.lang3.tuple.ImmutablePair;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import forge.StaticData;
import forge.ai.LobbyPlayerAi;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.GameObject;
import forge.game.GameRules;
import forge.game.GameStage;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.event.GameEventPlayerPriority;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.zone.PlayerZone;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.input.InputSelectTargets;
import forge.gui.GuiBase;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;
import forge.player.LobbyPlayerHuman;
import forge.player.PlayerControllerHuman;

/**
 * What a human seat's session sends, on a real game set up in place with a recording channel instead of a socket.
 * Needs forge-gui/res; point APPDATA/LOCALAPPDATA at a scratch folder.
 */
public class WebGuiGameTest {
    private static boolean initialized;

    @BeforeClass
    public void initModel() {
        if (initialized) {
            return;
        }
        initialized = true;
        String assets = Path.of("..", "forge-gui").toAbsolutePath().normalize() + File.separator;
        GuiBase.setInterface(new WebMain.HeadlessGui(assets));
        FModel.initialize(null, prefs -> {
            prefs.setPref(FPref.LOAD_CARD_SCRIPTS_LAZILY, true);
            prefs.setPref(FPref.UI_LANGUAGE, "en-US");
            return null;
        });
    }

    /** A game with "Me" as the human seat and AIs after it, and every message the seat was sent. */
    private static final class Table implements ClientChannel {
        final Game game;
        final Player me;
        final Player ann;
        final PlayerControllerHuman controller;
        final WebGuiGame session;
        final List<JsonObject> sent = new CopyOnWriteArrayList<>();
        Function<JsonObject, JsonElement> answers;

        Table(int players) {
            List<RegisteredPlayer> regs = new ArrayList<>();
            regs.add(new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerHuman("Me")));
            for (String n : List.of("Ann", "Ben", "Cat").subList(0, players - 1)) {
                regs.add(new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerAi(n, null)));
            }
            GameRules rules = new GameRules(GameType.Constructed);
            game = new Game(regs, rules, new Match(rules, regs, "Test"));
            game.setAge(GameStage.Play);
            game.getPhaseHandler().devModeSet(PhaseType.MAIN1, game.getPlayers().get(0));
            me = game.getPlayers().get(0);
            ann = game.getPlayers().get(1);
            controller = (PlayerControllerHuman) me.getController();
            session = new WebGuiGame(new HostedMatch() {
                @Override
                public Game getGame() {
                    return game;
                }
            });
            controller.setGui(session);
            session.setGameView(game.getView());
            session.setOriginalGameController(me.getView(), controller);
            session.onConnect(this);
            settle();
        }

        /**
         * Waits out the state flush that setting the table up left pending, so the test decides when states are sent.
         * One thread runs the flushes in time order, and none waits longer than the interval: this comes after it.
         */
        private void settle() {
            try {
                WebGuiGame.FLUSHER.schedule(() -> { }, WebGuiGame.FLUSH_INTERVAL_NANOS, TimeUnit.NANOSECONDS).get();
            } catch (InterruptedException | ExecutionException e) {
                throw new IllegalStateException(e);
            }
        }

        @Override
        public void send(JsonObject m) {
            sent.add(m.deepCopy());
            if (answers != null && "ask".equals(m.get("t").getAsString())) {
                JsonObject a = new JsonObject();
                a.addProperty("t", "answer");
                a.add("id", m.get("id"));
                a.add("value", answers.apply(m));
                session.onClientMessage(a);
            }
        }

        @Override
        public void close(int code, String reason) {
        }

        /** From the player's latest DTO: a state carries only the players that changed. */
        boolean hasLost(Player p) {
            boolean lost = false;
            for (JsonObject m : sent) {
                if (m.has("players")) {
                    for (JsonElement e : m.getAsJsonArray("players")) {
                        if (e.getAsJsonObject().get("id").getAsInt() == p.getId()) {
                            lost = e.getAsJsonObject().get("hasLost").getAsBoolean();
                        }
                    }
                }
            }
            return lost;
        }

        JsonObject last(String type) {
            JsonObject found = null;
            for (JsonObject m : sent) {
                if (type.equals(m.get("t").getAsString())) {
                    found = m;
                }
            }
            return found;
        }
    }

    /** Runs on a thread the engine takes for the game's. */
    private static void onGameThread(Runnable r) {
        Throwable[] failed = new Throwable[1];
        Thread t = new Thread(r, "Game test");
        t.setUncaughtExceptionHandler((x, e) -> failed[0] = e);
        t.start();
        try {
            t.join(60_000);
        } catch (InterruptedException e) {
            throw new RuntimeException(e);
        }
        assertFalse(t.isAlive(), "the game thread is stuck");
        if (failed[0] != null) {
            throw new AssertionError(failed[0]);
        }
    }

    private static Card add(String name, Player p, ZoneType zone) {
        if (FModel.getMagicDb().getCommonCards().getCard(name) == null) {
            StaticData.instance().attemptToLoadCard(name);
        }
        Card c = Card.fromPaperCard(FModel.getMagicDb().getCommonCards().getCard(name), p);
        c.setGameTimestamp(p.getGame().getNextTimestamp());
        p.getZone(zone).add(c);
        return c;
    }

    private static SpellAbility cast(Game game, Player who, String name, GameObject target) {
        SpellAbility sa = add(name, who, ZoneType.Hand).getFirstSpellAbility();
        sa.setActivatingPlayer(who);
        sa.getTargets().add(target);
        game.getStack().add(sa);
        return sa;
    }

    // ------------------------------------------------------------------ a spell aimed at your spell

    @Test
    public void aCounterspellOnYourSpellEndsYourYield() {
        Table t = new Table(2);
        SpellAbility bolt = cast(t.game, t.me, "Lightning Bolt", t.ann);
        JsonObject yield = new JsonObject();
        yield.addProperty("t", "yield");
        yield.addProperty("kind", "turn");
        t.session.onClientMessage(yield);
        assertTrue(t.controller.getYieldController().isYieldActive());
        cast(t.game, t.ann, "Counterspell", bolt);
        onGameThread(t.session::stackGrew);
        assertFalse(t.controller.getYieldController().isYieldActive());
        assertEquals(t.last("threat").get("targeting").getAsString(), "your Lightning Bolt");
        assertEquals(t.last("autopass").get("stopped").getAsString(), "Ann cast Counterspell targeting your Lightning Bolt");
    }

    // ------------------------------------------------------------------ a filter land the engine's payment check misses

    /** Main 1 with Sol Ring in hand and only this land, auto-passing, and the engine finding nothing to do. */
    private static Table solRingAnd(String land) {
        Table t = new Table(2);
        add("Sol Ring", t.me, ZoneType.Hand);
        add(land, t.me, ZoneType.Battlefield);
        t.controller.getYieldController().setPref(FPref.YIELD_AUTO_PASS_NO_ACTIONS, "true");
        t.me.getView().setHasAvailableActions(false);
        assertTrue(t.controller.mayAutoPass());
        return t;
    }

    @Test
    public void aFilterLandThatMightPayStopsTheAutoPassOnce() {
        Table t = solRingAnd("Cascade Bluffs");
        onGameThread(t.session::priorityComing);
        assertFalse(t.controller.mayAutoPass(), "asked: its {C} pays for Sol Ring");
        for (SpellAbility m : t.me.getCardsIn(ZoneType.Battlefield).get(0).getManaAbilities()) {
            assertEquals(m.getManaPart().getExpressChoice(), "", "no colour picked for the player's own tap");
        }
        t.controller.getYieldController().noteMayAutoPassResult(false); // the engine, as it asks
        assertTrue(t.controller.mayAutoPass(), "that priority only");
    }

    @Test
    public void aFilterLandCountsBeforeTheSeatsFirstPrompt() {
        Table t = solRingAnd("Cascade Bluffs");
        t.session.openView(null); // the game starts; nothing has been asked yet
        onGameThread(() -> t.game.fireEvent(new GameEventPlayerPriority(t.me.getView(), PhaseType.MAIN1, t.me.getView())));
        assertFalse(t.controller.mayAutoPass());
    }

    @Test
    public void withoutAFilterLandTheAutoPassStands() {
        Table t = solRingAnd("Island");
        onGameThread(t.session::priorityComing);
        assertTrue(t.controller.mayAutoPass());
    }

    @Test
    public void aFilterLandDoesNotEndAYield() {
        Table t = solRingAnd("Cascade Bluffs");
        JsonObject yield = new JsonObject();
        yield.addProperty("t", "yield");
        yield.addProperty("kind", "turn");
        t.session.onClientMessage(yield);
        onGameThread(t.session::priorityComing);
        assertTrue(t.controller.getYieldController().isYieldActive());
        assertTrue(t.controller.mayAutoPass());
    }

    @Test
    public void aCounterspellSaysWhichStackItemItTargets() {
        Table t = new Table(2);
        SpellAbility bolt = cast(t.game, t.me, "Lightning Bolt", t.ann);
        int boltItem = t.game.getStack().peek().getId();
        cast(t.game, t.ann, "Counterspell", bolt);
        t.session.flush();
        JsonObject state = t.last("state");
        assertNotNull(state.get("stack"), state.toString());
        JsonObject counter = state.getAsJsonArray("stack").get(0).getAsJsonObject();
        JsonObject under = state.getAsJsonArray("stack").get(1).getAsJsonObject();
        assertEquals(counter.getAsJsonArray("targets").size(), 0, "stack ids are not card ids, so they never go in targets");
        assertNotNull(counter.get("targetStackIds"), counter.toString());
        assertEquals(counter.getAsJsonArray("targetStackIds").toString(), "[" + boltItem + "]");
        assertFalse(under.has("targetStackIds"), "Lightning Bolt targets a player");
    }

    @Test
    public void aTargetInALaterPartOfTheSpellCounts() {
        // Cryptic Command and other modal spells: the mode that counters is a sub-ability of the spell
        Table t = new Table(2);
        SpellAbility bolt = cast(t.game, t.me, "Lightning Bolt", t.ann);
        int boltItem = t.game.getStack().peek().getId();
        SpellAbility first = add("Opt", t.ann, ZoneType.Hand).getFirstSpellAbility();
        SpellAbility counter = add("Counterspell", t.ann, ZoneType.Hand).getFirstSpellAbility();
        assertNotNull(first.getSubAbility(), "Opt scries, then draws");
        first.setActivatingPlayer(t.ann);
        first.getSubAbility().setTargetRestrictions(counter.getTargetRestrictions());
        first.getSubAbility().getTargets().add(bolt);
        t.game.getStack().add(first);
        t.session.flush();
        JsonObject top = t.last("state").getAsJsonArray("stack").get(0).getAsJsonObject();
        assertNotNull(top.get("targetStackIds"), top.toString());
        assertEquals(top.getAsJsonArray("targetStackIds").toString(), "[" + boltItem + "]");
    }

    // ------------------------------------------------------------------ the end of the game

    private static JsonObject client(String t) {
        JsonObject m = new JsonObject();
        m.addProperty("t", t);
        return m;
    }

    /** The game thread asks this seat for an input that is already answered: a decision point, and nothing waits. */
    private static void decision(Table t) {
        onGameThread(() -> {
            try {
                t.session.awaitInput(new CountDownLatch(0));
            } catch (InterruptedException e) {
                throw new RuntimeException(e);
            }
        });
    }

    @Test
    public void concedingWithSeveralBotsLeftHasNoWinner() {
        Table t = new Table(3);
        t.session.onClientMessage(client("concede"));
        decision(t); // the game thread concedes at its next wait for the seat
        assertTrue(t.game.isGameOver());
        t.session.finishGame();
        JsonObject over = t.last("gameOver");
        String summary = "The game ended on turn " + t.game.getPhaseHandler().getTurn() + " without a winner";
        assertTrue(over.get("winner").isJsonNull(), over.toString());
        assertEquals(over.get("summary").getAsString(), summary);
        JsonObject result = t.session.outcome();
        assertFalse(result.has("winner"), result.toString());
        assertEquals(result.get("summary").getAsString(), summary);
        assertTrue(t.last("state").getAsJsonObject("game").get("winner").isJsonNull());
        // with no winner, who is out tells a defeat from a draw
        assertTrue(t.hasLost(t.me));
        assertFalse(t.hasLost(t.ann));
    }

    @Test
    public void aDuelConcededIsWonByTheOther() {
        Table t = new Table(2);
        t.session.onClientMessage(client("concede"));
        decision(t);
        t.session.finishGame();
        JsonObject over = t.last("gameOver");
        assertEquals(over.get("winner").getAsString(), "Ann");
        assertEquals(over.get("summary").getAsString(), "Ann won on turn " + t.game.getPhaseHandler().getTurn());
        assertEquals(t.session.outcome().get("winner").getAsString(), "Ann");
    }

    @Test
    public void theWinnerIsNamedEvenWhileTheViewsAreFrozen() {
        // the engine holds back view changes while it checks state-based actions, on another thread than the concede's
        Table t = new Table(2);
        t.game.getTracker().freeze();
        t.session.onClientMessage(client("concede"));
        decision(t);
        t.session.finishGame();
        assertEquals(t.last("gameOver").get("winner").getAsString(), "Ann");
        assertEquals(t.session.outcome().get("winner").getAsString(), "Ann");
    }

    @Test
    public void aDrawIsADraw() {
        Table t = new Table(2);
        onGameThread(() -> {
            t.me.setLife(0, null);
            t.ann.setLife(0, null);
            t.game.getAction().checkGameOverCondition();
        });
        t.session.finishGame();
        JsonObject over = t.last("gameOver");
        assertTrue(over.get("winner").isJsonNull(), over.toString());
        assertEquals(over.get("summary").getAsString(), "The game is a draw");
        assertTrue(t.hasLost(t.me));
        assertTrue(t.hasLost(t.ann));
    }

    // ------------------------------------------------------------------ ending while the game waits on this seat

    /** Runs on a game thread and leaves it there; the test says when it must have come back. */
    private static Thread gameThread(Runnable r) {
        Thread t = new Thread(r, "Game test");
        t.setDaemon(true);
        t.start();
        return t;
    }

    private static void until(String what, BooleanSupplier done) {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
        }
        assertTrue(done.getAsBoolean(), what);
    }

    private static void comesBack(Thread t) {
        try {
            t.join(10_000);
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
        assertFalse(t.isAlive(), "the game thread is stuck");
    }

    /** The game thread asks for Lightning Bolt's target and waits. */
    private static Thread choosingATarget(Table t, List<Object> out) {
        SpellAbility bolt = add("Lightning Bolt", t.me, ZoneType.Hand).getFirstSpellAbility();
        bolt.setActivatingPlayer(t.me);
        Thread g = gameThread(() -> {
            try {
                out.add(t.controller.chooseTargetsFor(bolt));
            } catch (Throwable e) {
                out.add(e);
            }
        });
        until("no target was asked for", () -> t.controller.getInputQueue().getInput() instanceof InputSelectTargets
                && g.getState() == Thread.State.WAITING);
        return g;
    }

    @Test
    public void endingTheMatchLetsGoOfATargetChoice() {
        Table t = new Table(3);
        List<Object> out = new CopyOnWriteArrayList<>();
        Thread g = choosingATarget(t, out);
        t.session.endForHost();
        comesBack(g);
        assertTrue(t.game.isGameOver());
        assertEquals(out, List.of(false));
    }

    @Test
    public void concedingLetsGoOfATargetChoice() {
        Table t = new Table(3);
        List<Object> out = new CopyOnWriteArrayList<>();
        Thread g = choosingATarget(t, out);
        t.session.onClientMessage(client("concede"));
        comesBack(g);
        assertEquals(out, List.of(false));
        until("the game goes on without a human", t.game::isGameOver);
    }

    private static Thread asking(Table t, List<Object> out) {
        Thread g = gameThread(() -> {
            for (int i = 0; i < 2; i++) { // the engine may well ask more before it sees that the game is over
                out.add(t.session.confirm(null, "Again?", true, List.of("Yes", "No")));
            }
        });
        until("nothing was asked", () -> t.last("ask") != null && g.getState() == Thread.State.WAITING);
        return g;
    }

    @Test
    public void endingTheMatchLetsGoOfAnOpenQuestion() {
        Table t = new Table(3);
        List<Object> out = new CopyOnWriteArrayList<>();
        Thread g = asking(t, out);
        t.session.endForHost();
        comesBack(g);
        assertTrue(t.game.isGameOver());
        assertEquals(out.size(), 2);
    }

    @Test
    public void anEndAskedForWhileTheGameRunsComesWithItsNextQuestion() {
        Table t = new Table(3);
        t.session.endForHost();
        assertFalse(t.game.isGameOver(), "not while the game thread runs");
        Thread g = gameThread(() -> t.session.confirm(null, "Sure?", true, List.of("Yes", "No")));
        comesBack(g);
        assertTrue(t.game.isGameOver());
    }

    @Test
    public void concedingLetsGoOfAnOpenQuestion() {
        Table t = new Table(3);
        List<Object> out = new CopyOnWriteArrayList<>();
        Thread g = asking(t, out);
        t.session.onClientMessage(client("concede"));
        comesBack(g);
        assertTrue(t.game.isGameOver());
        assertEquals(out.size(), 2);
    }

    // ------------------------------------------------------------------ board facts in combat

    /** Whether the card's last DTO before message {@code end} says it can't be blocked (a board fact). */
    private static boolean saysUnblockable(Table t, Card c, int end) {
        boolean says = false;
        for (JsonObject m : t.sent.subList(0, end)) {
            if (m.get("t").getAsString().equals("state") && m.has("cards")) {
                for (JsonElement e : m.getAsJsonArray("cards")) {
                    if (e.getAsJsonObject().get("id").getAsInt() == c.getId()) {
                        says = e.getAsJsonObject().get("keywords").toString().contains("t be blocked");
                    }
                }
            }
        }
        return says;
    }

    private static void step(Table t, PhaseType phase) {
        onGameThread(() -> {
            t.game.getPhaseHandler().devModeSet(phase, t.ann, false);
            t.game.fireEvent(new GameEventTurnPhase(t.ann, phase, ""));
        });
    }

    @Test
    public void aCombatStepReadsTheBoardFactsBeforeItSends() {
        Table t = new Table(2);
        decision(t);
        Card warrior = add("Phantom Warrior", t.ann, ZoneType.Battlefield);
        add("Island", t.me, ZoneType.Battlefield); // the mana assist changes, so the step sends at once
        int from = t.sent.size();
        step(t, PhaseType.COMBAT_BEGIN);
        int assist = from;
        while (assist < t.sent.size() && !t.sent.get(assist).get("t").getAsString().equals("assist")) {
            assist++;
        }
        assertTrue(assist < t.sent.size(), "no assist was sent");
        assertTrue(saysUnblockable(t, warrior, assist), "the state before the assist has the old facts");
    }

    @Test
    public void aCombatStepSendsNewFactsWhenNoAssistChanged() throws InterruptedException {
        Table t = new Table(2);
        decision(t);
        Card warrior = add("Phantom Warrior", t.ann, ZoneType.Battlefield);
        t.session.flush();
        assertFalse(saysUnblockable(t, warrior, t.sent.size()), "not read yet");
        int from = t.sent.size();
        step(t, PhaseType.COMBAT_BEGIN);
        for (int i = 0; i < 100 && !saysUnblockable(t, warrior, t.sent.size()); i++) {
            Thread.sleep(20); // the state goes out with the next flush
        }
        assertTrue(saysUnblockable(t, warrior, t.sent.size()));
        assertFalse(t.sent.subList(from, t.sent.size()).stream().anyMatch(m -> m.get("t").getAsString().equals("assist")));
    }

    // ------------------------------------------------------------------ scry

    private static final List<String> LIBRARY = List.of("Island", "Opt", "Forest", "Shock", "Swamp", "Duress", "Plains", "Grizzly Bears");

    private static CardCollection library(Table t, int n) {
        for (String name : LIBRARY.subList(0, n)) {
            add(name, t.me, ZoneType.Library);
        }
        return new CardCollection(t.me.getCardsIn(ZoneType.Library));
    }

    private static ImmutablePair<CardCollection, CardCollection> scry(Table t, CardCollection cards) {
        List<ImmutablePair<CardCollection, CardCollection>> out = new ArrayList<>();
        onGameThread(() -> out.add(t.controller.arrangeForScry(cards)));
        return out.get(0);
    }

    private static JsonArray ids(Card... cards) {
        JsonArray a = new JsonArray();
        for (Card c : cards) {
            a.add(c.getId());
        }
        return a;
    }

    private static JsonObject arranged(JsonArray top, JsonArray bottom) {
        JsonObject o = new JsonObject();
        o.add("top", top);
        o.add("bottom", bottom);
        return o;
    }

    @Test
    public void aScrySendsOnlyTheCardsYouLookAt() {
        Table t = new Table(2);
        CardCollection lib = library(t, 8);
        t.answers = m -> arranged(ids(), ids(lib.get(0), lib.get(1)));
        scry(t, new CardCollection(lib.subList(0, 2)));
        JsonObject ask = t.last("ask");
        assertEquals(ask.get("kind").getAsString(), "arrange");
        assertEquals(ask.getAsJsonArray("cardIds"), ids(lib.get(0), lib.get(1)));
        assertEquals(ask.getAsJsonArray("manipulableIds"), ids(lib.get(0), lib.get(1)));
        assertEquals(ask.get("rest").getAsInt(), 6);
        // ids stay with a card as it changes zones, so not even a nameless one may show where it is in the library
        Set<Integer> hidden = new HashSet<>();
        lib.subList(2, 8).forEach(c -> hidden.add(c.getId()));
        for (JsonObject m : t.sent) {
            if (m.has("cards")) {
                for (JsonElement c : m.getAsJsonArray("cards")) {
                    assertFalse(hidden.contains(c.getAsJsonObject().get("id").getAsInt()), "a state holds " + c);
                }
            }
        }
    }

    @Test
    public void aScryPutsCardsWhereYouSay() {
        Table t = new Table(2);
        CardCollection lib = library(t, 8);
        CardCollection three = new CardCollection(lib.subList(0, 3));
        t.answers = m -> arranged(ids(lib.get(2)), ids(lib.get(1), lib.get(0)));
        ImmutablePair<CardCollection, CardCollection> got = scry(t, new CardCollection(three));
        assertEquals(List.copyOf(got.getLeft()), List.of(lib.get(2)));
        assertEquals(List.copyOf(got.getRight()), List.of(lib.get(1), lib.get(0)));
    }

    @Test
    public void aScryAnswerThatIsNotThoseCardsLeavesThemOnTop() {
        for (int i = 0; i < 4; i++) {
            Table t = new Table(2);
            CardCollection lib = library(t, 8);
            JsonElement[] bad = {
                arranged(ids(lib.get(0)), ids()), // one missing
                arranged(ids(lib.get(0)), ids(lib.get(1), lib.get(5))), // one it wasn't shown
                arranged(ids(lib.get(0)), ids(lib.get(0))), // one twice
                ids(lib.get(0), lib.get(1)), // the old answer, a plain list
            };
            JsonElement answer = bad[i];
            t.answers = m -> answer;
            ImmutablePair<CardCollection, CardCollection> got = scry(t, new CardCollection(lib.subList(0, 2)));
            assertEquals(List.copyOf(got.getLeft()), List.of(lib.get(0), lib.get(1)), answer.toString());
            assertTrue(got.getRight().isEmpty(), answer.toString());
        }
    }

    @Test
    public void aScryOfTheWholeLibraryHasNoRest() {
        Table t = new Table(2);
        CardCollection lib = library(t, 2);
        t.answers = m -> arranged(ids(lib.get(1)), ids(lib.get(0)));
        ImmutablePair<CardCollection, CardCollection> got = scry(t, new CardCollection(lib));
        assertEquals(t.last("ask").get("rest").getAsInt(), 0);
        assertEquals(List.copyOf(got.getLeft()), List.of(lib.get(1), lib.get(0)), "all of it, in the new order");
    }

    // ---------------------------------------------------------------- the state while the game changes it

    private static void log(Table t, String message) {
        t.game.getGameLog().add(GameLogEntryType.INFORMATION, message);
    }

    /** The log as the client keeps it (store.ts nextLog). */
    private static List<String> clientLog(Table t) {
        List<String> log = new ArrayList<>();
        for (JsonObject m : t.sent) {
            if (!"state".equals(m.get("t").getAsString())) {
                continue;
            }
            if (m.has("logReset")) {
                log.clear();
            }
            if (m.has("logAppend")) {
                m.getAsJsonArray("logAppend").forEach(e -> log.add(e.getAsJsonObject().get("message").getAsString()));
            }
        }
        return log;
    }

    private static List<String> gameLog(Table t) {
        return t.game.getGameLog().getAllEntries().stream().map(GameLogEntry::message).toList();
    }

    @Test
    public void aLogCutShortComesWithAFullState() {
        // the engine cuts the log before anyone says the game was rewound, and a watcher is never told
        Table t = new Table(2);
        log(t, "kept");
        int size = t.game.getGameLog().size();
        log(t, "taken back");
        t.session.flush();
        t.game.getGameLog().truncateTo(size);
        t.session.flush();
        JsonObject m = t.last("state");
        assertTrue(m.get("full").getAsBoolean() && m.has("logReset"), m.toString());
        assertEquals(clientLog(t), gameLog(t));
    }

    @Test
    public void aLogCutAndGrownAgainBetweenStatesIsSentWhole() {
        // an AI's cast taken back: its lines go and "was taken back" comes, all before the next state
        for (int more = 1; more <= 2; more++) {
            Table t = new Table(2);
            log(t, "kept");
            int size = t.game.getGameLog().size();
            log(t, "taken back");
            t.session.flush();
            t.game.getGameLog().truncateTo(size);
            for (int i = 0; i < more; i++) {
                log(t, "new " + i);
            }
            t.session.flush();
            assertEquals(clientLog(t), gameLog(t));
            assertTrue(t.last("state").get("full").getAsBoolean());
        }
    }

    @Test
    public void aStateBetweenTheCutAndTheGrowthLeavesTheRightLog() {
        // the flush runs on its own thread, so it can see the log cut but not grown yet: whole then, and appended after
        Table t = new Table(2);
        log(t, "kept");
        int size = t.game.getGameLog().size();
        log(t, "taken back");
        t.session.flush();
        t.game.getGameLog().truncateTo(size);
        t.session.flush();
        assertTrue(t.last("state").get("full").getAsBoolean());
        assertEquals(clientLog(t), gameLog(t));
        log(t, "new");
        t.session.flush();
        assertFalse(t.last("state").get("full").getAsBoolean());
        assertEquals(clientLog(t), gameLog(t));
    }

    @Test
    public void aLogThatOnlyGrowsIsAppended() {
        Table t = new Table(2);
        log(t, "one");
        t.session.flush();
        log(t, "two");
        t.session.flush();
        JsonObject m = t.last("state");
        assertFalse(m.get("full").getAsBoolean() || m.has("logReset"), m.toString());
        assertEquals(m.getAsJsonArray("logAppend").size(), 1);
        assertEquals(clientLog(t), gameLog(t));
    }

    @Test
    public void aStateReadWhileCardsMoveAgreesWithItself() throws InterruptedException {
        // the flush runs on its own thread: the hand it counts, lists and sends the cards of must be one hand
        Table t = new Table(2);
        PlayerZone hand = t.me.getZone(ZoneType.Hand);
        CardCollection cards = new CardCollection();
        for (int i = 0; i < 3; i++) {
            cards.add(add("Shock", t.me, ZoneType.Hand));
        }
        AtomicBoolean done = new AtomicBoolean();
        Thread game = new Thread(() -> {
            for (int i = 0; !done.get(); i++) {
                hand.setCards(cards.subList(0, i % 4)); // tells the view
            }
        }, "cards moving");
        game.start();
        try {
            for (int i = 0; i < 3000; i++) {
                t.session.flush();
            }
        } finally {
            done.set(true);
            game.join();
        }
        Set<Integer> known = new HashSet<>();
        int wrong = 0;
        String first = null;
        for (JsonObject m : t.sent) {
            if (!"state".equals(m.get("t").getAsString())) {
                continue;
            }
            if (m.get("full").getAsBoolean()) {
                known.clear();
            }
            if (m.has("cards")) {
                m.getAsJsonArray("cards").forEach(c -> known.add(c.getAsJsonObject().get("id").getAsInt()));
            }
            if (m.has("removedCards")) {
                m.getAsJsonArray("removedCards").forEach(id -> known.remove(id.getAsInt()));
            }
            if (!m.has("players")) {
                continue;
            }
            for (JsonElement e : m.getAsJsonArray("players")) {
                JsonObject p = e.getAsJsonObject();
                JsonArray ids = p.getAsJsonObject("zones").getAsJsonArray("hand");
                boolean ok = p.get("handCount").getAsInt() == ids.size();
                for (JsonElement id : ids) {
                    ok &= known.contains(id.getAsInt());
                }
                if (!ok) {
                    wrong++;
                    first = first == null ? "handCount " + p.get("handCount") + ", hand " + ids + ", known " + known : first;
                }
            }
        }
        assertEquals(wrong, 0, "states that disagree with themselves, the first: " + first);
    }
}
