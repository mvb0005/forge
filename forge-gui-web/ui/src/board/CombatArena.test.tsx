// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { afterEach, describe, expect, it } from 'vitest'
import { setSendTap } from '../net'
import type { BlockersAssist, ClientMessage, CombatDto } from '../protocol'
import { useForge } from '../store'
import { LAYOUTS } from '../table/layouts'
import { BlockSlots } from './CombatArena'
import { basic, buildTable, creature, many, player, spell } from './fixtures/factory'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The block slots beside attackers coming at you: their words come from the engine's assists.

const initial = useForge.getState()
let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSendTap(null)
})

type Entry = Partial<BlockersAssist['attackers'][0]>
function slots(entry: Entry, { n = 1, damage = 3, blocked = 0, keywords = [] as string[], focus = false, walker = false, w = 1440, h = 900 } = {}) {
  const attackers = many(n, () => creature('Hill Giant', '{3}{R}', 'R', 'Giant', 3, 3, '', keywords))
  const jace = spell('Jace Beleren', '{1}{U}{U}', 'U', 'Legendary Planeswalker — Jace', '', { loyalty: 3 })
  const mine = many(2, () => creature('Bear', '{1}{G}', 'G', 'Bear', 2, 2))
  const t = buildTable([
    { player: player({ id: 1, name: 'You' }), battlefield: [basic('Forest'), ...mine, ...(walker ? [jace] : [])] },
    { player: player({ id: 2, name: 'Ann' }), battlefield: [basic('Mountain'), ...attackers] },
  ])
  const combat: CombatDto = { bands: attackers.map((a) => ({ attackerIds: [a.id], defender: walker ? { kind: 'card', id: jace.id } : { kind: 'player', id: 1 }, blockerIds: [], plannedBlockerIds: mine.slice(0, blocked).map((c) => c.id) })) }
  const game = { turn: 3, phase: 'COMBAT_DECLARE_BLOCKERS' as const, activePlayerId: 2, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] }
  const highlighted = new Set(focus ? [`card:${attackers[0].id}`] : [])
  const layout = LAYOUTS.combat({ mode: 'combat', viewport: { w, h }, meId: 1, focusId: 2, ...t, game, combat, highlighted, stack: [], minBlockers: Object.fromEntries(attackers.map((a) => [a.id, entry.minBlockers ?? 1])) })
  useForge.setState({
    ...initial, ...t, game, combat, highlighted,
    blockersAssist: { attackers: attackers.map((a) => ({ attackerId: a.id, canBlock: mine.map((c) => c.id), cannotBlock: [], minBlockers: 1, ...entry })) },
    combatAssist: { attackers: attackers.map((a) => ({ id: a.id, dies: false, damage })), blockers: [], players: [] },
  }, true)
  sent = []
  setSendTap((m) => { sent.push(m) })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<BlockSlots layout={layout} />))
  return { attackers, layout, text: [...host.querySelectorAll('button')].map((b) => b.textContent) }
}

describe('block slots', () => {
  it('say Block and what gets through otherwise, and click the attacker', () => {
    const { attackers, text } = slots({})
    expect(text).toEqual(['Blockelse 3 to you'])
    act(() => host.querySelector('button')!.click())
    expect(sent).toEqual([{ t: 'selectCard', cardId: attackers[0].id, shift: false, button: 1 }])
  })

  it('one slot stands for a group of identical attackers, with their damage together', () => {
    expect(slots({}, { n: 4 }).text).toEqual(['Blockelse 12 to you'])
  })

  it('teach the attacker’s own rule before a bare "Block"', () => {
    expect(slots({ cannotBlock: [{ id: 1, reason: 'Flying: needs flying or reach' }] }).text).toEqual(['Flying · needs flying or reachelse 3 to you'])
    act(() => root.unmount())
    host.remove()
    expect(slots({ canBlock: [], cannotBlock: [{ id: 1, reason: "Can't block" }] }).text).toEqual(["Can't blockelse 3 to you"])
  })

  it('a menace attacker has two, and keeps the second until it has both blockers', () => {
    expect(slots({ minBlockers: 2 }, { keywords: ['menace'] }).text).toEqual(['Blockelse 3 to you', 'Menace · needs a second blocker'])
    act(() => root.unmount())
    host.remove()
    expect(slots({ minBlockers: 2 }, { keywords: ['menace'], blocked: 1 }).text).toEqual(['Menace · needs a second blocker'])
  })

  it('both menace slots stand clear of the attacker, inside its lane', () => {
    const { attackers, layout } = slots({ minBlockers: 2 }, { keywords: ['menace'] })
    const lane = layout.regions[`lane:col:${attackers[0].id}`]
    const at = layout.placements.get(attackers[0].id)!
    const xs = [...host.querySelectorAll('button')].map((b) => [parseFloat(b.style.left), parseFloat(b.style.width)])
    expect(xs).toHaveLength(2)
    expect(xs[0][0]).toBeGreaterThanOrEqual(at.x + at.w)
    expect(xs[1][0]).toBeGreaterThanOrEqual(xs[0][0] + xs[0][1])
    expect(xs[1][0] + xs[1][1]).toBeLessThanOrEqual(lane.x + lane.w + 0.5)
  })

  it('name the planeswalker the damage would go to', () => {
    expect(slots({}, { walker: true }).text).toEqual(['Blockelse 3 to Jace Beleren'])
  })

  it('on small cards keep to a few words, with the whole rule on hover', () => {
    const { text } = slots({ minBlockers: 2, cannotBlock: [{ id: 1, reason: 'Flying: needs flying or reach' }] }, { keywords: ['menace'], w: 820, h: 720 })
    expect(text).toEqual(['Flyingelse 3', '2nd blocker'])
    expect([...host.querySelectorAll('button')].map((b) => b.title)).toEqual([
      'Flying: needs flying or reach, else 3 to you. Click to block this attacker', 'Menace: needs a second blocker. Click to block this attacker',
    ])
  })

  it('an attacker that needs two or three blockers without menace has a slot for each one missing', () => {
    const count = (minBlockers: number, blocked: number) => {
      const { text } = slots({ minBlockers }, { blocked, damage: 0 })
      act(() => root.unmount())
      host.remove()
      return text
    }
    expect([0, 1, 2].map((b) => count(2, b))).toEqual([['Block', 'Needs a second blocker'], ['Needs a second blocker'], []])
    expect([0, 1, 2].map((b) => count(3, b))).toEqual([['Block', 'Blocker 2 of 3', 'Blocker 3 of 3'], ['Blocker 2 of 3', 'Blocker 3 of 3'], ['Blocker 3 of 3']])
    slots({})
  })

  it('go once the attacker is blocked', () => {
    expect(slots({}, { blocked: 1 }).text).toEqual([])
  })

  it('ask for the creature once the attacker is chosen', () => {
    slots({}, { focus: true })
    expect(host.querySelector('button')!.title).toBe('Now choose a creature to block with')
  })
})
