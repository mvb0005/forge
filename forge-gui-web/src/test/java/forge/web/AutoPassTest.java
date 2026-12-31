package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertNull;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import forge.StaticData;
import forge.ai.AvailableActions;
import forge.ai.LobbyPlayerAi;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameRules;
import forge.game.GameStage;
import forge.game.GameType;
import forge.game.Match;
import forge.game.ability.effects.SkipPhaseEffect;
import forge.game.card.Card;
import forge.game.combat.Combat;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.YieldController;
import forge.gamemodes.match.YieldUpdate;
import forge.gui.GuiBase;
import forge.item.IPaperCard;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

/**
 * The engine side of auto-passing (docs/AUTOPASS.md): which steps ask a seat, when its own spell passes, what the
 * engine counts as something to do, and the "pass until …" yields on upstream's YieldController. No sockets: a real
 * game, set up in place. Needs forge-gui/res; point APPDATA/LOCALAPPDATA at a scratch folder.
 */
public class AutoPassTest {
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

    private static Game game(int players) {
        List<RegisteredPlayer> regs = new ArrayList<>();
        String[] names = {"Me", "Ann", "Ben", "Cat"};
        for (int i = 0; i < players; i++) {
            regs.add(new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerAi(names[i], null)));
        }
        GameRules rules = new GameRules(GameType.Constructed);
        Game game = new Game(regs, rules, new Match(rules, regs, "Test"));
        game.setAge(GameStage.Play);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, game.getPlayers().get(0));
        return game;
    }

    private static Card add(String name, Player p, ZoneType zone) {
        IPaperCard paper = FModel.getMagicDb().getCommonCards().getCard(name);
        if (paper == null) {
            StaticData.instance().attemptToLoadCard(name);
            paper = FModel.getMagicDb().getCommonCards().getCard(name);
        }
        Card c = Card.fromPaperCard(paper, p);
        c.setGameTimestamp(p.getGame().getNextTimestamp());
        p.getZone(zone).add(c);
        return c;
    }

    private static void at(Game game, PhaseType phase, Player turn) {
        game.getPhaseHandler().devModeSet(phase, turn, false);
    }

    private static void attack(Game game, Player attacker, Card creature, Object defender) {
        Combat combat = new Combat(attacker);
        combat.addAttacker(creature, (forge.game.GameEntity) defender);
        game.getPhaseHandler().setCombat(combat);
    }

    private static SpellAbility cast(Game game, Player who, String name, Object target) {
        Card c = add(name, who, ZoneType.Hand);
        SpellAbility sa = c.getFirstSpellAbility();
        sa.setActivatingPlayer(who);
        if (target != null) {
            sa.getTargets().add((forge.game.GameObject) target);
        }
        game.getStack().add(sa);
        return sa;
    }

    private static boolean stops(Game game, Player seat) {
        return Stops.stopsAt(game, seat, game.getPhaseHandler().getPlayerTurn(), game.getPhaseHandler().getPhase());
    }

    // ------------------------------------------------------------------ where a pass leads

    /** Everyone passes: the step the engine then goes to and gives priority in, or its next step when none did. */
    private static PhaseType passed(Game game, boolean asked) {
        PhaseType from = game.getPhaseHandler().getPhase();
        for (int i = 0; i < 200; i++) {
            PhaseType now = game.getPhaseHandler().getPhase();
            if (now != from && !(asked && (now == PhaseType.COMBAT_DECLARE_BLOCKERS || now == PhaseType.COMBAT_FIRST_STRIKE_DAMAGE || now == PhaseType.COMBAT_DAMAGE))) {
                return now;
            }
            game.getPhaseHandler().mainLoopStep();
        }
        throw new AssertionError("stuck in " + from);
    }

    @Test
    public void aPassLeadsWhereTheEngineGoes() {
        for (int turn = 0; turn < 2; turn++) {
            Game g = game(2);
            for (Player p : g.getPlayers()) {
                for (int i = 0; i < 5; i++) {
                    add("Island", p, ZoneType.Library);
                }
            }
            Player active = g.getPlayers().get(turn);
            at(g, PhaseType.UPKEEP, active);
            for (int step = 0; g.getPhaseHandler().getPhase() != PhaseType.CLEANUP; step++) {
                PhaseType from = g.getPhaseHandler().getPhase();
                PhaseType said = NextStep.of(g);
                // nobody can attack: the block and damage steps go by with no priority
                assertEquals(passed(g, from == PhaseType.COMBAT_DECLARE_ATTACKERS), said, "from " + from);
                assertTrue(step < 12, "the turn ends");
            }
            assertNull(NextStep.of(g), "a cleanup step that gives priority repeats");
        }
    }

    @Test
    public void withAttackersAPassLeadsToBlocks() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        Card bear = add("Grizzly Bears", me, ZoneType.Battlefield);
        at(g, PhaseType.COMBAT_DECLARE_ATTACKERS, me);
        assertEquals(NextStep.of(g), PhaseType.COMBAT_END, "nothing attacks");
        attack(g, me, bear, g.getPlayers().get(1));
        assertEquals(NextStep.of(g), PhaseType.COMBAT_DECLARE_BLOCKERS);
    }

    @Test
    public void anExtraCombatAfterTheSecondMainPhaseComesNext() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        at(g, PhaseType.MAIN2, me);
        assertEquals(NextStep.of(g), PhaseType.END_OF_TURN);
        cast(g, me, "Relentless Assault", null);
        assertNull(NextStep.of(g), "the stack isn't empty");
        g.getStack().resolveStack();
        assertEquals(NextStep.of(g), PhaseType.COMBAT_BEGIN);
        assertEquals(passed(g, false), PhaseType.COMBAT_BEGIN);
    }

    @Test
    public void aCombatPhaseThatWillBeSkippedIsNotPromised() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        SkipPhaseEffect.createSkipPhaseEffect(add("Blinding Angel", ann, ZoneType.Battlefield).getTriggers().get(0).ensureAbility(), me, null, "BeginCombat", null);
        assertNull(NextStep.of(g));
        assertEquals(passed(g, false), PhaseType.MAIN2);
        assertEquals(NextStep.of(g), PhaseType.END_OF_TURN);
    }

    @Test
    public void aTurnRunBackwardsIsNotPromisedAnything() {
        Game g = game(2);
        assertEquals(NextStep.of(g), PhaseType.COMBAT_BEGIN);
        add("Topsy Turvy", g.getPlayers().get(1), ZoneType.Battlefield);
        g.getAction().checkStaticAbilities();
        assertTrue(g.getPlayers().get(0).isPhasesReversed());
        assertNull(NextStep.of(g));
    }

    // ------------------------------------------------------------------ stops

    @Test
    public void ownTurnStopsAreTheMainPhasesAndCombat() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        for (PhaseType p : PhaseType.values()) {
            at(g, p, me);
            boolean expected = p == PhaseType.MAIN1 || p == PhaseType.MAIN2 || p == PhaseType.COMBAT_DECLARE_ATTACKERS
                    || p == PhaseType.COMBAT_DECLARE_BLOCKERS || p == PhaseType.COMBAT_FIRST_STRIKE_DAMAGE;
            assertEquals(stops(g, me), expected, p.toString());
        }
    }

    @Test
    public void theirEndStepAlwaysStopsTheirMainPhasesNever() {
        Game g = game(4);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        at(g, PhaseType.END_OF_TURN, ann);
        assertTrue(stops(g, me));
        at(g, PhaseType.MAIN1, ann);
        assertFalse(stops(g, me));
        at(g, PhaseType.UPKEEP, ann);
        assertFalse(stops(g, me));
    }

    @Test
    public void theirBeginningOfCombatStopsOnlyInOneVersusOne() {
        Game duel = game(2);
        at(duel, PhaseType.COMBAT_BEGIN, duel.getPlayers().get(1));
        assertTrue(stops(duel, duel.getPlayers().get(0)));
        Game pod = game(4);
        at(pod, PhaseType.COMBAT_BEGIN, pod.getPlayers().get(1));
        assertFalse(stops(pod, pod.getPlayers().get(0)), "in a pod you can't tell yet whom they attack");
    }

    @Test
    public void theirCombatStopsOnlyWhenItInvolvesYou() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1), ben = g.getPlayers().get(2);
        Card bear = add("Grizzly Bears", ann, ZoneType.Battlefield);
        at(g, PhaseType.COMBAT_DECLARE_ATTACKERS, ann);
        attack(g, ann, bear, ben);
        assertFalse(stops(g, me), "Ann attacks Ben: not my combat");
        assertTrue(stops(g, ben));
        at(g, PhaseType.COMBAT_DECLARE_BLOCKERS, ann);
        assertFalse(stops(g, me));
        at(g, PhaseType.COMBAT_DECLARE_ATTACKERS, ann);
        attack(g, ann, bear, me);
        assertTrue(stops(g, me), "Ann attacks me");
    }

    @Test
    public void anAttackOnYourPlaneswalkerInvolvesYou() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bear = add("Grizzly Bears", ann, ZoneType.Battlefield);
        Card walker = add("Jace Beleren", me, ZoneType.Battlefield);
        at(g, PhaseType.COMBAT_DECLARE_ATTACKERS, ann);
        attack(g, ann, bear, walker);
        assertTrue(stops(g, me));
        assertTrue(Stops.inCombat(g, me));
        assertFalse(Stops.inCombat(g, g.getPlayers().get(2)));
    }

    // ------------------------------------------------------------------ your own spell on top

    @Test
    public void ownSpellOnTopPassesSomeoneElsesDoesNot() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        assertFalse(Stops.ownTop(g, me), "empty stack");
        cast(g, me, "Lightning Bolt", ann);
        assertTrue(Stops.ownTop(g, me), "my Bolt on top: I just cast it");
        assertFalse(Stops.ownTop(g, ann));
        cast(g, ann, "Lightning Bolt", me);
        assertFalse(Stops.ownTop(g, me), "Ann responded: her Bolt is on top");
    }

    // ------------------------------------------------------------------ what counts as something to do

    @Test
    public void landsAndManaAbilitiesAloneAreNothingToDo() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        add("Island", me, ZoneType.Battlefield);
        add("Island", me, ZoneType.Battlefield);
        add("Sol Ring", me, ZoneType.Battlefield);
        add("Forest", me, ZoneType.Hand);
        at(g, PhaseType.MAIN1, ann);
        cast(g, ann, "Lightning Bolt", me);
        assertFalse(AvailableActions.compute(me, 1500), "tapping lands with nothing to spend on is not an action");
    }

    @Test
    public void aCounterspellWithManaIsSomethingToDoWithoutManaItIsNot() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        add("Counterspell", me, ZoneType.Hand);
        at(g, PhaseType.MAIN1, ann);
        cast(g, ann, "Lightning Bolt", me);
        assertFalse(AvailableActions.compute(me, 1500), "no mana for it");
        add("Island", me, ZoneType.Battlefield);
        add("Island", me, ZoneType.Battlefield);
        assertTrue(AvailableActions.compute(me, 1500), "UU open and a spell to counter");
    }

    @Test
    public void aFetchlandStillCountsAsSomethingToDo() {
        // The known gap M14.2's mutes close: a non-mana ability you can pay for always counts.
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        add("Evolving Wilds", me, ZoneType.Battlefield);
        at(g, PhaseType.END_OF_TURN, ann);
        assertTrue(AvailableActions.compute(me, 1500));
    }

    /** Whether a stop asks the seat: the engine finds something to do, or a filter source might pay for something. */
    private static boolean asks(Player p) {
        return AvailableActions.compute(p, 1500) || !FilterMana.mayPayFor(p).isEmpty();
    }

    /** Whether the seat is asked on its own turn with this card in hand and these on the battlefield. */
    private static boolean asksWith(String hand, String... battlefield) {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        add(hand, me, ZoneType.Hand);
        for (String name : battlefield) {
            add(name, me, ZoneType.Battlefield);
        }
        return asks(me);
    }

    @Test
    public void solRingOffAnIslandIsSomethingToDo() {
        assertFalse(asksWith("Sol Ring"), "no mana for it");
        assertTrue(asksWith("Sol Ring", "Island"));
    }

    @Test
    public void solRingOffDarksteelCitadelIsSomethingToDo() {
        assertTrue(asksWith("Sol Ring", "Darksteel Citadel"));
    }

    @Test
    public void solRingOffAFilterLandIsSomethingToDo() {
        assertTrue(asksWith("Sol Ring", "Cascade Bluffs"));
        assertTrue(asksWith("Mind Stone", "Cascade Bluffs", "Wastes"));
        assertFalse(asksWith("Mind Stone", "Cascade Bluffs"), "one land, two mana");
    }

    @Test
    public void aFilterLandNeedsSomethingToPayForItsColours() {
        assertFalse(asksWith("Lightning Bolt", "Cascade Bluffs"), "alone it only makes {C}");
        assertTrue(asksWith("Lightning Bolt", "Cascade Bluffs", "Mountain"));
        assertTrue(asksWith("Lightning Bolt", "Cascade Bluffs", "Island"), "the Island pays for the filter");
        assertFalse(asksWith("Lightning Bolt", "Cascade Bluffs", "Wastes"), "{C} doesn't");
        assertFalse(asksWith("Lightning Bolt", "Mystic Gate", "Plains", "Plains"), "no red anywhere");
    }

    @Test
    public void whatCannotBeClassifiedCountsAsEveryColour() {
        assertTrue(asksWith("Lightning Bolt", "Mystic Gate", "City of Brass"));
        assertTrue(asksWith("Gut Shot", "Mystic Gate"), "{R/P}: life pays");
        assertTrue(asksWith("Boros Swiftblade", "Mystic Gate", "Chromatic Orrery"), "any mana as any colour");
    }

    @Test
    public void anInstantOffFilterLandsOwnManaIsSomethingToDoOnTheirTurn() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        add("Grizzly Bears", ann, ZoneType.Battlefield);
        add("Spatial Contortion", me, ZoneType.Hand); // {1}{C}
        add("Sol Ring", me, ZoneType.Hand);
        Card bluffs = add("Cascade Bluffs", me, ZoneType.Battlefield);
        at(g, PhaseType.END_OF_TURN, ann);
        assertTrue(stops(g, me));
        assertFalse(asks(me), "one land for a two-mana instant, and Sol Ring isn't one");
        add("Cascade Bluffs", me, ZoneType.Battlefield);
        assertTrue(asks(me), "both lands' {C}");
        bluffs.setTapped(true);
        assertFalse(asks(me));
    }

    @Test
    public void floatingManaCountsForAFilterLand() {
        for (String name : new String[] {"Ash Zealot", "Goblin Grenade"}) {
            Game g = game(2);
            Player me = g.getPlayers().get(0);
            add("Mons's Goblin Raiders", me, ZoneType.Battlefield); // for the Grenade's cost
            add("Cascade Bluffs", me, ZoneType.Battlefield);
            float1(add("Island", me, ZoneType.Battlefield));
            add(name, me, ZoneType.Hand);
            assertTrue(asks(me), name + " off {U} and the filter");
        }
    }

    /** Taps the land for mana into its controller's pool. */
    private static void float1(Card land) {
        SpellAbility m = land.getManaAbilities().get(0);
        m.setActivatingPlayer(land.getController());
        land.setTapped(true);
        m.resolve();
        assertEquals(land.getController().getManaPool().totalMana(), 1);
    }

    @Test
    public void aCounterspellAcrossSeveralFiltersIsSomethingToDo() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        for (String name : new String[] {"Azorius Signet", "Mystic Gate", "Plains", "Skycloud Expanse"}) {
            add(name, me, ZoneType.Battlefield);
        }
        add("Counterspell", me, ZoneType.Hand);
        at(g, PhaseType.MAIN1, ann);
        assertFalse(asks(me), "nothing to counter");
        cast(g, ann, "Lightning Bolt", me);
        assertTrue(asks(me));
    }

    @Test
    public void oneLandDoesNotMakeACounterspellSomethingToDo() {
        for (String land : new String[] {"Island", "Cascade Bluffs"}) {
            Game g = game(2);
            Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
            add(land, me, ZoneType.Battlefield);
            add("Counterspell", me, ZoneType.Hand);
            at(g, PhaseType.MAIN1, ann);
            cast(g, ann, "Lightning Bolt", me);
            assertFalse(asks(me), land);
        }
    }

    @Test
    public void withoutAFilterSourceTheEngineDecidesAlone() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        for (int i = 0; i < 3; i++) {
            add("Mountain", me, ZoneType.Battlefield);
        }
        add("Cascade Bluffs", me, ZoneType.Battlefield).setTapped(true);
        add("Divination", me, ZoneType.Hand); // {2}{U}: enough mana, wrong colour
        add("Sol Ring", me, ZoneType.Hand);
        assertTrue(FilterMana.mayPayFor(me).isEmpty());
    }

    /** What is lit on the seat's own turn for a commander cast this often before: the engine's say and the filter count's. */
    private static boolean commanderLit(String commander, int casts, String... battlefield) {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        for (String name : battlefield) {
            boolean anns = name.startsWith("Ann's ");
            boolean fresh = name.startsWith("fresh ");
            add(anns || fresh ? name.substring(6) : name, anns ? ann : me, ZoneType.Battlefield).setSickness(fresh);
        }
        Card c = add(commander, me, ZoneType.Command);
        me.addCommander(c);
        for (int i = 0; i < casts; i++) {
            me.incCommanderCast(c);
        }
        g.getAction().checkStaticAbilities();
        return AvailableActions.collectActionable(me, 60000).contains(c.getView()) || FilterMana.mayPayFor(me).contains(c.getView());
    }

    private static final String KRENKO = "Krenko, Mob Boss"; // {2}{R}{R}

    @Test
    public void aCommanderIsLitWhenItsTaxCanBePaid() {
        assertFalse(commanderLit(KRENKO, 0));
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", "Mountain"));
        assertFalse(commanderLit(KRENKO, 1, "Mountain", "Mountain", "Mountain", "Mountain"));
        for (String filter : new String[] {"Azorius Signet", "Cascade Bluffs"}) {
            assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", filter), filter);
            assertFalse(commanderLit(KRENKO, 1, "Mountain", "Mountain", "Mountain", filter), filter + ", {2} short");
            assertTrue(commanderLit(KRENKO, 1, "Mountain", "Mountain", "Mountain", "Mountain", "Mountain", filter), filter);
            assertFalse(commanderLit(KRENKO, 2, "Mountain", "Mountain", "Mountain", "Mountain", "Mountain", filter), filter + ", {2} short");
        }
    }

    @Test
    public void aFilterSourceDoesNotLightACommanderOfTheWrongColour() {
        assertFalse(commanderLit(KRENKO, 0, "Island", "Island", "Island", "Azorius Signet"));
        assertFalse(commanderLit(KRENKO, 0, "Mountain", "Island", "Island", "Azorius Signet"), "one red of two");
        assertFalse(commanderLit(KRENKO, 0, "Wastes", "Wastes", "Wastes", "Cascade Bluffs"), "nothing for the filter's {U/R}");
        assertFalse(commanderLit("Isamaru, Hound of Konda", 0, "Azorius Signet", "Azorius Signet"), "a Signet can't start a Signet");
    }

    @Test
    public void aSignetOfTheRightColourMakesOneOfEach() {
        assertFalse(commanderLit(KRENKO, 0, "Island", "Island", "Island", "Izzet Signet"), "one red of two");
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Island", "Island", "Izzet Signet"));
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", "Izzet Signet"));
        assertTrue(commanderLit(KRENKO, 0, "Island", "Island", "Island", "Cascade Bluffs"), "a filter land makes {R}{R}");
        assertTrue(commanderLit("Niv-Mizzet, the Firemind", 0, "Island", "Island", "Mountain", "Mountain", "Island", "Izzet Signet")); // {2}{U}{U}{R}{R}
        assertFalse(commanderLit("Niv-Mizzet, the Firemind", 0, "Island", "Island", "Island", "Island", "Island", "Izzet Signet"), "one red of two");
    }

    @Test
    public void whatPaysForTheFilterDoesNotPayForTheCommander() {
        assertFalse(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Azorius Signet", "Ruby Medallion"), "{1}{R}{R}, and a Mountain starts the Signet");
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Izzet Signet", "Ruby Medallion"));
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Island", "Azorius Signet"), "the Island starts it");
    }

    @Test
    public void aManaCreatureThatJustCameDoesNotCount() {
        assertFalse(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Azorius Signet", "fresh Llanowar Elves"));
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Azorius Signet", "Llanowar Elves"));
    }

    @Test
    public void aFilterSourceDoesNotHideWhatSpellsCostMoreOrLess() {
        assertFalse(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", "Azorius Signet", "Ann's Sphere of Resistance"));
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Cascade Bluffs", "Ruby Medallion"));
    }

    @Test
    public void whatSomethingForbidsIsNotLit() {
        for (String filter : new String[] {"Mountain", "Azorius Signet"}) {
            assertFalse(commanderLit("Rakdos, Lord of Riots", 0, "Swamp", "Swamp", "Mountain", "Mountain", "Mountain", filter), "nobody lost life");
            assertFalse(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", "Mountain", filter, "Ann's Drannith Magistrate"), "only from the hand");
            assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Mountain", "Mountain", filter, "Drannith Magistrate"), "mine forbids Ann");
            assertTrue(asksWith("Hill Giant", "Mountain", "Mountain", "Mountain", "Mountain", filter));
        }
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        for (int i = 0; i < 4; i++) {
            add("Mountain", me, ZoneType.Battlefield);
        }
        add("Drannith Magistrate", ann, ZoneType.Battlefield);
        Card giant = add("Hill Giant", me, ZoneType.Hand);
        assertTrue(AvailableActions.compute(me, 1500), "cast from the hand");
        assertNull(giant.getCastSA(), "looking leaves no trace on the card");
        assertNull(giant.getCastFrom());
    }

    @Test
    public void moreManaFromLandsCountsForWhoeverGetsIt() {
        assertFalse(commanderLit(KRENKO, 0, "Mountain", "Azorius Signet", "Ann's Vorinclex, Voice of Hunger"), "her lands, not mine");
        assertFalse(commanderLit(KRENKO, 1, "Mountain", "Azorius Signet", "Ann's Mana Flare"), "three mana of six");
        assertTrue(commanderLit(KRENKO, 0, "Mountain", "Mountain", "Azorius Signet", "Ann's Mana Flare"));
    }

    // ------------------------------------------------------------------ yields

    private static YieldController seatYields() {
        YieldController yc = new YieldController(null);
        Yields.seatDefaults(yc);
        return yc;
    }

    @Test
    public void seatDefaultsStayOffTheSharedPreferences() {
        String shared = FModel.getPreferences().getPref(FPref.YIELD_INTERRUPT_ON_OPPONENT_SPELL);
        YieldController yc = seatYields();
        assertFalse(yc.getBoolPref(FPref.YIELD_INTERRUPT_ON_OPPONENT_SPELL));
        assertTrue(yc.getBoolPref(FPref.YIELD_INTERRUPT_ON_TARGETING));
        assertTrue(yc.getBoolPref(FPref.YIELD_INTERRUPT_ON_ATTACKERS));
        assertEquals(FModel.getPreferences().getPref(FPref.YIELD_INTERRUPT_ON_OPPONENT_SPELL), shared);
    }

    @Test
    public void untilAnnsEndStepEndsThereNotAtBensOrBefore() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1), ben = g.getPlayers().get(2);
        at(g, PhaseType.MAIN1, me);
        YieldController yc = seatYields();
        YieldUpdate u = Yields.start("endStep", g, me, ann);
        assertNotNull(u);
        yc.apply(u);
        Yields.Running y = Yields.running(yc, g, me);
        assertEquals(y.kind(), "endStep");
        assertEquals(y.label(), "Passing until Ann's end step");
        at(g, PhaseType.END_OF_TURN, me);
        assertFalse(Yields.reached(y, g), "my own end step");
        at(g, PhaseType.COMBAT_DECLARE_BLOCKERS, ann);
        assertFalse(Yields.reached(y, g), "Ann's combat: not there yet");
        at(g, PhaseType.END_OF_TURN, ben);
        assertFalse(Yields.reached(y, g), "Ben's end step");
        at(g, PhaseType.END_OF_TURN, ann);
        assertTrue(Yields.reached(y, g));
    }

    @Test
    public void yieldsThatCantBeSetNowAreRefused() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        assertNull(Yields.start("stack", g, me, null), "nothing on the stack to wait out");
        assertNull(Yields.start("endStep", g, me, me), "your own end step is not a yield target");
        assertNull(Yields.start("bogus", g, me, null));
        assertNotNull(Yields.start("nextTurn", g, me, null));
        assertNotNull(Yields.start("turn", g, me, null));
    }

    @Test
    public void untilMyNextTurnSetOnMyTurnWaitsForTheNextOne() {
        Game g = game(2);
        Player me = g.getPlayers().get(0);
        at(g, PhaseType.MAIN1, me);
        YieldController yc = seatYields();
        yc.apply(Yields.start("nextTurn", g, me, null));
        Yields.Running y = Yields.running(yc, g, me);
        assertEquals(y.label(), "Passing until your next turn");
        // the marker is set at or past its step this turn, so upstream waits for the next occurrence
        assertNotNull(yc.getAutoPassUntilMarker());
    }

    @Test
    public void whyNamesTheSpellAndWhatItTargets() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bear = add("Grizzly Bears", me, ZoneType.Battlefield);
        at(g, PhaseType.MAIN1, ann);
        cast(g, ann, "Lightning Bolt", bear);
        assertEquals(Yields.why(g, me), "Ann cast Lightning Bolt targeting your Grizzly Bears");
        cast(g, ann, "Lightning Bolt", me);
        assertEquals(Yields.why(g, me), "Ann cast Lightning Bolt targeting you");
    }

    @Test
    public void aCounterspellOnYourSpellTargetsYou() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1), ben = g.getPlayers().get(2);
        at(g, PhaseType.MAIN1, me);
        SpellAbility bolt = cast(g, me, "Lightning Bolt", ann);
        assertNull(Threats.of(g, me), "my own spell");
        cast(g, ann, "Counterspell", bolt);
        Threats.Threat threat = Threats.of(g, me);
        assertEquals(threat.targeting(), "your Lightning Bolt");
        assertTrue(threat.any(), "asked, untimed, and a yield ends");
        assertFalse(Threats.of(g, ben).any(), "Ben has nothing in it");
        assertEquals(Yields.why(g, me), "Ann cast Counterspell targeting your Lightning Bolt");
    }

    @Test
    public void aCounterspellOnSomeoneElsesSpellDoesNot() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1), ben = g.getPlayers().get(2);
        SpellAbility bolt = cast(g, ben, "Lightning Bolt", me);
        cast(g, ann, "Counterspell", bolt);
        assertFalse(Threats.of(g, me).any(), "it stops the Bolt aimed at me");
        assertEquals(Threats.of(g, ben).targeting(), "your Lightning Bolt");
    }

    @Test
    public void whyNamesTheAttacker() {
        Game g = game(3);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bear = add("Grizzly Bears", ann, ZoneType.Battlefield);
        at(g, PhaseType.COMBAT_DECLARE_ATTACKERS, ann);
        attack(g, ann, bear, me);
        assertEquals(Yields.why(g, me), "Ann attacks you");
    }

    @Test
    public void stackYieldEndsWhenTheStackIsEmpty() {
        Game g = game(2);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        at(g, PhaseType.MAIN1, ann);
        SpellAbility bolt = cast(g, ann, "Lightning Bolt", me);
        YieldController yc = seatYields();
        yc.apply(Yields.start("stack", g, me, null));
        Yields.Running y = Yields.running(yc, g, me);
        assertEquals(y.kind(), "stack");
        assertFalse(Yields.reached(y, g));
        g.getStack().remove(g.getStack().peek());
        assertTrue(Yields.reached(y, g));
        assertNotNull(bolt);
    }
}
