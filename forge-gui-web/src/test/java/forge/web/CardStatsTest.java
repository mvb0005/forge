package forge.web;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.testng.annotations.BeforeClass;
import org.testng.annotations.Test;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import forge.StaticData;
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
