# Forge web UI: design

What the table looks like and how it behaves. The design canvas
(https://claude.ai/artifact/NtTZyzvhGvPdSgvrgP6V9j) has the mockups and the interactive prototypes
(phase flow, hover lab); this file is the written spec. [PLAN.md](PLAN.md) says what gets built
when, and lists the open questions (`Q-xx`) referenced below.

## Visual language (D-05)

Magic's own vocabulary, built from card-frame materials.

- **Table.** Each player's half is tinted in their colour identity with flat tones (no land art).
  One colour is one tone. Two or more split the half into equal bands in WUBRG order, with a short
  seam between them (Q-01). The active player's half is brighter.
- **Log.** A column to the right of the table, always visible.
- **Type line.** The divider between the players reads like a card's type line:
  "Vex's Turn — Combat · Declare Blockers". In combat it moves up and turns ember.
- **Phase track.** Five gems (Beginning, Main, Combat, Main, End) styled as rarity symbols; past
  steps common black, upcoming uncommon silver, the current step mythic orange.
- **Life.** Engraved on a loyalty-shield shape. During combat it previews the result ("→ 14").
- **Lands.** Folded onto a land shelf at the right end of each battlefield (at the back of the table:
  high for opponents, low for you): the open-mana count, then one row per kind of mana (or named
  land or rock) with untapped/total. Untapped mana you can use now glows frost. "Show" opens the
  real cards onto the battlefield; they also open by themselves when one can be chosen.
- **Type.** Faustina for names, numbers, banners and buttons, in mixed case; Libre Baskerville for
  rules and body text (D-07).
- **Colour meanings** (one meaning each): frost = you can play or activate it; gold (breathing) =
  choose this now; brass ring = chosen; ember = attacking, threat, damage; steel = blocking,
  protection.
- **Playmats** are token sets: colour identity (default), Lamplight felt, Midnight.

## The four layers ("quiet until asked")

| Layer | Gesture | What it holds |
|---|---|---|
| Glance | none | Only what changes your next decision: art, P/T, dangerous-keyword rings, verdict icons, life (with combat preview), phase, open-mana count |
| Peek | hover (~120 ms intent delay) | A short, phase-aware answer; related cards light up. After ~300 ms the card itself grows in place to full readable size, over its neighbours (D-09) |
| Inspect | deliberate (gesture is Q-03) | Pinned panel: full text, P/T by source, abilities and costs, history this turn |
| Survey | key or click | Threat lens (hold Alt), zone shelves, Tab fan-out of all boards |

Rules: the peek answer never covers what you're about to click (the grown card may cover its
neighbours, and shrinks the moment the pointer leaves); the board never moves on hover; anything
greyed out says why on hover; nothing needed for a decision exists only in a hover; keyboard focus
shows the same peek; touch uses long-press (Q-10).

What each object reveals at each layer is tabulated on the canvas page "Hover & disclosure".

A number a card's ability counts (Heliod's "for each card your opponents have drawn this turn") shows in the peek
as a frost chip at the end of that ability's line ("= 3"). The engine works it out (`CardDto.counts`). A count whose
ability isn't a line of the text gets its own "Counts now" section.

### Keys and what is open

Esc closes the topmost open thing (peek, pinned card, zone, list, reveal, dialog, menu) and does nothing else. Only with
nothing open is it the prompt's (No, Cancel, End Turn). An open menu or dialog also keeps Space and Enter from the
prompt. Whatever opens over the table registers with `useOverlay` (`shell/overlayKeys.ts`), dialogs through
`useDialogKeys`; it must not listen for Esc itself.

### Keywords at glance level

| Tier | Keywords | Drawn as |
|---|---|---|
| 1 Danger | deathtouch, first/double strike, trample, menace, infect, lifelink | icon + word, ember ring |
| 2 Protected | hexproof, shroud, indestructible, ward N, protection | icon, steel ring; a lock instead of the gold pulse when you're choosing targets |
| 3 Evasion | flying, reach, can't be blocked | icon only |
| 4 Status | summoning sick, haste, vigilance, doesn't untap, goaded | small corner mark |

Keywords sit on a rail along the card's left edge. Counters are a gem at the top-left. The P/T plate
is parchment when printed, frost when raised, ember when damaged or lowered.

## The table through a turn

Each phase is a table mode; changing mode animates every card to its new place (see the phase-flow
prototype).

| Phase | Table | Action plate |
|---|---|---|
| Beginning | Your half brightens; permanents untap with a quarter-turn; upkeep triggers hang over the type line; the drawn card flies to the hand | Skipped unless a trigger needs you |
| Main 1 | Calm. Frost on what you can do; usable mana glows; opponents' open mana under their names | "To combat" |
| Declare attackers | Type line rises, the battle band opens, back rows fold away. Clicking a creature slides it into a lane with an arrow to its target | "Attack with N"; per attacker the engine's best-block outcome |
| Declare blockers | Each attacker gets a slot across the line. Pick a slot, then a creature, or drag. Legal blockers breathe gold; others dim and say why | "Confirm blocks"; verdict icons and life preview |
| Damage | First strike is its own beat. Numbers rise off struck cards, life ticks, the dead fly to the graveyard | Only if damage must be assigned (opens on the lane) |
| Main 2 | Band closes, survivors return tapped, marked damage stays as a chip | "End turn" |
| End | "Until end of turn" effects fade; discard only if over hand size | Banner hands the turn over |

Big banners only for the turn change and the start of combat; other steps just move the gem.
Pace setting: Cinematic / Brisk / Instant (AI turns follow it, Q-12).

## Combat

- **Lanes.** Attacker on its controller's side of the line, block slot on the defender's side.
  Empty slots teach the rule ("Flyer or reach to block · else 5 to you").
- **Verdicts** on the cards: skull = dies, check = survives; damage through on the slot.
- **Ledger** (what happens if you confirm): totals per player, including trigger effects and pump
  risk. At glance level it's the "Net −2 · 40 → 38" on the type line and the arrow on your shield;
  the full ledger is their peek.
- **Menace** lanes always show two block slots. Each slot shows a menace icon. With one blocker
  in, the second slot breathes gold and says "Menace: needs a second blocker". Confirm stays
  disabled with that reason, so you can never confirm an illegal single block by accident
  (D-11; `minBlockers` from the engine).
- **Token groups** (D-10). A group of identical tokens is one creature with a ×N count.
  Attacking: send N (stepper; 0, 1 and all are one click). Blocking an attacker with a group:
  buttons 0, 1 and X, where X is the fewest members that kill it (from the engine). To block one member of an
  attacking group, drop a blocker on the group's defend slot. One member animates out into its
  own lane with that blocker, and the group's count drops (D-11).
- **Blocker stacks.** Identical blockers on one attacker are one card with a ×N count, by the same rule as
  attackers: damage, counters, keywords or being chosen split a card off. A click acts on one member,
  shift-click on all of them.
- **A fight fits its band.** Rows are as wide as their own blockers and end at the defender's seat. The cards
  shrink to fit beside the creatures that stay home, and overlap only at 44 px wide. A strip of every card
  stays in view: a fight too big for that gets smaller cards. Auras and equipment go with the creature
  they're on. Only an attack on a planeswalker is labelled on the card.
- **Combat strip** (under the turn line in the dock, whenever there is combat). Attack › Block › Damage, the
  current step lit. Below it, in words: who attacks whom with how many, how many are blocked, the engine's
  life prediction ("You: 20 → 13 if unblocked", "· lethal"), and what it says would die. After damage it
  recaps each player's life since combat began and the creatures that died. "Last combat" stays up until
  the next combat with attackers, so a defender sees it on their own turn, and so does a watcher in a pod.
  The engine's pacing isn't changed: the recap is the damage beat for now (Q-12).
- All outcomes come from the engine (assist `combat`, `blockers`).

## Reveals

- A reveal fans its cards over the revealing player's part of the table for a few seconds (longer for more
  cards; hover keeps them), then goes. Nothing pops up at the top, and there's nothing to dismiss.
- It stays while the engine waits on you about it ("Looking at cards in …", OK), or asks you to pick from it.
  Cards you must pick from another player's hand or a library show there the same way: a hand whole, with
  what you can't pick dimmed. Click a card to choose it.
- Every reveal is a Timeline entry, where it happened, with the cards as they were revealed. Clicking it
  shows them again until you close it.

## Triggers and options

- **Lane chips.** A filled ⚡ on a card means it will trigger with things as they stand; a hollow ⚡
  means it could, depending on a choice still open. The chip sits on the card that triggers.
- **Peek** of a chip shows the card's exact trigger text and what fires it.
- **The ledger includes trigger effects** (Slashing Tiger's +2/+2 is why the Wall dies).
- **Grouped by player**, including players not in the fight.
- **What's available.** For you: everything you can respond with, from any zone. For opponents,
  public information only: open mana, hand count, abilities on board, graveyard casts.
- How exactly the engine can predict "will" vs "could" is a spike (Q-05). Ordering simultaneous
  triggers is Q-07.

## Zones

- One zone rail per player, fixed order: hand (opponents), library, graveyard, exile, command.
  Counts always visible; empty zones collapse to a line.
- Badges answer "can I use anything in here?": castable now (frost), castable later (ember),
  foretold / face-down counts.
- Opening a zone slides a shelf over the table (filters: All, Creatures, Castable). Castable cards
  can be cast from the shelf.
- Opponents' hands show the count plus cards you've seen (expiry rule: Q-08).
- Cards held in exile by a permanent show on that permanent, not in the exile pile.
- Exiled cards with counters come first in the exile viewer, the lowest time count first, each with its counters.
  The exile count carries an hourglass with the lowest time count; click it for the cards counting down.
- Designations (Monarch, Initiative, City's blessing) on the plaque; Day/Night on the type line.
- Zone changes animate to the pile, and the count bumps.

## Multiplayer (1–3 AI opponents)

- During your turn every opponent's battlefield is drawn. The top half is one column per opponent,
  in turn order: their colour, life and name, mana ribbon, and non-land permanents. A duel is the
  same full board as before, since there is only one opponent.
- On an opponent's turn one battlefield is full size — the attacker, the controller of whatever
  just targeted you, else the one you clicked — and the rest are seat strips: life, colours, open
  mana, hand, untapped power, "can hit you for N", zone counts with badges, commander and tax,
  ⚡ trigger count. Shapes over sentences.
- Tab fan-out of every board at any time is still open (Q-09).
- The full zone rail is yours. Opponent zone counts sit on the strip, and on the column header
  during your turn.
- Combat lanes are grouped by defender; your group first and the only clickable one. During your
  turn each defender's combat is in that defender's column, so your attackers line up with it.
- Commander: commander damage per source on your shield (21 is lethal), tax on the command zone,
  turn order on the type line.

## Customization

Look, pace and help depth only, never layout or information rules.

- Playmat, sleeves, portrait (any card's art), frame metal (candidate to cut).
- Help level: Coach (rule hints, a confirm before an attack that leaves you dead on board), Player
  (default), Purist (board and highlights only). Help level changes peek depth, never the glance layer.
- Pace: Cinematic, Brisk, Instant. Stops: Smart (only when you can act), Every step, Custom.
- Accessibility: colour-safe highlights (patterns and shapes), reduced motion, larger text.
- Deliberately not settings: layout, zone positions, grouping, which keywords show, counter
  placement, overlay toggles.
