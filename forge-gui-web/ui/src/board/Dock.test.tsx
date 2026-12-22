// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useForge, type ForgeState } from '../store'
import { FIXTURES } from './fixtures'
import { SidePanel } from './Preview'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The right-hand column at a laptop's height and a desktop's. jsdom has no layout: every measured box is `size`, and
// how it looks is for screenshots; column.test.ts has the heights.

const LAPTOP = [188, 736] as const
const DESKTOP = [256, 1048] as const
const initial = useForge.getState()
let root: Root | undefined
let host: HTMLDivElement
let size: readonly [number, number]

beforeEach(() => {
  size = LAPTOP
  vi.stubGlobal('ResizeObserver', class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    // the stack's box is the column's foot, the column itself the whole height
    observe(el: Element) {
      const height = el.querySelector('[data-status]') ? size[1] : size[1] * 0.36
      this.cb([{ contentRect: { width: size[0], height } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  host.remove()
  vi.unstubAllGlobals()
})

function show(change: (s: ForgeState) => Partial<ForgeState> = () => ({}), fixture = 'quiet') {
  useForge.setState({ ...initial, inMatch: true, ...FIXTURES.find((f) => f.id === fixture)!.state() }, true)
  useForge.setState(change(useForge.getState()))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<SidePanel />))
}

describe('the combat box', () => {
  const strip = () => host.querySelector<HTMLElement>('[data-combat-strip]')!
  const memo = { turn: 12, attackerId: 2, life: { 1: 40 }, ids: [-1, -2], names: { [-1]: 'Hill Giant', [-2]: 'Hill Giant' } }
  const over = (s: ForgeState): Partial<ForgeState> => ({ combat: null, combatAssist: null, combatMemo: memo, game: { ...s.game!, turn: 12, phase: 'MAIN2' } })

  it('is one line once combat is over in a short column, and opens on a click', () => {
    show(over, 'pod')
    expect(strip().dataset.combatStrip).toBe('folded')
    expect(strip().textContent).toMatch(/Last combat.*Died: Hill Giant ×2/)
    act(() => strip().click())
    expect(strip().dataset.combatStrip).toBe('')
    expect(strip().textContent).toContain('Died: Hill Giant ×2')
    act(() => strip().querySelector('button')!.click())
    expect(strip().dataset.combatStrip).toBe('folded')
  })

  it('folds again for the next combat', () => {
    show(over, 'pod')
    act(() => strip().click())
    act(() => useForge.setState({ combatMemo: { ...memo, turn: 13 } }))
    expect(strip().dataset.combatStrip).toBe('folded')
  })

  it('stays open on a desktop', () => {
    size = DESKTOP
    show(over, 'pod')
    expect(strip().dataset.combatStrip).toBe('')
    expect(strip().querySelectorAll('[data-step]')).toHaveLength(3)
  })

  it('says lethal damage before anything else', () => {
    show((s) => ({ combatAssist: { attackers: [], blockers: [], players: [{ id: s.game!.localPlayerIds[0], lifeAfter: -3, poisonAfter: 0, lethal: true }] } }), 'pod')
    expect(strip().children[1].textContent).toContain('lethal')
  })
})

describe('the turn box', () => {
  it('is as high whatever it says and whatever is on the stack', () => {
    const height = () => host.querySelector<HTMLElement>('[data-status]')!.parentElement!.style.height
    show()
    const h = height()
    act(() => useForge.setState({ stack: [], prompt: { playerId: 1, cardId: null, message: 'word '.repeat(200) } }))
    expect(height()).toBe(h)
  })
})
