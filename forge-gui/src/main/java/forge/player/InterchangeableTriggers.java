package forge.player;

import java.util.EnumSet;
import java.util.Map;
import java.util.Set;

import forge.game.ability.ApiType;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.Trigger;
import forge.game.trigger.WrappedAbility;

/**
 * Triggers of one ability that differ only in what triggered them, where the effect never looks at that (Quest for
 * Renewal's, one per creature tapped): their order on the stack can't matter, so orderSimultaneousSa needn't ask.
 * Errs on the side of asking: only simple effects without targets, with fixed amounts, count.
 */
final class InterchangeableTriggers {
    private static final Set<ApiType> SIMPLE = EnumSet.of(ApiType.PutCounter, ApiType.Draw, ApiType.GainLife,
            ApiType.LoseLife, ApiType.Token, ApiType.Mill, ApiType.Scry, ApiType.Surveil);

    private InterchangeableTriggers() {}

    static boolean areSame(final SpellAbility a, final SpellAbility b) {
        if (!(a instanceof WrappedAbility first) || !(b instanceof WrappedAbility second)) {
            return false;
        }
        final Trigger trigger = first.getTrigger();
        return trigger.getId() == second.getTrigger().getId()
                && first.getHostCard().equals(second.getHostCard())
                && first.getHostCard().getGameTimestamp() == second.getHostCard().getGameTimestamp()
                && ignoresCause(trigger)
                && ignoresCause(first.getWrappedAbility()) && ignoresCause(second.getWrappedAbility());
    }

    /** The checks it makes as it resolves, and who decides, don't depend on what triggered it (evolve's do). */
    private static boolean ignoresCause(final Trigger trigger) {
        return trigger.getKeyword() == null && !trigger.hasParam("Condition")
                && trigger.getMapParams().entrySet().stream().noneMatch(p -> !isText(p) && p.getValue().contains("Trigger"));
    }

    private static boolean ignoresCause(final SpellAbility effect) {
        for (SpellAbility sa = effect; sa != null; sa = sa.getSubAbility()) {
            if (!SIMPLE.contains(sa.getApi()) || sa.usesTargeting()
                    || !sa.getAdditionalAbilities().isEmpty() || !sa.getAdditionalAbilityLists().isEmpty()) {
                return false;
            }
            for (final Map.Entry<String, String> p : sa.getMapParams().entrySet()) {
                if (!isText(p) && !p.getKey().equals("SubAbility") && (p.getKey().contains("Trigger") || mayReadCause(sa, p.getValue()))) {
                    return false;
                }
            }
        }
        return true;
    }

    private static boolean isText(final Map.Entry<String, String> param) {
        return param.getKey().endsWith("Description");
    }

    /** It names what triggered the ability, or a computed value (X, an SVar), which may come from that. */
    private static boolean mayReadCause(final SpellAbility sa, final String value) {
        if (value.contains("Trigger") || value.contains("$")) {
            return true;
        }
        for (final String word : value.split("\\W+")) {
            if (word.equals("X") || !word.isEmpty() && sa.hasSVar(word)) {
                return true;
            }
        }
        return false;
    }
}
