import { describe, expect, it } from 'vitest'
import { attach, basic, buildTable, creature, many, player, spell } from '../board/fixtures/factory'
import { CARD_RATIO } from '../board/layout'
import type { CardDto, CombatDto } from '../protocol'
import type { LayoutResult } from './contract'
import { LAYOUTS } from './layouts'

// Every aura and piece of equipment on a creature can be seen and clicked, however many there are: each has a strip
// of its own above the one in front of it, and no card lies unseen over another one's strip.

const VIEWS = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const

const geared = (name: string, n: number) => {
  const host = creature(name, '{G}', 'G', 'Bear', 2, 2)
  // Ids run against the attachment order: which card is on top may not depend on them.
  const gear = many(n, (i) => spell(`${name} gear ${i}`, '{1}', '', 'Artifact — Equipment', '')).reverse()
  for (const g of gear) attach(g, host)
  return { host, gear, all: [host, ...gear] }
}

type Scene = { mine: CardDto[]; theirs: CardDto[]; seats: number; view: readonly [number, number]; active: number; bands?: CombatDto['bands']; openLands?: number[] }
function lay({ mine, theirs, seats, view: [w, h], active, bands, openLands }: Scene): LayoutResult {
  const t = buildTable(Array.from({ length: seats }, (_, i) => ({ player: player({ id: i + 1, name: `P${i + 1}` }), battlefield: [basic('Island'), ...(i === 0 ? mine : i === 1 ? theirs : [])] })))
  const mode = bands ? 'combat' : 'main'
  return LAYOUTS[mode]({
    mode, viewport: { w, h }, meId: 1, focusId: 2, ...t, combat: bands ? { bands } : null, highlighted: new Set(), stack: [], openLands,
    game: { turn: 3, phase: bands ? 'COMBAT_DECLARE_BLOCKERS' : 'MAIN1', activePlayerId: active, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] },
  })
}

/** The px of each attachment in view above the card in front of it, first attachment first. */
function strips(r: LayoutResult, { host, gear }: ReturnType<typeof geared>, what: string) {
  const h = r.placements.get(host.id)!
  let front = h
  return gear.map((g, i) => {
    const p = r.placements.get(g.id)!
    expect(p, `${what}: attachment ${i + 1} is drawn behind its host`).toMatchObject({ kind: 'attach', x: h.x, w: h.w })
    expect(p.opacity ?? 1, `${what}: attachment ${i + 1} can be seen`).toBe(1)
    expect(p.z, `${what}: attachment ${i + 1} is behind the one in front`).toBeLessThan(front.z)
    const strip = front.y - p.y
    front = p
    return strip
  })
}

const least = (n: number) => (n <= 4 ? 7.5 : n === 5 ? 6 : 3.9)

for (const seats of [2, 4]) {
  for (const view of VIEWS) {
    describe(`${view.join('x')}, ${seats} players`, () => {
      for (const n of [1, 2, 3, 4, 5, 8]) {
        it(`${n} on a creature: a strip of each, on both sides, on either turn`, () => {
          for (const active of [1, 2]) {
            const [a, b] = [geared('Mine', n), geared('Theirs', n)]
            const r = lay({ mine: [...a.all, creature('Lone', '', 'G', 'Elf', 1, 1)], theirs: b.all, seats, view, active })
            for (const [g, seat] of [[a, 1], [b, 2]] as const) {
              const what = `player ${seat}'s, player ${active}'s turn`
              expect(Math.min(...strips(r, g, what)), what).toBeGreaterThan(least(n))
              const field = r.regions[`field:${seat}`]
              const h = r.placements.get(g.host.id)!
              expect(r.placements.get(g.gear[n - 1].id)!.y, `${what}: the last one is in the band`).toBeGreaterThanOrEqual(field.y)
              expect(h.y + h.w * CARD_RATIO, `${what}: the host is in the band`).toBeLessThanOrEqual(field.y + field.h)
            }
          }
        })

        it(`${n} on an attacker and on its blocker: a strip of each, inside the ring`, () => {
          const [a, b] = [geared('Blocker', n), geared('Attacker', n)]
          const r = lay({ mine: a.all, theirs: b.all, seats, view, active: 2, bands: [{ attackerIds: [b.host.id], defender: { kind: 'player', id: 1 }, blockerIds: [a.host.id], plannedBlockerIds: [] }] })
          const ring = r.regions['engage:1']
          for (const g of [a, b]) {
            expect(Math.min(...strips(r, g, g.host.name))).toBeGreaterThan(least(n))
            expect(r.placements.get(g.gear[n - 1].id)!.y).toBeGreaterThanOrEqual(ring.y)
          }
          const zs = [...a.all, ...b.all].map((c) => r.placements.get(c.id)!.z)
          expect(new Set(zs).size, 'no two at the same depth').toBe(zs.length)
          expect(Math.abs(r.placements.get(a.host.id)!.z - r.placements.get(b.host.id)!.z), 'one fighter and its gear at a time').toBeGreaterThan(n)
        })
      }
    })
  }
}

// Your lands shown on the battlefield take part of a band that is small on someone else's turn.
describe('with your lands shown, on an opponent\'s turn in a pod', () => {
  for (const view of VIEWS) {
    it(`the lands cover no attachment, and are covered no more than with two attachments (${view.join('x')})`, () => {
      const at = (n: number) => {
        const g = geared('Mine', n)
        const island = basic('Island')
        const r = lay({ mine: [...g.all, ...many(12, (i) => creature(`Elf ${i}`, '', 'G', 'Elf', i, i + 1)), island], theirs: [], seats: 4, view, active: 2, openLands: [1] })
        const h = r.placements.get(g.host.id)!
        return { r, g, h, bottom: h.y + h.w * CARD_RATIO, land: r.placements.get(island.id)!.y }
      }
      const two = at(2)
      for (const n of [3, 4, 5, 8]) {
        const { r, g, h, bottom, land } = at(n)
        expect(Math.min(...strips(r, g, `${n}`)), `${n}: a strip of each`).toBeGreaterThan(1.9)
        expect(h.y, `${n}: every strip is above the lands`).toBeLessThan(land)
        expect(bottom, `${n}: the front row reaches no further over the lands`).toBeLessThanOrEqual(Math.max(two.bottom, land) + 0.5)
      }
    })
  }
})

it('one or two attachments show 13% of a card each', () => {
  for (const n of [1, 2]) {
    const g = geared('Mine', n)
    const r = lay({ mine: g.all, theirs: [], seats: 2, view: [1366, 768], active: 1 })
    const h = r.placements.get(g.host.id)!.w * CARD_RATIO
    for (const s of strips(r, g, `${n}`)) expect(s).toBeCloseTo(0.13 * h)
  }
})
