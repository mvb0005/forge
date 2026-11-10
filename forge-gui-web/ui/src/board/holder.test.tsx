// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameDto } from '../protocol'
import { useForge } from '../store'
import { PRIORITY_SETTLE_MS, useHolder } from './situation'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let seen: (number | null)[] = []
function Probe() {
  seen.push(useHolder())
  return null
}

let root: Root
let host: HTMLDivElement
const prio = (id: number | null, asked = false) =>
  act(() => useForge.setState({
    game: { priorityPlayerId: id, localPlayerIds: [1] } as unknown as GameDto,
    buttons: asked ? { playerId: 1, ok: { label: 'OK', enabled: true }, cancel: { label: '', enabled: false }, focusOk: true } : null,
  } as never))

beforeEach(() => {
  vi.useFakeTimers()
  seen = []
  host = document.createElement('div')
  root = createRoot(host)
  prio(null)
  act(() => root.render(<Probe />))
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('who holds priority, for display', () => {
  it('lights nobody while a round of passes goes around', () => {
    for (const id of [2, 3, 4, 2, 3, 4]) {
      prio(id)
      act(() => vi.advanceTimersByTime(PRIORITY_SETTLE_MS / 5))
    }
    expect(seen.every((h) => h == null)).toBe(true)
  })

  it('lights someone once priority stays with them', () => {
    prio(3)
    act(() => vi.advanceTimersByTime(PRIORITY_SETTLE_MS + 10))
    expect(seen.at(-1)).toBe(3)
    prio(4)
    expect(seen.at(-1)).toBe(null)
  })

  it('lights your seat once you hold priority, not while pass-until skips through', () => {
    prio(1, true)
    act(() => vi.advanceTimersByTime(PRIORITY_SETTLE_MS / 4))
    expect(seen.at(-1)).toBe(null)
    act(() => vi.advanceTimersByTime(PRIORITY_SETTLE_MS))
    expect(seen.at(-1)).toBe(1)
  })

  it('lights nobody while you answer something that is not priority', () => {
    prio(2)
    act(() => useForge.setState({ buttons: { playerId: 1, ok: { label: 'OK', enabled: true }, cancel: { label: '', enabled: false }, focusOk: true } } as never))
    act(() => vi.advanceTimersByTime(PRIORITY_SETTLE_MS * 2))
    expect(seen.at(-1)).toBe(null)
  })
})
