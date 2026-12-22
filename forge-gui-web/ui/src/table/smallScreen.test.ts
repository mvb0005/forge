import { describe, expect, it } from 'vitest'
import { FIXTURES } from '../board/fixtures'
import { commanderBoard } from '../board/fixtures/commander'
import { CARD_RATIO } from '../board/layout'
import type { CombatDto } from '../protocol'
import type { ForgeState } from '../store'
import type { LayoutResult, Placement, Region } from './contract'
import { LAYOUTS, tableMode } from './layouts'

// What must hold on a laptop-sized window, on every fixture board (a window is the page's own area: a browser on a
// 1366x768 laptop leaves less). The numbers in the "today" tests are findings, written down so a change to them shows.

const VIEWS = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const
const MIN_W = 44 // fieldLayout's smallest front card: at this size a lane overlaps its cards rather than shrink them

type Board = { name: string; s: Partial<ForgeState>; combat: CombatDto | null }
const board = (id: string, name: string, fight = false): Board => {
  const s = FIXTURES.find((f) => f.id === id)!.state()
  return { name, s, combat: fight ? s.combat! : null }
}
const BOARDS = [
  board('quiet', 'duel, main'), board('pod', 'token pod, main'), board('pod', 'token pod, combat', true),
  board('four', 'four players, main'), board('four', 'four players, combat', true),
]
const { attack, ...big } = commanderBoard()
const BIG: Board = { name: 'Commander, 600 cards, main', s: big, combat: null }
const BIG_FIGHT: Board = { name: 'Commander, 600 cards, combat', s: big, combat: attack }

function lay({ s, combat }: Board, [w, h]: readonly [number, number]): LayoutResult {
  const mode = tableMode(combat)
  return LAYOUTS[mode]({
    mode, viewport: { w, h }, meId: 1, focusId: 2, game: s.game!, players: s.players!, cards: s.cards!, combat,
    highlighted: s.highlighted ?? new Set(), stack: s.stack ?? [],
  })
}
const field = (r: LayoutResult) => [...r.placements].filter(([, p]) => p.kind === 'field')
/** The rect a card covers, turned if it is tapped. */
function covers(p: Placement): Region {
  const h = p.w * CARD_RATIO
  return p.rot === 90 ? { x: p.x + (p.w - h) / 2, y: p.y + (h - p.w) / 2, w: h, h: p.w } : { x: p.x, y: p.y, w: p.w, h }
}
const upright = (p: Placement): Region => ({ x: p.x, y: p.y, w: p.w, h: p.w * CARD_RATIO })
const within = (a: Region, b: Region) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5
const overlap = (a: Region, b: Region) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5
const bands = (r: LayoutResult) => Object.entries(r.regions).filter(([k]) => k.startsWith('field:')).map(([, b]) => b)
const overlapping = (ps: Placement[]) => ps.reduce((n, a, i) => n + ps.slice(i + 1).filter((b) => overlap(upright(a), upright(b))).length, 0)

for (const view of VIEWS) {
  const screen = { x: 0, y: 0, w: view[0], h: view[1] }
  describe(`the table at ${view.join('x')}`, () => {
    for (const b of BOARDS) {
      it(`${b.name}: every card in a player's band and on screen, none over another, none under ${MIN_W} px`, () => {
        const r = lay(b, view)
        const cards = field(r)
        expect(cards.length).toBeGreaterThan(5)
        for (const [id, p] of cards) {
          expect(bands(r).some((f) => within(upright(p), f)), `card ${id} in a band`).toBe(true)
          expect(within(covers(p), screen), `card ${id} on screen`).toBe(true)
          expect(p.w, `card ${id}`).toBeGreaterThanOrEqual(MIN_W)
        }
        expect(overlapping(cards.map(([, p]) => p))).toBe(0)
      })
    }

    it('bands, seats and your hand stay on screen, and no band covers another', () => {
      for (const b of [...BOARDS, BIG, BIG_FIGHT]) {
        const r = lay(b, view)
        for (const [k, g] of Object.entries(r.regions)) if (/^(field|seat|half|ribbon):|^(hand|act|side)$/.test(k)) expect(within(g, screen), `${b.name}: ${k}`).toBe(true)
        const fs = bands(r)
        fs.forEach((f, i) => fs.slice(i + 1).forEach((g) => expect(overlap(f, g), b.name).toBe(false)))
      }
    })

    it(`${BIG.name}: cards overlap only at the smallest size, and stay in their band`, () => {
      const r = lay(BIG, view)
      const ps = field(r).map(([, p]) => p)
      expect(overlapping(ps.filter((p) => p.w > MIN_W))).toBe(0)
      for (const p of ps) expect(bands(r).some((f) => within(upright(p), f))).toBe(true)
    })
  })
}

describe('card and band sizes today', () => {
  const smallest = (b: Board) => VIEWS.map((v) => Math.round(Math.min(...field(lay(b, v)).map(([, p]) => p.w))))
  const offScreen = (b: Board) => VIEWS.map(([w, h]) => field(lay(b, [w, h])).filter(([, p]) => !within(upright(p), { x: 0, y: 0, w, h })).length)

  it('the smallest card on each board, by window', () => {
    expect(Object.fromEntries([...BOARDS, BIG].map((b) => [b.name, smallest(b)]))).toEqual({
      'duel, main': [74, 85, 94, 125],
      'token pod, main': [71, 76, 92, 113],
      'token pod, combat': [47, 51, 62, 77],
      'four players, main': [59, 65, 80, 101],
      'four players, combat': [56, 58, 59, 101],
      'Commander, 600 cards, main': [44, 44, 44, 44],
    })
  })

  it('30 different attackers at one player stay on screen', () => {
    expect(offScreen(BIG_FIGHT)).toEqual([0, 0, 0, 0])
    for (const v of VIEWS) {
      const r = lay(BIG_FIGHT, v)
      const ring = r.regions['engage:1']
      expect(within(ring, r.regions['field:1'])).toBe(true)
      for (const [k, g] of Object.entries(r.regions)) if (/^(lane:col|slot):/.test(k)) expect(within(g, ring), k).toBe(true)
      expect(overlapping(BIG_FIGHT.combat!.bands.flatMap((b) => r.placements.get(b.attackerIds[0]) ?? []))).toBe(0)
    }
  })

  it('an opponent who is not active gets a band this tall with four players', () => {
    expect(VIEWS.map((v) => Math.round(Math.min(...bands(lay(BOARDS[3], v)).map((f) => f.h))))).toEqual([109, 117, 139, 170])
  })
})
