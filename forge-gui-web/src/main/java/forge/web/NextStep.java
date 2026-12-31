package forge.web;

import java.util.Map;

import forge.game.Game;
import forge.game.ability.AbilityKey;
import forge.game.combat.Combat;
import forge.game.phase.PhaseHandler;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.replacement.ReplacementType;

/**
 * Where the turn goes when everyone passes with an empty stack (`buttons.next`), as PhaseHandler will advance it: to
 * the step itself, whether or not it stops anyone. Read while the engine waits at a priority prompt.
 */
final class NextStep {
    private NextStep() {}

    /** The step after this one, or null when passing doesn't move the turn on or it isn't certain where to. */
    static PhaseType of(Game game) {
        PhaseHandler ph = game.getPhaseHandler();
        PhaseType now = ph.getPhase();
        Player turn = ph.getPlayerTurn();
        // a cleanup step with priority repeats itself (514.3a)
        if (now == null || turn == null || now == PhaseType.CLEANUP || turn.isPhasesReversed() || !game.getStack().isEmpty()) {
            return null;
        }
        PhaseType next = PhaseType.getNext(now, false);
        for (PhaseType p : PhaseType.values()) {
            if (ph.hasExtraPhaseAfter(now, p)) {
                next = p;
            }
        }
        if (next == PhaseType.COMBAT_DECLARE_BLOCKERS) {
            Combat combat = ph.getCombat();
            if (combat == null || combat.getAttackers().isEmpty()) {
                next = PhaseType.COMBAT_END; // nothing attacks: no blocks and no damage (508.8)
            }
        }
        Map<AbilityKey, Object> params = AbilityKey.mapFromAffected(turn);
        params.put(AbilityKey.Phase, next);
        return game.getReplacementHandler().getReplacementList(ReplacementType.BeginPhase, params, null).isEmpty() ? next : null;
    }
}
