// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PromptBar } from '../shell/PromptBar'
import { useForge, type ForgeState } from '../store'
import { FIXTURES } from './fixtures'
import { MatchTable } from './MatchTable'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 20_000 }) // whole boards: seconds each when every core is busy with other files

// The whole table on each fixture board at laptop sizes: it renders, and says what a player has to be able to read.
// jsdom has no layout, so the table's own size is stubbed and nothing here is about how it looks.

const initial = useForge.getState()
let root: Root
let host: HTMLDivElement
let size: readonly [number, number]
const errors: unknown[] = []

beforeEach(() => {
  errors.length = 0
  vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.join(' ')) })
  vi.stubGlobal('ResizeObserver', class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: size[0], height: size[1] } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver) }
    unobserve() {}
    disconnect() {}
  })
  Element.prototype.animate = (() => ({ cancel() {}, playState: 'finished', effect: { getComputedTiming: () => ({ progress: 1 }) }, onfinish: null })) as unknown as Element['animate']
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function show(id: string, view: readonly [number, number], change: (s: Partial<ForgeState>) => Partial<ForgeState> = () => ({})) {
  size = view
  const s = FIXTURES.find((f) => f.id === id)!.state()
  useForge.setState({ ...initial, inMatch: true, ...s, ...change(s) }, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host, { onUncaughtError: (e) => errors.push(e) })
  act(() => root.render(<MatchTable centerSlot={<PromptBar />} />))
  return host.textContent ?? ''
}

describe('the whole table', () => {
  for (const [id, view] of [['quiet', [1280, 720]], ['four', [1366, 768]], ['pod', [1440, 900]]] as const) {
    it(`${id} at ${view.join('x')}: every player's name and life, whose turn it is, and the buttons`, () => {
      const text = show(id, view)
      expect(errors).toEqual([])
      const s = useForge.getState()
      for (const p of Object.values(s.players)) {
        if (!s.game!.localPlayerIds.includes(p.id)) expect(text).toContain(p.name)
        expect(text).toContain(String(p.life))
      }
      expect(text).toContain(`Turn ${s.game!.turn}`)
      expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toContain(`${s.buttons!.ok.label}Space`)
    })
  }

  it('the stack says what resolves next, whose it is and what it targets', () => {
    const text = show('quiet', [1280, 720])
    expect(text).toContain('top resolves first')
    expect(text).toContain('Forge AI')
    expect(text).toContain('resolves next')
    expect(text).toMatch(/Target.*Steel Leaf Champion/)
  })

  it('says when the stack is empty', () => {
    expect(show('pod', [1280, 720])).toContain('empty · nothing to resolve')
  })

  it('counts down your respond timer, with a way to stop it', () => {
    const text = show('quiet', [1280, 720], () => ({ respondBy: Date.now() + 9500 }))
    expect(text).toMatch(/Your priority\d+sIn response/)
  })

  it('names a threat to your board, and says it isn’t timed', () => {
    const text = show('quiet', [1280, 720], (s) => ({ threat: { stackId: s.stack![0].id, cardIds: new Set([1, 2, 3]), targeting: null } }))
    expect(text).toContain('Go for the Throat would take 3 of your permanents · no timer, take your time')
  })

  it('turns into a small status tile in a tiny window', () => {
    const text = show('quiet', [480, 300])
    expect(text).toContain('YOUR TURN')
    expect(host.querySelector('[data-card-layer]')).toBeNull()
  })
})
