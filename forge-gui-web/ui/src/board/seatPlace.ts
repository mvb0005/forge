import type { Rect } from '../popover/place'
import { ACT_BUTTONS_H } from '../table/frame'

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

// ---- A seat's rows ---------------------------------------------------------------------------

export const SEAT_TALL = 168 // a band this high has the large type, and your piles if they fit
const SEAT_NARROW = 260 // every laptop-sized window: beside a commander there's no width for a player's counts
export const COUNTS_H = 15 // the row of counts (hand, library, graveyard, exile)
export const TAX_OVER = 5 // how far the chip on a commander's lower edge sticks out under it
const PILES_H = 100 // your hand count and piles, when they show in your seat
const PILES_W = 150
const BUTTONS_H = ACT_BUTTONS_H + 12 + 36 + 4 // your buttons at the bottom of your seat, "Pass until…" above them, and a little air
const TOP = 9 // where the rows start, and what is left under them
const NAME_H = 17
const CHIP_MIN = 50 // the least of a cut-off chip that still says what it counts
const NAME_MIN = 48 // the least of a name left in view beside chips
export const COUNTS_OUT = 9 // the counts may use this much of the gap before the commander

/** A short seat on a laptop has its counts in a row of their own along the bottom, under the commander, not beside it. */
export const countsBelow = (seatW: number, bandH: number) => seatW < SEAT_NARROW && bandH < SEAT_TALL

/** A colour of floating mana: smaller in a laptop's seat. */
export const MANA_CHIP = { small: { h: 19, gap: 3, sym: 14 }, full: { h: 26, gap: 6, sym: 18 } }
const manaW = (n: number, small: boolean) => (small ? 20 + 7.5 * `${n}`.length : 33 + 9 * `${n}`.length)

/** The lowest time count in a player's exile, beside its count: an hourglass and a number. The counts stand closer to make room for it. */
export const countingWidth = (n: number) => 15 + 7 * `${n}`.length
export const COUNTING_GAP = 4
const COUNT_CHAR = 6.1 // the counts' 11 px type, spaces and gaps included

export type SeatFacts = {
  isMe: boolean
  life: number
  after: number | null // the life combat would leave
  priority: boolean
  marked: boolean // crossed swords beside the life
  pips: number
  banner: string | null
  pool: number[] // floating mana, per colour
  extra: number // width of the buttons beside the name (take over, the library's revealed top)
  chips: number[] // widths
  counts: number // characters in the row of counts
  counting: number // width of the mark for exiled cards counting down, 0 without one
}

/**
 * What a seat's rows look like in the room it has: `cmdW` px at its right edge are the commanders', whose cards and
 * chips end at `cmdH` from the top. `bodyH` is the band's height when the seat (yours) runs on down to the buttons.
 */
export function seatRows(seat: { w: number; h: number }, bodyH: number | undefined, cmdW: number, cmdH: number, f: SeatFacts) {
  const bandH = bodyH ?? seat.h
  const tall = bandH >= SEAT_TALL
  const gap = tall ? 4 : 2
  const inner = seat.w - 8 - 10 - 6 - cmdW
  const below = countsBelow(seat.w, bandH)
  const end = bodyH != null ? seat.h - BUTTONS_H : seat.h - TOP // nothing goes lower
  const countsY = (bodyH != null ? Math.min(bodyH - 7, end) : seat.h - 7) - COUNTS_H
  const full = seat.w - 24 // the width under the commander

  // The life row, widths a little over the widest: what doesn't fit beside the life goes to the name's row.
  const life = (tall ? 42 : 36) + `${f.life}`.length * (tall ? 20 : 16.5) + (f.priority ? 15 : 0)
  const long = f.after != null && life + 18 + `${f.after}`.length * 10.5 > inner
  const swords = f.marked && f.after == null && life + (tall ? 25 : 21) <= inner
  const used = life + (swords ? (tall ? 25 : 21) : 0) + (f.after != null && !long ? 26 + `${f.after}`.length * 10.5 : 0)
  const pipW = tall ? 17 : 15
  const pipsUp = used + 8 + f.pips * pipW <= inner
  // In the name's row many pips overlap, and give way to a prediction rather than squeeze the name out.
  const pipLap = f.pips > 3 ? 6 : 0
  const pipsBy = pipsUp ? 'life' as const : f.extra + f.pips * (pipW - pipLap) + (long ? 24 + `${f.after}`.length * 10.5 : 0) + NAME_MIN - 6 <= inner ? 'name' as const : null

  const lifeH = tall ? 34 : 28
  const lines = !f.banner ? 0 : tall ? Math.ceil((f.banner.length * 9.6) / (inner - 31)) : 1
  const lineH = f.isMe ? 18 : COUNTS_H
  const countsFor = (w: number) => (below ? 0 : Math.ceil((f.counts * (f.isMe ? 6.9 : 5.8)) / w) * (lineH + 2) - 2 + gap)
  const bottom = below ? countsY - gap : end
  // With no height for a banner and a name, the banner, which says the name, takes the name's place.
  const bannerIsName = lines > 0 && TOP + lines * (tall ? 24 : 19) + gap + lifeH + gap + NAME_H + countsFor(inner + COUNTS_OUT) + (below ? 0 : gap) > bottom
  const bannerH = lines && !bannerIsName ? lines * (tall ? 24 : 19) + gap : 0
  const head = TOP + bannerH + lifeH + gap + NAME_H + gap // where the rows under the name start
  // Rows that start under the commander have the seat's whole width.
  const wide = !below && head >= cmdH
  const avail = wide ? full : inner
  const countsH = countsFor(wide ? full : inner + COUNTS_OUT)
  const oneRow = f.pool.reduce((n, m) => n + manaW(m, false) + MANA_CHIP.full.gap, -MANA_CHIP.full.gap) <= avail
  const smallMana = seat.w < SEAT_NARROW || !oneRow
  const mana = smallMana ? MANA_CHIP.small : MANA_CHIP.full
  const manaY = countsY - gap - mana.h
  // Floating mana. A short seat on a laptop gives it a row across the seat, over the foot of the commander if it is
  // that long, just above the counts; with no height for that it takes the name's row.
  const poolAt = !f.pool.length ? null : !below ? 'rows' as const : head - gap <= manaY ? 'row' as const : 'name' as const
  let manaRows = 1
  let x = 0
  for (const n of f.pool) {
    const w = manaW(n, smallMana)
    if (x && x + mana.gap + w > avail) {
      manaRows++
      x = w
    } else x += (x ? mana.gap : 0) + w
  }
  const poolH = poolAt === 'rows' ? manaRows * (mana.h + mana.gap) - mana.gap + gap : 0
  const poolY = poolAt === 'name' ? head - gap - NAME_H - 1 : manaY
  const stop = poolAt === 'row' ? manaY - gap : bottom
  const rows = (room: number) => Math.max(0, Math.floor((room + CHIP.gap) / (CHIP.h + CHIP.gap)))
  // Your piles start under the commander where they are too wide to stand beside it, or give way to counts.
  const drop = inner + COUNTS_OUT >= PILES_W ? 0 : Math.max(0, cmdH - head)
  const pileRoom = end - poolH - head - drop - PILES_H
  const piles = f.isMe && tall && (f.chips.length ? rows(pileRoom - gap) >= 1 : pileRoom >= -gap)
  const chipRows = rows(piles ? pileRoom - gap : stop - poolH - head - countsH)
  const inline = f.chips.length > 0 && (chipRows < 1 || poolAt === 'name') // no row for chips: they share the name's
  const chipW = inline ? inner - NAME_MIN - 6 - f.extra : avail
  const fits = fitChips(f.chips, chipW, inline ? 1 : chipRows)
  // The mark beside the exile count shows where it costs nothing else its place: on your pile, in a row it fits in, or
  // on one more line when the chips and the mana still fit under that.
  const countsW = f.counts * (below ? COUNT_CHAR : f.isMe ? 6.9 : 5.8)
  const countsRoom = below ? full + 4 : wide ? full : inner + COUNTS_OUT
  const lineOver = stop - poolH - head - countsH - lineH - 2
  const markFits = below
    ? countsW - 6 + f.counting <= countsRoom // 6: the counts stand closer beside a mark
    : Math.ceil((countsW + f.counting) / countsRoom) <= Math.ceil(countsW / countsRoom) || (!inline && lineOver >= 0 && fitChips(f.chips, chipW, rows(lineOver)) === fits && (!f.chips.length || rows(lineOver) >= 1))
  // Beside the name a chip can get too narrow for its label: then "+n" alone, not a number that doesn't say what it counts.
  const shown = poolAt === 'name' ? 0 : inline && f.chips.reduce((n, w) => n + w + CHIP.gap, -CHIP.gap) > chipW && chipW - CHIP.more - CHIP.gap < Math.min(f.chips[0], CHIP_MIN) ? 0 : fits
  return { tall, gap, inner, below, countsY, stop, long, swords, pipsBy, pipLap, bannerIsName, piles, drop, inline, shown, head, bottom, wide, poolAt, poolY, smallMana, counting: f.counting > 0 && (piles || markFits) }
}
