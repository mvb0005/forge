import { describe, expect, it } from 'vitest'
import { attach, basic, buildTable, creature, many, player, spell } from '../board/fixtures/factory'
import type { CardDto, CombatDto } from '../protocol'
import { CARD_RATIO } from '../board/layout'
import type { LayoutResult, Region } from './contract'
import { LAYOUTS } from './layouts'

// What a fight looks like on the layout the table really uses (engage() in layouts.ts): identical creatures share a
// tile on both sides, and a fight always fits its band, whatever is in it.

const LAPTOPS = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const

const soldier = () => creature('Soldier', '', 'W', 'Soldier', 1, 1, '', [], { token: true })
const giant = () => creature('Hill Giant', '{3}{R}', 'R', 'Giant', 3, 3)

type Fight = { attackers: CardDto[]; mine?: CardDto[]; bands: CombatDto['bands']; seats?: number; view?: readonly [number, number]; highlighted?: number[] }

/** Player 2 attacks you (player 1). */
function fight({ attackers, mine = [], bands, seats = 2, view: [w, h] = LAPTOPS[0], highlighted = [] }: Fight): LayoutResult {
  const t = buildTable(Array.from({ length: seats }, (_, i) => ({
    player: player({ id: i + 1, name: `P${i + 1}` }),
    battlefield: [basic('Plains'), ...(i === 0 ? mine : i === 1 ? attackers : [])],
  })))
  return LAYOUTS.combat({
    mode: 'combat', viewport: { w, h }, meId: 1, focusId: 2, ...t, combat: { bands }, highlighted: new Set(highlighted.map((id) => `card:${id}`)), stack: [],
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

  it('N of them each blocked by an identical token make N lanes', () => {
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
    it(`on one attacker share one tile, as large as the attacker, between it and you (${seats} players)`, () => {
      for (const n of [1, 2, 3, 5, 8, 40]) {
        const [a] = many(1, giant)
        const mine = many(n, soldier)
        const r = fight({ attackers: [a], mine, bands: [attack(a.id, mine.map((c) => c.id))], seats })
        expect(tiles(r, mine), `${n} blockers`).toEqual([n])
        const [at, b] = [a, mine[0]].map((c) => r.placements.get(c.id)!)
        expect(b.memberIds ?? []).toEqual(mine.slice(1).map((c) => c.id))
        expect(b).toMatchObject({ w: at.w, y: at.y })
        expect(b.x).toBeCloseTo(at.x + at.w + 6)
      }
    })
  }

  it('split once they stop being identical: damage, a counter, or being chosen', () => {
    const [a] = many(1, giant)
    const block = (mine: CardDto[], highlighted: number[] = []) => tiles(fight({ attackers: [a], mine, bands: [attack(a.id, mine.map((c) => c.id))], highlighted }), mine)
    const mine = many(5, soldier)
    expect(block(mine.map((c, i) => (i < 2 ? { ...c, damage: 1 } : c)))).toEqual([2, 3])
    expect(block(mine.map((c, i) => (i === 4 ? { ...c, counters: { P1P1: 1 } } : c)))).toEqual([4, 1])
    expect(block(mine, [mine[2].id])).toEqual([4, 1])
  })

  it('stack per attacker, and apart from the ones that stay home', () => {
    const attackers = many(2, giant)
    const mine = many(7, soldier)
    const [x, y] = [mine.slice(0, 3), mine.slice(3, 5)]
    const r = fight({ attackers, mine, bands: [attack(attackers[0].id, x.map((c) => c.id)), attack(attackers[1].id, y.map((c) => c.id))] })
    expect(tiles(r, mine)).toEqual([3, 2, 2])
    expect(r.placements.get(x[0].id)!.y).toBe(r.placements.get(attackers[0].id)!.y)
    expect(r.placements.get(y[0].id)!.y).toBe(r.placements.get(attackers[1].id)!.y)
  })

  it('planned blockers stand the same way as declared ones', () => {
    const [a] = many(1, giant)
    const mine = many(3, soldier)
    const bands = { declared: [attack(a.id, mine.map((c) => c.id))], planned: [{ ...attack(a.id), plannedBlockerIds: mine.map((c) => c.id) }] }
    const [declared, planned] = [bands.declared, bands.planned].map((b) => mine.map((c) => fight({ attackers: [a], mine, bands: b }).placements.get(c.id)))
    expect(planned).toEqual(declared)
  })

  it('different blockers keep the order they were assigned in', () => {
    const [a] = many(1, giant)
    const mine = beasts(3)
    const r = fight({ attackers: [a], mine, bands: [attack(a.id, [mine[2].id, mine[0].id, mine[1].id])] })
    const x = (c: CardDto) => r.placements.get(c.id)!.x
    expect(x(mine[2])).toBeLessThan(x(mine[0]))
    expect(x(mine[0])).toBeLessThan(x(mine[1]))
  })

  it('a creature that blocks two attackers stands in one fight and leaves no hole in the other', () => {
    const attackers = beasts(2)
    const mine = beasts(2)
    const r = fight({ attackers, mine, bands: attackers.map((a) => attack(a.id, mine.map((c) => c.id))) })
    expect(tiles(r, mine)).toEqual([1, 1])
    expect(r.regions[`lane:col:${attackers[1].id}`].w).toBeLessThan(r.regions[`lane:col:${attackers[0].id}`].w)
  })
})

/** n creatures, no two alike. */
const beasts = (n: number, keywords: string[] = []) => many(n, (i) => creature(`Beast ${i}`, '', 'G', 'Beast', i, i + 1, '', keywords))
const rect = (p: { x: number; y: number; w: number }): Region => ({ x: p.x, y: p.y, w: p.w, h: p.w * CARD_RATIO })
const within = (a: Region, b: Region) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.w <= b.x + b.w + 0.5 && a.y + a.h <= b.y + b.h + 0.5
const overlap = (a: Region, b: Region) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5

/** Every tile, attachment and free block slot is on your battlefield, clear of the land shelf, and the fight is clear of the rest. */
function expectFits(r: LayoutResult, fighting: CardDto[], home: CardDto[], what: string, least = 43.9) {
  const field = r.regions['field:1']
  const band = { ...field, w: r.regions['ribbon:1'].x - field.x }
  const ring = r.regions['engage:1']
  expect(within(ring, band), `${what}: the ring in the band`).toBe(true)
  for (const c of fighting) {
    const p = r.placements.get(c.id)
    if (p) expect(within(rect(p), ring), `${what}: ${c.name} in the ring`).toBe(true)
    if (p) expect(p.w, `${what}: ${c.name} readable`).toBeGreaterThanOrEqual(least)
  }
  for (const [k, g] of Object.entries(r.regions)) if (/^(lane:col|slot):/.test(k)) expect(within(g, ring), `${what}: ${k}`).toBe(true)
  for (const c of home) {
    const p = r.placements.get(c.id)
    if (p) expect(overlap(rect(p), ring), `${what}: ${c.name} at home clear of the fight`).toBe(false)
    if (p) expect(within(rect(p), band), `${what}: ${c.name} at home in the band`).toBe(true)
  }
}

describe('a fight fits its band', () => {
  for (const view of LAPTOPS) {
    for (const seats of [2, 4]) {
      const where = `${view.join('x')}, ${seats} players`
      it(`one attacker, 1 to 14 different blockers, with and without creatures at home (${where})`, () => {
        for (const homes of [0, 1, 6]) {
          for (let n = 1; n <= 14; n++) {
            const [a] = many(1, giant)
            const mine = beasts(n)
            const home = beasts(homes, ['flying'])
            const r = fight({ attackers: [a], mine: [...mine, ...home], bands: [attack(a.id, mine.map((c) => c.id))], seats, view })
            expectFits(r, [a, ...mine], home, `${n} blockers, ${homes} home`)
            const xs = [a, ...mine].map((c) => r.placements.get(c.id)!.x)
            for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1], `${n} blockers: a strip of each to click`).toBeGreaterThan(15)
          }
        }
      })

      it(`up to 30 fights of all kinds, with equipment and creatures at home: smaller cards, never hidden ones (${where})`, () => {
        for (const n of [17, 20, 24, 27, 30]) {
          for (const geared of [false, true]) {
            const attackers = beasts(n)
            const mine = many(n, soldier)
            const home = beasts(8, ['flying'])
            const gear = geared ? [spell('Gear', '{1}', '', 'Artifact — Equipment', '')] : []
            for (const g of gear) attach(g, attackers[0])
            const r = fight({ attackers: [...attackers, ...gear], mine: [...mine, ...home], bands: attackers.map((a, i) => attack(a.id, i % 3 ? [mine[i].id] : [])), seats, view })
            expectFits(r, [...attackers, ...mine.filter((_, i) => i % 3), ...gear], home, `${n} fights`, 20)
            for (let i = 0; i < n; i++) if (i % 3) expect(r.placements.get(mine[i].id)!.x - r.placements.get(attackers[i].id)!.x, `${n} fights: a strip of attacker ${i}`).toBeGreaterThan(15)
          }
        }
      })

      it(`1 to 16 one-to-one blocks (${where})`, () => {
        for (let n = 1; n <= 16; n++) {
          const attackers = many(n, soldier)
          const mine = many(n, soldier)
          const home = beasts(3)
          expectFits(fight({ attackers, mine: [...mine, ...home], bands: attackers.map((a, i) => attack(a.id, [mine[i].id])), seats, view }), [...attackers, ...mine], home, `${n} pairs`)
        }
      })

      it(`a menace attacker has room for two blockers until it has them (${where})`, () => {
        const units = [0, 1, 2].map((n) => {
          const [a] = beasts(1, ['menace'])
          const mine = many(n, giant)
          const home = beasts(4)
          const r = fight({ attackers: [a], mine: [...mine, ...home], bands: [attack(a.id, mine.map((c) => c.id))], seats, view })
          expectFits(r, [a, ...mine], home, `menace, ${n} blockers`)
          const lane = r.regions[`lane:col:${a.id}`]
          return Math.round((lane.w + 6) / (r.placements.get(a.id)!.w + 6))
        })
        expect(units).toEqual([3, 3, 2])
      })
    }
  }

  it('each row is as wide as its own blockers: a lone attacker stands by the border, not under the widest fight', () => {
    const attackers = beasts(2)
    const mine = beasts(5)
    const r = fight({ attackers, mine, bands: [attack(attackers[0].id, mine.map((c) => c.id)), attack(attackers[1].id)] })
    const lanes = attackers.map((a) => r.regions[`lane:col:${a.id}`])
    expect(lanes[1].x + lanes[1].w).toBeCloseTo(lanes[0].x + lanes[0].w)
    expect(lanes[1].w).toBeLessThan(lanes[0].w / 2)
  })
})

describe('an attacker says what it attacks', () => {
  const jace = () => spell('Jace', '{3}{U}', 'U', 'Legendary Planeswalker — Jace', '', { loyalty: 3 })

  it('only when that is a planeswalker: the seat already says who is attacked', () => {
    const attackers = beasts(3)
    const walker = jace()
    const guard = many(1, soldier)
    const r = fight({ attackers, mine: [walker, ...guard], bands: [attack(attackers[0].id), attack(attackers[1].id, [], { kind: 'card', id: walker.id }), attack(attackers[2].id, [guard[0].id], { kind: 'card', id: walker.id })] })
    expect(attackers.map((a) => r.placements.get(a.id)!.tag)).toEqual([undefined, 'Attacking Jace', 'Attacking Jace'])
  })

  it('and "Choose a player" is only on a chosen attacker that has no one to attack yet', () => {
    const attackers = beasts(2)
    const t = buildTable([
      { player: player({ id: 1, name: 'You' }), battlefield: attackers },
      { player: player({ id: 2, name: 'Ann' }) },
      { player: player({ id: 3, name: 'Bob' }) },
    ])
    const r = LAYOUTS.combat({
      mode: 'combat', viewport: { w: 1280, h: 720 }, meId: 1, focusId: 2, ...t, combat: { bands: [attack(attackers[0].id, [], { kind: 'player', id: 2 })] },
      highlighted: new Set(attackers.map((a) => `card:${a.id}`)), stack: [],
      game: { turn: 3, phase: 'COMBAT_DECLARE_ATTACKERS', activePlayerId: 1, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] },
    })
    expect(attackers.map((a) => r.placements.get(a.id)!.tag)).toEqual([undefined, 'Choose a player'])
  })
})

describe('auras and equipment in a fight', () => {
  const gear = (host: CardDto, n: number) => many(n, (i) => {
    const e = spell(`Gear ${i}`, '{1}', '', 'Artifact — Equipment', '')
    attach(e, host)
    return e
  })

  for (const seats of [2, 4]) {
    for (const view of LAPTOPS) {
      it(`go with the attacker and the blocker, tucked behind them, inside the ring (${view.join('x')}, ${seats} players)`, () => {
        const attackers = beasts(3)
        const mine = beasts(2)
        const home = beasts(2)
        const theirs = gear(attackers[0], 3)
        const ours = gear(mine[0], 1)
        const r = fight({ attackers: [...attackers, ...theirs], mine: [...mine, ...ours, ...home], bands: [attack(attackers[0].id, mine.map((c) => c.id)), attack(attackers[1].id), attack(attackers[2].id)], seats, view })
        for (const [host, gs] of [[attackers[0], theirs], [mine[0], ours]] as const) {
          const h = r.placements.get(host.id)!
          for (const g of gs) {
            const p = r.placements.get(g.id)!
            expect(p).toMatchObject({ kind: 'attach', x: h.x, w: h.w })
            expect(p.y).toBeLessThan(h.y)
            expect(p.z).toBeLessThan(h.z)
          }
        }
        expect(r.placements.get(theirs[1].id)!.more).toBe(1)
        expectFits(r, [...attackers, ...mine, ...theirs, ...ours], home, 'geared')
        const zs = [...attackers, ...mine, ...theirs.slice(0, 2), ...ours].map((c) => r.placements.get(c.id)!.z)
        expect(new Set(zs).size, 'no two at the same depth').toBe(zs.length)
      })
    }
  }

  it("go along when they belong to someone else, and leave no gap on their owner's board", () => {
    const [a] = beasts(1)
    const mine = beasts(2)
    const [aura] = gear(a, 1)
    const bands = [attack(a.id)]
    const r = fight({ attackers: [a], mine: [...mine, aura], bands })
    expect(r.placements.get(aura.id)).toMatchObject({ kind: 'attach', x: r.placements.get(a.id)!.x })
    a.attachmentIds = []
    const without = fight({ attackers: [a], mine, bands })
    const gap = (x: LayoutResult) => x.placements.get(mine[1].id)!.x - x.placements.get(mine[0].id)!.x - x.placements.get(mine[0].id)!.w
    expect(gap(r)).toBeCloseTo(gap(without), 0)
  })
})
