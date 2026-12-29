package forge.web;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import forge.game.card.Card;
import forge.game.player.Player;
import forge.game.trigger.Trigger;
import forge.game.trigger.WrappedAbility;
import forge.game.zone.ZoneType;
import forge.gamemodes.match.input.InputConfirm;
import forge.player.AutoYieldStore;

/**
 * "Always yes" and "Always no" to a "you may" trigger (docs/AUTOPASS.md), on upstream's memory of trigger decisions
 * (YieldController): the engine asks it before every confirm. This tells that confirm from other yes/no questions and
 * finds the cards a remembered answer is about.
 */
final class OptionalTriggers {
    private static final List<ZoneType> OPEN = List.of(ZoneType.Battlefield, ZoneType.Command, ZoneType.Graveyard, ZoneType.Exile);

    private OptionalTriggers() {}

    /** An answer the seat asked to be given from now on. cards: the ids of its cards with that trigger, at the last decision point. */
    record Always(String key, String card, String text, boolean yes, Set<Integer> cards) {
        Always on(Set<Integer> now) {
            return new Always(key, card, text, yes, now);
        }
    }

    /** The trigger whose "you may" this input asks, or null: only PlayerControllerHuman.confirmTrigger confirms a wrapper. */
    static WrappedAbility asked(Object input) {
        return input instanceof InputConfirm c && c.getSpellAbility() instanceof WrappedAbility w ? w : null;
    }

    /** What the engine remembers the answer under: the ability's text, the same for every copy of the card. */
    static String key(WrappedAbility w) {
        return AutoYieldStore.abilitySuffix(w.yieldKey());
    }

    /** The seat's own cards in the open that have this trigger. Reads the game: only at a decision point. */
    static Set<Integer> cards(Player seat, String key) {
        Set<Integer> out = new LinkedHashSet<>();
        for (Card c : seat.getGame().getCardsIn(OPEN)) {
            if (c.getController() != seat || c.isFaceDown()) {
                continue;
            }
            for (Trigger t : c.getTriggers()) {
                if (t.hasParam("OptionalDecider") && key.equals(AutoYieldStore.abilitySuffix(c + ": " + t))) {
                    out.add(c.getId());
                }
            }
        }
        return out;
    }
}
