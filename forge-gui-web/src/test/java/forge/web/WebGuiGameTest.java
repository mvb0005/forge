package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertNull;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Function;

import org.apache.commons.lang3.tuple.ImmutablePair;
import org.testng.annotations.BeforeClass;
import org.testng.annotations.DataProvider;
import org.testng.annotations.Test;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import forge.StaticData;
import forge.ai.LobbyPlayerAi;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameLogEntry;
import forge.game.GameLogEntryType;
import forge.game.GameObject;
import forge.game.GameRules;
import forge.game.GameStage;
import forge.game.GameState;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.card.CardCollection;
import forge.game.card.CounterEnumType;
import forge.game.event.GameEventPlayerPriority;
import forge.game.event.GameEventTurnPhase;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.trigger.TriggerHandler;
import forge.game.trigger.WrappedAbility;
import forge.game.undo.GameHistory;
import forge.game.undo.GameMemento;
import forge.game.zone.PlayerZone;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.HostedMatch;
import forge.gamemodes.match.input.InputConfirm;
import forge.gamemodes.match.input.InputPassPriority;
import forge.gamemodes.match.input.InputSelectTargets;
import forge.gui.GuiBase;
import forge.gui.control.FControlGamePlayback;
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

    // ------------------------------------------------------------------ the pause when a stack item is passed on silently

    /** Main 1 of Ann's turn with this many of her Shocks (at herself) on the stack. */
    private static Table shocks(int n) {
        Table t = new Table(2);
        t.game.getPhaseHandler().devModeSet(PhaseType.MAIN1, t.ann);
        t.session.openView(null);
        for (int i = 0; i < n; i++) {
            cast(t.game, t.ann, "Shock", t.ann);
        }
        return t;
    }

    private static void yieldUntil(Table t, String kind) {
        JsonObject yield = client("yield");
        yield.addProperty("kind", kind);
        t.session.onClientMessage(yield);
    }

    /** The seat gets priority and passes without being asked (game thread). */
    private static void passed(Table t) {
        t.game.fireEvent(new GameEventPlayerPriority(t.ann.getView(), PhaseType.MAIN1, t.me.getView()));
        assertNull(t.controller.chooseSpellAbilityToPlay());
    }

    private static final long FULL = FControlGamePlayback.resolveDelay;
    private static final long SHORT = StackPace.SHORT_MS;

    /** Everyone passes until the stack is empty: the pause before each item, the engine's own or the seat's short one. */
    private static List<Long> pauses(Table t) {
        List<Long> out = new ArrayList<>();
        t.session.pace.pause = out::add; // the short ones aren't waited out here
        onGameThread(() -> {
            while (!t.game.getStack().isEmpty()) {
                int before = out.size();
                passed(t);
                if (!t.controller.getYieldController().getBoolPref(FPref.YIELD_SKIP_RESOLVE_DELAY)) {
                    out.add(FULL);
                }
                assertEquals(out.size(), before + 1, "one pause an item");
                t.game.getStack().resolveStack();
            }
        });
        return out;
    }

    @Test
    public void theFirstItemsOfAStackYieldTakeTheEnginesPauseTheRestAShortOne() {
        Table t = shocks(7);
        yieldUntil(t, "stack");
        long from = System.nanoTime();
        assertEquals(pauses(t), List.of(FULL, FULL, FULL, SHORT, SHORT, SHORT, SHORT));
        long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - from);
        assertTrue(ms >= 3 * FULL, "the engine's three pauses are real: " + ms + " ms");
        assertFalse(FModel.getPreferences().getPrefBoolean(FPref.YIELD_SKIP_RESOLVE_DELAY), "the shared preference is left alone");
    }

    @Test
    public void aSingleItemKeepsItsPauseEachTime() {
        Table t = shocks(1);
        yieldUntil(t, "turn");
        for (int i = 0; i < 5; i++) {
            assertEquals(pauses(t), List.of(FULL), "stack " + i);
            onGameThread(() -> passed(t)); // the empty stack, between them
            cast(t.game, t.ann, "Shock", t.ann);
        }
    }

    @Test
    public void withNothingToDoTheRestOfTheStackIsShortToo() {
        Table t = shocks(5);
        t.controller.getYieldController().setPref(FPref.YIELD_AUTO_PASS_NO_ACTIONS, "true");
        assertEquals(pauses(t), List.of(FULL, FULL, FULL, SHORT, SHORT));
    }

    @Test
    public void aResponseStartsThePaceAgain() {
        Table t = shocks(6);
        yieldUntil(t, "stack");
        List<Long> out = new ArrayList<>();
        t.session.pace.pause = out::add;
        onGameThread(() -> {
            for (int i = 0; i < 4; i++) {
                passed(t);
                t.game.getStack().resolveStack();
            }
        });
        assertEquals(out, List.of(SHORT), "the fourth");
        onGameThread(() -> t.game.fireEvent(new GameEventPlayerPriority(t.ann.getView(), PhaseType.MAIN1, t.ann.getView())));
        cast(t.game, t.ann, "Shock", t.ann);
        assertEquals(pauses(t), List.of(FULL, FULL, FULL));
    }

    @Test
    public void aStackThatEmptiesStartsThePaceAgainThoughTheSeatNeverSawItEmpty() {
        Table t = shocks(4);
        add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bear = bears(t, 1);
        yieldUntil(t, "turn");
        assertEquals(pauses(t), List.of(FULL, FULL, FULL, SHORT));
        List<Long> out = new ArrayList<>();
        t.session.pace.pause = out::add;
        onGameThread(() -> {
            GameEventPlayerPriority anns = new GameEventPlayerPriority(t.ann.getView(), PhaseType.MAIN1, t.ann.getView());
            t.game.fireEvent(anns); // the active player is first with the empty stack, and does something that triggers
            tapAllHere(t, bear);
            assertTrue(t.game.getStack().peek().isTrigger());
            t.game.fireEvent(anns);
            passed(t);
        });
        assertEquals(out, List.of());
        assertFalse(t.controller.getYieldController().getBoolPref(FPref.YIELD_SKIP_RESOLVE_DELAY), "a lone trigger keeps the engine's pause");
    }

    @Test
    public void beingAskedStartsThePaceAgain() {
        StackPace pace = new StackPace();
        List<Long> out = new ArrayList<>();
        pace.pause = out::add;
        for (int i = 0; i < StackPace.FULL; i++) {
            assertFalse(pace.priority(false));
            pace.passed();
        }
        assertTrue(pace.priority(false), "the engine's pause is skipped");
        assertEquals(out, List.of(), "and nothing waits before a prompt"); // asked here: no passed()
        assertFalse(pace.priority(false), "back to the engine's");
        pace.passed();
        pace.passed(); // "waiting for …" shown for another reason
        assertFalse(pace.priority(false));
        assertEquals(out, List.of());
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

    // ------------------------------------------------------------------ the ids of a deck's cards

    /** Card names by id, as a new game hands the ids out for this deck. */
    private static Map<Integer, String> idsOf(Deck deck) throws ReflectiveOperationException {
        List<RegisteredPlayer> regs = List.of(new RegisteredPlayer(deck).setPlayer(new LobbyPlayerAi("Ann", null)),
                new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerAi("Ben", null)));
        GameRules rules = new GameRules(GameType.Constructed);
        Match match = new Match(rules, regs, "Test");
        Game game = match.createGame();
        java.lang.reflect.Method deal = Match.class.getDeclaredMethod("prepareAllZones", Game.class);
        deal.setAccessible(true);
        deal.invoke(match, game);
        Map<Integer, String> out = new java.util.TreeMap<>();
        game.getPlayers().get(0).getCardsIn(ZoneType.Library).forEach(c -> out.put(c.getId(), c.getName()));
        return out;
    }

    /** Everyone is sent the ids of a hidden hand: they must not say which card of a known list each is. */
    @Test
    public void aDecksCardsHaveOtherIdsInEveryGame() throws ReflectiveOperationException {
        Deck deck = new Deck();
        for (String name : LIBRARY) {
            if (FModel.getMagicDb().getCommonCards().getCard(name) == null) {
                StaticData.instance().attemptToLoadCard(name);
            }
            deck.getMain().add(FModel.getMagicDb().getCommonCards().getCard(name), 3);
        }
        Set<Map<Integer, String>> seen = new HashSet<>();
        for (int i = 0; i < 5; i++) {
            Map<Integer, String> ids = idsOf(deck);
            assertEquals(ids.size(), 24);
            seen.add(ids);
        }
        assertEquals(seen.size(), 5, "the same ids for the same cards again");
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

    // ------------------------------------------------------------------ always yes, always no to a "you may" trigger

    /** Taps the creatures, as an attack does, and puts what that triggers on the stack (game thread). */
    private static void tapAll(Table t, List<Card> creatures) {
        onGameThread(() -> tapAllHere(t, creatures));
    }

    private static void tapAllHere(Table t, List<Card> creatures) {
        t.answers = m -> { // the engine asks for the order of what goes on the stack together: as it comes
            JsonArray a = new JsonArray();
            m.getAsJsonArray("items").forEach(i -> a.add(i.getAsJsonObject().get("i")));
            return a;
        };
        t.game.getTriggerHandler().resetActiveTriggers();
        for (Card c : creatures) {
            c.untap();
            c.tap(true, null, t.me);
        }
        t.game.getTriggerHandler().runWaitingTriggers();
        t.game.getStack().addAllTriggeredAbilitiesToStack();
    }

    private static List<Card> bears(Table t, int n) {
        List<Card> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            out.add(add("Grizzly Bears", t.me, ZoneType.Battlefield));
        }
        return out;
    }

    /** Resolves the whole stack on a game thread, answering each optional trigger; returns how many were asked about. */
    private static int resolveAll(Table t, String... answers) {
        int from = t.sent.size();
        Thread g = gameThread(() -> {
            while (!t.game.getStack().isEmpty()) {
                t.game.getStack().resolveStack();
            }
        });
        int asked = 0;
        for (int i = from; g.isAlive() || i < t.sent.size();) {
            if (i >= t.sent.size()) {
                Thread.onSpinWait();
                continue;
            }
            JsonObject m = t.sent.get(i++);
            if (!m.get("t").getAsString().equals("buttons") || !m.has("trigger")) {
                continue;
            }
            assertTrue(asked < answers.length, "asked once more than expected: " + m);
            until("the game to wait", () -> g.getState() == Thread.State.WAITING);
            String a = answers[asked++];
            t.session.onClientMessage(a.equals("ok") || a.equals("cancel") ? client(a) : always(m.get("trigger").getAsInt(), a));
        }
        comesBack(g);
        assertEquals(asked, answers.length, "questions");
        return asked;
    }

    private static JsonObject always(int id, String answer) {
        JsonObject m = client("trigger");
        m.addProperty("id", id);
        m.addProperty("answer", answer);
        return m;
    }

    private static int quests(Card c) {
        return c.getCounters(CounterEnumType.QUEST);
    }

    private static JsonArray remembered(Table t) {
        return t.last("triggers").getAsJsonArray("always");
    }

    @Test
    public void anOptionalTriggerAsksEachTime() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        tapAll(t, bears(t, 3));
        assertEquals(t.game.getStack().size(), 3);
        resolveAll(t, "ok", "cancel", "ok");
        assertEquals(quests(quest), 2);
        assertEquals(t.last("triggers"), null, "nothing was asked to be remembered");
    }

    @Test
    public void alwaysYesAnswersTheOnesAlreadyOnTheStackToo() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 14);
        tapAll(t, bears);
        assertEquals(t.game.getStack().size(), 14);
        resolveAll(t, "yes");
        assertEquals(quests(quest), 14);
        tapAll(t, bears);
        resolveAll(t); // and the next attack's
        assertEquals(quests(quest), 28);
        JsonObject a = remembered(t).get(0).getAsJsonObject();
        assertEquals(a.get("card").getAsString(), "Quest for Renewal");
        assertTrue(a.get("yes").getAsBoolean());
        assertTrue(a.get("text").getAsString().contains("you may put a quest counter"), a.toString());
        assertEquals(a.getAsJsonArray("cardIds"), ids(quest));
    }

    @Test
    public void alwaysNoDeclinesThemAll() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        tapAll(t, bears(t, 5));
        resolveAll(t, "ok", "no");
        assertEquals(quests(quest), 1);
        assertFalse(remembered(t).get(0).getAsJsonObject().get("yes").getAsBoolean());
    }

    @Test
    public void askAgainAsksAgain() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 2);
        tapAll(t, bears);
        resolveAll(t, "yes");
        t.session.onClientMessage(always(remembered(t).get(0).getAsJsonObject().get("id").getAsInt(), "ask"));
        assertEquals(remembered(t).size(), 0);
        tapAll(t, bears);
        resolveAll(t, "cancel", "cancel");
        assertEquals(quests(quest), 2);
    }

    @Test
    public void alwaysIsPerAbilityAndCoversEveryCopyOfIt() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        Card copy = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 2);
        tapAll(t, bears);
        assertEquals(t.game.getStack().size(), 4);
        resolveAll(t, "yes");
        assertEquals(quests(quest) + quests(copy), 4);
        // another "you may": Fungal Behemoth's still asks
        Card behemoth = behemoth(t, 2); // the last one would trigger suspend too
        int from = t.sent.size();
        removeTimeCounter(t, behemoth, bears.get(0));
        resolveAll(t, "ok");
        assertEquals(bears.get(0).getCounters(CounterEnumType.P1P1), 1);
        assertTrue(t.sent.size() > from);
        decision(t);
        Set<Integer> marked = new HashSet<>();
        remembered(t).get(0).getAsJsonObject().getAsJsonArray("cardIds").forEach(i -> marked.add(i.getAsInt()));
        assertEquals(marked, Set.of(quest.getId(), copy.getId()));
    }

    private static long asks(Table t) {
        return t.sent.stream().filter(m -> m.get("t").getAsString().equals("ask")).count();
    }

    @Test
    public void triggersOfOneAbilityThatIgnoreWhatTriggeredThemArentOrdered() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 6);
        bears.add(add("Hill Giant", t.me, ZoneType.Battlefield));
        tapAll(t, bears);
        assertEquals(t.game.getStack().size(), 7);
        assertEquals(asks(t), 0, "nothing to order");
        resolveAll(t, "yes");
        assertEquals(quests(quest), 7);
        // a second one's are other abilities: they're ordered as ever
        add("Quest for Renewal", t.me, ZoneType.Battlefield);
        tapAll(t, bears);
        assertEquals(asks(t), 1);
        assertEquals(t.last("ask").getAsJsonArray("items").size(), 14);
    }

    @DataProvider
    public Object[][] tapTriggers() {
        String counter = "DB$ PutCounter | Defined$ Self | CounterType$ QUEST | CounterNum$ ";
        return new Object[][] {
            // the trigger's own params, its effect, a value or a second effect, whether the order is asked
            {"", counter + "1", "", false},
            {"", counter + "1 | SubAbility$ DBMore", "DB$ GainLife | Defined$ You | LifeAmount$ 1", false},
            {"", counter + "1 | SubAbility$ DBMore", "DB$ GainLife | Defined$ TriggeredCardController | LifeAmount$ 1", true},
            {"", "DB$ PutCounter | Defined$ TriggeredCardLKICopy | CounterType$ P1P1 | CounterNum$ 1", "", true},
            {"", counter + "DBMore", "TriggeredCard$CardPower", true},
            {"", counter + "DBMore", "Count$xPaid", true},
            {"", "DB$ PutCounter | ValidTgts$ Creature | CounterType$ P1P1 | CounterNum$ 1", "", true},
            {"", "DB$ Untap | Defined$ Self", "", true}, // not one of the simple effects
            {" | OptionalDecider$ TriggeredCardController", counter + "1", "", true},
            {" | OrderDuplicates$ True", counter + "1", "", true},
        };
    }

    @Test(dataProvider = "tapTriggers")
    public void triggersAreOrderedWhenTheirCauseMayMatter(String params, String effect, String more, boolean ordered) {
        Table t = new Table(2);
        Card host = add("Glorious Anthem", t.me, ZoneType.Battlefield);
        host.setSVar("TrigEffect", effect);
        if (!more.isEmpty()) {
            host.setSVar("DBMore", more);
        }
        host.addTrigger(TriggerHandler.parseTrigger("Mode$ Taps | ValidCard$ Creature.YouCtrl | Execute$ TrigEffect | TriggerZones$ Battlefield"
                + params + " | TriggerDescription$ Whenever a creature you control becomes tapped, do it.", host, true));
        List<Card> creatures = List.of(add("Grizzly Bears", t.me, ZoneType.Battlefield), add("Hill Giant", t.me, ZoneType.Battlefield));
        Thread g = gameThread(() -> tapAllHere(t, creatures));
        until("the triggers to be on the stack, or a target asked for", () -> !g.isAlive()
                || t.controller.getInputQueue().getInput() instanceof InputSelectTargets && g.getState() == Thread.State.WAITING);
        assertEquals(asks(t), ordered ? 1 : 0, effect);
        if (effect.contains("ValidTgts")) {
            assertTrue(g.isAlive(), "the first one's target");
        } else {
            comesBack(g);
            assertEquals(t.game.getStack().size(), 2);
        }
    }

    private static Card behemoth(Table t, int time) {
        Card c = add("Fungal Behemoth", t.me, ZoneType.Exile);
        c.setCounters(CounterEnumType.TIME, time);
        return c;
    }

    /** Its trigger goes on the stack: it asks for a target, and gets this one. */
    private static void removeTimeCounter(Table t, Card behemoth, Card target) {
        Thread g = gameThread(() -> {
            t.game.getTriggerHandler().resetActiveTriggers();
            behemoth.subtractCounter(CounterEnumType.TIME, 1, t.me);
            t.game.getTriggerHandler().runWaitingTriggers();
            t.game.getStack().addAllTriggeredAbilitiesToStack();
        });
        until("no target was asked for", () -> t.controller.getInputQueue().getInput() instanceof InputSelectTargets
                && g.getState() == Thread.State.WAITING);
        assertFalse(t.last("buttons").has("trigger"), "choosing a target isn't the trigger's yes or no");
        JsonObject click = client("selectCard");
        click.addProperty("cardId", target.getId());
        click.addProperty("shift", false);
        click.addProperty("button", 1);
        t.session.onClientMessage(click);
        if (t.controller.getInputQueue().getInput() instanceof InputSelectTargets) {
            t.session.onClientMessage(client("ok"));
        }
        comesBack(g);
        assertEquals(t.game.getStack().size(), 1);
    }

    @Test
    public void aTargetIsStillAskedForWithAlwaysYes() {
        Table t = new Table(2);
        Card behemoth = behemoth(t, 3);
        List<Card> bears = bears(t, 2);
        removeTimeCounter(t, behemoth, bears.get(0));
        resolveAll(t, "yes");
        removeTimeCounter(t, behemoth, bears.get(1));
        resolveAll(t);
        assertEquals(bears.get(0).getCounters(CounterEnumType.P1P1), 1);
        assertEquals(bears.get(1).getCounters(CounterEnumType.P1P1), 1);
        decision(t);
        assertEquals(remembered(t).get(0).getAsJsonObject().getAsJsonArray("cardIds"), ids(behemoth), "found in exile");
    }

    @Test
    public void anAnswerForAnotherTriggerIsRefused() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        tapAll(t, bears(t, 1));
        Thread g = gameThread(() -> t.game.getStack().resolveStack());
        until("nothing was asked", () -> t.last("buttons") != null && t.last("buttons").has("trigger") && g.getState() == Thread.State.WAITING);
        int id = t.last("buttons").get("trigger").getAsInt();
        t.session.onClientMessage(always(id + 1, "yes"));
        t.session.onClientMessage(always(id, "perhaps"));
        assertTrue(t.controller.getInputQueue().getInput() instanceof InputConfirm, "still asking");
        assertEquals(t.last("notice").get("level").getAsString(), "flash");
        t.session.onClientMessage(client("cancel"));
        comesBack(g);
        t.session.onClientMessage(always(id, "yes")); // late: nothing is asked now
        assertEquals(quests(quest), 0);
        assertEquals(t.last("triggers"), null);
        tapAll(t, List.of(add("Grizzly Bears", t.me, ZoneType.Battlefield)));
        resolveAll(t, "cancel");
    }

    @Test
    public void thePassButtonSaysWhereItLeadsOnlyWithAnEmptyStack() {
        Table t = new Table(2);
        Thread g = gameThread(() -> new InputPassPriority(t.controller).showAndWait());
        until("no priority", () -> t.last("buttons") != null && g.getState() == Thread.State.WAITING);
        assertEquals(t.last("buttons").get("next").getAsString(), "COMBAT_BEGIN");
        t.session.onClientMessage(client("ok"));
        comesBack(g);

        cast(t.game, t.ann, "Lightning Bolt", t.me);
        t.sent.clear();
        Thread again = gameThread(() -> new InputPassPriority(t.controller).showAndWait());
        until("no priority", () -> t.last("buttons") != null && again.getState() == Thread.State.WAITING);
        assertEquals(t.last("buttons").getAsJsonObject("ok").get("label").getAsString(), "OK");
        assertFalse(t.last("buttons").has("next"));
        t.session.onClientMessage(client("ok"));
        comesBack(again);
    }

    @Test
    public void anotherYesOrNoIsNoOptionalTrigger() {
        Table t = new Table(2);
        add("Quest for Renewal", t.me, ZoneType.Battlefield);
        tapAll(t, bears(t, 1));
        SpellAbilityStackInstance top = t.game.getStack().peek();
        SpellAbility inner = ((WrappedAbility) top.getSpellAbility()).getWrappedAbility();
        // an effect's own question, while that trigger resolves
        Thread g = gameThread(() -> InputConfirm.confirm(t.controller, inner, "Do it?"));
        until("nothing was asked", () -> t.last("prompt") != null && t.last("prompt").get("message").getAsString().equals("Do it?")
                && g.getState() == Thread.State.WAITING);
        assertEquals(t.last("buttons").getAsJsonObject("ok").get("label").getAsString(), "Yes");
        assertFalse(t.last("buttons").has("trigger"));
        assertFalse(t.last("buttons").has("next"));
        t.session.onClientMessage(client("ok"));
        comesBack(g);
    }

    @Test
    public void aReconnectStillHasTheQuestionAndWhatWasRemembered() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 2);
        tapAll(t, bears);
        Thread g = gameThread(() -> t.game.getStack().resolveStack());
        until("nothing was asked", () -> t.last("buttons") != null && t.last("buttons").has("trigger") && g.getState() == Thread.State.WAITING);
        JsonElement id = t.last("buttons").get("trigger");
        t.sent.clear();
        t.session.onConnect(t);
        assertEquals(t.last("buttons").get("trigger"), id);
        assertEquals(t.last("triggers"), null);
        t.session.onClientMessage(always(id.getAsInt(), "yes"));
        comesBack(g);
        JsonObject before = t.last("triggers");
        t.sent.clear();
        t.session.onConnect(t);
        assertEquals(t.last("triggers"), before);
        resolveAll(t);
        assertEquals(quests(quest), 2);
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

    // ------------------------------------------------------------------ undo

    private static void sameState(GameMemento now, GameMemento then, String where) {
        assertEquals(then.diff(now).toString(), "[]", where);
        assertEquals(now.diff(then).toString(), "[]", where);
    }

    private static String board(Game g) {
        GameState s = new GameState();
        s.initFromGame(g);
        return s + "stack " + g.getStack().size();
    }

    /** One thing of each kind that a rewind has to take back: life, zones, taps, the stack. */
    private static void somethingHappens(Table t, int i) {
        switch (i % 4) {
            case 0 -> t.me.setLife(t.me.getLife() - 1, null);
            case 1 -> add("Grizzly Bears", t.me, ZoneType.Battlefield).setTapped(true);
            case 2 -> cast(t.game, t.me, "Lightning Bolt", t.ann);
            default -> t.game.getAction().moveToGraveyard(add("Sol Ring", t.ann, ZoneType.Battlefield), null);
        }
        t.game.getGameLog().add(GameLogEntryType.INFORMATION, "Thing " + i);
    }

    @Test
    public void aRewindPutsBackTheBoardOfThePoint() {
        Table t = new Table(4);
        GameHistory h = t.game.getUndoManager().history();
        onGameThread(() -> {
            List<String> then = new ArrayList<>();
            for (int i = 0; i < 12; i++) {
                somethingHappens(t, i);
                h.atPriority(t.game);
                then.add(board(t.game));
                assertEquals(h.points().size(), i + 1);
            }
            List<GameHistory.Point> points = h.points();
            for (int back : new int[] {10, 7, 3}) {
                h.request(points.get(back).id());
                h.atPriority(t.game);
                assertEquals(board(t.game), then.get(back), "back at point " + back);
                assertEquals(h.points(), points.subList(0, back + 1));
                assertEquals(t.game.getGameLog().size(), points.get(back).logSize());
            }
            // the points after a rewind hold what changed since the restored state
            for (int i = 2; i < 6; i++) {
                somethingHappens(t, i);
                h.atPriority(t.game);
                then.set(i + 2, board(t.game));
            }
            points = h.points();
            assertEquals(points.size(), 8);
            for (int back : new int[] {6, 4, 2, 0}) {
                h.request(points.get(back).id());
                h.atPriority(t.game);
                assertEquals(board(t.game), then.get(back), "back at point " + back + " of the new line");
            }
        });
    }

    @Test
    public void foldingTheHistorySaysWhatItCostAndKeepsTheRestRight() {
        Table t = new Table(4);
        GameHistory h = t.game.getUndoManager().history();
        List<GameHistory.Taken> costs = new ArrayList<>();
        h.onTaken(costs::add);
        onGameThread(() -> {
            List<String> then = new ArrayList<>();
            for (int i = 0; i < 12; i++) {
                if (i == 11) {
                    h.budget(1); // from now on every point is over it
                }
                somethingHappens(t, i);
                h.atPriority(t.game);
                then.add(board(t.game));
            }
            assertEquals(costs.size(), 12);
            assertEquals(costs.stream().mapToInt(GameHistory.Taken::folded).sum(), 2, "a quarter of 12 points, into one");
            GameHistory.Taken last = costs.get(11);
            assertEquals(last.folded(), 2);
            assertEquals(last.kept(), 10);
            assertEquals(last.point(), h.points().get(9));
            assertEquals(last.after(), h.bytes());
            assertTrue(last.fold() > 0 && last.capture() > 0 && last.oldest() > last.objects() && last.before() > 0, last.toString());
            List<GameHistory.Point> points = h.points();
            for (int back : new int[] {6, 0}) {
                h.request(points.get(back).id());
                h.atPriority(t.game);
                assertEquals(board(t.game), then.get(back + 2), "back at point " + back);
            }
        });
    }

    @Test
    public void theTableHearsOfWaitsStaticsAndPoints() throws Exception {
        AtomicLong now = new AtomicLong();
        List<String> lines = new CopyOnWriteArrayList<>();
        List<Long> statics = new CopyOnWriteArrayList<>();
        List<GameHistory.Taken> taken = new CopyOnWriteArrayList<>();
        Telemetry telemetry = new Telemetry(lines::add, now::get, () -> 0, Runnable::run, null) {
            @Override
            synchronized void staticsChecked(long tookNanos) {
                statics.add(tookNanos);
            }

            @Override
            void pointTaken(GameHistory.Taken c) {
                taken.add(c);
            }
        };
        Table t = new Table(2);
        t.session.telemetry(telemetry);
        telemetry.started(Instant.EPOCH);
        GameHistory h = t.game.getUndoManager().history();
        t.game.getAction().checkStaticAbilities();
        assertEquals(statics.size(), 1);
        assertTrue(statics.get(0) > 0 && statics.get(0) < TimeUnit.MINUTES.toNanos(1), statics.toString());
        decision(t);
        now.addAndGet(TimeUnit.MILLISECONDS.toNanos(250));
        onGameThread(() -> {
            t.game.getGameLog().add(GameLogEntryType.INFORMATION, "Something");
            h.atPriority(t.game);
            // a rewind puts the listeners back as they were
            t.game.getGameLog().add(GameLogEntryType.INFORMATION, "More");
            h.atPriority(t.game);
            h.request(h.points().get(0).id());
            h.atPriority(t.game);
        });
        decision(t);
        now.addAndGet(TimeUnit.MINUTES.toNanos(1));
        telemetry.tick();
        JsonObject o = JsonParser.parseString(lines.get(lines.size() - 1)).getAsJsonObject();
        assertEquals(o.get("ev").getAsString(), "tm.table");
        assertEquals(o.get("waits").getAsInt(), 1, o.toString());
        assertEquals(o.get("wait_max_ms").getAsDouble(), 250.0);
        assertEquals(taken.size(), 2);
        assertTrue(lines.stream().anyMatch(l -> l.contains("tm.rewind")), lines.toString());
        int before = statics.size();
        t.game.getAction().checkStaticAbilities();
        assertEquals(statics.size(), before + 1, "still told after a rewind");
    }

    @Test
    public void anUndoKeepsARememberedTriggerAnswerOnce() {
        Table t = new Table(2);
        Card quest = add("Quest for Renewal", t.me, ZoneType.Battlefield);
        List<Card> bears = bears(t, 3);
        GameHistory h = t.game.getUndoManager().history();
        onGameThread(() -> {
            t.game.getGameLog().add(GameLogEntryType.INFORMATION, "Before the answer");
            h.atPriority(t.game);
        });
        tapAll(t, bears);
        resolveAll(t, "yes");
        assertEquals(quests(quest), 3);
        JsonArray before = remembered(t);
        int from = t.sent.size();
        onGameThread(() -> {
            h.request(h.points().get(0).id());
            h.atPriority(t.game);
        });
        assertEquals(quests(quest), 0, "the counters are taken back");
        decision(t);
        assertEquals(remembered(t), before);
        assertFalse(t.sent.subList(from, t.sent.size()).stream().anyMatch(m -> m.get("t").getAsString().equals("triggers")), "nothing about it changed");
        tapAll(t, bears);
        resolveAll(t); // the engine remembers it too
        assertEquals(quests(quest), 3);
        t.session.onConnect(t);
        assertEquals(remembered(t), before, "and a new window hears of it once");
        t.session.onClientMessage(always(before.get(0).getAsJsonObject().get("id").getAsInt(), "ask"));
        assertEquals(remembered(t).size(), 0);
        onGameThread(() -> {
            h.request(h.points().get(0).id());
            h.atPriority(t.game);
        });
        decision(t);
        assertEquals(remembered(t).size(), 0, "an undo doesn't bring back an answer you took back");
        tapAll(t, bears);
        resolveAll(t, "ok", "cancel", "cancel");
        assertEquals(quests(quest), 1);
    }

    @Test
    public void composedPointsPutBackEveryObjectAsItWas() {
        Table t = new Table(4);
        onGameThread(() -> {
            GameMemento.Recorder rec = new GameMemento.Recorder();
            List<GameMemento> parts = new ArrayList<>();
            for (int i = 0; i < 8; i++) {
                somethingHappens(t, i);
                parts.add(parts.isEmpty() ? rec.capture(t.game) : rec.captureChanges(t.game));
            }
            GameMemento then = GameMemento.capture(t.game);
            GameMemento folded = GameMemento.composeReachable(parts, t.game);
            GameMemento all = GameMemento.compose(parts);
            for (GameMemento m : List.of(folded, all, GameMemento.compose(List.of(folded, GameMemento.compose(parts.subList(6, 8)))))) {
                somethingHappens(t, 0);
                somethingHappens(t, 1);
                m.restore();
                sameState(GameMemento.capture(t.game), then, m.objectCount() + " objects");
            }
        });
    }
}
