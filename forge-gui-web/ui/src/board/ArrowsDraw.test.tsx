// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardDto, CombatDto, EntityRef, GameDto, StackItemDto } from '../protocol'
import { useFxSettings } from '../fx/settings'
import { useForge } from '../store'
import { Arrows } from './Arrows'
import { useBoardUi } from './uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Which arrows are drawn today, on a table of plain boxes: spells to their targets, attacks on someone else, and
// blocks. Each is told apart by its marker.

const BOXES: Record<string, [number, number]> = {
  'stack:5': [900, 100], 'stack:6': [900, 300], 'player:1': [700, 500], 'player:2': [700, 0], 'player:3': [700, 250],
  'casting:30': [900, 0], 'card:10': [100, 100], 'card:11': [200, 100], 'card:20': [100, 400], 'card:21': [200, 400],
}
const player = (id: number): EntityRef => ({ kind: 'player', id })
const card = (id: number): EntityRef => ({ kind: 'card', id })
const item = (id: number, targets: EntityRef[]) => ({ id, targets, sourceCardId: null, activatorId: 2, text: '', isAbility: false, isTrigger: false }) as unknown as StackItemDto
const band = (attackerIds: number[], defender: EntityRef, blockerIds: number[] = [], plannedBlockerIds: number[] = []): CombatDto['bands'][0] =>
  ({ attackerIds, defender: defender as CombatDto['bands'][0]['defender'], blockerIds, plannedBlockerIds })

function Table() {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div ref={ref}>
      {Object.keys(BOXES).map((k) => <div key={k} data-entity={k} />)}
      <Arrows rootRef={ref} />
    </div>
  )
}

const initial = useForge.getState()
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [x, y] = BOXES[(this as HTMLElement).dataset?.entity ?? ''] ?? [0, 0]
    return new DOMRect(x, y, 60, 84)
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  useBoardUi.setState({ hoverStackId: null })
})
const arrows = () => [...host.querySelectorAll('g:not([data-ring])')] as SVGGElement[]
function draw(stack: StackItemDto[], bands: CombatDto['bands'] = [], hover: number | null = null) {
  useForge.setState({ ...initial, stack, combat: bands.length ? { bands } : null, game: { localPlayerIds: [1] } as unknown as GameDto }, true)
  useBoardUi.setState({ hoverStackId: hover })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Table />))
  act(() => useBoardUi.setState((s) => ({ settled: s.settled + 1 }))) // the cards have landed: arrows measure then
  return arrows().map((g) => {
    const line = g.querySelector('path[marker-end]')!
    return { kind: line.getAttribute('marker-end')!.slice(8, -1), width: Number(line.getAttribute('stroke-width')), dim: g.style.opacity !== '1' }
  })
}
const kinds = (xs: { kind: string }[]) => xs.map((x) => x.kind)

describe('arrows', () => {
  it('go from each stack item to each of its targets', () => {
    expect(kinds(draw([item(5, [card(10), player(1)]), item(6, [card(11)])]))).toEqual(['target', 'target', 'target'])
  })

  it('from every item at once; hovering one makes its own bolder and dims the rest, combat too', () => {
    const got = draw([item(6, [card(11)]), item(5, [card(10)])], [band([20], player(2))], 6) // drawn oldest first
    expect(got).toEqual([{ kind: 'target', width: 3, dim: true }, { kind: 'target', width: 4, dim: false }, { kind: 'attack', width: 3, dim: true }])
  })

  it('show an attack on someone else or on a planeswalker, not one on you', () => {
    expect(kinds(draw([], [band([20], player(1))]))).toEqual([])
    expect(kinds(draw([], [band([20], player(3)), band([21], card(10))]))).toEqual(['attack', 'attack'])
  })

  it('join each blocker, planned or declared, to its attacker', () => {
    expect(draw([], [band([20], player(1), [10], [11])])).toEqual([{ kind: 'block', width: 2.5, dim: false }, { kind: 'block', width: 2.5, dim: false }])
  })

  it('leave out what isn’t on the table (a target in a hand, or a card that left)', () => {
    expect(draw([item(5, [card(99)])])).toEqual([])
  })
})

// Arrows come and go with the store: nothing here waits for the cards to land.
const kindsNow = () => arrows().map((g) => g.querySelector('path[marker-end]')!.getAttribute('marker-end')!.slice(8, -1))
const rings = () => [...host.querySelectorAll('[data-ring]')].map((g) => g.getAttribute('data-ring'))
const change = (s: Partial<ReturnType<typeof useForge.getState>>) => act(() => useForge.setState(s))
const after = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const you = { game: { localPlayerIds: [1] } as unknown as GameDto }
const casting = { cards: { 30: { id: 30, zone: 'stack', controllerId: 1 } } as unknown as Record<number, CardDto>, prompt: { playerId: 1, message: 'Bolt (30) - Bolt deals 3 damage.\n\nSelect any target', cardId: 30 }, selectable: { cardIds: new Set([10, 11]), playerIds: new Set([2]), min: 1, max: 1 } }

describe('arrows keep up with the game', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('at once when something goes on the stack, with a ring around each target', () => {
    draw([])
    change({ stack: [item(5, [card(10), player(1)])] })
    expect(kindsNow()).toEqual(['target', 'target'])
    expect(rings()).toEqual(['target', 'threat']) // it aims at you, and card 10 isn't known to be yours
  })

  it('an item seen long enough takes its arrows with it at once (B6)', () => {
    draw([item(5, [card(10)])])
    after(700)
    change({ stack: [] })
    expect(kindsNow()).toEqual([])
    expect(rings()).toEqual([])
  })

  it('one that resolves sooner leaves them fading until they have been up 650 ms, or you act', () => {
    draw([])
    change({ stack: [item(5, [card(10)])] })
    after(100)
    change({ stack: [] })
    expect(host.querySelectorAll('[data-leaving]')).toHaveLength(1)
    after(540)
    expect(host.querySelectorAll('[data-leaving]')).toHaveLength(1)
    after(20)
    expect(host.querySelectorAll('[data-leaving]')).toHaveLength(0)

    change({ stack: [item(6, [card(10)])] })
    change({ stack: [] })
    expect(host.querySelectorAll('[data-leaving]')).toHaveLength(1)
    act(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect(host.querySelectorAll('[data-leaving]')).toHaveLength(0)
  })

  it('combat arrows go the moment the combat does (B6)', () => {
    draw([], [band([20], player(1), [10])])
    expect(kindsNow()).toEqual(['block'])
    change({ combat: null })
    expect(kindsNow()).toEqual([])
  })

  it('from the spell you are casting to what is picked, and dashed to the legal target you point at', () => {
    draw([])
    change({ ...you, ...casting })
    expect(kindsNow()).toEqual([])
    const over = (k: string) => act(() => { host.querySelector(`[data-entity="${k}"]`)!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
    over('card:11')
    expect(rings()).toEqual(['pointed'])
    expect(arrows()[0].querySelector('path[marker-end]')!.getAttribute('stroke-dasharray')).toBe('7 6')
    over('card:20') // not a legal target
    expect(rings()).toEqual([])
    change({ highlighted: new Set(['player:2']) })
    expect(rings()).toEqual(['target'])
    change({ stack: [{ ...item(5, [player(2)]), sourceCardId: 30, activatorId: 1 }] }) // cast: the same arrow, now from the stack
    expect(rings()).toEqual(['target'])
    expect(kindsNow()).toEqual(['target'])
  })

  it('a spell that leaves or reaches the stack zone with nothing else changing takes or brings its arrow', () => {
    draw([])
    change({ ...you, ...casting, highlighted: new Set(['card:10']) })
    expect(kindsNow()).toEqual(['target'])
    const at = (zone: string) => ({ cards: { 30: { id: 30, zone, controllerId: 1 } } as unknown as Record<number, CardDto> })
    change(at('graveyard'))
    expect(kindsNow()).toEqual([])
    expect(rings()).toEqual([])
    change(at('stack'))
    expect(kindsNow()).toEqual(['target'])
  })

  it('a counterspell points at the spell; a row scrolled out of sight has no arrow, its target keeps its ring', () => {
    draw([])
    change({ stack: [{ ...item(6, []), targetStackIds: [5] }, item(5, [card(10)])] })
    expect(kindsNow()).toEqual(['target', 'target'])
    act(() => host.querySelector('[data-entity="stack:5"]')!.toggleAttribute('data-ghost', true))
    act(() => useBoardUi.setState((s) => ({ settled: s.settled + 1 })))
    expect(kindsNow()).toEqual([])
    expect(rings()).toEqual(['target'])
  })

  it('reduced motion or none: the same arrows and rings, whole', () => {
    act(() => useFxSettings.getState().setMotion('off'))
    draw([item(5, [card(10)])])
    expect(host.querySelector('[data-arrows]')!.getAttribute('data-motion')).toBe('off')
    expect(kindsNow()).toEqual(['target'])
    act(() => useFxSettings.getState().setMotion('system'))
  })
})
