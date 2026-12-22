// @vitest-environment jsdom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSendTap } from '../net'
import type { ClientMessage } from '../protocol'
import { useForge } from '../store'
import { CardLayer, useTableLayout } from '../table/CardLayer'
import { Arrows } from './Arrows'
import { tokenBlocks } from './fixtures/blocks'
import { useBoardUi } from './uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 20_000 })

// A stack of identical blockers on the real card layer: what a click on it sends, its arrow and its verdict.

function Table() {
  const ref = useRef<HTMLDivElement>(null)
  const { layout } = useTableLayout({ w: 1280, h: 720 })
  return <div ref={ref}><CardLayer layout={layout} /><Arrows rootRef={ref} /></div>
}

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]
function mount() {
  const s = tokenBlocks({ attackers: 1, blocked: 1, per: 6, opponents: 1 })
  useForge.setState({ inMatch: true, combatAssist: null, ...s, selectable: { cardIds: new Set(), min: 0, max: 0 } })
  sent = []
  setSendTap((m) => { sent.push(m) })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Table />))
  return s.combat!.bands[0].plannedBlockerIds
}
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSendTap(null)
  vi.restoreAllMocks()
})
const tile = (id: number) => host.querySelector<HTMLElement>(`[data-ids~="${id}"]:not([data-ghost])`)!
const click = (id: number, init: MouseEventInit = {}, type = 'click') => act(() => { tile(id).dispatchEvent(new MouseEvent(type, { bubbles: true, ...init })) })
const verdicts = (id: number) => [...tile(id).querySelectorAll('[title="Dies"], [title="Survives"]')].map((e) => e.getAttribute('title'))

describe('a stack of identical blockers', () => {
  it('is one element with its count', () => {
    const ids = mount()
    expect(tile(ids[5])).toBe(tile(ids[0]))
    expect(tile(ids[0]).textContent).toContain('×6')
  })

  it('a click acts on one member, shift-click on all of them, right-click takes one out', () => {
    const ids = mount()
    click(ids[0])
    click(ids[0], { shiftKey: true })
    click(ids[0], { button: 2 }, 'contextmenu')
    expect(sent).toEqual([
      { t: 'selectCard', cardId: ids[0], others: undefined, shift: false, button: 1 },
      { t: 'selectCard', cardId: ids[0], others: ids.slice(1), shift: true, button: 1 },
      { t: 'selectCard', cardId: ids[0], others: undefined, shift: false, button: 3 },
    ])
  })

  it('a click picks a member that can be chosen when only some can', () => {
    const ids = mount()
    act(() => useForge.setState({ selectable: { cardIds: new Set([ids[3]]), min: 1, max: 1 } }))
    click(ids[0])
    expect(sent).toMatchObject([{ cardId: ids[3] }])
  })

  it('has one arrow to its attacker, not one per member', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 60, 84))
    mount()
    act(() => useBoardUi.setState((s) => ({ settled: s.settled + 1 })))
    expect(host.querySelectorAll('path[marker-end="url(#ah-block)"]')).toHaveLength(1)
  })

  it('says it dies when any member would, and survives only when all do', () => {
    const ids = mount()
    const assist = (dying: number[]) => act(() => useForge.setState({ combatAssist: { attackers: [], blockers: ids.map((id) => ({ id, dies: dying.includes(id) })), players: [] } }))
    assist([])
    expect(verdicts(ids[0])).toEqual(['Survives'])
    assist([ids[4]])
    expect(verdicts(ids[0])).toEqual(['Dies'])
  })
})
