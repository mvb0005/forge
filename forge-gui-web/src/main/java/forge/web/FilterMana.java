package forge.web;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import forge.ai.ComputerUtilAbility;
import forge.card.mana.ManaAtom;
import forge.card.mana.ManaCost;
import forge.card.mana.ManaCostShard;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardView;
import forge.game.cost.Cost;
import forge.game.cost.CostPart;
import forge.game.mana.Mana;
import forge.game.player.Player;
import forge.game.replacement.ReplacementType;
import forge.game.spellability.AbilityManaPart;
import forge.game.spellability.SpellAbility;
import forge.game.staticability.StaticAbilityMode;
import forge.game.trigger.TriggerType;
import forge.game.zone.ZoneType;

/**
 * A second opinion on "nothing you can pay for", for a seat with a filter source (Cascade Bluffs, a Signet). The engine's
 * simulated payment gets those wrong: it can take the filter ability with nothing left to pay for it and never try the
 * land's own {C}, so auto-pass skipped a payable Sol Ring. Fixed upstream in #13374 and #12933: review after the next
 * upstream merge. This only counts mana and leans high: a wasted stop is better than a wrong pass.
 * It must stay a pure read. A colour choice stored on a mana ability would be used for the player's next tap.
 */
final class FilterMana {
    private static final int PLENTY = 1000; // more than we can count

    private FilterMana() {}

    /** The cards with something the seat might pay for; none without an untapped filter source (the engine is right then). */
    static Set<CardView> mayPayFor(Player seat) {
        Set<CardView> cards = new HashSet<>();
        if (seat.getCardsIn(ZoneType.Battlefield).stream().noneMatch(c -> c.isUntapped()
                && c.getManaAbilities().stream().anyMatch(m -> m.getPayCosts().hasManaCost()))) {
            return cards;
        }
        for (Card c : seat.getCardsIn(Set.of(ZoneType.Hand, ZoneType.Battlefield, ZoneType.Flashback))) {
            for (SpellAbility sa : c.getAllPossibleAbilities(seat, true)) {
                if (!sa.isManaAbility() && sa.getPayCosts().hasManaCost() && ComputerUtilAbility.isFullyTargetable(sa) && enough(sa, seat)) {
                    cards.add(c.getView());
                    break;
                }
            }
        }
        return cards;
    }

    /** Floating mana, plus the most each source could add, covers the printed cost, and something can make each colour. */
    static boolean enough(SpellAbility sa, Player seat) {
        ManaCost cost = sa.getPayCosts().getTotalMana();
        int need = Math.max(0, cost.getGenericCost());
        int colors = 0; // the ones nothing else can stand in for
        for (ManaCostShard s : cost) {
            need += s == ManaCostShard.X || s.isPhyrexian() ? 0 : 1; // {2/W} can be one mana, {W/P} none
            colors |= s.isMonoColor() && !s.isHybrid() && !s.isPhyrexian() ? s.getColorMask() : 0;
        }
        int have = seat.getManaPool().totalMana();
        int pool = 0;
        for (Mana m : seat.getManaPool()) {
            pool |= m.getColor();
        }
        Map<Card, List<SpellAbility>> sources = new HashMap<>();
        for (Card c : seat.getCardsIn(Set.of(ZoneType.Hand, ZoneType.Battlefield))) {
            List<SpellAbility> usable = c.getManaAbilities().stream().filter(m -> usable(c, m)).toList();
            if (!usable.isEmpty() && (c != sa.getHostCard() || !sa.getPayCosts().hasTapCost())) {
                sources.put(c, usable);
                have += usable.stream().mapToInt(FilterMana::net).max().orElse(0);
            }
        }
        if (have > 0 && seat.getGame().getCardsIn(ZoneType.Battlefield).stream().anyMatch(FilterMana::addsMana)) {
            return true;
        }
        return have >= need && (anyColorWillDo(sa, seat) || (colors & ~(pool | made(sources, pool))) == 0);
    }

    /** The colours the sources can make. A filter's count only when something else could pay to use it. */
    private static int made(Map<Card, List<SpellAbility>> sources, int pool) {
        int made = 0;
        for (Card c : sources.keySet()) {
            int elsewhere = pool | sources.entrySet().stream().filter(e -> e.getKey() != c)
                    .flatMap(e -> e.getValue().stream()).mapToInt(FilterMana::colors).reduce(0, (a, b) -> a | b);
            for (SpellAbility m : sources.get(c)) {
                boolean payable = true;
                for (ManaCostShard s : m.getPayCosts().getTotalMana()) {
                    payable &= s.getColorMask() == 0 || (s.getColorMask() & elsewhere) != 0;
                }
                made |= payable && (elsewhere != 0 || !m.getPayCosts().hasManaCost()) ? colors(m) : 0;
            }
        }
        return made;
    }

    /** The mana types an ability can make; all of them when it isn't plain. */
    private static int colors(SpellAbility m) {
        int mask = 0;
        for (SpellAbility s = m; s != null; s = s.getSubAbility()) {
            AbilityManaPart part = s.getManaPart();
            if (part == null) {
                continue;
            }
            if (part.isAnyMana() || part.isSpecialMana() || s.getApi() != ApiType.Mana) {
                return ManaAtom.ALL_MANA_TYPES;
            }
            for (String made : part.mana(s).split(" ")) {
                int type = made.isEmpty() ? 0 : ManaAtom.fromName(made);
                if (type == 0) {
                    return ManaAtom.ALL_MANA_TYPES;
                }
                mask |= type;
            }
        }
        return mask == 0 ? ManaAtom.ALL_MANA_TYPES : mask;
    }

    /** Something may let the seat pay with the wrong colour (Chromatic Orrery, K'rrik, a card played off another's effect). */
    private static boolean anyColorWillDo(SpellAbility sa, Player seat) {
        return sa.getMayPlayOption() != null || sa.getGrantorStatic() != null || sa.hasParam("ManaConversion")
                || seat.hasKeyword("PayLifeInsteadOf:B")
                || !seat.getGame().getCardsWithStaticAbility(StaticAbilityMode.ManaConvert).isEmpty()
                || sa.getHostCard().getStaticAbilities().stream().anyMatch(s -> s.checkMode(StaticAbilityMode.ManaConvert));
    }

    private static boolean usable(Card c, SpellAbility m) {
        return c.isInZone(m.getRestrictions().getZone()) && !(m.getPayCosts().hasTapCost() && c.isTapped());
    }

    /** What a mana ability adds beyond the mana it costs. */
    private static int net(SpellAbility m) {
        Cost cost = m.getPayCosts();
        int made = -cost.getTotalMana().getCMC();
        for (SpellAbility s = m; s != null; s = s.getSubAbility()) {
            made += s.getManaPart() != null && s.getManaPart().isSpecialMana() ? PLENTY : s.amountOfManaGenerated(true);
        }
        boolean once = cost.hasTapCost() || cost.getCostParts().stream().anyMatch(CostPart::payCostFromSource);
        return made <= 0 ? 0 : once ? made : PLENTY;
    }

    /** Wild Growth, Mana Flare, Mana Reflection: lands make more than they say. */
    private static boolean addsMana(Card c) {
        return c.getTriggers().stream().anyMatch(t -> t.getMode() == TriggerType.TapsForMana)
                || c.getReplacementEffects().stream().anyMatch(r -> r.getMode() == ReplacementType.ProduceMana);
    }
}
