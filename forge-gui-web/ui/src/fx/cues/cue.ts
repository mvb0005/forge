import type { SoundName } from '../audio'
import type { At, EventOf, FxName } from '../events'

/** What a cue draws. play.ts knows how; every one is transform and opacity only. */
export type Look =
  | 'arrow' // the table's own arrows draw it (board/Arrows.tsx)
  | 'ring' // an outline that closes on it
  | 'flash' // a fill that fades
  | 'number' // words rising from it
  | 'pop' // the thing itself grows into place
  | 'none' // nothing yet: another part of the table shows it, or only a sound will

export type Tone = 'gold' | 'ember' | 'frost' | 'steel' | 'ash'

export type Cue<K extends FxName = FxName> = {
  /** a: must be noticed. b: seen if you're looking; dropped when you have to act, while you yield, and with reduced motion. */
  tier: 'a' | 'b'
  look: Look
  tone?: Tone
  ms: number
  /** The next cue waits this long for it. Without it, the next one starts beside it. */
  hold?: number
  /** At most once in this many ms. */
  every?: number
  /** The table plays it in a game. The rest play only on /?fx until their part of the table is ready for them. */
  live?: true
  sound?: SoundName
  at: (e: EventOf<K>) => At[]
  say?: (e: EventOf<K>) => string
}

export type CueTable<K extends FxName> = { [N in K]: Cue<N> }

export const card = (id: number): At => `card:${id}`
export const player = (id: number): At => `player:${id}`
export const stackItem = (id: number): At => `stack:${id}`
export const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`)
