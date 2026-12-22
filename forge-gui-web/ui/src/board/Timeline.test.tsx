// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '../protocol'
import { useForge } from '../store'
import { Timeline } from './Timeline'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no layout: the panel's sizes are set here, scrollTop is clamped to them as a browser does, and the
// scroll event is sent by hand, since when it arrives is the point (a browser sends it a frame later).
let root: Root
let host: HTMLDivElement
let panel: HTMLElement
let size: { content: number; height: number; top: number }
let resized: () => void
let seq = 0

const end = () => size.content - size.height
const say = (message: string) => act(() => {
  size.content += 40
  useForge.getState().apply({ t: 'state', seq: ++seq, full: false, logAppend: [{ type: 'LAND', message }] } as ServerMessage)
})
const scrolled = () => act(() => { panel.dispatchEvent(new Event('scroll', { bubbles: true })) })
const resize = (height: number) => { size.height = height; size.top = Math.min(size.top, end()) }

beforeEach(() => {
  size = { content: 1000, height: 200, top: 0 }
  resized = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resized = () => act(cb) }
    observe() {}
    disconnect() {}
  })
  useForge.setState({ game: null, players: {}, cards: {}, reveals: [] })
  useForge.getState().apply({
    t: 'state', seq: ++seq, full: true, logReset: true, logAppend: [{ type: 'TURN', message: 'Turn 1 (AI 1)' }],
    game: { turn: 1, phase: 'MAIN1', activePlayerId: 2, priorityPlayerId: 2, localPlayerIds: [1], gameOver: false, winner: null },
    players: [{ id: 1, name: 'You', life: 20 }, { id: 2, name: 'AI 1', life: 20 }],
  } as unknown as ServerMessage)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Timeline />))
  panel = host.querySelector<HTMLElement>('.bf-scroll')!
  Object.defineProperties(panel, {
    scrollHeight: { get: () => size.content },
    clientHeight: { get: () => size.height },
    scrollTop: { get: () => size.top, set: (v: number) => { size.top = Math.max(0, Math.min(v, end())) } },
  })
  say('first')
  scrolled()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('the timeline follows the game', () => {
  it('shows each new line', () => {
    say('second')
    scrolled()
    expect(size.top).toBe(end())
  })

  it('when the panel shrinks before the scroll event of a new line arrives', () => {
    say('second')
    resize(140) // the combat box opened under it
    scrolled() // the late event: no longer at the end, but nobody scrolled
    say('third')
    expect(size.top).toBe(end())
  })

  it('when the panel shrinks and nothing else is said', () => {
    resize(140)
    resized()
    expect(size.top).toBe(end())
  })

  it('but not while you read further up, until you come back to the end', () => {
    size.top = end() - 300
    scrolled()
    const at = size.top
    say('second')
    resize(140)
    resized()
    expect(size.top).toBe(at)
    size.top += 50 // down, but not to the end
    scrolled()
    say('third')
    expect(size.top).toBe(at + 50)
    size.top = end()
    scrolled()
    say('fourth')
    expect(size.top).toBe(end())
  })
})

describe('a timeline line', () => {
  it('names the targets, with the cards among them hoverable, and draws mana', () => {
    act(() => useForge.getState().apply({ t: 'state', seq: ++seq, full: false, cards: [{ id: 95, name: 'Elephant Token', zone: 'battlefield' }] } as unknown as ServerMessage))
    say('AI 1 cast Chaos Warp targeting [Elephant Token (95), You]')
    expect(host.textContent).toContain('AI 1 cast Chaos Warp targeting Elephant Token, You')
    expect([...host.querySelectorAll('span')].some((e) => e.style.cursor === 'help' && e.textContent === 'Elephant Token')).toBe(true)
    say('AI 1 picked {R}')
    expect(host.querySelector('[title="{R}"]')).not.toBeNull()
    expect(host.textContent).not.toContain('{R}')
  })
})
