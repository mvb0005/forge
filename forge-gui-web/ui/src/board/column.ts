// How the right-hand column shares its height, top to bottom: the timeline (with the combat box at its foot), the
// turn box, the stack. It depends on the window alone, never on what is in the parts, so nothing moves as a game goes on.

export const COLUMN_GAP = 8
/** The timeline never gets less than this: its heading, the turn's and four lines. The combat box gives way and scrolls. */
export const TIMELINE_MIN = 144

export type Column = { short: boolean; timeline: number; status: number; stack: number }

/** `h` is the column's height inside its padding. Below about 910px of window it is a laptop's: short. */
export function columnHeights(h: number): Column {
  const short = h < 880
  // short: the turn box's heading is tighter, its words get the room they had; the timeline and combat get more than half of the rest
  const status = short ? 232 : 256
  const rest = Math.max(0, h - status - 2 * COLUMN_GAP)
  const stack = Math.floor(rest * (short ? 0.46 : 0.5))
  return { short, timeline: rest - stack, status, stack }
}
