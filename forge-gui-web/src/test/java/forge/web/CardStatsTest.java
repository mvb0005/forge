package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import forge.StaticData;
import forge.ai.ComputerUtil;
import forge.ai.LobbyPlayerAi;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameEntityCounterTable;
import forge.game.GameRules;
import forge.game.GameStage;
import forge.game.GameType;
import forge.game.Match;
import forge.game.card.Card;
import forge.game.card.CardDamageTable;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.gui.GuiBase;
import forge.item.IPaperCard;
import forge.localinstance.properties.ForgePreferences.FPref;
import forge.model.FModel;

/**
 * Card-stat attribution (docs/CARD-STATS.md): what the engine records, and that the fold agrees with
 * tools/card-stats-fixture.json. No sockets. Needs forge-gui/res.
 */
public class CardStatsTest {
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

    @Test
    public void sharedFixtureFoldsToTheExpectedStats() throws Exception {
        Path path = Path.of("tools", "card-stats-fixture.json");
        if (!Files.isRegularFile(path)) {
            path = Path.of("forge-gui-web", "tools", "card-stats-fixture.json");
        }
        JsonObject fix = JsonParser.parseString(Files.readString(path)).getAsJsonObject();
        assertEquals(CardStats.fold(fix.getAsJsonArray("seats"), fix.getAsJsonArray("events")), readStats(fix.getAsJsonObject("stats")));
    }

    @Test
    public void lifetimeFromTheSpecKeepsPositiveKnownStats() {
        JsonObject raw = JsonParser.parseString(
                "{\"Lightning Bolt\":{\"damage\":10,\"kills\":0,\"notes\":2},\"\":{\"damage\":1}}").getAsJsonObject();
        assertEquals(CardStats.parseLifetime(raw), Map.of("Lightning Bolt", Map.of("damage", 10)));
    }

    @Test
    public void aCardShowsItsOwnersLifetimePlusThisGame() {
        Game g = game();
        CardStatLog log = attached(g);
        log.lifetime(Map.of(0, Map.of("Lightning Bolt", Map.of("damage", 10, "kills", 4))));
        Player me = g.getPlayers().get(0);
        Player ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        cast(g, me, "Lightning Bolt", bears);
        Card bolt = null;
        for (Card c : g.getCardsIn(ZoneType.Graveyard)) {
            if (c.getOwner() == me && "Lightning Bolt".equals(c.getName())) {
                bolt = c;
            }
        }
        assertNotNull(bolt, log.events().toString());
        Map<Integer, Map<String, Integer>> shown = CardStatLog.snapshot(g);
        assertEquals(shown.get(bolt.getId()), Map.of("damage", 13, "kills", 5, "casts", 1), log.events().toString());
        assertEquals(shown.containsKey(bears.getId()), false);
    }

    @Test
    public void crossedTierIsTheHighestOneAJumpReaches() {
        assertEquals(CardStats.crossed(0, 9), 0);
        assertEquals(CardStats.crossed(9, 12), 10);
        assertEquals(CardStats.crossed(9, 100), 100);
        assertEquals(CardStats.crossed(10, 24), 0);
        assertEquals(CardStats.crossed(24, 50), 50);
    }

    @Test
    public void aMilestoneFiresOnceWhenThisGameCrossesATier() {
        Game g = game();
        CardStatLog log = attached(g);
        log.lifetime(Map.of(0, Map.of("Lightning Bolt", Map.of("damage", 9))));
        List<JsonObject> got = new ArrayList<>();
        CardStatLog.setAnnouncer(got::add);
        try {
            Player me = g.getPlayers().get(0);
            Player ann = g.getPlayers().get(1);
            cast(g, me, "Lightning Bolt", add("Grizzly Bears", ann, ZoneType.Battlefield));
            CardStatLog.note(g);
            assertEquals(got.size(), 1, got.toString());
            assertEquals(got.get(0).get("card").getAsString(), "Lightning Bolt");
            assertEquals(got.get(0).get("stat").getAsString(), "damage");
            assertEquals(got.get(0).get("value").getAsInt(), 10);
            assertEquals(got.get(0).get("seat").getAsInt(), 0);
            got.clear();
            CardStatLog.note(g);
            assertEquals(got.size(), 0);
        } finally {
            CardStatLog.setAnnouncer(null);
        }
    }

    @Test
    public void lifetimeAlreadyPastATierIsNotAnnounced() {
        Game g = game();
        CardStatLog log = attached(g);
        log.lifetime(Map.of(0, Map.of("Lightning Bolt", Map.of("damage", 12))));
        List<JsonObject> got = new ArrayList<>();
        CardStatLog.setAnnouncer(got::add);
        try {
            Player me = g.getPlayers().get(0);
            Player ann = g.getPlayers().get(1);
            cast(g, me, "Lightning Bolt", add("Grizzly Bears", ann, ZoneType.Battlefield));
            CardStatLog.note(g);
            assertEquals(got.size(), 0, got.toString());
        } finally {
            CardStatLog.setAnnouncer(null);
        }
    }

    @Test
    public void aCardStillInTheLibraryDoesNotAnnounce() {
        Game g = game();
        CardStatLog log = attached(g);
        log.lifetime(Map.of(0, Map.of("Lightning Bolt", Map.of("damage", 9))));
        List<JsonObject> got = new ArrayList<>();
        CardStatLog.setAnnouncer(got::add);
        try {
            Player me = g.getPlayers().get(0);
            Player ann = g.getPlayers().get(1);
            cast(g, me, "Lightning Bolt", add("Grizzly Bears", ann, ZoneType.Battlefield));
            Card bolt = null;
            for (Card c : g.getCardsIn(ZoneType.Graveyard)) {
                if ("Lightning Bolt".equals(c.getName())) {
                    bolt = c;
                }
            }
            assertNotNull(bolt);
            me.getZone(ZoneType.Library).add(bolt);
            CardStatLog.note(g);
            assertEquals(got.size(), 0, got.toString());
            me.getZone(ZoneType.Graveyard).add(bolt);
            CardStatLog.note(g);
            assertEquals(got.size(), 1, got.toString());
            assertEquals(got.get(0).get("value").getAsInt(), 10);
        } finally {
            CardStatLog.setAnnouncer(null);
        }
    }

    @Test
    public void lightningBoltKill() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        cast(g, me, "Lightning Bolt", bears);
        assertEquals(bears.getZone().getZoneType(), ZoneType.Graveyard, log.events().toString());
        assertEquals(stat(log, 0, "Lightning Bolt", "damage"), 3, log.events().toString());
        assertEquals(stat(log, 0, "Lightning Bolt", "kills"), 1, log.events().toString());
        assertEquals(stat(log, 0, "Lightning Bolt", "casts"), 1, log.events().toString());
    }

    @Test
    public void swordsToPlowsharesKillsAndTheLifeItGainsTheOpponentDoesNotCount() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        int life = ann.getLife();
        cast(g, me, "Swords to Plowshares", bears);
        assertEquals(bears.getZone().getZoneType(), ZoneType.Exile, log.events().toString());
        assertEquals(ann.getLife(), life + 2, "its controller gains life equal to its power");
        assertEquals(stat(log, 0, "Swords to Plowshares", "kills"), 1, log.events().toString());
        assertEquals(stat(log, 0, "Swords to Plowshares", "life"), 0, log.events().toString());
        assertEquals(stat(log, 0, "Swords to Plowshares", "casts"), 1, log.events().toString());
    }

    @Test
    public void anEdictKillsTheCreatureTheySacrifice() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        cast(g, me, "Diabolic Edict", ann);
        assertEquals(bears.getZone().getZoneType(), ZoneType.Graveyard, log.events().toString());
        assertEquals(stat(log, 0, "Diabolic Edict", "kills"), 1, log.events().toString());
    }

    @Test
    public void sacrificingYourOwnCreatureIsNotAKill() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        Card bears = add("Grizzly Bears", me, ZoneType.Battlefield);
        cast(g, me, "Diabolic Edict", me);
        assertEquals(bears.getZone().getZoneType(), ZoneType.Graveyard, log.events().toString());
        assertEquals(stat(log, 0, "Diabolic Edict", "kills"), 0, log.events().toString());
        assertEquals(stat(log, 1, "Diabolic Edict", "kills"), 0, log.events().toString());
    }

    @Test
    public void aCommanderDyingToDamageIsAKillAndGoesToTheCommandZone() {
        Game g = game(true);
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card isa = add("Isamaru, Hound of Konda", ann, ZoneType.Battlefield);
        ann.addCommander(isa);
        cast(g, me, "Lightning Bolt", isa);
        // zone changes copy the card, so the battlefield object is not the one that ends up in the command zone
        ZoneType where = null;
        for (ZoneType z : ZoneType.values()) {
            for (Card c : g.getCardsIn(z)) {
                if ("Isamaru, Hound of Konda".equals(c.getName())) {
                    where = z;
                }
            }
        }
        assertEquals(where, ZoneType.Command, log.events().toString());
        assertEquals(stat(log, 0, "Lightning Bolt", "kills"), 1, log.events().toString());
        JsonElement cause = leave(log, isa.getId()).get("cause");
        assertTrue(cause == null || cause.isJsonNull(), log.events().toString());
        assertEquals(leave(log, isa.getId()).get("to").getAsString(), "graveyard");
    }

    @Test
    public void lifelinkIsLifeAndDamageForTheCreature() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card hawk = add("Healer's Hawk", me, ZoneType.Battlefield);
        g.getAction().checkStateEffects(true);
        int life = me.getLife();
        CardDamageTable dmg = new CardDamageTable();
        dmg.put(hawk, ann, 1);
        g.getAction().dealDamage(false, dmg, new CardDamageTable(), new GameEntityCounterTable(), null);
        assertEquals(me.getLife(), life + 1);
        assertEquals(stat(log, 0, "Healer's Hawk", "life"), 1, log.events().toString());
        assertEquals(stat(log, 0, "Healer's Hawk", "damage"), 1, log.events().toString());
    }

    @Test
    public void aTokensDamageIsCreditedToItsMaker() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        cast(g, me, "Krenko's Command");
        Card token = null;
        for (Card c : g.getCardsIn(ZoneType.Battlefield)) {
            if (c.isToken()) {
                token = c;
            }
        }
        assertNotNull(token, log.events().toString());
        CardDamageTable dmg = new CardDamageTable();
        dmg.put(token, ann, 2);
        g.getAction().dealDamage(false, dmg, new CardDamageTable(), new GameEntityCounterTable(), null);
        assertEquals(stat(log, 0, "Krenko's Command", "damage"), 2, log.events().toString());
        assertEquals(stat(log, 0, token.getName(), "damage"), 0, log.events().toString());
    }

    // ---------------------------------------------------------------- the events the tracker reads efficiency from

    @Test
    public void aCastSaysWhatWasPaidByWhatFromWhereAndAtWhat() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card one = add("Mountain", me, ZoneType.Battlefield), two = add("Mountain", me, ZoneType.Battlefield);
        Card ring = add("Sol Ring", me, ZoneType.Battlefield);
        add("Mountain", ann, ZoneType.Battlefield);
        Card blaze = add("Blaze", me, ZoneType.Hand);
        pay(g, me, blaze, sa -> {
            sa.setXManaCostPaid(3);
            sa.getTargets().add(ann);
        });
        JsonObject e = only(log, "cast");
        assertEquals(e.get("mana").getAsInt(), 4, e.toString());
        assertEquals(e.get("x").getAsInt(), 3, e.toString());
        assertEquals(e.get("from").getAsString(), "hand");
        assertEquals(e.get("by"), json("{'" + one.getId() + "':1,'" + two.getId() + "':1,'" + ring.getId() + "':2}"), e.toString());
        assertEquals(e.get("targets"), json("[{'kind':'player','seat':1}]"), e.toString());
    }

    @Test
    public void aCommandersCastIsFromTheCommandZoneWithItsTax() {
        Game g = game(true);
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        for (int i = 0; i < 5; i++) {
            add("Plains", me, ZoneType.Battlefield);
        }
        Card isa = add("Isamaru, Hound of Konda", me, ZoneType.Command);
        me.addCommander(isa);
        me.incCommanderCast(isa);
        pay(g, me, isa, null);
        JsonObject e = only(log, "cast");
        assertEquals(e.get("from").getAsString(), "command", e.toString());
        assertEquals(e.get("mana").getAsInt(), 3, e.toString());
        assertFalse(e.has("x"), e.toString());
        assertEquals(e.get("targets"), json("[]"));
    }

    @Test
    public void theLogOpensWithTheHandsAndTheTurn() {
        Game g = game();
        Player me = g.getPlayers().get(0);
        Card bolt = add("Lightning Bolt", me, ZoneType.Hand), plains = add("Plains", me, ZoneType.Hand);
        me.getStats().notifyHasMulliganed();
        JsonArray events = attached(g).events();
        assertEquals(types(events), List.of("deck", "deck", "hand", "hand", "turn"));
        assertEquals(events.get(2), json("{'t':'hand','seat':0,'cards':['Lightning Bolt','Plains'],'ids':[" + bolt.getId() + ","
                + plains.getId() + "],'mulligans':1}"));
        assertEquals(events.get(3), json("{'t':'hand','seat':1,'cards':[],'ids':[],'mulligans':0}"));
        assertEquals(events.get(4), json("{'t':'turn','turn':1,'seat':0}"));
    }

    @Test
    public void eachTurnIsWrittenBeforeWhatHappensInIt() {
        Game g = game();
        for (Player p : g.getPlayers()) {
            for (int i = 0; i < 5; i++) {
                add("Island", p, ZoneType.Library);
            }
        }
        CardStatLog log = attached(g);
        for (int i = 0; i < 200 && g.getPhaseHandler().getTurn() < 3; i++) {
            g.getPhaseHandler().mainLoopStep();
        }
        assertEquals(all(log, "turn"), List.of(json("{'t':'turn','turn':1,'seat':0}"), json("{'t':'turn','turn':2,'seat':1}"),
                json("{'t':'turn','turn':3,'seat':0}")));
        List<String> types = types(log.events());
        assertTrue(types.lastIndexOf("draw") > types.indexOf("turn") + 1, types.toString());
        JsonObject draw = all(log, "draw").get(0);
        assertEquals(draw.get("seat").getAsInt(), 1);
        assertFalse(draw.has("cause"), "the draw step's: " + draw);
    }

    @Test
    public void aDrawNamesItsCauseAndATutoredCardIsNotDrawn() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", me, ZoneType.Library), island = add("Island", me, ZoneType.Library);
        Card spell = play(g, me, "Divination");
        assertEquals(types(log.events()).stream().filter(t -> t.startsWith("draw")).toList(), List.of("draw", "drawn", "draw", "drawn"));
        String cause = "'cause':{'seat':0,'card':'Divination','id':" + spell.getId() + "}";
        assertEquals(all(log, "draw").get(0), json("{'t':'draw','seat':0,'card':'Grizzly Bears','id':" + bears.getId() + "," + cause + "}"));
        assertEquals(all(log, "draw").get(1), json("{'t':'draw','seat':0,'card':'Island','id':" + island.getId() + "," + cause + "}"));
        assertEquals(all(log, "drawn").get(0), json("{'t':'drawn','id':" + bears.getId() + "}"));

        add("Air Elemental", ann, ZoneType.Library);
        play(g, ann, "Demonic Tutor");
        assertEquals(all(log, "draw").size(), 3);
        assertEquals(all(log, "draw").get(2).get("card").getAsString(), "Air Elemental");
        assertEquals(all(log, "drawn").size(), 2, log.events().toString());
    }

    @Test
    public void aSacrificedTokensDrawIsItsMakers() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        add("Island", me, ZoneType.Library);
        add("Plains", me, ZoneType.Battlefield);
        add("Plains", me, ZoneType.Battlefield);
        play(g, me, "Hard Evidence");
        Card clue = null;
        for (Card c : g.getCardsIn(ZoneType.Battlefield)) {
            clue = c.isToken() && c.getType().hasSubtype("Clue") ? c : clue;
        }
        SpellAbility sa = activated(clue);
        sa.setActivatingPlayer(me);
        assertTrue(ComputerUtil.handlePlayingSpellAbility(me, sa, null));
        resolve(g);
        assertEquals(only(log, "draw").get("cause"), json("{'seat':0,'card':'Hard Evidence','id':" + clue.getId() + "}"), log.events().toString());
        assertEquals(leave(log, clue.getId()).get("why").getAsString(), "sacrifice");
    }

    @Test
    public void enteringSaysWhatPutItThere() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        Card forest = add("Forest", me, ZoneType.Hand);
        me.playLand(forest, null);
        assertEquals(all(log, "enter").get(0), json("{'t':'enter','seat':0,'card':'Forest','id':" + forest.getId() + "}"));
        Card bears = play(g, me, "Grizzly Bears");
        assertEquals(all(log, "enter").get(1), json("{'t':'enter','seat':0,'card':'Grizzly Bears','id':" + bears.getId() + "}"));

        Card command = play(g, me, "Krenko's Command");
        List<JsonObject> tokens = all(log, "enter").subList(2, 4);
        for (JsonObject t : tokens) {
            assertEquals(t, json("{'t':'enter','seat':0,'card':\"Krenko's Command\",'id':" + t.get("id") + ",'token':true,"
                    + "'cause':{'seat':0,'card':\"Krenko's Command\",'id':" + command.getId() + "}}"));
        }
        assertFalse(tokens.get(0).get("id").equals(tokens.get(1).get("id")));

        Card dead = add("Air Elemental", me, ZoneType.Graveyard);
        Card zombify = play(g, me, "Zombify", dead);
        assertEquals(all(log, "enter").get(4), json("{'t':'enter','seat':0,'card':'Air Elemental','id':" + dead.getId()
                + ",'cause':{'seat':0,'card':'Zombify','id':" + zombify.getId() + "}}"));
    }

    @Test
    public void leavingSaysWhichCardWhereToAndWhy() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        assertLeft(g, log, ann, "graveyard", "destroy", "Murder");
        assertLeft(g, log, ann, "graveyard", "destroy", "Lightning Bolt");
        assertLeft(g, log, ann, "exile", "effect", "Swords to Plowshares");
        assertLeft(g, log, ann, "hand", "effect", "Unsummon");
        assertLeft(g, log, ann, "library", "effect", "Time Ebb");
        assertLeft(g, log, ann, "graveyard", "rule", "Disfigure"); // 2/2 with -2/-2
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        play(g, me, "Diabolic Edict", ann);
        assertEquals(leave(log, bears.getId()).get("why").getAsString(), "sacrifice", log.events().toString());
        // a bounce or a tuck is no kill
        assertEquals(stat(log, 0, "Unsummon", "kills"), 0);
        assertEquals(stat(log, 0, "Time Ebb", "kills"), 0);
        assertEquals(stat(log, 0, "Murder", "kills"), 1);
    }

    private static void assertLeft(Game g, CardStatLog log, Player ann, String to, String why, String with) {
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        play(g, g.getPlayers().get(0), with, bears);
        JsonObject e = leave(log, bears.getId());
        assertNotNull(e, with + ": " + log.events());
        assertEquals(e.get("card").getAsString(), "Grizzly Bears");
        assertEquals(e.get("to").getAsString(), to, with);
        assertEquals(e.get("why").getAsString(), why, with);
    }

    @Test
    public void aTokensLeaveNamesItsMakerAndACardWithNoNameIsNull() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        play(g, me, "Krenko's Command");
        Card token = null;
        for (Card c : g.getCardsIn(ZoneType.Battlefield)) {
            token = c.isToken() ? c : token;
        }
        play(g, me, "Unsummon", token);
        JsonObject e = leave(log, token.getId());
        assertEquals(e.get("card").getAsString(), "Krenko's Command");
        assertEquals(e.get("to").getAsString(), "hand");

        play(g, me, "Krenko's Command");
        for (Card c : g.getCardsIn(ZoneType.Battlefield)) {
            token = c.isToken() ? c : token;
        }
        token.setTokenSpawningAbility(null);
        play(g, me, "Murder", token);
        assertTrue(leave(log, token.getId()).get("card").isJsonNull(), log.events().toString());
    }

    @Test
    public void aDiscardAndACardPutBackAreDrops() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Hand);
        Card rot = play(g, me, "Mind Rot", ann);
        assertEquals(only(log, "drop"), json("{'t':'drop','seat':1,'card':'Grizzly Bears','id':" + bears.getId()
                + ",'to':'graveyard','cause':{'seat':0,'card':'Mind Rot','id':" + rot.getId() + "}}"));
        for (int i = 0; i < 3; i++) {
            add("Island", me, ZoneType.Library);
        }
        play(g, me, "Brainstorm");
        List<JsonObject> back = all(log, "drop").subList(1, 3);
        assertTrue(back.stream().allMatch(e -> e.get("to").getAsString().equals("library")), back.toString());
        assertEquals(all(log, "leave").size(), 0);
    }

    @Test
    public void aCardUsedFromTheHandIsItsOwnDropsCause() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0);
        for (int i = 0; i < 4; i++) {
            add("Plains", me, ZoneType.Battlefield);
        }
        add("Island", me, ZoneType.Library);
        for (String[] use : new String[][] {{"Renewed Faith", "Cycling", "graveyard"}, {"Doomskar", "Foretell", "exile"}}) {
            Card c = add(use[0], me, ZoneType.Hand);
            g.getAction().checkStateEffects(true);
            SpellAbility sa = null;
            for (SpellAbility a : c.getAllSpellAbilities()) {
                sa = !a.isSpell() && a.toString().startsWith(use[1]) ? a : sa;
            }
            assertNotNull(sa, use[1] + ": " + c.getAllSpellAbilities());
            sa.setActivatingPlayer(me);
            assertTrue(ComputerUtil.handlePlayingSpellAbility(me, sa, null));
            resolve(g);
            List<JsonObject> drops = all(log, "drop");
            assertEquals(drops.get(drops.size() - 1), json("{'t':'drop','seat':0,'card':'" + use[0] + "','id':" + c.getId() + ",'to':'" + use[2]
                    + "','cause':{'seat':0,'card':'" + use[0] + "','id':" + c.getId() + "}}"), log.events().toString());
        }
        assertEquals(all(log, "cast").size(), 0);
    }

    @Test
    public void aCounteredSpellNamesTheCounterspell() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        SpellAbility bolt = put(g, me, "Lightning Bolt", ann);
        SpellAbility no = put(g, ann, "Counterspell", bolt);
        resolve(g);
        int boltId = bolt.getHostCard().getId();
        assertEquals(only(log, "counter"), json("{'t':'counter','seat':0,'card':'Lightning Bolt','id':" + boltId
                + ",'by':{'seat':1,'card':'Counterspell','id':" + no.getHostCard().getId() + "}}"));
        assertEquals(all(log, "cast").get(1).get("targets"), json("[{'kind':'spell','id':" + boltId + ",'seat':0}]"));
        assertEquals(all(log, "damage").size(), 0);
        assertEquals(all(log, "fizzle").size(), 0);
    }

    @Test
    public void aCounteredAbilityIsNotItsCardCountered() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card pinger = add("Prodigal Sorcerer", me, ZoneType.Battlefield);
        SpellAbility ping = activated(pinger);
        ping.setActivatingPlayer(me);
        ping.getTargets().add(ann);
        g.getStack().addAndUnfreeze(ping);
        put(g, ann, "Stifle", g.getStack().peekAbility());
        resolve(g);
        assertEquals(all(log, "damage").size(), 0, log.events().toString());
        assertEquals(all(log, "counter").size(), 0, log.events().toString());
        assertEquals(only(log, "cast").get("targets"), json("[{'kind':'ability','id':" + pinger.getId() + ",'seat':0}]"));
    }

    @Test
    public void aSpellWithoutItsTargetFizzles() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        SpellAbility bolt = put(g, me, "Lightning Bolt", bears);
        put(g, ann, "Unsummon", bears);
        resolve(g);
        assertEquals(only(log, "fizzle"), json("{'t':'fizzle','seat':0,'card':'Lightning Bolt','id':" + bolt.getHostCard().getId() + "}"));
        assertEquals(all(log, "damage").size(), 0);
    }

    @Test
    public void lifeAnOpponentLosesWithoutDamageIsADrain() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        for (int i = 0; i < 2; i++) {
            add("Island", me, ZoneType.Library);
            add("Island", ann, ZoneType.Library);
        }
        play(g, me, "Sign in Blood", me);
        play(g, me, "Lightning Bolt", ann);
        assertEquals(all(log, "drain").size(), 0, "your own life, and damage: " + log.events());
        Card sign = play(g, me, "Sign in Blood", ann);
        assertEquals(only(log, "drain"), json("{'t':'drain','seat':0,'card':'Sign in Blood','id':" + sign.getId()
                + ",'amount':2,'target':{'kind':'player','seat':1}}"));
    }

    @Test
    public void aRewindTakesTheNewEventsBackToo() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        play(g, me, "Krenko's Command");
        JsonArray then = log.events();
        int mark = CardStatLog.mark(g);
        add("Island", me, ZoneType.Library);
        add("Island", me, ZoneType.Library);
        add("Grizzly Bears", ann, ZoneType.Hand);
        play(g, me, "Divination");
        play(g, me, "Mind Rot", ann);
        Card bears = add("Grizzly Bears", ann, ZoneType.Battlefield);
        play(g, me, "Unsummon", bears);
        // a sacrifice whose move was taken back must not explain the next one
        ann.addSacrificedThisTurn(bears, null);
        assertTrue(CardStatLog.mark(g) > mark + 8, log.events().toString());
        CardStatLog.rewound(g, mark);
        assertEquals(log.events(), then);
        Card again = add("Grizzly Bears", ann, ZoneType.Battlefield);
        ann.addSacrificedThisTurn(again, null);
        CardStatLog.rewound(g, mark);
        play(g, me, "Unsummon", again);
        assertEquals(leave(log, again.getId()).get("why").getAsString(), "effect");
    }

    @Test
    public void theNewEventsChangeNoTotal() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        for (int i = 0; i < 2; i++) {
            add("Island", ann, ZoneType.Library);
        }
        play(g, me, "Krenko's Command");
        play(g, me, "Unsummon", add("Grizzly Bears", ann, ZoneType.Battlefield));
        play(g, me, "Lightning Bolt", add("Grizzly Bears", ann, ZoneType.Battlefield));
        play(g, me, "Sign in Blood", ann);
        play(g, me, "Mind Rot", ann);
        put(g, ann, "Counterspell", put(g, me, "Lightning Bolt", ann));
        resolve(g);
        log.finish();
        Set<String> before = Set.of("deck", "cast", "damage", "life", "leave", "end");
        JsonArray old = new JsonArray();
        for (JsonElement el : log.events()) {
            JsonObject e = el.getAsJsonObject();
            boolean away = e.has("to") && Set.of("hand", "library").contains(e.get("to").getAsString());
            if (before.contains(e.get("t").getAsString()) && !away) {
                List.of("mana", "by", "x", "from", "targets", "why").forEach(e::remove);
                old.add(e);
            }
        }
        assertTrue(old.size() + 12 < log.events().size(), log.events().toString());
        assertEquals(CardStats.bySeat(log.events()), CardStats.bySeat(old));
        assertEquals(stat(log, 0, "Lightning Bolt", "casts"), 2);
    }

    @Test
    public void nothingFollowsTheEnd() {
        Game g = game();
        CardStatLog log = attached(g);
        Player me = g.getPlayers().get(0), ann = g.getPlayers().get(1);
        int mark = CardStatLog.mark(g);
        play(g, me, "Lightning Bolt", ann);
        log.finish();
        JsonArray done = log.events();
        play(g, me, "Lightning Bolt", ann);
        CardStatLog.rewound(g, mark);
        log.finish();
        assertEquals(log.events(), done);
        assertEquals(types(done).get(done.size() - 1), "end");
    }

    private static Game game() {
        return game(false);
    }

    private static Game game(boolean commander) {
        List<RegisteredPlayer> regs = new ArrayList<>();
        for (String name : new String[] {"Me", "Ann"}) {
            regs.add(new RegisteredPlayer(new Deck()).setPlayer(new LobbyPlayerAi(name, null)));
        }
        GameRules rules = new GameRules(commander ? GameType.Commander : GameType.Constructed);
        if (commander) {
            // the graveyard-to-command-zone state-based action only runs in a commander variant
            rules.addAppliedVariant(GameType.Commander);
        }
        Game game = new Game(regs, rules, new Match(rules, regs, "Test"));
        game.setAge(GameStage.Play);
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, game.getPlayers().get(0));
        return game;
    }

    private static CardStatLog attached(Game g) {
        CardStatLog log = new CardStatLog();
        log.attach(g);
        return log;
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

    private static void cast(Game g, Player who, String name, Object... targets) {
        Card c = add(name, who, ZoneType.Hand);
        g.getAction().checkStateEffects(true);
        SpellAbility sa = c.getFirstSpellAbility();
        sa.setActivatingPlayer(who);
        for (Object t : targets) {
            sa.getTargets().add((forge.game.GameObject) t);
        }
        g.getStack().addAndUnfreeze(sa);
        for (int i = 0; i < 12 && !g.getStack().isEmpty(); i++) {
            g.getStack().resolveStack();
            g.getAction().checkStateEffects(true);
        }
        g.getAction().checkStateEffects(true);
    }

    /** Casts a card for its mana, as the AI pays it. */
    private static void pay(Game g, Player who, Card c, Consumer<SpellAbility> choose) {
        g.getAction().checkStateEffects(true);
        SpellAbility sa = c.getFirstSpellAbility();
        sa.setActivatingPlayer(who);
        assertTrue(ComputerUtil.handlePlayingSpellAbility(who, sa, choose), "not cast: " + c);
        resolve(g);
    }

    /** Puts a spell on the stack for free, through the stack zone as a real cast goes. */
    private static SpellAbility put(Game g, Player who, String name, Object... targets) {
        Card c = add(name, who, ZoneType.Hand);
        g.getAction().checkStateEffects(true);
        SpellAbility sa = c.getFirstSpellAbility();
        sa.setActivatingPlayer(who);
        sa.setHostCard(g.getAction().moveToStack(c, sa));
        for (Object t : targets) {
            sa.getTargets().add((forge.game.GameObject) t);
        }
        g.getStack().addAndUnfreeze(sa);
        return sa;
    }

    private static SpellAbility activated(Card c) {
        for (SpellAbility sa : c.getSpellAbilities()) {
            if (sa.isActivatedAbility()) {
                return sa;
            }
        }
        throw new AssertionError("no activated ability on " + c);
    }

    private static Card play(Game g, Player who, String name, Object... targets) {
        SpellAbility sa = put(g, who, name, targets);
        resolve(g);
        return sa.getHostCard();
    }

    private static void resolve(Game g) {
        for (int i = 0; i < 12 && !g.getStack().isEmpty(); i++) {
            g.getStack().resolveStack();
            g.getAction().checkStateEffects(true);
        }
    }

    private static JsonElement json(String s) {
        return JsonParser.parseString(s); // lenient: 'single quotes'
    }

    private static List<String> types(JsonArray events) {
        List<String> out = new ArrayList<>();
        events.forEach(e -> out.add(e.getAsJsonObject().get("t").getAsString()));
        return out;
    }

    private static List<JsonObject> all(CardStatLog log, String type) {
        List<JsonObject> out = new ArrayList<>();
        for (JsonElement e : log.events()) {
            if (type.equals(e.getAsJsonObject().get("t").getAsString())) {
                out.add(e.getAsJsonObject());
            }
        }
        return out;
    }

    private static JsonObject only(CardStatLog log, String type) {
        List<JsonObject> found = all(log, type);
        assertEquals(found.size(), 1, log.events().toString());
        return found.get(0);
    }

    private static int stat(CardStatLog log, int seat, String card, String stat) {
        Map<String, Integer> stats = CardStats.bySeat(log.events()).getOrDefault(seat, Map.of()).getOrDefault(card, Map.of());
        return stats.getOrDefault(stat, 0);
    }

    private static JsonObject leave(CardStatLog log, int id) {
        for (JsonElement e : log.events()) {
            JsonObject o = e.getAsJsonObject();
            if ("leave".equals(o.get("t").getAsString()) && o.get("id").getAsInt() == id) {
                return o;
            }
        }
        return null;
    }

    private static Map<String, Map<String, Map<String, Integer>>> readStats(JsonObject stats) {
        Map<String, Map<String, Map<String, Integer>>> out = new LinkedHashMap<>();
        for (String person : stats.keySet()) {
            Map<String, Map<String, Integer>> cards = new LinkedHashMap<>();
            for (String card : stats.getAsJsonObject(person).keySet()) {
                Map<String, Integer> ss = new LinkedHashMap<>();
                JsonObject s = stats.getAsJsonObject(person).getAsJsonObject(card);
                for (String stat : s.keySet()) {
                    ss.put(stat, s.get(stat).getAsInt());
                }
                cards.put(card, ss);
            }
            out.put(person, cards);
        }
        return out;
    }
}
