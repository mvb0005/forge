// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CombatDto, EntityRef, GameDto, StackItemDto } from '../protocol'
import { useForge } from '../store'
import { Arrows } from './Arrows'
import { useBoardUi } from './uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Which arrows are drawn today, on a table of plain boxes: spells to their targets, attacks on someone else, and
// blocks. Each is told apart by its marker.

const BOXES: Record<string, [number, number]> = {
  'stack:5': [900, 100], 'stack:6': [900, 300], 'player:1': [700, 500], 'player:2': [700, 0], 'player:3': [700, 250],
  'card:10': [100, 100], 'card:11': [200, 100], 'card:20': [100, 400], 'card:21': [200, 400],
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
function draw(stack: StackItemDto[], bands: CombatDto['bands'] = [], hover: number | null = null) {
  useForge.setState({ ...initial, stack, combat: bands.length ? { bands } : null, game: { localPlayerIds: [1] } as unknown as GameDto }, true)
  useBoardUi.setState({ hoverStackId: hover })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Table />))
  act(() => useBoardUi.setState((s) => ({ settled: s.settled + 1 }))) // the cards have landed: arrows measure then
  return [...host.querySelectorAll('g')].map((g) => {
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
    const got = draw([item(5, [card(10)]), item(6, [card(11)])], [band([20], player(2))], 6)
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
