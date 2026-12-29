package forge.game.card;

import org.testng.AssertJUnit;
import org.testng.annotations.Test;

import forge.ai.AITest;
import forge.game.Game;
import forge.game.phase.PhaseType;
import forge.game.player.Player;

/** The rules text of a creature, with what static abilities of other permanents say about blocking it. */
public class AbilityTextTest extends AITest {
    private static String text(Card c) {
        return c.getAbilityText(c.getCurrentState());
    }

    private Game mainPhase() {
        Game game = initAndCreateGame();
        game.getPhaseHandler().devModeSet(PhaseType.MAIN1, game.getPlayers().get(1));
        return game;
    }

    @Test
    public void plainCreatureHasNoText() {
        Game game = mainPhase();
        Card bears = addCard("Grizzly Bears", game.getPlayers().get(1));
        game.getAction().checkStateEffects(true);
        AssertJUnit.assertEquals("", text(bears));
    }

    @Test
    public void limitOnBlockersIsShownOnTheCreaturesItApplies() {
        Game game = mainPhase();
        Player p = game.getPlayers().get(1);
        Card bears = addCard("Grizzly Bears", p);
        Card theirs = addCard("Grizzly Bears", game.getPlayers().get(0));
        addCard("Familiar Ground", p);
        game.getAction().checkStateEffects(true);
        AssertJUnit.assertEquals("Each creature you control can't be blocked by more than one creature.", text(bears));
        AssertJUnit.assertEquals("", text(theirs));
    }

    @Test
    public void conditionalEvasionIsShownOnlyWhileItsConditionHolds() {
        Game game = mainPhase();
        Player p = game.getPlayers().get(1);
        Card other = addCard("Novice Inspector", p);
        addCard("Detective of the Month", p);
        game.getAction().checkStateEffects(true);
        String own = text(other);
        AssertJUnit.assertFalse(own, own.contains("can't be blocked"));

        p.setBlessing(true, null);
        game.getAction().checkStateEffects(true);
        AssertJUnit.assertEquals(own + "\r\n\r\nAs long as you have the city's blessing, Detectives you control can't be blocked.",
                text(other));
    }

    @Test
    public void conditionalBonusIsNotTextOfTheCreaturesItAffects() {
        Game game = mainPhase();
        Player p = game.getPlayers().get(1);
        Card bears = addCard("Grizzly Bears", p);
        addCard("Thunderfoot Baloth", p);
        game.getAction().checkStateEffects(true);
        AssertJUnit.assertEquals("", text(bears));

        Card commander = addCard("Isamaru, Hound of Konda", p);
        commander.setCommander(true);
        game.getAction().checkStateEffects(true);
        AssertJUnit.assertEquals(4, bears.getNetPower());
        AssertJUnit.assertEquals("Trample", text(bears));
    }
}
