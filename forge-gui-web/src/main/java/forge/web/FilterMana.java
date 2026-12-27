package forge.web;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;

import forge.ai.AvailableActions;
import forge.ai.ComputerUtilAbility;
import forge.ai.ComputerUtilMana;
import forge.ai.PlayerControllerAi;
import forge.card.mana.ManaAtom;
import forge.card.mana.ManaCostShard;
import forge.game.ability.ApiType;
import forge.game.card.Card;
import forge.game.card.CardPlayOption;
import forge.game.card.CardView;
import forge.game.cost.CostPart;
import forge.game.mana.Mana;
import forge.game.mana.ManaCostBeingPaid;
import forge.game.player.Player;
import forge.game.replacement.ReplacementEffect;
import forge.game.replacement.ReplacementType;
import forge.game.spellability.AbilityManaPart;
import forge.game.spellability.SpellAbility;
import forge.game.staticability.StaticAbilityMode;
import forge.game.trigger.Trigger;
import forge.game.trigger.TriggerType;
import forge.game.zone.ZoneType;

/**
 * A second opinion on "nothing you can pay for", for a seat with a filter source (Cascade Bluffs, a Signet). The engine's
 * simulated payment gets those wrong: it can take the filter ability with nothing left to pay for it and never try the
 * land's own {C}, so auto-pass skipped a payable Sol Ring. Fixed upstream in #13374 and #12933: review after the next
 * upstream merge. This only counts mana and leans high: a wasted stop is better than a wrong pass.
 * It must leave no trace. A colour choice stored on a mana ability would be used for the player's next tap.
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
                if (!sa.isManaAbility() && sa.getPayCosts().hasManaCost() && ComputerUtilAbility.isFullyTargetable(sa) && enough(sa, seat)
                        && AvailableActions.isAllowed(sa, seat)) {
                    cards.add(c.getView());
                    break;
                }
            }
        }
        return cards;
    }

    /**
     * Floating mana, plus the most each source could add, covers what it costs now (commander tax, Thalia, a Medallion),
     * and there could be enough of each colour.
     */
    static boolean enough(SpellAbility sa, Player seat) {
        ManaCostBeingPaid cost = costNow(sa, seat);
        int need = 0;
        Map<Integer, Integer> colors = new HashMap<>(); // the ones nothing else can stand in for
        for (ManaCostShard s : cost.getDistinctShards()) {
            int n = s.isPhyrexian() ? 0 : cost.getUnpaidShards(s); // {2/W} can be one mana, {W/P} none
            need += n;
            if (n > 0 && s.isMonoColor() && !s.isHybrid()) {
                colors.merge((int) s.getColorMask(), n, Integer::sum);
            }
        }
        int have = seat.getManaPool().totalMana();
        int plain = have; // without the filters, which need mana from somewhere else first
        Map<Card, List<SpellAbility>> sources = new HashMap<>();
        for (Card c : seat.getCardsIn(Set.of(ZoneType.Hand, ZoneType.Battlefield))) {
            List<SpellAbility> usable = c.getManaAbilities().stream().filter(m -> usable(c, m)).toList();
            if (!usable.isEmpty() && (c != sa.getHostCard() || !sa.getPayCosts().hasTapCost())) {
                sources.put(c, usable);
                have += usable.stream().mapToInt(FilterMana::net).max().orElse(0);
                plain += usable.stream().filter(m -> !m.getPayCosts().hasManaCost()).mapToInt(FilterMana::net).max().orElse(0);
            }
        }
        if (need > 0 && plain == 0) {
            return false;
        }
        int more = added(sources.keySet(), seat);
        if (have + more < need) {
            return false;
        }
        if (anyColorWillDo(sa, seat)) {
            return true;
        }
        int needed = colors.keySet().stream().reduce(0, (a, b) -> a | b);
        int pips = colors.values().stream().mapToInt(Integer::intValue).sum();
        // when it takes a filter, and only mana of the needed colours can start one, that mana is gone
        int start = plain + more < need && !startsWithout(needed, sources, seat) ? 1 : 0;
        return colors.entrySet().stream().allMatch(e -> made(e.getKey(), sources, seat) + more >= e.getValue())
                && made(needed, sources, seat) + more - start >= pips;
    }

    /** Whether there is mana to pay for a filter that isn't of these colours, nor made instead of them. */
    private static boolean startsWithout(int colors, Map<Card, List<SpellAbility>> sources, Player seat) {
        for (Mana m : seat.getManaPool()) {
            if ((m.getColor() & colors) == 0) {
                return true;
            }
        }
        return sources.values().stream().anyMatch(ms -> {
            int most = ms.stream().mapToInt(m -> amount(m, colors)).max().orElse(0);
            return ms.stream().anyMatch(m -> !m.getPayCosts().hasManaCost() && amount(m, colors) == most && amount(m) > most);
        });
    }

    /** As the engine's own scan does it: with the AI choosing, so that nobody is asked how to reduce a cost. */
    private static ManaCostBeingPaid costNow(SpellAbility sa, Player seat) {
        AtomicReference<ManaCostBeingPaid> cost = new AtomicReference<>();
        seat.runWithController(() -> cost.set(ComputerUtilMana.calculateManaCost(sa.getPayCosts(), sa, seat, true, 0, false)),
                new PlayerControllerAi(seat.getGame(), seat, seat.getOriginalLobbyPlayer()));
        return cost.get();
    }

    /** The most mana of these colours there could be. A filter's counts only when something else could pay to use it. */
    private static int made(int wanted, Map<Card, List<SpellAbility>> sources, Player seat) {
        int pool = 0;
        int made = 0;
        for (Mana m : seat.getManaPool()) {
            pool |= m.getColor();
            made += (m.getColor() & wanted) != 0 ? 1 : 0;
        }
        for (Card c : sources.keySet()) {
            int elsewhere = pool | sources.entrySet().stream().filter(e -> e.getKey() != c)
                    .flatMap(e -> e.getValue().stream()).mapToInt(FilterMana::colors).reduce(0, (a, b) -> a | b);
            int most = 0;
            for (SpellAbility m : sources.get(c)) {
                boolean payable = elsewhere != 0 || !m.getPayCosts().hasManaCost();
                for (ManaCostShard s : m.getPayCosts().getTotalMana()) {
                    payable &= s.getColorMask() == 0 || (s.getColorMask() & elsewhere) != 0;
                }
                int amount = payable ? amount(m, wanted) : 0;
                if (amount > 0) {
                    most = Math.max(most, once(m) ? amount : PLENTY);
                }
            }
            made += most;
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
        CardPlayOption play = sa.getMayPlayOption(); // a commander has one too, and it doesn't change what pays for it
        return play != null && (play.isIgnoreManaCostColor() || play.isIgnoreManaCostType() || play.isIgnoreSnowSourceManaCostColor())
                || sa.getGrantorStatic() != null || sa.hasParam("ManaConversion")
                || seat.hasKeyword("PayLifeInsteadOf:B")
                || !seat.getGame().getCardsWithStaticAbility(StaticAbilityMode.ManaConvert).isEmpty()
                || sa.getHostCard().getStaticAbilities().stream().anyMatch(s -> s.checkMode(StaticAbilityMode.ManaConvert));
    }

    private static boolean usable(Card c, SpellAbility m) {
        return c.isInZone(m.getRestrictions().getZone()) && !(m.getPayCosts().hasTapCost() && (c.isTapped() || c.isAbilitySick()));
    }

    /** What a mana ability adds beyond the mana it costs. */
    private static int net(SpellAbility m) {
        int net = amount(m) - m.getPayCosts().getTotalMana().getCMC();
        return net <= 0 ? 0 : once(m) ? net : PLENTY;
    }

    private static int amount(SpellAbility m) {
        int made = 0;
        for (SpellAbility s = m; s != null; s = s.getSubAbility()) {
            made += s.getManaPart() != null && s.getManaPart().isSpecialMana() ? PLENTY : s.amountOfManaGenerated(true);
        }
        return made;
    }

    /** What of it could be of these colours: one of a Signet's two, both of a filter land's. */
    private static int amount(SpellAbility m, int wanted) {
        if ((colors(m) & wanted) == 0) {
            return 0;
        }
        AbilityManaPart part = m.getManaPart();
        if (m.getSubAbility() != null || part == null || m.getApi() != ApiType.Mana || part.isAnyMana() || part.isComboMana() || part.isSpecialMana()) {
            return amount(m);
        }
        String[] made = part.mana(m).split(" ");
        long ofThese = Stream.of(made).filter(s -> (ManaAtom.fromName(s) & wanted) != 0).count();
        return ofThese == 0 ? amount(m) : (int) ofThese * (amount(m) / made.length);
    }

    private static boolean once(SpellAbility m) {
        return m.getPayCosts().hasTapCost() || m.getPayCosts().getCostParts().stream().anyMatch(CostPart::payCostFromSource);
    }

    /** What Wild Growth, Mana Flare or Mana Reflection could add when the seat taps these: any colour, as far as we know. */
    private static int added(Set<Card> sources, Player seat) {
        int more = 0;
        for (Card c : seat.getGame().getCardsIn(ZoneType.Battlefield)) {
            for (Trigger t : c.getTriggers()) {
                if (t.getMode() == TriggerType.TapsForMana && t.matchesValidParam("Activator", seat)) {
                    SpellAbility adds = t.ensureAbility();
                    int each = adds == null || !adds.getParamOrDefault("Amount", "1").matches("\\d+") ? PLENTY : Math.max(1, amount(adds));
                    more += each * (int) sources.stream().filter(s -> t.matchesValidParam("ValidCard", s)).count();
                }
            }
            for (ReplacementEffect r : c.getReplacementEffects()) {
                if (r.getMode() == ReplacementType.ProduceMana && r.matchesValidParam("ValidPlayer", seat) && r.matchesValidParam("ValidActivator", seat)
                        && sources.stream().anyMatch(s -> r.matchesValidParam("ValidCard", s))) {
                    more += PLENTY;
                }
            }
        }
        return more;
    }
}
