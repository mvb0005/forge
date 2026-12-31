# Forge Web protocol (v2)

The browser UI talks to the Java server over a single WebSocket at `ws://<host>/play/table/<matchId>/ws?ticket=…`.
Every frame is a UTF-8 JSON text frame holding one object with a string field `t` (the type).
Frames are compressed (`permessage-deflate`, one window for the whole connection) for a client that offers it, as every
browser does; one that doesn't gets them plain. A client's frame may be 32 KB at most, as it is on the wire.
Unknown `t` values must be logged and ignored by both sides, never crash.

The server projects Forge's view objects (GameView / PlayerView / CardView / StackItemView /
CombatView) into the plain DTOs below. The browser never sees TrackableProperty names; if the
UI needs something new, add a field to a DTO here first.

Ids: card ids and player ids come from Forge and are only unique within their kind, so a
reference to "a card or a player" is always an `EntityRef`:

```ts
type EntityRef = { kind: "card" | "player"; id: number };
```

## The two ports

The game server only runs games (docs/MULTIPLAYER.md D-M8). It listens on two ports:

- **Players** (`--port`, default 7777): the table page, its WebSocket and card images, mounted at
  `--prefix` (default `/play/table`; `/` works too). The tunnel routes the public `/play/table/...` here.
- **Control** (`--control-port`, default 7790): the control API below, for mtg-tracker inside the cluster.
  Never routed by the tunnel. Off loopback it needs `FORGE_CONTROL_SECRET`, and every call but `/healthz`
  then carries `Authorization: Bearer <secret>` (401 without it).

### Players' HTTP

| Path | Meaning |
|---|---|
| `GET /` and static files | the built UI (`forge-gui-web/ui/dist`) when present |
| `GET /img/card/{imageKey}` | card image for a Forge image key (URL-encoded). 200 with the file from the read-only pics dir, otherwise 302 to a Scryfall image URL, otherwise 404. `Cache-Control: max-age=86400`. |
| `GET /ws?ticket=<ticket>` | the WebSocket. The ticket (32 lowercase hex characters) is the seat; see `hello` |
| `GET /<matchId>/...` | the same, for one match: players open `/play/table/<matchId>/?ticket=`. Its socket only admits that match's seats (4004 otherwise); `/<matchId>` redirects to `/<matchId>/` |

The UI only uses `CardDto.img` and never builds image URLs itself.

### Control API

JSON in and out. Errors are `{ error: string }`, written for the people at the table.

| Call | Meaning |
|---|---|
| `GET /healthz` | `{ok:true}`, no secret needed |
| `GET /opponents` | `{opponents: CuratedOpponent[]}`: the curated Commander roster, `{id, commander, archetype, plan, deck, colors, profile}`. `deck` is the precon's name, `profile` the Forge AI profile it plays with |
| `POST /decks/check` | body `{name, list}` (a decklist export). `{ok:true}`, or `{ok:false, error}` naming unknown cards or a missing commander. Starts nothing |
| `POST /decks/import-url` | body `{url}` (Moxfield, Archidekt, TappedOut or MTGGoldfish). `{ok:true, name, commander, colors, manaCost, typeLine, oracleText, pt, list, sourceUrl}`, or `{ok:false, error}` |
| `POST /match` | starts a match from a spec (below). 201 `{matchId, watchTicket, seats:[{index, kind, name, person?, ticket?}]}`; every human seat has a ticket and `watchTicket` admits spectators, valid as soon as this returns. 409 while a match is playing (one table per server), or with `--one-match` once this server's match is over. 400 for a bad spec or deck |
| `GET /match` | `{state:"idle"\|"playing"\|"finished", matchId?, format?, startedAt?, watchTicket?, seats?:[{index, kind, name, person?, deck, connected?}], result?}`. `result` is the last match's, kept until the next `POST /match` |
| `DELETE /match/{matchId}` | ends that match for everyone: every human concedes and the game is over. 202, or 404 when that id isn't playing. The result's `status` is `"ended"`. A game that hasn't ended 30 s later (its thread is stuck) is closed as it stands |

```ts
type MatchSpec = {
  version: 1;
  matchId?: string;                        // 16 lowercase hex characters; a table pod's id (default: random)
  format?: "commander" | "constructed";   // default commander
  seats: Seat[];                           // 2 to 4, at least one human, in turn order
  state?: string;                          // development: start from a saved board; seats may then be omitted (you, then AIs)
  stateText?: string;                      // a saved board given whole (a replay's `board.state`, docs/REPLAYS.md); seats in its player order, decks not needed
  returnUrl?: string;                      // where the table's "Back" links go (the tracker's play page)
  resultsUrl?: string;                     // POSTed the result when the match ends (below)
  replayUrl?: string;                      // the match's replay is POSTed to <replayUrl>/<matchId> (below)
};
type StatName = "damage" | "life" | "kills" | "casts" | "games" | "wins";
type Seat =
  | { kind: "human"; name?: string; person?: string; deck: Deck;
      cardStats?: Record<string, Partial<Record<StatName, number>>> } // that person's lifetime totals, this deck's names only
  | { kind: "ai"; opponent: string; person?: string;                   // a curated opponent id
      cardStats?: Record<string, Partial<Record<StatName, number>>> }
  | { kind: "ai"; name?: string; deck: Deck; profile?: string; person?: string;
      cardStats?: Record<string, Partial<Record<StatName, number>>> };
type Deck =
  | { name: string; list: string }   // a decklist export: "Commander"/"Deck" sections, `1 Name (SET) 123 *F*`
  | { id: string };                  // development: "random:RG", "precon:<name>", "cmdr:random", "cmdr:randomprecon", "cmdr:precon:<file>"
```

Names are made unique within a match ("Matt", "Matt 2"). `person` is opaque here (the tracker's person id, or
`deck:` plus a deck name for a bot's own totals) and comes back in status and results. `cardStats` is that
person's lifetime totals for names in this deck. A bot's map is every total for its deck.
The server adds this game and puts the sum on `CardDto.stats` for a card whose face that viewer can see.
The map itself is never sent to a client. A `list` deck with a card Forge doesn't know, or no commander, is
refused with 400 naming the problem.

**Results.** When a match ends, its result is kept for `GET /match` and, if the spec had `resultsUrl`, POSTed
there with the control secret, until it is taken: any 2xx is a yes, 400 is a no for good, and anything else (or no
answer) is tried again, at most a minute apart, for 24 hours. A 401 is logged once (README "A table that won't close"). The receiver treats it as idempotent by `matchId`. With
`--one-match` the server doesn't exit while a result or replay is still on its way.

```ts
type Result = {
  matchId: string;
  status: "finished" | "ended" | "abandoned";   // played out, ended through DELETE, or stopped without an outcome (nobody came back, or the game thread died)
  winner?: string; turn: number; summary: string;
  startedAt: string; endedAt: string;
  log: string[];                                 // the whole game log, oldest first
  seats: { index: number; kind: "human" | "ai"; name: string; person?: string; deck: string; connected?: boolean }[];
  events?: StatEvent[];                      // this match's card-stat events, oldest first (docs/CARD-STATS.md). Omitted by an older server
};
```

`events` is for the tracker only. `GET /match` keeps it so a result that never arrived can still be folded, and the
replay's copy of this result does not: the events name every card in a deck, and the hands and draws of every seat. A receiver that doesn't know the field
ignores it. The shape:

```ts
type Stat = "damage" | "life" | "kills" | "casts" | "games" | "wins";
type Cause = { seat: number; card: string; id: number };                         // the card whose spell or ability did it, and who controlled that
type StatEvent =
  | { t: "deck";    seat: number; cards: string[] }                              // distinct paper names, at the start; not the sideboard
  | { t: "hand";    seat: number; cards: string[]; ids: number[]; mulligans: number }  // the hand kept; ids[i] is cards[i]
  | { t: "turn";    turn: number; seat: number }                                 // the table's turn number, and whose turn it is
  | { t: "draw";    seat: number; card: string; id: number; cause?: Cause }      // library to hand
  | { t: "drawn";   id: number }                                                 // the draw before it was a draw, not a tutor
  | { t: "cast";    turn: number; seat: number; card: string; id: number;
      mana: number; by: Record<string, number>; x?: number; from?: string; targets: Target[] }
  | { t: "enter";   seat: number; card: string; id: number; token?: true; cause?: Cause }   // entered the battlefield
  | { t: "leave";   turn: number; id: number; seat: number; card: string | null; creature: boolean;   // left the battlefield
      to: "graveyard" | "exile" | "command" | "hand" | "library"; cause: Cause | null;
      why: "sacrifice" | "destroy" | "effect" | "rule" }
  | { t: "drop";    seat: number; card: string; id: number; to: "graveyard" | "exile" | "library"; cause?: Cause }   // left a hand uncast
  | { t: "counter"; seat: number; card: string; id: number; by?: Cause }         // this cast spell was countered
  | { t: "fizzle";  seat: number; card: string; id: number }                     // this cast spell had no legal target left
  | { t: "damage";  turn: number; seat: number; card: string; id: number; amount: number; combat: boolean;
      target: { kind: "player"; seat: number } | { kind: "card"; id: number; seat: number } }
  | { t: "life";    turn: number; seat: number; card: string; id: number; amount: number }
  | { t: "drain";   seat: number; card: string; id: number; amount: number; target: { kind: "player"; seat: number } }
  | { t: "end";     winner: number | null; battlefield: { seat: number; cards: string[] }[] };
type Target = { kind: "player"; seat: number }
  | { kind: "card" | "spell" | "ability"; id: number; seat: number };            // on the stack: a spell, or an ability by its card's id
```

`card` is the credited paper name (a token's maker, a copy's own card, a double-faced card's front face) and `id` is
the object that did it, so the two differ for a token. `life` is only life that card's controller gained. A
commander that dies is a `leave` to the graveyard (that is the kill); moving it on to the command zone is a later
change and not another `leave`. Kills are not an event: the tracker folds them, and `tools/card-stats-fixture.json`
is the fold both sides test against. A fold skips an event type it doesn't know, and only `leave`s to a graveyard,
exile or the command zone can be kills. A field marked `?` is left out when there is nothing to say, never null.
What each event means exactly, its gaps included, is in docs/CARD-STATS.md "What the efficiency events say".

**Replays.** With `replayUrl`, the match is recorded once, by a table session that is never connected and
may see every card anyone at the table may see (docs/REPLAYS.md D-R6). When the match ends, finished, ended or
abandoned, the file is POSTed to `<replayUrl>/<matchId>` as `application/gzip` with the control secret, retried
like results. Nothing else has a copy: `GET /match` doesn't give it. It is gzipped JSON lines (format 2):

```ts
// line 1
type TableReplayHeader = { replay: 2; matchId: string; version: 2; caps: string[];
  format: string; startedAt: string; seats: { index: number; kind: "human" | "ai"; name: string; deck: string }[] };
// the table's state messages (and the game's end), ms since the match started. A card that some seat sees
// otherwise (another player's hand, a face-down card's front) carries that seat's version: as: {"<seat>": CardDto}
type TableLine = { ms: number; m: ServerMessage };
// a human seat's own messages (prompt, buttons, ask, reveal, ...), after a state holding every card they name
type SeatLine = { ms: number; s: number; m: ServerMessage };
// after all of those: the board at each turn's first main phase, a GameState text (players in seat order)
type BoardLine = { ms: number; board: { turn: number; seq: number; players: string[]; state: string } };
// last: the final board as a full state, and the result
type ReplayEnd = { ms: number; snapshot: true; result: Result; m?: StateMessage };
```

The tracker never serves this file. It serves one perspective of it in the per-seat format 1 the viewer reads
(`mtgtracker/play/replays.py`): for seat N each card becomes its `as.N`, `game.localPlayerIds` is seat N's player
and only seat N's own lines stay; for everyone, the cards as they are and no seat's lines. Boards never leave.

```ts
type ReplayHeader = { replay: 1; matchId: string; seat: number; who: string; version: 2; caps: string[];
  format: string; startedAt: string; seats: { index: number; kind: "human" | "ai"; name: string; deck: string }[];
  perspectives?: true; boards?: number[] };  // projected: other views may be asked for; the turns with a saved board
type ReplayLine = { ms: number; m: ServerMessage };
type ReplayEnd = { ms: number; snapshot: true; result: Result; m?: StateMessage };
```

Replaying is feeding a `hello` built from the header, then each `m`, to the client's store (`ui/src/replay.ts`);
`ui/tools/replay.check.test.ts` checks a file ends on its snapshot. Older files (format 1, one per human seat,
POSTed to `<replayUrl>/<matchId>/<seat>`) are that seat's own stream and are served as they are. A server that
dies before the match ends sends no replay.

## Server to client

### `hello`
`{ t:"hello", version:2, caps:string[], inMatch:boolean, seat:number, who:string, returnUrl?:string }`, sent on
every accepted connect. `seat` is this ticket's seat index (`-1` for a spectator connected with `watchTicket`) and `who` its name. One socket per human seat: the same
seat ticket connecting again replaces the previous socket (closed with 4001), while any number of spectators may connect with `watchTicket`. A connect with no ticket, or one that
isn't a seat or spectator at the match here, or at a `<matchId>/` path for a match that isn't running here, is closed with 4004. If `inMatch`, a full `state` follows, then for a seat the current
prompt/buttons/selectables/ask, a running `timer` and every current `assist`. What isn't sent is not there any more (nothing
selectable, say): a client starts from nothing at a `hello`. When the seat's match has already ended, `ended`
follows instead.

### `ended`
`{ t:"ended", summary?:string }`: this seat's match is over (you connected after it ended).

`caps` lists optional features this server has, so client and server can evolve separately.
A client ignores caps it doesn't know and must not rely on a feature whose cap is missing.

| Cap | Meaning |
|---|---|
| `log.append` | the game log arrives as `state.logAppend` / `logReset` (v1 sent `game.log`) |
| `selectables.players` | `selectables.playerIds` is sent |
| `assist.combat` | `assist` kind `combat` |
| `assist.blockers` | `assist` kind `blockers` |
| `assist.mana` | `assist` kind `mana` |
| `card.basePT` | `CardDto.basePower` / `baseToughness` |
| `card.keywordLabels` | `CardDto.keywordLabels`, and the keyword keys `shroud`, `protection`, `can't be blocked` |
| `card.counts` | `CardDto.counts` |
| `card.stats` | `CardDto.stats` (lifetime plus this game; omitted when that viewer can't see the face) |
| `milestone` | a `milestone` message when a public card's total crosses a tier |
| `player.colorIdentity` | `PlayerDto.colorIdentity` |
| `player.commander` | `PlayerDto.commanders` / `commanderDamage` |
| `game.turnOrder` | `GameDto.turnOrder` |
| `timer.respond` | the `timer` message: the server passes priority for you when you don't respond in time |
| `match.commander` | the server plays Commander (`MatchSpec.format: "commander"`) |
| `autopass` | the `autopass` message and `yield` / `unyield` / `holdPriority` (docs/AUTOPASS.md) |
| `triggers` | `buttons.trigger`, the `triggers` message and the client's `trigger` |
| `telemetry` | the server answers `ping` and takes `telemetry` (see "Telemetry"). Only in a live `hello`, never in a replay's header |

Changes from v1: `caps`; `GameDto.log` replaced by `state.logAppend`/`logReset`;
`selectables.playerIds`; assists are computed when the engine asks the human for input (not on
every state change); assist kind `blockers`. Anything added after that is an optional field behind
one of the caps above. A client that doesn't know the cap ignores the field.

**Board facts.** Some fields need the game model, which the state flush never reads: base P/T,
`can't be blocked`, `colorIdentity`, `turnOrder` and `CardDto.stats`. The server reads them whenever it computes
assists, at each decision point and on the combat events (each step included), and the next state carries them,
so within a step they can lag the board. They are absent until the first decision point of a match.

### `state`
```ts
{
  t: "state",
  seq: number,              // increases by 1 per state message
  full: boolean,            // true: replace everything; false: merge
  game?: GameDto,           // present when changed (always when full)
  players?: PlayerDto[],    // upserts, whole objects
  cards?: CardDto[],        // upserts, whole objects
  removedCards?: number[],  // card ids no longer visible anywhere
  stack?: StackItemDto[],   // whole stack, top first, when changed
  combat?: CombatDto | null,// whole combat when changed; null = no combat
  logAppend?: LogEntry[],   // game log entries, oldest first: new since the last state, or the whole log with logReset
  logReset?: true           // replace the log with logAppend instead of appending (always set on full states)
}

type LogEntry = { type: string; message: string };
```
The log is append-only between full states: a non-full state carries only the entries added since the
previous state (absent when none), never `logReset`. A full state carries the last 200 entries with
`logReset:true`. Clients keep at most the last 200. When the engine takes entries back (an undo, an
AI's cast that turned out illegal), every session, a spectator's and the replay's too, gets a full state.
A `PlayerDto` agrees with itself and its state: `handCount` is the length of `zones.hand`, and every id in
its zones is a card already sent or in this state.
State is coalesced (at most ~30 messages/s) and is always flushed before any `prompt`,
`buttons`, `selectables`, `highlight` or `ask` message, so ids in those are always known.

```ts
type PhaseName = "UNTAP"|"UPKEEP"|"DRAW"|"MAIN1"|"COMBAT_BEGIN"|"COMBAT_DECLARE_ATTACKERS"
  |"COMBAT_DECLARE_BLOCKERS"|"COMBAT_FIRST_STRIKE_DAMAGE"|"COMBAT_DAMAGE"|"COMBAT_END"
  |"MAIN2"|"END_OF_TURN"|"CLEANUP";

type GameDto = {
  turn: number;
  phase: PhaseName | null;
  activePlayerId: number | null;     // whose turn
  priorityPlayerId: number | null;
  localPlayerIds: number[];          // seats this browser controls (normally one)
  gameOver: boolean;
  winner: string | null;             // display name, when gameOver; null when nobody won (as in gameOver)
  turnOrder?: number[];              // players still in the game, in turn order (direction included); board fact
};

type PlayerDto = {
  id: number;
  name: string;
  isAI: boolean;
  life: number;
  poison: number;
  counters: Record<string, number>;  // energy, experience, rad, ... (poison excluded)
  mana: { W: number; U: number; B: number; R: number; G: number; C: number }; // floating pool
  handCount: number;
  libraryCount: number;
  libraryTop?: number;   // the top card of the library when this seat may see it (Courser of Kruphix: everyone; Vizier of the Menagerie: its controller). The engine decides; absent otherwise, so a hidden top's id is never sent. Spectators get it when every player may see it. Click it to play it (Future Sight).
  zones: {                            // card ids, in Forge's order
    hand: number[];                   // ids also for opponents; their CardDto is hidden
    battlefield: number[];
    graveyard: number[];
    exile: number[];
    command: number[];
  };
  avatarImg: string | null;
  hasLost: boolean;
  colorIdentity?: string[];          // e.g. ["W","U"], WUBRG order, [] = colourless; board fact, fixed for the match
  commanders?: { cardId: number; casts: number; tax: number }[]; // this player's commanders (Commander games only)
  commanderDamage?: { cardId: number; name: string; damage: number }[]; // combat damage this player took from each commander, > 0 only; name even once the commander has left the game
};

type ZoneName = "hand"|"library"|"battlefield"|"graveyard"|"exile"|"command"|"stack"|"other";

type CardDto = {
  id: number;
  zone: ZoneName;
  ownerId: number;
  controllerId: number;
  hidden: boolean;            // true: only id/zone/owner/controller/tapped/attachment fields are real
  name: string;
  img: string | null;         // "/img/card/<key>" for the face currently shown
  backImg: string | null;     // other face, for DFC/MDFC/flip hover
  manaCost: string;           // Forge shard string, e.g. "{2}{G}{G}", "" for none
  colors: string;             // subset of "WUBRG" in that order, "" = colourless
  typeLine: string;           // "Creature — Elf Druid"
  types: string[];            // core types: "Creature","Land","Artifact","Enchantment","Planeswalker","Battle","Instant","Sorcery","Kindred"
  text: string;               // current rules text
  power: number | null;       // null when not a creature
  toughness: number | null;
  basePower?: number;         // creatures on the battlefield, only when base and current P/T differ (both sent)
  baseToughness?: number;
  loyalty: number | null;
  defense: number | null;
  damage: number;
  counters: Record<string, number>;
  keywords: string[];         // only the badge-worthy ones, lowercase: flying, reach, deathtouch, trample,
                              // lifelink, first strike, double strike, vigilance, menace, haste,
                              // hexproof, indestructible, infect, ward, defender, shroud, protection,
                              // "can't be blocked" (creatures on the battlefield; board fact)
  keywordLabels?: Record<string, string[]>; // key in keywords -> the engine's full titles, when they say more
                              // than the key: { ward: ["Ward {2}"], protection: ["Protection from red"],
                              // hexproof: ["Hexproof from black"] }. One entry per instance; absent when none
  counts?: { text: string; name: string; value: number }[]; // the numbers its abilities count now; absent when none
  stats?: Partial<Record<StatName, number>>; // StatName: damage, life, kills, casts, games, wins.
                              // lifetime plus this game, for the credited card (a token's maker);
                              // absent when this viewer can't see the face, or there is nothing to show
  tapped: boolean;
  sick: boolean;              // summoning sick and not hasty
  phasedOut: boolean;
  faceDown: boolean;
  token: boolean;
  attachedToId: number | null;     // card this is attached to
  attachedToPlayerId: number | null;
  attachmentIds: number[];
  exiledWithId: number | null;     // card that holds this one in exile
  heldExileIds: number[];          // cards this one holds in exile
  commander: boolean;
  sprocket: number | null;         // contraptions/attractions
};

type StackItemDto = {
  id: number;
  sourceCardId: number | null;
  activatorId: number | null;
  text: string;
  isAbility: boolean;
  isTrigger: boolean;
  targets: EntityRef[];
  targetStackIds?: number[];         // the spells and abilities on the stack it targets (a counterspell), as StackItemDto ids; absent when none
};

type CombatDto = {
  bands: {
    attackerIds: number[];
    defender: EntityRef | null;    // player, planeswalker or battle being attacked
    blockerIds: number[];
    plannedBlockerIds: number[];
  }[];
};
```

Notes on the optional fields:
- `basePower`/`baseToughness`: the P/T after characteristic-defining and "becomes X/Y" effects
  (layers 7a-7b), before counters, pumps and anthems (Forge's `Card.getCurrentPower`). Current above
  base is raised, below is lowered. Sent only when they differ, to keep one-card messages small; absent
  means "same as current" (or not known yet).
- `counts`: what the card's abilities count, worked out by the engine ("for each card your opponents have
  drawn this turn" = 3). `text` is the ability's text as it appears in `text` (a modal ability's first line
  starts it), `name` the script's name for the number (`X`), `value` its value now. Only numbers the board
  answers at any time: not X paid, targets, or anything bound to a resolving ability, nor counts over a
  hand's or library's contents. Read at decision points (like `basePower`) for cards on the battlefield,
  in hand, on the stack and in the command zone; sent only with the card's face.
- `commanders[].tax` is the engine's commander tax, 2 x `casts` (casts from the command zone).
  Every player's commanders are always among the state's cards (hidden when not visible, e.g. in a
  library), so the ids in `commanders` and `commanderDamage` are always known.
- `colorIdentity`: the commanders' colour identity in Commander, otherwise the colours of the deck's
  cards, otherwise (saved boards) the colours of the cards the player owns.

### `prompt`
`{ t:"prompt", playerId:number, message:string, cardId:number|null }`: the current
instruction ("Declare attackers", "Choose target creature", ...).

### `buttons`
`{ t:"buttons", playerId:number, ok:{label:string, enabled:boolean}, cancel:{label:string, enabled:boolean}, focusOk:boolean, trigger?:number, next?:PhaseName }`

`trigger` (cap `triggers`): these buttons answer an optional ("you may") trigger that is resolving, and this is the id
of that ability for this seat. Only then may the client offer "always yes" and "always no" (`{t:"trigger"}`); no other
yes/no question has it.

`next`: OK passes priority with an empty stack, and this is the step the turn moves to if everyone passes. It is the
next step of the turn, not the next place you are asked: extra phases count, and with no attackers declare attackers
goes to `COMBAT_END`. Absent at every other question, with anything on the stack, and where the server can't be sure
(a phase that would be skipped, a turn whose phases are reversed, a cleanup step).

### `selectables`
`{ t:"selectables", cardIds:number[], playerIds:number[], min:number, max:number }`: cards and
players that are valid choices for the current input. Empty `cardIds` and `playerIds` clear it.
`min`/`max` count cards and players together.

`playerIds` (cap `selectables.players`) are the players a click would do something for right now:
the players among the choices of a "choose entities" input, the players a spell or ability may
target (`SpellAbility.canTarget`, players who lost excluded), and the players you may attack while
declaring attackers. It is re-sent when it changes and cleared when that input ends. Not covered:
paying Phyrexian mana with life by clicking yourself, and target filters the targeting input keeps
private (a click on such a player is rejected by the engine with a `flash` notice).

### `highlight`
`{ t:"highlight", entities:EntityRef[], on:boolean }`: chosen targets or other cards
the engine wants emphasised. `on:false` removes those entities from the highlight set.

### `playable`
`{ t:"playable", cardIds:number[] }`: cards with something castable or activatable right now
(Forge's "weakly selectable"). Empty clears.

### `notice`
`{ t:"notice", level:"info"|"error"|"flash", title:string, message:string, stackId?:number }`: non-blocking.
`flash` = the player clicked something invalid. `stackId`: the stack item the notice is about; the client points
at it (as hovering it would). A cancelled pass ahead is `title:"Pass cancelled"`, `message:"Your pass was cancelled:
Ann cast Shock. Respond again?"` with the new item's `stackId` (or "Ann played Mountain", no `stackId`).

### `milestone`
`{ t:"milestone", seat:number, cardId:number, card:string, stat:StatName, value:number }`: a card the table can
already see crossed a tier (10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000). `value` is that tier, the highest
one if the total jumped past several. `card` is the credited name (a token's maker). A card still in hand or in
the library, or face down, waits until a face is public. Lifetime totals already past a tier are not announced again.

### `reveal`
`{ t:"reveal", title:string, cardIds:number[] }`: non-blocking. Show these cards (revealed
hand, top of library, ...) until dismissed or the next `reveal`.

### `ask`
A blocking question. The game thread waits until the client sends `answer` with the same `id`.
There is at most one open ask. The client must always offer a way to answer.
```ts
type ChoiceItem = { i: number; label: string; ref: EntityRef | null };

type Ask = { t: "ask"; id: number } & (
  | { kind: "confirm"; title: string; message: string; cardId: number | null; options: string[]; defaultIndex: number }  // answer: index
  | { kind: "option";  title: string; message: string; options: string[]; defaultIndex: number }                        // answer: index
  | { kind: "input";   title: string; message: string; initial: string; options: string[] | null; numeric: boolean }   // answer: string | null
  | { kind: "choose";  title: string; message: string; min: number; max: number; items: ChoiceItem[]; selected: number[] } // answer: number[] (item i values)
  | { kind: "order";   title: string; message: string; min: number; max: number; items: ChoiceItem[]; cardId: number | null; stack: boolean } // answer: number[] (all chosen items in order)
  | { kind: "ability"; cardId: number; items: (ChoiceItem & { enabled: boolean })[] }                                    // answer: i | null
  | { kind: "damage";  attackerId: number; blockerIds: number[]; damage: number; defender: EntityRef | null; overrideOrder: boolean; maySkip: boolean } // answer: { [key: string]: number } with keys "card:<id>" / "player:<id>" (defender), or null to skip
  | { kind: "amount";  sourceCardId: number | null; amount: number; atLeastOne: boolean; label: string; items: ChoiceItem[] } // answer: { [i: string]: number }
  | { kind: "arrange"; title: string; cardIds: number[]; manipulableIds: number[]; rest?: number; toTop: boolean; toBottom: boolean; toAnywhere: boolean } // answer: { top: number[]; bottom: number[] } (card ids)
);
```
Notes:
- `choose` covers getChoices / one / oneOrNone / many / chooseSingleEntityForEffect /
  chooseEntitiesForEffect. `min:0,max:1` = optional single choice.
- `order` covers order / insertInList. For a plain reorder, `min == max == items.length`.
- `order` with `stack:true` orders abilities going on the stack together (simultaneous triggers). Each item's
  `ref` is its source card, and the label is the ability's text. The first item ends up on top and resolves first.
- Forge's `getInteger` arrives as `choose` with number labels or as `input` with `numeric:true`.
- Sideboarding is not in v1. The server keeps the main deck.
- `choose.selected` holds item `i` values, not card ids.
- `arrange` (scry): `cardIds` are the cards you may move, the first on top of the pile, and `manipulableIds` the same
  ids. `rest` is how many other cards the pile (your library) has; their ids are never sent, because a card keeps its
  id as it changes zones and the order would show where the cards you know are. The answer names every one of
  `cardIds` once, in `top` (first = top card) or `bottom` (last = bottom card), with the rest staying in between;
  anything else leaves the pile as it was. Replays from before `rest` have the whole pile in `cardIds`.
- `damage` answer `null` (only when `maySkip`) = let Forge assign damage itself (the server returns null to the engine).
- `ability` has no title; clients title it with the card name.
- On a `full` state the client drops any open ask and reveal; the server re-sends what is still open.

### `gameOver`
`{ t:"gameOver", winner:string|null, summary:string }`. `winner` is null when nobody won: a draw, or the last human
left with several bots still in (the game ends there; `summary` says which). The table stays up with the final board; `hello.returnUrl` is the way back.

### `timer`
`{ t:"timer", seconds:number|null }`: you hold priority while responding (someone else's turn, or anything on the
stack), and the server passes it for you in `seconds` unless you act first (`--respond-seconds`, default 10; 0 turns
it off). `null`: no timer now. Every prompt ends the last timer, and only a priority prompt while responding starts
one; your own turn's priority with an empty stack, priority in the declare attackers, declare blockers and first
strike damage steps, and every other decision (targets, attackers, blockers, choices), is never timed. `{ t:"moreTime" }` from the client ("In response") stops a running timer and the server
sends `timer` `null`; with no timer running it does nothing. While nobody is connected to the seat the timer waits: a connect to a timed
prompt starts it from the beginning and sends `timer`. When you have nothing you could do, the engine passes priority without asking at all (Forge's
"auto-pass when no actions", on for every seat).

### `ahead`
`{ t:"ahead", round:number, open:boolean, passed:boolean }`: passing ahead (M12.1). Priority goes around one player at
a time; while someone else has it, `open` says you are still to be asked this round, so you may pass now with
`{ t:"passAhead", round }` (the `round` you were sent). Your pass is used the moment priority reaches you: you aren't
prompted or timed. It counts only while the game is as it was: any action (a cast, an ability, a land), something new
on the stack, a resolve or a new step starts a new `round`, and a pass for an old round is refused (a `flash` notice).
If someone acted, you get a "Pass cancelled" `notice` naming what they did. `passed`: you have passed ahead this
round; `{ t:"unpassAhead" }` takes it back. Offered only where priority would ask you (the stack isn't empty, or the
step is one of your stops, see `autopass`), and never while you have a yield running; waiting never runs your clock, the `timer` starts when priority reaches you. Sent only to
your own seat, when it changes; nothing about other seats' passes is ever sent.

### `undoPoints` and `undo`
Undo (docs/UNDO.md). `{ t:"undoPoints", points:UndoPoint[] }` answers the client's `undoPoints`: the game's history,
newest first. `UndoPoint = { id, turn, phase, active, priority, after: LogEntry[] }` is the moment before an action:
whose turn (`active`, a player id), who was about to act (`priority`), and what happened up to the next point (step
and turn lines left out). The newest point has `after: []`: that is where the game is now.

`{ t:"undo", request?:UndoRequest }`: the open request, to every seat; without `request` there is none (it was
answered, withdrawn, or done). `UndoRequest = { id, by, turn, phase, active, priority, waiting:number[],
approved:boolean, waitingOn?:number, running?:true }`: `waiting` are the human seats yet to accept (bots always do, seats away from
the table aren't asked); once `approved`, the game rewinds at its next priority, after `waitingOn` (a seat making a
choice other than priority) finishes. `running`: the game is being rewound now, which can take seconds late in a long
game. Until the next `undo` the server drops the seats' input (everything but `concede`, `holdPriority` and the undo
messages other than `undoTo`), also what arrived then and only gets its turn afterwards; the UI sends none and shows
"Rewinding…". A socket that connects meanwhile gets this `undo` too. A rewind sends a full `state` with `logReset`, and a "Rewound" `notice`.

### `autopass`
`{ t:"autopass", yield:{ kind:"turn"|"nextTurn"|"endStep"|"stack", label:string, playerId?:number }|null, hold:boolean,
stopped?:string, stackId?:number }` (cap `autopass`, docs/AUTOPASS.md): this seat's "pass until …", sent when it starts
or ends, when `hold` changes, and on connect. While `yield` is set every priority passes for you (the stack included);
`label` is what to show ("Passing until Ann's end step"), `playerId` the player whose step it waits for. It ends at its
target (end of turn: cleanup; `nextTurn`: your upkeep; `endStep`: that player's end step; `stack`: the stack is empty)
or when an interrupt fires: attackers declared against you or your planeswalkers, a spell or ability targeting you or
something you control (a spell or ability of yours on the stack included), or a mass removal spell. Then `stopped` says why ("Ann cast Shock targeting your Llanowar
Elves", "Ben attacks you") and `stackId` points at the stack item; `stopped` is sent until the step changes or the
prompt after the one it stopped at. A yield you end yourself has no `stopped`. Only priority is ever passed: targets,
choices, attackers, blockers and every `ask` wait for you as always. `hold`: after you cast a spell or activate an
ability you are asked again with it on top (off by default: the server passes there, as MTGO does; your own
triggers still ask).

Where an empty stack asks you, yield or not (the engine passes anyway when you have nothing to do): on your turn main
1, declare attackers, declare blockers, first strike damage and main 2; on someone else's turn their end step, their
declare attackers, declare blockers and first strike damage only when something attacks you, a planeswalker you
control or a battle you protect, and their beginning of combat only in a two-player game.

### `triggers`
`{ t:"triggers", always:{ id:number, card:string, text:string, yes:boolean, cardIds:number[] }[] }` (cap `triggers`,
docs/AUTOPASS.md "Always yes, always no"): the optional triggers this seat answered for good, sent when the list or a
`cardIds` changes, and on connect unless it is empty. `id` is what `buttons.trigger` gave, `card` and `text` name the
trigger, and `cardIds` are the seat's cards in the open that have it (as of the last decision point; it can be empty).
The engine no longer asks about those, the ones already on the stack included, until `{t:"trigger", answer:"ask"}`. A
trigger's targets, costs and other choices are asked as ever. Sent only to the seat itself; an undo doesn't change it.

### `assist`
Help computed by the engine; the UI only displays it and never computes rules itself.

`{ t:"assist", kind:K, [K]: payload | null }`: the payload sits in a field named like the kind.
Assists are computed when the engine asks the human for input (a prompt, a click that changes the
current input, an `ask`), and on the game's combat events (attackers declared, blockers declared, each
step, combat ended) whether or not this seat is asked, but not on every state change. A kind is sent
only when its payload changed. A `state` always precedes it, so its ids are known. `null` clears that kind. On connect
every current assist is re-sent after the full state. Unknown kinds must be ignored.

#### kind `combat`
`{ t:"assist", kind:"combat", combat: CombatAssist | null }`. `null` = no combat, or combat past
its declare steps: it is a prediction, so from the damage steps on the board shows what happened.
```ts
type CombatAssist = {
  attackers: { id: number; dies: boolean; damage: number }[]; // damage reaching its defender (unblocked, or trample)
  blockers: { id: number; dies: boolean }[];
  players: { id: number; lifeAfter: number; poisonAfter: number; lethal: boolean }[]; // each attacked player
};
```
Computed with Forge's ComputerUtilCombat on the board as it stands (no activated abilities, no
cards in hand). Before blocks it describes the attack as if unblocked.

#### kind `blockers`
`{ t:"assist", kind:"blockers", blockers: BlockersAssist | null }`, while you are declaring
blockers (null otherwise). One entry per attacker attacking you, your planeswalkers or your
battles, recomputed after every block you assign.
```ts
type BlockersAssist = {
  attackers: {
    attackerId: number;
    canBlock: number[];                         // your creatures that may block it now, plus those already blocking it
    cannotBlock: { id: number; reason: string }[]; // your other untapped creatures, with why not
    minBlockers: number;                        // blockers it needs at least (2 for menace), 1 normally
  }[];
};
```
Legality is the engine's (`CombatUtil.canBlock(attacker, blocker, combat)`, so it reflects the
blocks assigned so far). Tapped creatures that can't block are left out. Reasons, first that
applies: "Phased out", "Can't block",
"Can't block alone", "Already blocking", "Block limit reached", "Can't be blocked",
"Can't be blocked by more creatures", then evasion of the attacker:
"Flying: needs flying or reach", "Shadow: needs shadow" / "Shadow: can only block shadow",
"Horsemanship: needs horsemanship",
"Fear: needs an artifact or black creature", "Intimidate: needs an artifact creature or a shared colour",
"Skulk: power too high", or "Can't block this attacker" when the engine's evasion check failed for
another reason; otherwise "Must block another attacker" (a lure effect). When fewer of your creatures could
block an attacker than its `minBlockers`, the engine would reject any block on it, so the ones not
already blocking it move to `cannotBlock` with "Menace: needs a second blocker" (menace) or
"Needs N blockers".

#### kind `mana`
`{ t:"assist", kind:"mana", mana: ManaAssist | null }`: per player, what their untapped permanents
could add right now with a free tap mana ability. The floating pool is `PlayerDto.mana`, not this.
```ts
type ManaAssist = {
  players: { id: number; total: number; open: Record<string, number> }[];
};
```
Each source counts once, under one key, with the mana it adds: `"W"` to `"G"`, `"C"` for one kind;
several letters in WUBRGC order (`"WG"`, `"URG"`) for a source that adds one of those (a dual land);
`"any"` for any colour. `total` is the sum of the values. Example: `{ W:2, U:1, C:1, any:1, WG:1 }`,
`total: 6`. Only abilities whose cost includes `{T}` and no mana count (lands, rocks, dorks that
aren't summoning sick; filters and signets don't), and the engine's `canPlay` must allow them.
Like every assist it is computed at decision points (again whenever the board or the set of tapped
permanents changed), so during most of an AI turn it shows the board at your last decision.

### `error`
`{ t:"error", message:string }`: protocol or server error, shown to the user.

## Client to server

| Message | Meaning |
|---|---|
| `{t:"selectCard", cardId:number, others?:number[], shift:boolean, button:number}` | click on a card (button 1 left, 3 right). `others`: more cards picked with it, e.g. the rest of a group of identical tokens (IGameController.selectCard otherCardViewsToSelect) |
| `{t:"selectPlayer", playerId:number, shift:boolean, button:number}` | click on a player |
| `{t:"ok"}` / `{t:"cancel"}` | the two prompt buttons |
| `{t:"passAhead", round:number}` / `{t:"unpassAhead"}` | pass now for the `ahead` round you were sent, or take it back |
| `{t:"yield", kind:"turn"\|"nextTurn"\|"endStep"\|"stack", playerId?:number}` | pass until …: `endStep` takes an opponent's `playerId`; `stack` only with something on it; refused (a `flash` notice) when it can't be set now. Replaces a running yield |
| `{t:"unyield"}` / `{t:"holdPriority", on:boolean}` | stop passing now / ask after your own spells too (`autopass.hold`) |
| `{t:"trigger", id:number, answer:"yes"\|"no"\|"ask"}` | `yes`/`no`: always answer the optional trigger being asked (`buttons.trigger` is `id`) so, this time included; refused (a `flash` notice) when that isn't what is being asked. `ask`: ask about one in `triggers` again |
| `{t:"answer", id:number, value:any}` | reply to `ask` |
| `{t:"useMana", color:"W"\|"U"\|"B"\|"R"\|"G"\|"C"}` | spend floating mana |
| `{t:"undoPoints"}` | ask for the history (`undoPoints`) |
| `{t:"undoTo", id:number}` / `{t:"undoWithdraw"}` | ask to rewind to point `id` (the other human seats are asked), or withdraw before they all accepted |
| `{t:"undoAnswer", id:number, accept:boolean}` | answer another seat's request |
| `{t:"concede"}` / `{t:"alphaStrike"}` | |
| `{t:"reorderHand", cardId:number, index:number}` | |
| `{t:"takeOver", playerId:number}` | spectator only: takes over a living AI seat (`playerId`), receives a new `hello` (with `seat`, `who`, `ticket`) and full `state` for that seat |
| `{t:"ping", id:number}` / `{t:"telemetry", events:TelemetryEvent[]}` | only with the cap `telemetry`; see "Telemetry" |

Every message is handled by the seat's `WebGameSession.onClientMessage` on WebEdt (`answer` directly),
except `ping` and `telemetry`, which never get that far.

## Telemetry

How the table feels to a player, for the server's log. With the cap `telemetry` (and only then) a page may send two
messages. Both are handled on the network thread and stop there: they don't reach the game, the replay or anyone else's
socket, and a seat and a spectator may both send them.

**Round trip.** `{t:"ping", id:number}` is answered at once, on that socket only, with `{t:"pong", id:number}`: the same
`id`, a whole number from 0 to 2^53-1. The page sends one every 20 s; past 30 a minute from one seat they go unanswered,
as does one with a bad `id`. `pong` has no section under "Server to client" because it isn't part of the game's stream:
it is only ever an answer to a `ping`, and no game tool sends one.

**Events.** `{t:"telemetry", events:[...]}`, oldest first. Nothing is answered, whatever is wrong with it.

```ts
type TelemetryEvent = { at_ms: number } & (    // when it happened, by the browser's clock (Date.now())
  | { ev: "fe.load"; load_ms: number; state_ms: number; build: string; w: number; h: number; discord: boolean }
                                               // page load, first state applied; window size in CSS px; inside Discord
  | { ev: "fe.ws_close"; code: number; open_s: number; hidden: boolean }   // close code, how long it was open, tab hidden
  | { ev: "fe.ws_open"; down_s: number; attempts: number }                 // back after this long and this many tries
  | { ev: "fe.min"; clicks: number; click_p50_ms: number; click_p95_ms: number; no_reply: number;
      rtt_p95_ms: number; long_ms: number }    // the last minute; no_reply: no answer in 10 s; long_ms: main thread blocked
  | { ev: "fe.slow"; ms: number; type: string; turn: number }              // a click over 1 s; type: the message's `t`
  | { ev: "fe.err"; name: string; at: string; build: string });            // error class, file:line:column
```

A field with nothing to say (no click this minute) is left out. The server trusts none of it:

- A message is at most 4 KB, and a seat (all spectators together count as one) gets 30 events a minute, reconnects
  included. What is over is dropped and counted. A page with more saved up sends it over the next minutes.
- An event it doesn't know is dropped and counted. A field it doesn't know, or of the wrong type or form, is left out.
- Numbers become whole, from 0 to a limit per field: durations 1 hour in ms or 7 days in s, `code` 4999, counts 100000.
- `type` is a client message type of this file, else `other`. `name` is letters ending in `Error` or `Exception`, else
  `other`. `at` is `file:line:column` with no path or query (`index-Bx12_a.js:1:4821`, at most 100 characters). `build` is
  up to 20 letters, digits, `.`, `_` or `-`. So there is no room for error text, an address or a ticket.

**In the log.** Each event is one JSON line on stdout, with `ev` and `msg` both its name, the `seat` that sent it (-1: a
spectator) and its fields. The server adds its own:

| `ev` | Fields | When |
|---|---|---|
| `tm.match` | `start`, `end`, `status` | at the start (`status:"playing"`, no `end`), and at the end with the result's `status`, or `failed` when it couldn't start |
| `tm.ws_open` | `seat` | a socket took a seat, or a spectator's place |
| `tm.ws_close` | `seat`, `open_s`, `code` | that socket closed. `seat` is the one it had last (`takeOver`); `code` is the close code of whichever side closed it (1001: the page was left or reloaded, 4001: replaced by another window), absent when the connection just ended |
| `tm.table` | `turn`, `cards`, `sockets`, `flushes`, `flush_p95_ms`, `flush_max_ms`, `state_max_b`, `heap_mb`, `edt_lag_max_ms`, `dropped`, `waits`, `wait_p50_ms`, `wait_p95_ms`, `wait_max_ms`, `wait_in_turn_max_ms`, `statics_max_ms`, `point_max_ms`, `fold_max_ms` | every minute of a match, about that minute |
| `tm.rewind` | `turn`, `points`, `undone`, `objects`, `known`, `waited_ms`, `compose_ms`, `restore_ms`, `refresh_ms`, `seed_ms`, `told_ms`, `total_ms` | after every undo: the history's points before it and how many were taken back, objects restored and objects the recorder knew before, how long the approved undo waited for the game's next priority, and the time of each step on the game thread after that (`total_ms` is theirs) (docs/UNDO.md) |
| `tm.point` | `turn`, `objects`, `folded`, `kept`, `oldest`, `before_mb`, `after_mb`, `capture_ms`, `squash_ms`, `fold_ms`, `total_ms` | after a point to undo to was taken, when that folded the history or took a second or more: objects read for the point, how many of the oldest points were folded away, how many points are left and the objects in the oldest of them (a whole state), the history's estimated size before and after the fold, and the time of each step on the game thread (docs/UNDO.md) |

`cards` is the most cards in any one client's state. Flushes are every client's and the replay's, and `state_max_b` is
the biggest state message. `edt_lag_max_ms` is the longest a no-op waited for WebEdt, which handles every click; while
one is still waiting, how long so far. The time a player takes to answer a question a click opened (which ability?)
doesn't count, though WebEdt waits for it. `dropped` counts browser events.

A wait is the game's time between two prompts: from a player's answer (a pass, a chosen target, an answered question)
until the game next waits for any player, so nobody's thinking is in it. It counts in the minute it ends. The bots'
turns are in `wait_max_ms`; `wait_in_turn_max_ms` is the longest that began and ended in the same turn. An undo is a wait
too (`tm.rewind` says which). A click the open prompt handles itself (one of several targets, a mana ability) is not one:
`fe.min` has those. `statics_max_ms` is the longest the engine took to work out its static abilities once, which it does
many times a pass. `point_max_ms` is the longest it took to take a point to undo to, without folding, and `fold_max_ms`
the longest fold. Time spent in garbage collection is in the JVM's own `[gc]` lines.

## Threading (server)

- Game thread: Forge calls IGuiGame methods. `ask` blocks it on a future until `answer` arrives
  (or the match is torn down, which completes it with a safe default).
- Netty I/O threads: only parse JSON and hand messages to WebEdt. They answer `ping` and log `telemetry` themselves.
- WebEdt (`forge.web.WebEdt`): the single "UI thread". IGuiBase.invokeInEdt* and every
  IGameController call run here.
- Assists and `selectables.playerIds` are computed at decision points, only by a thread that owns
  the game: a game thread (in `awaitInput`, before each of the human's inputs, and before an
  `ask`), or WebEdt while every game thread is parked in `awaitInput` (the human's clicks change the
  game there, and only WebEdt releases those latches) and no mana ability is being activated for the
  current input on another game thread (paying mana nests a second game thread). The state flush
  never reads the game model.
