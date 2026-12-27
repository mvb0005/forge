import { describe, expect, it } from 'vitest'
import type { CombatDto } from '../protocol'
import type { Region } from '../table/contract'
import { LAYOUTS, tableMode } from '../table/layouts'
import { FIXTURES } from './fixtures'
import { CARD_RATIO } from './layout'
import { COUNTS_H, COUNTS_OUT, MANA_CHIP, TAX_OVER, chipWidth, countingWidth, countsBelow, seatRows, type SeatFacts } from './seatPlace'

// A commander sits in its player's seat. On a laptop the seat is at its narrowest, and the card used to cover the
// player's counts, colours and life. jsdom has no layout, so this checks the rows' own arithmetic against the slots
// the table gives the commanders. Widths of text here are measured in Chrome (10.5 to 12 px, the seat's font).

const LAPTOPS = [[1280, 720], [1366, 768], [1440, 900], [1280, 600], [1366, 650]] as const
const VIEWS = [...LAPTOPS, [1920, 1080]] as const
const overlap = (a: Region, b: Region) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5

function seats([w, h]: readonly [number, number], players: number, commanders: number, fight: boolean) {
  const s = FIXTURES.find((f) => f.id === 'four')!.state()
  const all = { ...s.players! }
  for (const id of [2, 3, 4]) if (id > players) delete all[id]
  for (const p of Object.values(all)) all[p.id] = { ...p, commanders: Array.from({ length: commanders }, (_, i) => ({ cardId: p.id * 100 + i, casts: 0, tax: 0 })) }
  const combat: CombatDto | null = fight ? s.combat! : null
  const mode = tableMode(combat)
  const { regions } = LAYOUTS[mode]({
    mode, viewport: { w, h }, meId: 1, focusId: 2, game: { ...s.game!, activePlayerId: fight ? players : 2 }, players: all, cards: s.cards!, combat,
    highlighted: new Set(), stack: [],
  })
  return Object.values(all).map((p) => {
    const seat = regions[`seat:${p.id}`]
    const slots = p.commanders!.map((c) => regions[`command:${c.cardId}`])
    const bandH = regions[`half:${p.id}`].h
    return { isMe: p.id === 1, seat, slots, bodyH: p.id === 1 && seat.h > bandH + 24 ? bandH : undefined, cmdW: seat.x + seat.w - slots[0].x, cmdH: slots[0].y + slots[0].h + TAX_OVER - seat.y }
  })
}

const crowded = (isMe: boolean, banner: string | null = null): SeatFacts => ({
  isMe, life: 142, after: null, priority: isMe, marked: banner != null, pips: 5, banner, pool: [], extra: 0,
  chips: ['Omnath 19', 'Talrand 14', 'Poison 7', 'Kenrith 6', 'Energy 12', 'Experience 3'].map(chipWidth),
  counts: 'Hand 12 Lib 88 GY 23 Exile 14'.length,  counting: 0,
})
const COUNTS_W = 178 // that line at the seat's size, in one row
const LIFE_W = { tall: 42 + 3 * 20, short: 36 + 3 * 16.5 } // the face and three digits

const each = (f: (at: string, s: ReturnType<typeof seats>[number]) => void, views: readonly (readonly [number, number])[] = VIEWS) => {
  for (const v of views) for (const players of [2, 3, 4]) for (const n of [1, 2]) for (const fight of [false, true])
    for (const s of seats(v, players, n, fight)) f(`${v.join('x')}, ${players} players, ${n} commander${n > 1 ? 's' : ''}${fight ? ', combat' : ''}, ${s.isMe ? 'you' : 'opponent'}`, s)
}

describe('a seat with a commander in it', () => {
  it('keeps every commander inside the seat, and partners apart', () => {
    each((at, { seat, slots }) => {
      for (const c of slots) {
        expect(c.x + c.w <= seat.x + seat.w && c.y >= seat.y && c.y + c.h <= seat.y + seat.h, at).toBe(true)
        expect(c.h).toBeCloseTo(c.w * CARD_RATIO)
      }
      if (slots.length > 1) expect(overlap(slots[0], slots[1]), at).toBe(false)
    })
  })

  it('has the whole life total beside the commander, three digits and all', () => {
    each((at, s) => {
      const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, crowded(s.isMe))
      expect(r.inner + COUNTS_OUT, at).toBeGreaterThanOrEqual(r.tall ? LIFE_W.tall : LIFE_W.short)
      if (r.pipsBy === 'life') expect(LIFE_W[r.tall ? 'tall' : 'short'] + 5 * 15, at).toBeLessThanOrEqual(r.inner)
    })
  })

  it('has the counts clear of the commander and the buttons', () => {
    let below = 0
    each((at, s) => {
      const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, crowded(s.isMe))
      if (!r.below) return expect(r.tall, `${at}: room to wrap beside it`).toBe(true)
      below++
      const row = { x: s.seat.x + 14, y: s.seat.y + r.countsY, w: COUNTS_W, h: COUNTS_H }
      for (const c of s.slots) expect(overlap(row, { ...c, h: c.h + TAX_OVER }), at).toBe(false)
      expect(row.x + row.w, at).toBeLessThanOrEqual(s.seat.x + s.seat.w - 8)
      expect(row.y + row.h, at).toBeLessThanOrEqual(s.seat.y + s.seat.h - (s.isMe ? 134 : 7) + 0.01)
    }, LAPTOPS)
    expect(below).toBeGreaterThan(20)
  })

  it('keeps the name in its row above the counts, whatever is announced over it', () => {
    each((at, s) => {
      for (const banner of [null, 'Attack Bartholomew the Magnificent']) {
        const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, crowded(s.isMe, banner))
        expect(r.head - r.gap, at).toBeLessThanOrEqual(r.stop)
        if (!r.inline) expect(r.shown, at).toBeGreaterThanOrEqual(1)
      }
    })
  })

  it('shows "+n" alone where a chip beside the name would lose its label', () => {
    const facts = { ...crowded(false), chips: ['Poison 4', 'Experience 3', 'Mana 7'].map(chipWidth) }
    const shown = (commanders: number) => {
      const s = seats([1280, 600], 4, commanders, true).find((x) => !x.isMe)!
      const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, facts)
      return [r.inline, r.shown]
    }
    expect(shown(1)).toEqual([true, 1])
    expect(shown(2)).toEqual([true, 0])
  })

  it('keeps floating mana above the counts and the buttons, at every number of colours', () => {
    const at600 = new Set<unknown>()
    each((at, s) => {
      for (let n = 1; n <= 6; n++) {
        const pool = Array.from({ length: n }, () => 2)
        const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, { ...crowded(s.isMe), pool })
        expect(r.poolAt, at).not.toBeNull()
        if (r.poolAt === 'rows') continue // in the column, where it wraps
        if (at.startsWith('1280x600')) at600.add(r.poolAt)
        expect(r.poolY + MANA_CHIP.small.h, at).toBeLessThanOrEqual(r.countsY)
        expect(r.poolY, `${at}: under the life total`).toBeGreaterThanOrEqual(9 + 28)
        if (r.poolAt === 'row') expect(r.poolY, `${at}: under the name`).toBeGreaterThanOrEqual(r.head - r.gap)
        expect(n * 27.5 + (n - 1) * MANA_CHIP.small.gap, at).toBeLessThanOrEqual(s.seat.w - 24)
      }
    }, LAPTOPS)
    expect([...at600]).toContain('name')
  })

  it('gives up the colours, then the chips, for a button beside the name', () => {
    const s = seats([1280, 720], 4, 2, false).find((x) => !x.isMe)!
    const r = (extra: number) => seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, { ...crowded(false), extra })
    expect(r(0).pipsBy).toBe('name')
    expect(r(46).pipsBy).toBeNull()
    const short = seats([1366, 650], 4, 2, false).find((x) => !x.isMe && x.seat.h < 100)!
    expect(seatRows(short.seat, short.bodyH, short.cmdW, short.cmdH, { ...crowded(false), extra: 46 })).toMatchObject({ inline: true, shown: 0 })
  })

  it('marks the exile count only where that changes nothing else in the seat', () => {
    const lost: string[] = []
    each((at, s) => {
      for (const counts of ['Hand 7 Lib 71 GY 9 Exile 27'.length, crowded(false).counts]) for (const chips of [[], crowded(false).chips]) for (const n of [2, 12]) {
        const f = { ...crowded(s.isMe), counts, chips }
        const { counting: none, ...bare } = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, f)
        const { counting, ...marked } = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, { ...f, counting: countingWidth(n) })
        expect(none, at).toBe(false)
        expect(marked, at).toEqual(bare)
        if (!counting) lost.push(`${at}${chips.length ? '' : ', no chips'}`)
      }
    })
    // Only the lowest windows, and two commanders over crowded counts, go without it: the viewer still has the counts.
    expect(lost.filter((at) => /^(1280x720|1366x768|1440x900)/.test(at))).toEqual([])
    expect([...new Set(lost)].filter((at) => at.endsWith('no chips'))).toEqual([])
  })

  it('draws your piles under the commander or beside it, never behind it', () => {
    let piles = 0
    each((at, s) => {
      if (!s.isMe) return
      for (const chips of [[], crowded(true).chips]) {
        const r = seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, { ...crowded(true), chips })
        if (!r.piles) continue
        piles++
        expect(r.inner + COUNTS_OUT >= 150 || r.head + r.drop >= s.cmdH, at).toBe(true)
        expect(r.head + r.drop + 100 - r.gap, `${at}: above the buttons`).toBeLessThanOrEqual(s.seat.h - 134)
      }
    })
    expect(piles).toBeGreaterThan(5)
  })

  it('leaves a desktop as it was: a 96 px commander with your piles beside it', () => {
    for (const s of seats([1920, 1080], 4, 1, false)) {
      expect(s.slots[0].w).toBe(96)
      expect(countsBelow(s.seat.w, s.bodyH ?? s.seat.h)).toBe(false)
      if (s.isMe) expect(seatRows(s.seat, s.bodyH, s.cmdW, s.cmdH, { ...crowded(true), life: 32, pips: 2, chips: [] }).piles).toBe(true)
    }
  })
})
