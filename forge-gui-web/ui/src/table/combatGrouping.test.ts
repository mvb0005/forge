import { describe, expect, it } from 'vitest'
import { basic, buildTable, creature, many, player, spell } from '../board/fixtures/factory'
import type { CardDto, CombatDto } from '../protocol'
import type { LayoutResult } from './contract'
import { LAYOUTS } from './layouts'

// What identical creatures look like in a fight today, on the layout the table really uses. (groupBattlefield in
// board/layout.test.ts does group identical blockers, but with any opponent the fight is laid out by engage(), which
// doesn't use those groups.) Stacking identical blockers should change the tests marked "today", and nothing else here.

const LAPTOPS = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const

const soldier = () => creature('Soldier', '', 'W', 'Soldier', 1, 1, '', [], { token: true })
const giant = () => creature('Hill Giant', '{3}{R}', 'R', 'Giant', 3, 3)

type Fight = { attackers: CardDto[]; mine?: CardDto[]; bands: CombatDto['bands']; seats?: number; view?: readonly [number, number] }

/** Player 2 attacks you (player 1). */
function fight({ attackers, mine = [], bands, seats = 2, view: [w, h] = LAPTOPS[0] }: Fight): LayoutResult {
  const t = buildTable(Array.from({ length: seats }, (_, i) => ({
    player: player({ id: i + 1, name: `P${i + 1}` }),
    battlefield: [basic('Plains'), ...(i === 0 ? mine : i === 1 ? attackers : [])],
  })))
  return LAYOUTS.combat({
    mode: 'combat', viewport: { w, h }, meId: 1, focusId: 2, ...t, combat: { bands }, highlighted: new Set(), stack: [],
    game: { turn: 3, phase: 'COMBAT_DECLARE_BLOCKERS', activePlayerId: 2, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] },
  })
}
const attack = (attackerId: number, blockers: number[] = [], defender: CombatDto['bands'][0]['defender'] = { kind: 'player', id: 1 }) =>
  ({ attackerIds: [attackerId], defender, blockerIds: blockers, plannedBlockerIds: [] })
/** The tiles these cards are drawn as: [cards on the tile, …], in the order of their first card. */
const tiles = (r: LayoutResult, cards: CardDto[]) => cards.map((c) => r.placements.get(c.id)).filter((p) => p?.kind === 'field').map((p) => p!.count ?? 1)
const lanes = (r: LayoutResult) => Object.keys(r.regions).filter((k) => k.startsWith('lane:col:')).length

describe('identical attackers', () => {
  for (const seats of [2, 4]) {
    it(`share one tile and one lane while nothing blocks them (${seats} players)`, () => {
      const attackers = many(8, soldier)
      const r = fight({ attackers, bands: attackers.map((a) => attack(a.id)), seats })
      expect(tiles(r, attackers)).toEqual([8])
      expect(lanes(r)).toBe(1)
    })
  }

  it('split by what they attack: you, or your planeswalker', () => {
    const attackers = many(5, soldier)
    const walker = spell('Jace', '{3}{U}', 'U', 'Legendary Planeswalker — Jace', '', { loyalty: 3 })
    const r = fight({ attackers, mine: [walker], bands: attackers.map((a, i) => attack(a.id, [], i < 3 ? undefined : { kind: 'card', id: walker.id })) })
    expect(tiles(r, attackers)).toEqual([3, 2])
  })

  it('leave the group once blocked: the blocked one gets its own lane', () => {
    const attackers = many(5, soldier)
    const [bear] = many(1, giant)
    const r = fight({ attackers, mine: [bear], bands: attackers.map((a, i) => attack(a.id, i === 0 ? [bear.id] : [])) })
    expect(tiles(r, attackers)).toEqual([1, 4])
    expect(lanes(r)).toBe(2)
  })

  it('today: N of them each blocked by an identical token make N lanes', () => {
    const attackers = many(4, soldier)
    const mine = many(4, soldier)
    const r = fight({ attackers, mine, bands: attackers.map((a, i) => attack(a.id, [mine[i].id])) })
    expect(tiles(r, attackers)).toEqual([1, 1, 1, 1])
    expect(tiles(r, mine)).toEqual([1, 1, 1, 1])
    expect(lanes(r)).toBe(4)
  })
})

describe('identical blockers', () => {
  it('stack while they stay home', () => {
    const [a] = many(1, giant)
    const mine = many(6, soldier)
    expect(tiles(fight({ attackers: [a], mine, bands: [attack(a.id)] }), mine)).toEqual([6])
  })

  for (const seats of [2, 4]) {
    it(`today: on one attacker each stands on its own, full size, side by side (${seats} players)`, () => {
      for (const n of [1, 2, 3, 5, 8]) {
        const [a] = many(1, giant)
        const mine = many(n, soldier)
        const r = fight({ attackers: [a], mine, bands: [attack(a.id, mine.map((c) => c.id))], seats })
        expect(tiles(r, mine), `${n} blockers`).toEqual(Array(n).fill(1))
        const at = r.placements.get(a.id)!
        const xs = mine.map((c) => r.placements.get(c.id)!)
        expect(new Set(xs.map((p) => p.w)), 'the same size as the attacker, however many').toEqual(new Set([at.w]))
        xs.forEach((p, i) => expect(p.x).toBeCloseTo(at.x + (i + 1) * (at.w + 6)))
      }
    })
  }

  it('today: planned blockers stand the same way as declared ones', () => {
    const [a] = many(1, giant)
    const mine = many(3, soldier)
    const bands = { declared: [attack(a.id, mine.map((c) => c.id))], planned: [{ ...attack(a.id), plannedBlockerIds: mine.map((c) => c.id) }] }
    const [declared, planned] = [bands.declared, bands.planned].map((b) => mine.map((c) => fight({ attackers: [a], mine, bands: b }).placements.get(c.id)))
    expect(planned).toEqual(declared)
  })

  // engage() never narrows a fight to its band, so enough blockers push the attacker off the left of the table.
  for (const [seats, most] of [[2, [1, 2, 2, 4]], [4, [3, 3, 3, 4]]] as const) {
    it(`today: past a few blockers the attacker leaves its band, then the window (${seats} players)`, () => {
      const fits = LAPTOPS.map((view) => {
        let n = 0
        for (; n < 10; n++) {
          const [a] = many(1, giant)
          const mine = many(n + 1, soldier)
          const r = fight({ attackers: [a], mine, bands: [attack(a.id, mine.map((c) => c.id))], seats, view })
          if (r.placements.get(a.id)!.x < r.regions['field:1'].x) break
        }
        return n
      })
      expect(fits, `most blockers that fit at ${LAPTOPS.map((v) => v.join('x')).join(', ')}`).toEqual(most)
      for (const view of LAPTOPS) {
        const [a] = many(1, giant)
        const mine = many(5, soldier)
        const p = fight({ attackers: [a], mine, bands: [attack(a.id, mine.map((c) => c.id))], seats, view }).placements.get(a.id)!
        expect(p.x, `the attacker under 5 blockers at ${view.join('x')} is cut off by the window's edge`).toBeLessThan(0)
      }
    })
  }
})
