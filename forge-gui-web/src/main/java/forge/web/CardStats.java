package forge.web;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * Folds a match's stat events (PROTOCOL.md, docs/CARD-STATS.md) into per-card totals. The tracker
 * folds the same events the same way; tools/card-stats-fixture.json locks the two together.
 * A seat with no person collects nothing.
 */
final class CardStats {
    static final String[] KEYS = {"damage", "life", "kills", "casts", "games", "wins"};
    /** A total crossing one of these is a milestone. A jump that skips some announces only the highest. */
    static final int[] TIERS = {10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000};
    private static final int DAMAGE = 0, LIFE = 1, KILLS = 2, CASTS = 3, GAMES = 4, WINS = 5;

    private CardStats() {}

    /** A seat's `cardStats` from the match spec: known stats above zero, nothing else. */
    static Map<String, Map<String, Integer>> parseLifetime(JsonElement raw) {
        if (raw == null || !raw.isJsonObject()) {
            return Map.of();
        }
        Map<String, Map<String, Integer>> out = new LinkedHashMap<>();
        for (Map.Entry<String, JsonElement> e : raw.getAsJsonObject().entrySet()) {
            if (e.getKey().isBlank() || !e.getValue().isJsonObject()) {
                continue;
            }
            Map<String, Integer> stats = new LinkedHashMap<>();
            for (String key : KEYS) {
                JsonElement n = e.getValue().getAsJsonObject().get(key);
                if (n != null && n.isJsonPrimitive() && n.getAsJsonPrimitive().isNumber() && n.getAsInt() > 0) {
                    stats.put(key, n.getAsInt());
                }
            }
            if (!stats.isEmpty()) {
                out.put(e.getKey(), Map.copyOf(stats));
            }
        }
        return out.isEmpty() ? Map.of() : Map.copyOf(out);
    }

    /** The highest tier above {@code before} that {@code now} has reached, or 0 when none. */
    static int crossed(int before, int now) {
        int tier = 0;
        for (int t : TIERS) {
            if (t > before && t <= now) {
                tier = t;
            } else if (t > now) {
                break;
            }
        }
        return tier;
    }

    /** Lifetime plus this game, dropping anything that isn't above zero. */
    static Map<String, Integer> plus(Map<String, Integer> lifetime, Map<String, Integer> game) {
        Map<String, Integer> out = new LinkedHashMap<>();
        for (String key : KEYS) {
            int n = (lifetime == null ? 0 : lifetime.getOrDefault(key, 0)) + (game == null ? 0 : game.getOrDefault(key, 0));
            if (n > 0) {
                out.put(key, n);
            }
        }
        return out.isEmpty() ? Map.of() : Map.copyOf(out);
    }

    /** Person id to card name to stat to a positive total. */
    static Map<String, Map<String, Map<String, Integer>>> fold(JsonArray seats, JsonArray events) {
        Map<Integer, String> person = new HashMap<>();
        if (seats != null) {
            for (JsonElement e : seats) {
                JsonObject s = e.getAsJsonObject();
                JsonElement p = s.get("person");
                if (p != null && !p.isJsonNull() && !p.getAsString().isEmpty()) {
                    person.put(s.get("index").getAsInt(), p.getAsString());
                }
            }
        }
        Map<String, Map<String, Map<String, Integer>>> out = new LinkedHashMap<>();
        for (Map.Entry<Integer, Map<String, int[]>> seat : accumulate(events).entrySet()) {
            String who = person.get(seat.getKey());
            if (who == null) {
                continue;
            }
            for (Map.Entry<String, int[]> card : seat.getValue().entrySet()) {
                Map<String, Integer> stats = statsOf(card.getValue());
                if (stats.isEmpty()) {
                    continue;
                }
                out.computeIfAbsent(who, k -> new LinkedHashMap<>()).merge(card.getKey(), stats, CardStats::sum);
            }
        }
        return out;
    }

    /** This game's totals by seat index, before the person filter. Used while a match is in progress. */
    static Map<Integer, Map<String, Map<String, Integer>>> bySeat(JsonArray events) {
        Map<Integer, Map<String, Map<String, Integer>>> out = new LinkedHashMap<>();
        for (Map.Entry<Integer, Map<String, int[]>> seat : accumulate(events).entrySet()) {
            Map<String, Map<String, Integer>> cards = new LinkedHashMap<>();
            for (Map.Entry<String, int[]> card : seat.getValue().entrySet()) {
                Map<String, Integer> stats = statsOf(card.getValue());
                if (!stats.isEmpty()) {
                    cards.put(card.getKey(), stats);
                }
            }
            if (!cards.isEmpty()) {
                out.put(seat.getKey(), cards);
            }
        }
        return out;
    }

    private static Map<String, Integer> sum(Map<String, Integer> a, Map<String, Integer> b) {
        Map<String, Integer> m = new LinkedHashMap<>(a);
        for (Map.Entry<String, Integer> e : b.entrySet()) {
            m.merge(e.getKey(), e.getValue(), Integer::sum);
        }
        return m;
    }

    private static Map<String, Integer> statsOf(int[] n) {
        Map<String, Integer> stats = new LinkedHashMap<>();
        for (int i = 0; i < KEYS.length; i++) {
            if (n[i] > 0) {
                stats.put(KEYS[i], n[i]);
            }
        }
        return stats;
    }

    private static Map<Integer, Map<String, int[]>> accumulate(JsonArray events) {
        Map<Integer, Map<String, int[]>> bySeat = new HashMap<>();
        Map<Integer, Hit> lastOpponentDamage = new HashMap<>();
        if (events == null) {
            return bySeat;
        }
        for (JsonElement el : events) {
            JsonObject e = el.getAsJsonObject();
            switch (e.get("t").getAsString()) {
                case "deck" -> {
                    Set<String> seen = new HashSet<>();
                    for (JsonElement c : e.getAsJsonArray("cards")) {
                        if (seen.add(c.getAsString())) {
                            add(bySeat, num(e, "seat"), c.getAsString(), GAMES, 1);
                        }
                    }
                }
                case "cast" -> add(bySeat, num(e, "seat"), text(e, "card"), CASTS, 1);
                case "damage" -> {
                    int seat = num(e, "seat");
                    String card = text(e, "card");
                    add(bySeat, seat, card, DAMAGE, num(e, "amount"));
                    JsonObject target = e.getAsJsonObject("target");
                    if (target != null && "card".equals(text(target, "kind")) && seat != num(target, "seat")) {
                        lastOpponentDamage.put(num(target, "id"), new Hit(num(e, "turn"), seat, card));
                    }
                }
                case "life" -> add(bySeat, num(e, "seat"), text(e, "card"), LIFE, num(e, "amount"));
                case "leave" -> {
                    if (!e.has("creature") || !e.get("creature").getAsBoolean()) {
                        break;
                    }
                    String to = text(e, "to");
                    if (!"graveyard".equals(to) && !"exile".equals(to) && !"command".equals(to)) {
                        break;
                    }
                    JsonObject cause = e.get("cause") != null && e.get("cause").isJsonObject() ? e.getAsJsonObject("cause") : null;
                    int victim = num(e, "seat");
                    if (cause != null && num(cause, "seat") != victim) {
                        add(bySeat, num(cause, "seat"), text(cause, "card"), KILLS, 1);
                    } else if (cause == null && "graveyard".equals(to)) {
                        Hit hit = lastOpponentDamage.get(num(e, "id"));
                        if (hit != null && hit.turn == num(e, "turn")) {
                            add(bySeat, hit.seat, hit.card, KILLS, 1);
                        }
                    }
                }
                case "end" -> {
                    JsonElement w = e.get("winner");
                    if (w == null || w.isJsonNull() || !e.has("battlefield")) {
                        break;
                    }
                    int winner = w.getAsInt();
                    for (JsonElement row : e.getAsJsonArray("battlefield")) {
                        JsonObject b = row.getAsJsonObject();
                        if (num(b, "seat") != winner) {
                            continue;
                        }
                        Set<String> seen = new HashSet<>();
                        for (JsonElement c : b.getAsJsonArray("cards")) {
                            if (seen.add(c.getAsString())) {
                                add(bySeat, winner, c.getAsString(), WINS, 1);
                            }
                        }
                    }
                }
                default -> { }
            }
        }
        return bySeat;
    }

    private static void add(Map<Integer, Map<String, int[]>> bySeat, int seat, String card, int stat, int n) {
        if (card == null || card.isEmpty() || n == 0) {
            return;
        }
        bySeat.computeIfAbsent(seat, k -> new HashMap<>()).computeIfAbsent(card, k -> new int[KEYS.length])[stat] += n;
    }

    private static String text(JsonObject o, String key) {
        JsonElement e = o.get(key);
        return e == null || e.isJsonNull() ? null : e.getAsString();
    }

    private static int num(JsonObject o, String key) {
        JsonElement e = o.get(key);
        return e == null || e.isJsonNull() ? 0 : e.getAsInt();
    }

    private record Hit(int turn, int seat, String card) {}
}
