# Card stats

Lifetime stats for each person's cards, between a kill tracker and League's Eternals: how much damage a card has
dealt, how much life it has gained you, what it has killed, how often you've cast it, played it and won with it.
Shown on the card in game, as milestone banners when a total crosses a tier, and on the tracker's pages.

## Decisions

- **CS-1 A structured event log, folded by the tracker.** The game server doesn't keep stats. It writes what
  happened as events (`Result.events`, PROTOCOL.md) and the tracker folds them into `card_stats`. The tracker keeps
  each game's events, so a new stat, or a fix to how one is counted, can be rebuilt over every logged game. The
  text log is a weaker second source for games played before that, and only for the lines that name a card
  (below). It is never written back into `play_games.events`.
- **CS-2 One engine hook.** `TriggerHandler` takes an observer that sees the run parameters of the trigger modes it
  asks for (`DamageDone`, `LifeGained`, `ChangesZone`, `SpellCast`), after the suppression check. Only the real
  game's handler gets one: the AI's simulated copies never do.
- **CS-3 Credited to the controller.** A stat goes to whoever controlled the card when it happened: a stolen Soul
  Warden gains life for the thief. Only seats with a `person` collect stats. A bot commander deck's person is
  `deck:` plus the deck's name, so each of those decks has its own totals, separate from the people at the table
  and from every other bot deck. A person playing that same precon uses their own person.
- **CS-4 Named by the physical card.** The key is the card's paper name (a double-faced card's front face), so a
  Clone copying Serra Angel is still a Clone and a face-down morph is still its card. A token's stats go to the
  card that made it (Goblin Rabblemaster for its Goblins).
- **CS-5 The stats.**
  | Stat | Counts |
  |---|---|
  | `damage` | damage it dealt, to players, creatures, planeswalkers and battles, combat or not |
  | `life` | life its abilities gained its controller (lifelink included). Life it gains for someone else (Swords to Plowshares on an opponent's creature) is not this stat |
  | `kills` | opposing creatures it killed: one that left the battlefield for a graveyard, exile or the command zone because of its ability (destroy, exile, an edict), or that died from damage with it the last opponent's source to damage it that turn. -X/-X with no damage is credited to no one |
  | `casts` | times its controller cast it |
  | `games` | games it was in its deck (each name once a game) |
  | `wins` | games its controller won with it on the battlefield at the end |
- **CS-6 All tracker games count**, against AI or people, finished or conceded (results with `status` other than
  `"finished"` still count what happened).
- **CS-7 Live in game.** The tracker sends each person's lifetime stats for their deck in the match spec
  (`seats[].cardStats`); the game server adds this game's (its own fold of the same events, kept in step with the
  tracker's by a shared fixture, `tools/card-stats-fixture.json`) and puts them on the card (`CardDto.stats`,
  visible cards only, never a whole seat's map: that would be a decklist). The peek shows them; a total crossing a
  tier (10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000) sends a `milestone` to the table.

## Not counted (yet)

Cards drawn, counters placed, mana made, damage prevented; kills by -X/-X or "loses all abilities and dies"
effects. A damage kill whose death is replaced, so the battlefield leave is
an exile with a cause or not a graveyard leave at all (Rest in Peace), is not a damage kill either: the fold
credits a cause when there is one, and a damage kill only with no cause and `to: "graveyard"`. A token with no
maker is not credited.

## Older games (the text log)

`play_games.log` is the English log, one `GameLogEntry.toString()` per line, not events. `rebuild-card-stats`
folds it only for a game that has no events. It counts casts (`Add To Stack: {player} cast {card}`), damage
(a `Damage` line), and a kill when that card id goes from the battlefield to the graveyard on the same turn
an opponent's card last damaged it. Damage and kills are credited only when exactly one player in the game
cast that card's name. A name two players both cast, and a card that was never cast (a token), are left out.
Life is not counted: the life line names no card. Games and wins are not counted: the log has no deck list
and no ending battlefield. An exile is not a damage kill. The controller isn't on the line, so a stolen
creature stays with the player who cast it. A bot seat counts on its deck when the log names that deck's
commander. A friend under their own name does not, and a game still in progress is left until it ends.

## Clarifications from the engine

- A commander that dies goes to the graveyard, and state-based actions may then move it to the command zone.
  The `leave` is the graveyard one (that is the kill, from the damage). `to: "command"` is a leave whose
  destination is already the command zone.
- The deck event is the main deck plus the commander, each name once. The sideboard isn't in the game.
- `Result.events` is on the result posted to the tracker and kept for `GET /match`. The replay's copy of the
  result drops it, because the events name every card in the deck. The wire format below is in PROTOCOL.md.
- `CardDto.stats` is the owner's lifetime totals for the credited name plus that seat's totals this game.
  It is read at decision points, like the other board facts, so it can lag an AI turn. A face the viewer
  can't see (a face-down card, a hidden card) carries no stats. A bot deck's seat sends that deck's totals:
  every row under its `deck:` key belongs to that deck, so the whole map is that deck and not one person's
  collection. This game's totals still show on either kind of seat.
- A stolen card's this-game totals stay with the seat that controlled it. The card shows its owner's.
- A milestone names a card the table can already see (battlefield, stack, graveyard, exile, or command, and not
  face down). One still in hand or in the library waits. `value` is the tier crossed, and a jump that skips
  tiers announces only the highest. Lifetime totals already past a tier are not announced again.

## Wire format (PROTOCOL.md "Results")

`Result.events` (game server → tracker only, never to clients), oldest first. `seat` is the credited
controller's seat index; `card` the credited name (CS-4); `id` the game card id.

```ts
type StatEvent =
  | { t: "deck";   seat: number; cards: string[] }                               // distinct names, at the start
  | { t: "cast";   turn: number; seat: number; card: string; id: number }
  | { t: "damage"; turn: number; seat: number; card: string; id: number; amount: number; combat: boolean;
      target: { kind: "player"; seat: number } | { kind: "card"; id: number; seat: number } }
  | { t: "life";   turn: number; seat: number; card: string; id: number; amount: number }
  | { t: "leave";  turn: number; id: number; seat: number; creature: boolean;   // left the battlefield
      to: "graveyard" | "exile" | "command"; cause: { seat: number; card: string; id: number } | null }
  | { t: "end";    winner: number | null; battlefield: { seat: number; cards: string[] }[] };
```

Kills are the tracker's fold, not an event: a `leave` of a creature whose `cause.seat` is an opponent credits
the cause; with no cause and `to: "graveyard"`, the last opponent's `damage` to that `id` that turn.

Also: `seats[].cardStats?: Record<string, Partial<Record<Stat, number>>>` in the match spec (lifetime, this deck's
names); `CardDto.stats?: Partial<Record<Stat, number>>` (lifetime + this game); a table message
`{ t: "milestone", seat: number; cardId: number; card: string; stat: Stat; value: number }`; caps `card.stats`,
`milestone`.

## Build order

1. Engine hook (CS-2): a `setObserver(modes, consumer)` on `TriggerHandler`, called in `runTrigger` after the
   suppression check. One field and one call, so upstream merges stay clean.
2. Game server: one event log per match in `MatchHost` (not per `WebGuiGame`: there is one per seat plus the
   spectator and the recorder), attached via the start-game hook; `Result.events`. Attribution tests in the
   `AutoPassTest` style: Lightning Bolt kill, Swords to Plowshares, an edict, your own sacrifice (no kill), a
   commander to the command zone, lifelink, a token's damage credited to its maker.
3. Tracker: migration (`play_games.events`, `card_stats (person TEXT, card_name, damage, life, kills, casts, games,
   wins)`), the fold in the same transaction as the `status = 'playing'` update (idempotent on retries, and on the
   reconcile path), `mtg rebuild-card-stats`, results without `events` accepted (old tables). The migration means
   asking Matt before deploying. `play_games.events` is `{"seats":[{"index","person"}],"events":[...]}` rather than
   the event list alone: a rebuild has to know which person sat in which seat, and the events only carry the seat
   index. Seats with no person are not stored.
4. Spec round trip and `CardDto.stats` in the peek; the shared fixture tested on both sides.
5. Milestones.
6. Tracker pages: `/play/stats` lists the top cards for each stat, for the signed-in person, then each bot
   commander deck on its own.
   A card's totals show on its hover panel ("Played") on that person's own collection and their own
   deck pages. A friend's view of the same deck or collection leaves them off, so the panel JSON
   isn't a list of what that person has killed.
