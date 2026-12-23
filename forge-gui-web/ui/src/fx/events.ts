import type { EntityRef, PhaseName, ZoneName } from '../protocol'

// What happened, as the client can tell by comparing the table before and after one message (derive.ts). One list for
// motion and sound: cues/ says how each one looks and sounds. "Why" isn't here: destroyed or sacrificed, countered or
// resolved, what dealt the damage all need the server's word (docs: motion-sound-design.md, `state.fx`).

/** Something on the table by its data-entity name: "card:7", "player:1", "stack:501". */
export type At = `card:${number}` | `player:${number}` | `stack:${number}`

export type FxEvent =
  // turn and priority
  | { e: 'turn'; player: number; yours: boolean }
  | { e: 'step'; phase: PhaseName }
  // needing you
  | { e: 'yourMove'; player: number }
  | { e: 'choice' } // a dialog, or targets to choose
  | { e: 'threatened'; cardIds: number[]; player: number | null } // player: you, when it's you it targets
  | { e: 'yieldStopped'; stackId: number | null }
  // the stack
  | { e: 'picked'; ref: EntityRef }
  | { e: 'cast' | 'activated' | 'triggered'; stackId: number; cardId: number | null }
  | { e: 'targeted'; stackId: number; to: At; yours: boolean }
  | { e: 'leftStack'; stackId: number } // resolved, countered or fizzled: the client can't tell which
  // zones
  | { e: 'drew'; player: number; n: number; yours: boolean }
  | { e: 'landPlayed' | 'entered' | 'tokenMade'; cardId: number }
  | { e: 'left'; cardId: number; to: Exclude<ZoneName, 'battlefield' | 'stack' | 'other'> | 'hidden' | 'gone' } // from the battlefield; hidden: a hand or library you can't see; gone: a token
  | { e: 'binned'; cardId: number; to: 'graveyard' | 'exile' } // from a hand, a library or somewhere unseen
  | { e: 'revealed'; cardIds: number[] }
  // combat
  | { e: 'attacked'; attackerIds: number[]; defender: EntityRef | null; you: boolean }
  | { e: 'blocked'; attackerIds: number[]; blockerIds: number[] }
  | { e: 'combatEnded' }
  | { e: 'damaged'; cardId: number; n: number; combat: boolean } // marked damage that grew: a creature that dies at once shows none
  // life, counters and permanents
  | { e: 'life'; player: number; d: number; yours: boolean }
  | { e: 'poison'; player: number; d: number }
  | { e: 'commanderDamage'; player: number; cardId: number; d: number }
  | { e: 'counters'; cardId: number; d: number }
  | { e: 'attached'; cardId: number; to: number }
  | { e: 'tapped' | 'untapped'; cardId: number }
  | { e: 'turnedOver'; cardId: number }
  // the game
  | { e: 'playerOut'; player: number }
  | { e: 'gameOver'; won: boolean | null } // null: you weren't playing
  | { e: 'milestone'; cardId: number }

export type FxName = FxEvent['e']

/** The event of that name ("cast", "activated" and "triggered" share one shape, which Extract would miss). */
export type EventOf<K extends FxName> = FxEvent extends infer U ? (U extends { e: infer E } ? (K extends E ? U : never) : never) : never
