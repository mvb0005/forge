package forge.web;

import java.util.LinkedHashSet;
import java.util.Set;

import forge.ai.ComputerUtil;
import forge.game.Game;
import forge.game.GameObject;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardLists;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.zone.ZoneType;

/**
 * What the top of the stack, someone else's, is about to do to a seat: the permanents it would destroy, exile,
 * bounce, sacrifice or kill with damage, and whether it targets the seat or something it controls. Read on the
 * game's own prompt (the game is waiting), never from the flush thread.
 */
final class Threats {
    /** The top item's id, the seat's permanents it would take, and what it targets of theirs ("you", "your X"). */
    record Threat(int stackId, Set<Card> cards, String targeting) {
        boolean any() {
            return !cards.isEmpty() || targeting != null;
        }
    }

    private Threats() {}

    static Threat of(Game game, Player seat) {
        SpellAbilityStackInstance top = game.getStack().peek();
        if (top == null || top.getActivatingPlayer() == seat) {
            return null;
        }
        Set<Card> cards = new LinkedHashSet<>();
        try {
            // the AI's own read of the top: lethal damage, destroy, exile or bounce, -X/-X (it skips indestructible)
            for (GameObject o : ComputerUtil.predictThreatenedObjects(seat, null, true)) {
                if (o instanceof Card c && c.getController() == seat && c.isInPlay()) {
                    cards.add(c);
                }
            }
            // what it misses: "exile all creatures" (ChangeType) and "each player sacrifices all …"
            for (SpellAbility s = top.getSpellAbility(); s != null; s = s.getSubAbility()) {
                String valid = s.getApi() == ApiType.SacrificeAll ? s.getParam("ValidCards")
                        : s.getApi() == ApiType.ChangeZoneAll && leavesBattlefield(s) ? s.getParam("ChangeType") : null;
                if (valid != null) {
                    cards.addAll(CardLists.getValidCards(seat.getCardsIn(ZoneType.Battlefield), valid, s.getActivatingPlayer(), s.getHostCard(), s));
                }
            }
        } catch (RuntimeException e) {
            // a card the prediction doesn't understand: show what was found so far
        }
        return new Threat(top.getId(), cards, Yields.targeting(top.getSpellAbility(), seat));
    }

    private static boolean leavesBattlefield(SpellAbility s) {
        String origin = s.getParamOrDefault("Origin", "");
        String dest = s.getParamOrDefault("Destination", "");
        return origin.contains("Battlefield") && !dest.equals("Battlefield");
    }
}
