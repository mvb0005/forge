// @vitest-environment jsdom
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../net'
import { useForge } from '../store'
import { Shell } from './Shell'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number; reason: string }) => void
  url: string
  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
  }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  open() { act(() => { this.readyState = 1; this.onopen?.() }) }
  get(m: object) { act(() => this.onmessage?.({ data: JSON.stringify(m) })) }
  drop(code = 1006, reason = '') { act(() => { this.readyState = 3; this.onclose?.({ code, reason }) }) }
}

const TICKET = 'a'.repeat(32)
const initial = useForge.getState()
let root: Root
let host: HTMLDivElement

const sockets = () => FakeSocket.all
const last = () => FakeSocket.all[FakeSocket.all.length - 1]
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

function mount(url = `/play/table/0123456789abcdef/?ticket=${TICKET}`) {
  history.replaceState(null, '', url)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<StrictMode><Shell match={<i>board</i>} /></StrictMode>))
  wait(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
  sessionStorage.clear()
  useForge.setState(initial, true)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the table connection', () => {
  it('opens one socket beside the page, and takes the ticket off the address bar', () => {
    mount()
    expect(sockets()).toHaveLength(1)
    expect(last().url).toBe(`ws://${location.host}/play/table/0123456789abcdef/ws?ticket=${TICKET}`)
    expect(location.search).toBe('')
  })

  it('sends what the player does, once open', () => {
    mount()
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
    expect(send({ t: 'ok' })).toBe(false)
    last().open()
    expect(useForge.getState().connected).toBe(true)
    expect(send({ t: 'ok' })).toBe(true)
    expect(last().sent).toEqual(['{"t":"ok"}'])
  })

  it('retries after a drop, waiting twice as long each time, and starts over once it opens', () => {
    mount()
    last().open()
    last().drop()
    expect(useForge.getState().connected).toBe(false)
    wait(499)
    expect(sockets()).toHaveLength(1)
    wait(1)
    expect(sockets()).toHaveLength(2)
    last().drop()
    wait(999)
    expect(sockets()).toHaveLength(2)
    wait(1)
    expect(sockets()).toHaveLength(3)
    last().open()
    last().drop()
    wait(500)
    expect(sockets()).toHaveLength(4)
  })

  it('reconnects with the ticket a new hello gave it', () => {
    mount()
    last().open()
    last().get({ t: 'hello', version: 2, caps: [], inMatch: false, ticket: 'b'.repeat(32) })
    last().drop()
    wait(500)
    expect(last().url).toContain(`ticket=${'b'.repeat(32)}`)
  })

  it.each([[4001, 'Opened in another window'], [4004, 'No seat here']])('does not retry after %i', (code, title) => {
    mount()
    last().open()
    last().drop(code)
    wait(20_000)
    expect(sockets()).toHaveLength(1)
    expect(host.textContent).toContain(title)
  })

  it('does not retry once the game is over', () => {
    mount()
    last().open()
    last().get({ t: 'gameOver', winner: 'Ann', summary: 'Ann won' })
    last().drop()
    wait(20_000)
    expect(sockets()).toHaveLength(1)
  })

  it('has no seat without a ticket', () => {
    mount('/play/table/0123456789abcdef/')
    expect(sockets()).toHaveLength(0)
    expect(host.textContent).toContain('No seat here')
  })
})

describe('a connection that is dead, or slow to come back', () => {
  const hello = { t: 'hello', version: 2, caps: ['telemetry'], inMatch: true }
  const asked = () => last().sent.map((m) => JSON.parse(m)).filter((m) => m.t === 'ping' && m.id >= 1_000_000)
  const pong = () => last().get({ t: 'pong', id: asked()[asked().length - 1].id })
  const see = (state: 'visible' | 'hidden') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  }
  const online = () => act(() => { window.dispatchEvent(new Event('online')) })
  let day = 0
  function play() {
    vi.setSystemTime(Date.now() + ++day * 86_400_000) // net.ts remembers when the test before sent something
    mount()
    last().open()
    last().get(hello)
  }
  afterEach(() => { vi.restoreAllMocks() })

  it('gives up on an open socket that no longer answers, and connects again at once', () => {
    play()
    wait(25_000)
    expect(asked()).toHaveLength(1)
    wait(4000)
    expect(useForge.getState().connected).toBe(false)
    wait(500)
    expect(sockets()).toHaveLength(2)
    last().open()
    expect(host.textContent).toBe('board')
  })

  it('leaves a quiet table alone while the server answers', () => {
    play()
    for (let i = 0; i < 20; i++) {
      wait(5000)
      if (asked().length) pong()
    }
    expect(sockets()).toHaveLength(1)
  })

  it('asks sooner when a click got no answer', () => {
    play()
    wait(4900)
    send({ t: 'ok' })
    wait(5100)
    expect(asked()).toHaveLength(1)
    wait(4000)
    expect(useForge.getState().connected).toBe(false)
  })

  it('does not ask a server that knows no ping', () => {
    mount()
    last().open()
    last().get({ ...hello, caps: [] })
    wait(120_000)
    expect(last().sent).toEqual([])
    expect(sockets()).toHaveLength(1)
  })

  it('leaves a spectator alone until they take a seat', () => {
    mount()
    last().open()
    last().get({ ...hello, seat: -1 })
    wait(60_000)
    expect(asked()).toHaveLength(0)
    last().get({ ...hello, seat: 2 })
    wait(26_000)
    expect(asked()).toHaveLength(1)
  })

  it('checks the connection when the player looks at the table again', () => {
    play()
    wait(4000)
    see('hidden')
    expect(asked()).toHaveLength(0)
    see('visible')
    expect(asked()).toHaveLength(1)
    pong()
    see('hidden')
    see('visible') // heard from a moment ago
    expect(asked()).toHaveLength(1)
    wait(4000)
    expect(sockets()).toHaveLength(1)
  })

  it('checks it when the clock jumps: the laptop slept with the table in front', () => {
    play()
    vi.setSystemTime(Date.now() + 3_600_000)
    wait(5000)
    expect(asked()).toHaveLength(1)
  })

  it('takes a late answer when the page itself stood still', () => {
    play()
    wait(25_000)
    vi.setSystemTime(Date.now() + 60_000) // frozen while the pong came in
    wait(4000)
    expect(sockets()).toHaveLength(1)
    expect(asked()).toHaveLength(2)
    pong()
    wait(4000)
    expect(sockets()).toHaveLength(1)
  })

  it('ignores what a socket it gave up on says later', () => {
    play()
    const dead = last()
    wait(29_500)
    last().open()
    last().get(hello)
    dead.drop(4001) // the server closes the old one, as a second window
    dead.get({ t: 'ended', summary: 'old news' })
    expect(host.textContent).toBe('board')
    expect(useForge.getState().connected).toBe(true)
    last().drop()
    wait(500)
    expect(sockets()).toHaveLength(3)
  })

  it.each([['the network is back', online], ['the player looks at the table', () => see('visible')]])('tries at once when %s', (_, back) => {
    play()
    for (let i = 0; i < 5; i++) {
      last().drop()
      wait(8000)
    }
    last().drop() // the next try is 8 s away
    const n = sockets().length
    back()
    expect(sockets()).toHaveLength(n + 1)
    back() // already trying
    expect(sockets()).toHaveLength(n + 1)
    wait(2900)
    expect(sockets()).toHaveLength(n + 1)
  })

  it('stops waiting for a connection that never opens', () => {
    play()
    last().drop()
    wait(500)
    expect(sockets()).toHaveLength(2)
    wait(9999)
    expect(sockets()).toHaveLength(2)
    wait(1 + 1000)
    expect(sockets()).toHaveLength(3)
  })

  it('drops an attempt that hangs when the network comes back, but not one that has just begun', () => {
    play()
    last().drop()
    wait(500 + 5000)
    expect(sockets()).toHaveLength(2)
    online()
    expect(sockets()).toHaveLength(3)
    online()
    expect(sockets()).toHaveLength(3)
    last().open()
    expect(useForge.getState().connected).toBe(true)
    wait(12_000)
    expect(sockets()).toHaveLength(3)
  })

  it('gives an attempt that began just before the network came back 3 s, not 10', () => {
    play()
    last().drop()
    wait(500 + 1000)
    online()
    expect(sockets()).toHaveLength(2)
    wait(2999)
    expect(sockets()).toHaveLength(2)
    wait(1 + 500)
    expect(sockets()).toHaveLength(3)
  })

  it.each([[false, 1], [true, 2]])('a slow first attempt when the page shows, from the back/forward cache: %s', (persisted, n) => {
    mount()
    wait(2000)
    act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted })) })
    wait(500)
    expect(sockets()).toHaveLength(n)
  })

  it('stays closed after 4001, whatever wakes it', () => {
    play()
    last().drop(4001)
    online()
    see('visible')
    wait(60_000)
    expect(sockets()).toHaveLength(1)
    expect(host.textContent).toContain('Opened in another window')
  })

  it.each([['redirects', 'opaqueredirect', true], ['answers', 'basic', false]])('when the page %s after four failures, says so: %s', async (_, type, says) => {
    const fetch = vi.fn(async () => ({ type }))
    vi.stubGlobal('fetch', fetch)
    play()
    for (let i = 0; i < 3; i++) {
      last().drop()
      wait(8000)
    }
    expect(fetch).not.toHaveBeenCalled()
    last().drop()
    await act(async () => {})
    expect(fetch).toHaveBeenCalledWith('/play/table/0123456789abcdef/', { method: 'HEAD', redirect: 'manual', cache: 'no-store' })
    expect(host.textContent?.includes('This table may have closed')).toBe(says)
    // It could have been the router's bad moment: keep trying, and forget it once we're back.
    wait(8000)
    last().open()
    last().get(hello)
    last().drop()
    expect(host.textContent).toContain('Disconnected')
  })
})
