package forge.web;

import com.google.common.eventbus.Subscribe;
import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import forge.deck.CardPool;
import forge.deck.Deck;
import forge.game.Game;
import forge.game.GameOutcome;
import forge.game.ability.AbilityKey;
import forge.game.card.Card;
import forge.game.event.GameEventGameOutcome;
import forge.game.event.GameEventSpellResolved;
import forge.game.event.GameEventTurnBegan;
import forge.game.mana.Mana;
import forge.game.player.Player;
import forge.game.player.RegisteredPlayer;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.TargetChoices;
import forge.game.trigger.TriggerType;
import forge.game.zone.CostPaymentStack;
import forge.game.zone.ZoneType;
import forge.item.PaperCard;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.WeakHashMap;
import java.util.function.Consumer;

/**
 * One match's stat events (docs/CARD-STATS.md). They name hidden cards (hands, draws), so they go to the tracker
 * only. A rewind cuts the list back, so nothing may keep a total outside it. Attached to the real game only: an AI
 * simulation is a new Game, and its handler has no observer. Read from the game thread; {@link #events()} copies for
 * anyone else.
 */
final class CardStatLog {
    private static final Set<TriggerType> MODES = EnumSet.of(
            TriggerType.DamageDone, TriggerType.LifeGained, TriggerType.ChangesZone, TriggerType.SpellCast,
            TriggerType.Drawn, TriggerType.Sacrificed, TriggerType.Destroyed, TriggerType.Countered, TriggerType.LifeLost);
    private static final List<ZoneType> SHOWN = List.of(ZoneType.Hand, ZoneType.Library, ZoneType.Battlefield,
            ZoneType.Graveyard, ZoneType.Exile, ZoneType.Command, ZoneType.Stack);
    /** The real game's log, so a decision point can read it without MatchHost. An AI copy is a different Game. */
    private static final Map<Game, CardStatLog> LOGS = new WeakHashMap<>();
    /** Sends a milestone to every seat. Set for the match, cleared when it ends. */
    private static volatile Consumer<JsonObject> announcer;

    private final Object lock = new Object();
    private final JsonArray events = new JsonArray();
    private final Map<Integer, Integer> seatOf = new HashMap<>();
    private Map<Integer, Map<String, Map<String, Integer>>> lifetime = Map.of();
    /** Last total seen for a public card, so a tier is announced once. Seeded from lifetime, which is already reached. */
    private final Map<String, Integer> seen = new HashMap<>();
    private final Object bus = new Object() {
        @Subscribe
        public void outcome(GameEventGameOutcome event) {
            finish();
        }

        @Subscribe
        public void turnBegan(GameEventTurnBegan event) {
            safely(() -> turnEvent(event.turnNumber(), seatOf.get(event.turnOwner().getId())));
        }

        @Subscribe
        public void resolved(GameEventSpellResolved event) {
            if (event.hasFizzled()) {
                safely(() -> fizzle());
            }
        }
    };
    private Game game;
    private boolean ended;
    /** The permanent being sacrificed or destroyed right now: its move comes next, and doesn't say so itself. */
    private int goingId = -1;
    private String goingWhy;

    void attach(Game game) {
        synchronized (lock) {
            if (this.game != null) {
                return;
            }
            this.game = game;
            int i = 0;
            for (Player p : game.getRegisteredPlayers()) {
                seatOf.put(p.getId(), i);
                deck(i, p);
                i++;
            }
            safely(() -> {
                for (Player p : game.getRegisteredPlayers()) {
                    hand(p);
                }
                // the first turn began before the log was attached
                turnEvent(turn(), seatOf(game.getPhaseHandler().getPlayerTurn()));
            });
        }
        synchronized (LOGS) {
            LOGS.put(game, this);
        }
        game.getTriggerHandler().setObserver(MODES, this::onTrigger);
        game.subscribeToEvents(bus);
    }

    /**
     * The battlefield and the winner, once the outcome is set, or as they are when the match is closed without one.
     * The last event: a game thread that comes back after its match was closed adds nothing. Idempotent.
     */
    void finish() {
        synchronized (lock) {
            if (ended || game == null) {
                return;
            }
            safely(() -> {
                events.add(endEvent());
                ended = true;
            });
        }
    }

    /** Drop the game, so a finished match can be collected once the next one starts. */
    void detach() {
        Game g;
        synchronized (lock) {
            g = game;
            game = null;
        }
        if (g != null) {
            synchronized (LOGS) {
                LOGS.remove(g, this);
            }
        }
    }

    static void setAnnouncer(Consumer<JsonObject> next) {
        announcer = next;
    }

    /** Lifetime totals from the match spec, by seat. Set before the game starts. Totals already past a tier are not announced. */
    void lifetime(Map<Integer, Map<String, Map<String, Integer>>> stats) {
        synchronized (lock) {
            lifetime = stats == null ? Map.of() : stats;
            seen.clear();
            for (Map.Entry<Integer, Map<String, Map<String, Integer>>> seat : lifetime.entrySet()) {
                for (Map.Entry<String, Map<String, Integer>> card : seat.getValue().entrySet()) {
                    for (Map.Entry<String, Integer> stat : card.getValue().entrySet()) {
                        seen.put(key(seat.getKey(), card.getKey(), stat.getKey()), stat.getValue());
                    }
                }
            }
        }
    }

    /** Tiers this game just crossed, for cards the table can already see. Called on the game thread. */
    static void note(Game game) {
        if (game == null) {
            return;
        }
        CardStatLog log;
        synchronized (LOGS) {
            log = LOGS.get(game);
        }
        if (log != null) {
            log.noteMilestones();
        }
    }

    /** How many stat events the game has so far (-1: no log), to cut back to on a rewind. */
    static int mark(Game game) {
        CardStatLog log;
        synchronized (LOGS) {
            log = LOGS.get(game);
        }
        if (log == null) {
            return -1;
        }
        synchronized (log.lock) {
            return log.events.size();
        }
    }

    /** The game was rewound: what happened after {@code mark} was taken back and isn't counted. */
    static void rewound(Game game, int mark) {
        CardStatLog log;
        synchronized (LOGS) {
            log = LOGS.get(game);
        }
        if (log == null || mark < 0) {
            return;
        }
        synchronized (log.lock) {
            while (!log.ended && log.events.size() > mark) {
                log.events.remove(log.events.size() - 1);
            }
            log.goingId = -1;
        }
    }

    JsonArray events() {
        synchronized (lock) {
            return events.deepCopy();
        }
    }

    /** This game's cards to the credited name's totals: the owner's lifetime plus what that seat has done. */
    static Map<Integer, Map<String, Integer>> snapshot(Game game) {
        if (game == null) {
            return Map.of();
        }
        CardStatLog log;
        synchronized (LOGS) {
            log = LOGS.get(game);
        }
        return log == null ? Map.of() : log.forCards();
    }

    private Map<Integer, Map<String, Integer>> forCards() {
        Map<Integer, Map<String, Map<String, Integer>>> soFar;
        Map<Integer, Map<String, Map<String, Integer>>> life;
        Game g;
        synchronized (lock) {
            if (game == null) {
                return Map.of();
            }
            soFar = CardStats.bySeat(events);
            life = lifetime;
            g = game;
        }
        Map<Integer, Map<String, Integer>> out = new HashMap<>();
        for (Card c : g.getCardsIn(SHOWN)) {
            String name = creditedName(c);
            Integer seat = c.getOwner() == null ? null : seatOf.get(c.getOwner().getId());
            if (name == null || seat == null) {
                continue;
            }
            Map<String, Map<String, Integer>> gameSeat = soFar.getOrDefault(seat, Map.of());
            Map<String, Map<String, Integer>> lifeSeat = life.getOrDefault(seat, Map.of());
            Map<String, Integer> stats = CardStats.plus(lifeSeat.get(name), gameSeat.get(name));
            if (!stats.isEmpty()) {
                out.put(c.getId(), stats);
            }
        }
        return out;
    }

    private void noteMilestones() {
        Map<Integer, Map<String, Map<String, Integer>>> soFar;
        Map<Integer, Map<String, Map<String, Integer>>> life;
        Game g;
        synchronized (lock) {
            if (game == null) {
                return;
            }
            soFar = CardStats.bySeat(events);
            life = lifetime;
            g = game;
        }
        Map<String, int[]> face = new HashMap<>();
        for (Card c : g.getCardsIn(SHOWN)) {
            if (!publicFace(c)) {
                continue;
            }
            String name = creditedName(c);
            Integer seat = c.getOwner() == null ? null : seatOf.get(c.getOwner().getId());
            if (name == null || seat == null) {
                continue;
            }
            String id = seat + "\0" + name;
            int token = c.isToken() ? 1 : 0;
            int[] cur = face.get(id);
            if (cur == null || token < cur[1] || (token == cur[1] && c.getId() < cur[0])) {
                face.put(id, new int[] {c.getId(), token, seat});
            }
        }
        List<JsonObject> fresh = new ArrayList<>();
        synchronized (lock) {
            for (Map.Entry<String, int[]> e : face.entrySet()) {
                int split = e.getKey().indexOf('\0');
                int seat = e.getValue()[2];
                String name = e.getKey().substring(split + 1);
                Map<String, Integer> stats = CardStats.plus(
                        life.getOrDefault(seat, Map.of()).get(name),
                        soFar.getOrDefault(seat, Map.of()).get(name));
                for (Map.Entry<String, Integer> stat : stats.entrySet()) {
                    String k = key(seat, name, stat.getKey());
                    int before = seen.getOrDefault(k, 0);
                    int now = stat.getValue();
                    seen.put(k, now);
                    int tier = CardStats.crossed(before, now);
                    if (tier > 0) {
                        JsonObject m = new JsonObject();
                        m.addProperty("t", "milestone");
                        m.addProperty("seat", seat);
                        m.addProperty("cardId", e.getValue()[0]);
                        m.addProperty("card", name);
                        m.addProperty("stat", stat.getKey());
                        m.addProperty("value", tier);
                        fresh.add(m);
                    }
                }
            }
        }
        Consumer<JsonObject> send = announcer;
        if (send != null) {
            for (JsonObject m : fresh) {
                send.accept(m);
            }
        }
    }

    /** A face the whole table can see. A hand, a library, or a face-down card would name a card nobody has seen. */
    private static boolean publicFace(Card c) {
        if (c.isFaceDown() || c.getZone() == null) {
            return false;
        }
        ZoneType z = c.getZone().getZoneType();
        return z == ZoneType.Battlefield || z == ZoneType.Stack || z == ZoneType.Graveyard
                || z == ZoneType.Exile || z == ZoneType.Command;
    }

    private static String key(int seat, String card, String stat) {
        return seat + "\0" + card + "\0" + stat;
    }

    private void onTrigger(TriggerType mode, Map<AbilityKey, Object> params) {
        safely(() -> {
            switch (mode) {
                case SpellCast -> cast(params);
                case DamageDone -> damage(params);
                case LifeGained -> life(params);
                case ChangesZone -> moved(params);
                case Drawn -> drawn(params);
                case Sacrificed -> going(params, "sacrifice");
                case Destroyed -> going(params, "destroy");
                case Countered -> counter(params);
                case LifeLost -> drain(params);
                default -> { }
            }
        });
    }

    /** A stat that can't be read must not stop the game. */
    private static void safely(Runnable r) {
        try {
            r.run();
        } catch (RuntimeException e) {
            e.printStackTrace();
        }
    }

    private void append(JsonObject e) {
        synchronized (lock) {
            if (!ended) {
                events.add(e);
            }
        }
    }

    private void deck(int seat, Player p) {
        Set<String> names = new TreeSet<>();
        Deck deck = p.getRegisteredPlayer() == null ? null : p.getRegisteredPlayer().getDeck();
        CardPool main = deck == null ? null : deck.getMain();
        if (main != null) {
            for (Map.Entry<PaperCard, Integer> e : main) {
                if (e.getKey() != null && e.getKey().getName() != null) {
                    names.add(e.getKey().getName());
                }
            }
        }
        if (deck != null) {
            for (PaperCard c : deck.getCommanders()) {
                if (c != null && c.getName() != null) {
                    names.add(c.getName());
                }
            }
        }
        JsonArray cards = new JsonArray();
        for (String n : names) {
            cards.add(n);
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "deck");
        e.addProperty("seat", seat);
        e.add("cards", cards);
        append(e);
    }

    /** The hand a player starts with, mulligans done. {@code ids} runs beside {@code cards}. */
    private void hand(Player p) {
        JsonArray cards = new JsonArray();
        JsonArray ids = new JsonArray();
        for (Card c : p.getCardsIn(ZoneType.Hand)) {
            String name = creditedName(c);
            if (name != null) {
                cards.add(name);
                ids.add(c.getId());
            }
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "hand");
        e.addProperty("seat", seatOf(p));
        e.add("cards", cards);
        e.add("ids", ids);
        e.addProperty("mulligans", p.getStats().getMulliganCount());
        append(e);
    }

    private void turnEvent(int turn, Integer seat) {
        goingId = -1;
        if (seat == null) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "turn");
        e.addProperty("turn", turn);
        e.addProperty("seat", seat);
        append(e);
    }

    private void cast(Map<AbilityKey, Object> params) {
        SpellAbility sa = params.get(AbilityKey.SpellAbility) instanceof SpellAbility s ? s : null;
        Card card = sa == null ? null : sa.getHostCard();
        Player who = params.get(AbilityKey.Activator) instanceof Player p ? p : controller(card);
        String name = creditedName(card);
        Integer seat = seatOf(who);
        if (name == null || seat == null || card == null) {
            return;
        }
        JsonObject e = event("cast", seat, name, card.getId());
        safely(() -> payment(e, sa, card)); // the cast counts even if this can't be read
        append(e);
    }

    /** What the spell was cast for, from where and at what. */
    private void payment(JsonObject e, SpellAbility sa, Card card) {
        e.addProperty("mana", sa.getPayingMana().size());
        Map<Integer, Integer> sources = new LinkedHashMap<>();
        for (Mana m : sa.getPayingMana()) {
            if (m.getSourceCard() != null) {
                sources.merge(m.getSourceCard().getId(), 1, Integer::sum);
            }
        }
        JsonObject by = new JsonObject();
        sources.forEach((id, n) -> by.addProperty(String.valueOf(id), n));
        e.add("by", by);
        if (sa.getXManaCostPaid() != null) {
            e.addProperty("x", sa.getXManaCostPaid());
        }
        if (card.getCastFrom() != null) {
            e.addProperty("from", card.getCastFrom().getZoneType().name().toLowerCase(Locale.ROOT));
        }
        JsonArray targets = new JsonArray();
        for (TargetChoices chosen : sa.getAllTargetChoices()) {
            for (Object o : chosen) {
                JsonObject t = o instanceof SpellAbility on ? stackTarget(on) : target(o);
                if (t != null && !targets.contains(t)) {
                    targets.add(t);
                }
            }
        }
        e.add("targets", targets);
    }

    private void damage(Map<AbilityKey, Object> params) {
        Card source = params.get(AbilityKey.DamageSource) instanceof Card c ? c : null;
        int amount = number(params.get(AbilityKey.DamageAmount));
        String name = creditedName(source);
        Integer seat = seatOf(controller(source));
        if (name == null || seat == null || source == null || amount <= 0) {
            return;
        }
        JsonObject target = target(params.get(AbilityKey.DamageTarget));
        if (target == null) {
            return;
        }
        JsonObject e = event("damage", seat, name, source.getId());
        e.addProperty("amount", amount);
        e.addProperty("combat", Boolean.TRUE.equals(params.get(AbilityKey.IsCombatDamage)));
        e.add("target", target);
        append(e);
    }

    private void life(Map<AbilityKey, Object> params) {
        Card source = params.get(AbilityKey.Source) instanceof Card c ? c : null;
        Player who = params.get(AbilityKey.Player) instanceof Player p ? p : null;
        int amount = number(params.get(AbilityKey.LifeAmount));
        // "life its abilities gained its controller": life a card gains for someone else is not this stat
        if (source == null || who == null || amount <= 0 || controller(source) != who) {
            return;
        }
        String name = creditedName(source);
        Integer seat = seatOf(who);
        if (name == null || seat == null) {
            return;
        }
        JsonObject e = event("life", seat, name, source.getId());
        e.addProperty("amount", amount);
        append(e);
    }

    /** Remembered for the move that follows at once, and only for that. */
    private void going(Map<AbilityKey, Object> params, String why) {
        if (params.get(AbilityKey.Card) instanceof Card c) {
            goingId = c.getId();
            goingWhy = why;
        }
    }

    private void moved(Map<AbilityKey, Object> params) {
        String from = zoneName(params.get(AbilityKey.Origin));
        String to = zoneName(params.get(AbilityKey.Destination));
        if (to == null) {
            return; // it left the game with its owner
        }
        if ("Battlefield".equals(from)) {
            leave(params, to);
        } else if ("Battlefield".equals(to)) {
            enter(params, from);
        } else if ("Library".equals(from) && "Hand".equals(to)) {
            Card card = params.get(AbilityKey.Card) instanceof Card c ? c : null;
            JsonObject e = hidden("draw", card);
            if (e != null) {
                addCause(e, cause(params.get(AbilityKey.Cause)));
                append(e);
            }
        } else if ("Hand".equals(from) && ("Graveyard".equals(to) || "Exile".equals(to) || "Library".equals(to))) {
            Card card = params.get(AbilityKey.Card) instanceof Card c ? c : null;
            JsonObject e = hidden("drop", card);
            if (e != null) {
                e.addProperty("to", to.toLowerCase(Locale.ROOT));
                Object cause = params.get(AbilityKey.Cause);
                if (cause == null && params.get(AbilityKey.IndividualCostPaymentInstance) instanceof CostPaymentStack.Entry cost) {
                    cause = cost.payment().getAbility(); // a discard that pays for something doesn't name it
                }
                addCause(e, cause(cause));
                append(e);
            }
        }
    }

    private void leave(Map<AbilityKey, Object> params, String dest) {
        Card card = params.get(AbilityKey.Card) instanceof Card c ? c : null;
        Card lki = params.get(AbilityKey.CardLKI) instanceof Card c ? c : card;
        if (lki == null) {
            return;
        }
        String going = goingId == lki.getId() ? goingWhy : null;
        goingId = -1;
        String to = switch (dest) {
            case "Graveyard", "Exile", "Command", "Hand", "Library" -> dest.toLowerCase(Locale.ROOT);
            default -> null;
        };
        Integer seat = seatOf(lki.getController());
        if (to == null || seat == null) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "leave");
        e.addProperty("turn", turn());
        e.addProperty("id", lki.getId());
        e.addProperty("seat", seat);
        // the last known copy of a token has lost its maker
        e.addProperty("card", creditedName(lki) != null ? creditedName(lki) : creditedName(card));
        e.addProperty("creature", lki.isCreature());
        e.addProperty("to", to);
        JsonObject cause = cause(params.get(AbilityKey.Cause));
        e.add("cause", cause == null ? JsonNull.INSTANCE : cause);
        e.addProperty("why", going != null ? going : params.get(AbilityKey.Cause) instanceof SpellAbility ? "effect" : "rule");
        append(e);
    }

    private void enter(Map<AbilityKey, Object> params, String from) {
        // not CardLKI: a token's is the copy from before it entered
        Card card = params.get(AbilityKey.Card) instanceof Card c ? c : null;
        String name = creditedName(card);
        Integer seat = seatOf(controller(card));
        if (name == null || seat == null) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "enter");
        e.addProperty("seat", seat);
        e.addProperty("card", name);
        e.addProperty("id", card.getId());
        if (card.isToken()) {
            e.addProperty("token", true);
        }
        // a permanent spell resolving and a land being played name the card itself: that is no cause
        boolean itself = params.get(AbilityKey.Cause) instanceof SpellAbility sa && card.equals(sa.getHostCard())
                && ("Stack".equals(from) || sa.isLandAbility());
        if (!itself) {
            addCause(e, cause(params.get(AbilityKey.Cause)));
        }
        append(e);
    }

    /** An event for a card in its owner's hand or library, or null when it has no name to file it under. */
    private JsonObject hidden(String t, Card card) {
        String name = creditedName(card);
        Integer seat = card == null ? null : seatOf(card.getOwner());
        if (name == null || seat == null) {
            return null;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", t);
        e.addProperty("seat", seat);
        e.addProperty("card", name);
        e.addProperty("id", card.getId());
        return e;
    }

    /** Follows the card's own {@code draw}. A {@code draw} without one was put into the hand, not drawn. */
    private void drawn(Map<AbilityKey, Object> params) {
        // a card drawn while paying a cost comes twice: now, and again when it may be revealed
        if (Boolean.TRUE.equals(params.get(AbilityKey.CanReveal)) || !(params.get(AbilityKey.Card) instanceof Card c)) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "drawn");
        e.addProperty("id", c.getId());
        append(e);
    }

    /** A cast spell was countered. Not an ability (it shares its permanent's id), nor a copy (it was never cast). */
    private void counter(Map<AbilityKey, Object> params) {
        if (params.get(AbilityKey.SpellAbility) instanceof SpellAbility sa && castSpell(sa)) {
            unresolved("counter", sa, cause(params.get(AbilityKey.Cause)));
        }
    }

    /** On the event of a spell with no legal target left; it is still on the stack. */
    private void fizzle() {
        SpellAbility sa = game.getStack().isEmpty() ? null : game.getStack().peekAbility();
        // a bestowed or mutating creature without its target has resolved as a creature by now
        if (sa != null && castSpell(sa) && sa.getHostCard().isInZone(ZoneType.Stack)) {
            unresolved("fizzle", sa, null);
        }
    }

    private static boolean castSpell(SpellAbility sa) {
        return sa.isSpell() && !sa.isCopied() && !sa.getHostCard().isCopiedSpell();
    }

    private void unresolved(String t, SpellAbility sa, JsonObject by) {
        String name = creditedName(sa.getHostCard());
        Integer seat = seatOf(sa.getActivatingPlayer());
        if (name == null || seat == null) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", t);
        e.addProperty("seat", seat);
        e.addProperty("card", name);
        e.addProperty("id", sa.getHostCard().getId());
        if (by != null) {
            e.add("by", by);
        }
        append(e);
    }

    /** Life an opponent's card took without damage. Damage comes here without a cause. */
    private void drain(Map<AbilityKey, Object> params) {
        JsonObject cause = cause(params.get(AbilityKey.SpellAbility));
        JsonObject target = target(params.get(AbilityKey.Player));
        int amount = number(params.get(AbilityKey.LifeAmount));
        if (cause == null || target == null || amount <= 0
                || !causer((SpellAbility) params.get(AbilityKey.SpellAbility)).isOpponentOf((Player) params.get(AbilityKey.Player))) {
            return;
        }
        JsonObject e = new JsonObject();
        e.addProperty("t", "drain");
        e.add("seat", cause.get("seat"));
        e.add("card", cause.get("card"));
        e.add("id", cause.get("id"));
        e.addProperty("amount", amount);
        e.add("target", target);
        append(e);
    }

    private static void addCause(JsonObject e, JsonObject cause) {
        if (cause != null) {
            e.add("cause", cause);
        }
    }

    private static Player causer(SpellAbility sa) {
        return sa.getActivatingPlayer() != null ? sa.getActivatingPlayer() : controller(sa.getHostCard());
    }

    /** The spell or ability that moved it, or null when that card has no paper name (a bare effect). */
    private JsonObject cause(Object raw) {
        if (!(raw instanceof SpellAbility sa)) {
            return null;
        }
        Card card = sa.getHostCard();
        if (card != null && creditedName(card) == null && card.getEffectSource() != null) {
            card = card.getEffectSource();
        }
        String name = creditedName(card);
        Player who = sa.getActivatingPlayer() != null ? sa.getActivatingPlayer() : controller(card);
        Integer seat = seatOf(who);
        if (name == null || seat == null || card == null) {
            return null;
        }
        JsonObject c = new JsonObject();
        c.addProperty("seat", seat);
        c.addProperty("card", name);
        c.addProperty("id", card.getId());
        return c;
    }

    private JsonObject target(Object raw) {
        if (raw instanceof Player p) {
            Integer seat = seatOf(p);
            if (seat == null) {
                return null;
            }
            JsonObject t = new JsonObject();
            t.addProperty("kind", "player");
            t.addProperty("seat", seat);
            return t;
        }
        if (raw instanceof Card c) {
            Integer seat = seatOf(c.getController());
            if (seat == null) {
                return null;
            }
            JsonObject t = new JsonObject();
            t.addProperty("kind", "card");
            t.addProperty("id", c.getId());
            t.addProperty("seat", seat);
            return t;
        }
        return null;
    }

    /** A spell or ability on the stack, by the card it comes from. */
    private JsonObject stackTarget(SpellAbility sa) {
        Integer seat = sa.getHostCard() == null ? null : seatOf(causer(sa));
        if (seat == null) {
            return null;
        }
        JsonObject t = new JsonObject();
        t.addProperty("kind", sa.isSpell() ? "spell" : "ability");
        t.addProperty("id", sa.getHostCard().getId());
        t.addProperty("seat", seat);
        return t;
    }

    private JsonObject endEvent() {
        JsonObject e = new JsonObject();
        e.addProperty("t", "end");
        GameOutcome outcome = game.getOutcome();
        RegisteredPlayer winning = outcome == null ? null : outcome.getWinningPlayer();
        Integer winner = null;
        if (winning != null) {
            for (Player p : game.getRegisteredPlayers()) {
                if (winning == p.getRegisteredPlayer()) {
                    winner = seatOf.get(p.getId());
                    break;
                }
            }
        }
        if (winner == null) {
            e.add("winner", JsonNull.INSTANCE);
        } else {
            e.addProperty("winner", winner);
        }
        Map<Integer, Set<String>> names;
        try {
            names = battlefield();
        } catch (RuntimeException ex) {
            // a match closed without its game thread may be read while it changes: an end without a board beats none
            ex.printStackTrace();
            names = Map.of();
        }
        JsonArray rows = new JsonArray();
        for (Map.Entry<Integer, Set<String>> row : names.entrySet()) {
            JsonArray cards = new JsonArray();
            for (String n : row.getValue()) {
                cards.add(n);
            }
            JsonObject b = new JsonObject();
            b.addProperty("seat", row.getKey());
            b.add("cards", cards);
            rows.add(b);
        }
        e.add("battlefield", rows);
        return e;
    }

    private Map<Integer, Set<String>> battlefield() {
        Map<Integer, Set<String>> names = new HashMap<>();
        for (Card c : game.getCardsIn(ZoneType.Battlefield)) {
            Integer seat = seatOf(c.getController());
            String name = creditedName(c);
            if (seat != null && name != null) {
                names.computeIfAbsent(seat, k -> new TreeSet<>()).add(name);
            }
        }
        return names;
    }

    private JsonObject event(String t, int seat, String card, int id) {
        JsonObject e = new JsonObject();
        e.addProperty("t", t);
        e.addProperty("turn", turn());
        e.addProperty("seat", seat);
        e.addProperty("card", card);
        e.addProperty("id", id);
        return e;
    }

    /**
     * The paper name a stat is filed under: the front face, which is the paper card's name. A token's stats
     * go to the card that made it. A copy keeps its own paper card, so a Clone is a Clone.
     */
    static String creditedName(Card card) {
        Set<Integer> seen = new HashSet<>();
        Card c = card;
        while (c != null && seen.add(c.getId())) {
            if (c.isToken()) {
                SpellAbility sa = c.getTokenSpawningAbility();
                c = sa == null ? null : sa.getHostCard();
                continue;
            }
            if (c.getPaperCard() != null && c.getPaperCard().getName() != null && !c.getPaperCard().getName().isBlank()) {
                return c.getPaperCard().getName();
            }
            Card source = c.getEffectSource();
            c = source == c ? null : source;
        }
        return null;
    }

    private int turn() {
        return game.getPhaseHandler().getTurn();
    }

    private Integer seatOf(Player p) {
        return p == null ? null : seatOf.get(p.getId());
    }

    private static Player controller(Card c) {
        return c == null ? null : c.getController();
    }

    private static int number(Object o) {
        return o instanceof Number n ? n.intValue() : 0;
    }

    private static String zoneName(Object o) {
        if (o instanceof ZoneType z) {
            return z.name();
        }
        return o instanceof String s ? s : null;
    }
}
