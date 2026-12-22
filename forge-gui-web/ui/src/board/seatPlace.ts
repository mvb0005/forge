import type { Rect } from '../popover/place'

// Where a seat's popups go and how many of its chips it has room for: numbers in, numbers out.

type Side = 'up' | 'down'
const EDGE = 8 // the closest a popup comes to the window's edge
export const POPUP_GAP: Record<Side, number> = { up: 12, down: 8 }

/**
 * A popup above or below its anchor, right edges in line. It opens the way it is asked to when it fits there,
 * else the other way, else on the side with more room, no higher than that room (it scrolls).
 */
export function placePopup(anchor: Rect, size: { w: number; h: number }, view: { w: number; h: number }, prefer: Side) {
  const room = { up: anchor.y - POPUP_GAP.up - EDGE, down: view.h - EDGE - (anchor.y + anchor.h + POPUP_GAP.down) }
  const other: Side = prefer === 'up' ? 'down' : 'up'
  const side = room[prefer] >= size.h ? prefer : room[other] >= size.h || room[other] > room[prefer] ? other : prefer
  const h = Math.min(size.h, room[side])
  const x = Math.max(EDGE, Math.min(anchor.x + anchor.w, view.w - EDGE) - size.w)
  return { side, x, y: side === 'up' ? anchor.y - POPUP_GAP.up - h : anchor.y + anchor.h + POPUP_GAP.down, h }
}

export const CHIP = { h: 19, gap: 3, pad: 6, more: 32 } // more: the "+n" chip
const CHAR_W = 7 // a little over the widest average at 11.5 px, so a wrong guess hides a chip behind "+n"

export const chipWidth = (text: string) => Math.ceil(text.length * CHAR_W + 2 * CHIP.pad)

/** How many chips, from the first, fit in `rows` rows of `w` with a "+n" after them for the rest. At least one. */
export function fitChips(widths: number[], w: number, rows: number) {
  for (let n = widths.length; n > 1; n--) {
    const row = n < widths.length ? [...widths.slice(0, n), CHIP.more] : widths
    let used = 1
    let x = 0
    for (const cw of row) {
      const need = Math.min(cw, w)
      if (x > 0 && x + CHIP.gap + need > w) {
        used++
        x = need
      } else x += (x > 0 ? CHIP.gap : 0) + need
    }
    if (used <= rows) return n
  }
  return Math.min(1, widths.length)
}
