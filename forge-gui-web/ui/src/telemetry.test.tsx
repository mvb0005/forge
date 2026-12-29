// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Driven through the real Shell, net and ErrorBoundary, so what is pinned here is what goes out on the socket.

const TICKET = 'c0ffee00'.repeat(4)
const PATH = '/play/table/0123456789abcdef/'
const T0 = Date.UTC(2026, 11, 27, 5, 0, 0)

type Json = { t: string; id?: number; events?: Record<string, unknown>[] }

class FakeSocket {
  static OPEN = 1
  static all: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number; reason: string }) => void
  constructor() { FakeSocket.all.push(this) }
  send(data: string) {
    const m = JSON.parse(data) as Json
    // heartbeat.ts asking whether the connection is alive: it is, and that isn't telemetry
    if (m.t === 'ping' && m.id! >= 1_000_000) this.onmessage?.({ data: JSON.stringify({ t: 'pong', id: m.id }) })
    else this.sent.push(data)
  }
  close() { this.readyState = 3 }
  open(caps?: string[]) {
    act(() => { this.readyState = 1; this.onopen?.() })
    if (caps) this.get({ t: 'hello', version: 2, caps, inMatch: false, seat: 0, who: 'Ann', ticket: TICKET })
  }
  get(m: object) { act(() => this.onmessage?.({ data: JSON.stringify(m) })) }
  drop(code = 1006) { act(() => { this.readyState = 3; this.onclose?.({ code, reason: `seat ${TICKET} lost` }) }) }
  json() { return this.sent.map((s) => JSON.parse(s) as Json) }
  events() { return this.json().flatMap((m) => m.events ?? []) }
}

const last = () => FakeSocket.all[FakeSocket.all.length - 1]
const events = () => FakeSocket.all.flatMap((s) => s.events())
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const saved = () => JSON.parse(sessionStorage.getItem(`forge.telemetry:${PATH}`) ?? '[]') as Record<string, unknown>[]

const state = { t: 'state', seq: 1, full: true, game: { turn: 7, phase: 'MAIN1', localPlayerIds: [1] }, players: [], cards: [] }
const buttons = (ok: boolean, cancel: boolean) => ({ t: 'buttons', playerId: 1, ok: { label: 'OK', enabled: ok }, cancel: { label: 'No', enabled: cancel }, focusOk: ok })
const prompt = { t: 'prompt', playerId: 1, message: 'Pay for Kumena', cardId: 5 }

let root: Root | undefined
let host: HTMLDivElement
let Boom: () => null
let blocked: (ms: number) => void

/** A fresh page: new modules, the same tab (sessionStorage stays). */
async function page({ stateAt = 0 } = {}) {
  vi.resetModules()
  FakeSocket.all = []
  history.replaceState(null, '', `${PATH}?ticket=${TICKET}`)
  const telemetry = await import('./telemetry')
  const { send } = await import('./net')
  const { Shell } = await import('./shell/Shell')
  const { ErrorBoundary } = await import('./ErrorBoundary')
  telemetry.watchPage()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<Shell match={<ErrorBoundary><i>board</i></ErrorBoundary>} />))
  wait(stateAt)
  return { send, telemetry, ErrorBoundary }
}

function leave() {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = undefined
}

const listeners: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(T0)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('innerWidth', 1366)
  vi.stubGlobal('innerHeight', 768)
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['longtask']
    constructor(cb: (l: { getEntries: () => { duration: number }[] }) => void) {
      blocked = (duration) => cb({ getEntries: () => [{ duration }] })
    }
    observe() {}
  })
  performance.getEntriesByType = () => [{ loadEventEnd: 412.4 }] as never
  sessionStorage.clear()
  // Each fresh page listens on the same window: take its listeners off again.
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: EventListener, o?: object) => {
    listeners.push([type, fn])
    add(type, fn, o)
  }) as never)
  for (const k of ['warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  Boom = () => { throw stacked('TypeError', 'index-Bx12_a.js', 1, 99) }
})

afterEach(() => {
  leave()
  for (const [type, fn] of listeners.splice(0)) window.removeEventListener(type, fn)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const secret = `Kumena is not at ${location.origin}${PATH}ws?ticket=${TICKET}`

function stacked(name: string, file: string, line: number, col: number) {
  const e = new Error(secret)
  e.name = name
  e.stack = `${name}: ${secret}\n    at Tile (${location.origin}${PATH}assets/${file}?ticket=${TICKET}:${line}:${col})\n    at x (${location.origin}/y.js:2:2)`
  return e
}

const throwAt = (error: unknown, from = {}) => act(() => { window.dispatchEvent(new ErrorEvent('error', { error, message: secret, ...from })) })

describe('what the page sends', () => {
  it('is exactly these events and fields', async () => {
    const { send, ErrorBoundary } = await page({ stateAt: 800 })
    last().open(['telemetry'])
    const stateAt = Math.round(performance.now())
    last().get(state)

    send({ t: 'ok' })
    wait(120)
    last().get(state)
    send({ t: 'selectCard', cardId: 5, shift: false, button: 1 })
    wait(1500)
    last().get(prompt)
    blocked(230.6)

    throwAt(stacked('RangeError', 'index-Bx12_a.js', 1, 4821))
    const el = document.createElement('div')
    const r = createRoot(el)
    act(() => r.render(<ErrorBoundary><Boom /></ErrorBoundary>))
    act(() => r.unmount())

    wait(20_000 - 1620)
    const ping = last().json().find((m) => m.t === 'ping')!
    expect(ping).toEqual({ t: 'ping', id: 1 })
    wait(45)
    last().get({ t: 'pong', id: 1 })
    wait(40_000)

    last().drop()
    wait(500)
    last().drop()
    wait(1000)
    last().open(['telemetry'])
    wait(20_000)

    expect(events()).toEqual([
      { ev: 'fe.load', at_ms: T0 + 800, load_ms: 412, state_ms: stateAt, build: 'dev', w: 1366, h: 768, discord: false },
      { ev: 'fe.slow', at_ms: T0 + 2420, ms: 1500, type: 'selectCard', turn: 7 },
      { ev: 'fe.err', at_ms: T0 + 2420, name: 'RangeError', at: 'index-Bx12_a.js:1:4821', build: 'dev' },
      { ev: 'fe.err', at_ms: T0 + 2420, name: 'TypeError', at: 'index-Bx12_a.js:1:99', build: 'dev' },
      { ev: 'fe.min', at_ms: T0 + 60_800, clicks: 2, click_p50_ms: 120, click_p95_ms: 1500, no_reply: 0, rtt_p95_ms: 45, long_ms: 231 },
      { ev: 'fe.ws_close', at_ms: T0 + 60_845, code: 1006, open_s: 60, hidden: false },
      { ev: 'fe.ws_open', at_ms: T0 + 62_345, down_s: 2, attempts: 2 },
    ])
    for (const s of FakeSocket.all) {
      for (const m of s.json().filter((x) => x.t === 'telemetry')) expect(Object.keys(m)).toEqual(['t', 'events'])
      expect(s.sent.join()).not.toMatch(new RegExp(`${TICKET}|ticket|Kumena|http|Ann`))
    }
  })

  it('leaves out what it has no number for', async () => {
    vi.stubGlobal('PerformanceObserver', undefined)
    await page()
    last().open(['telemetry'])
    wait(60_000)
    expect(events()).toEqual([{ ev: 'fe.min', at_ms: T0 + 60_000, clicks: 0, no_reply: 0 }])
  })

  it('never says what an error said, or where the page is', async () => {
    await page()
    last().open(['telemetry'])
    throwAt(`${secret}`)
    throwAt(null, { filename: `${location.origin}${PATH}?ticket=${TICKET}`, lineno: 3, colno: 4 })
    throwAt(Object.assign(new Error('x'), { name: 'Kumena', stack: `Kumena: at index.js:1:2` }))
    throwAt(Object.assign(new Error('x'), { stack: 'Error: x\n    at f (chrome-extension://abc/content.js:1:2)' }))
    act(() => { window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: secret })) })
    wait(20_000)
    expect(events()).toEqual([
      { ev: 'fe.err', at_ms: T0, name: 'other', build: 'dev' },
      { ev: 'fe.err', at_ms: T0, name: 'Error', build: 'dev' },
    ])
  })

  it('reads a Firefox stack too', async () => {
    await page()
    last().open(['telemetry'])
    throwAt(Object.assign(new Error('x'), { stack: `Tile@${location.origin}${PATH}assets/index-Bx12_a.js:1:7\nb@${location.origin}/c.js:1:1` }))
    wait(20_000)
    expect(events()[0].at).toBe('index-Bx12_a.js:1:7')
  })

  it('reports an error once, and at most 20 of them', async () => {
    await page()
    last().open(['telemetry'])
    for (let i = 0; i < 50; i++) {
      throwAt(stacked('Error', 'a.js', 1, 1))
      throwAt(stacked('Error', 'a.js', 2, i))
    }
    wait(200_000)
    expect(events().filter((e) => e.ev === 'fe.err')).toHaveLength(20)
  })
})

describe('a server without the capability', () => {
  it('gets the game messages and nothing else, and nothing is kept', async () => {
    const { send } = await page()
    last().open(['autopass'])
    last().get(state)
    send({ t: 'ok' })
    throwAt(stacked('Error', 'a.js', 1, 1))
    wait(300_000)
    last().drop()
    wait(500)
    last().open(['autopass'])
    send({ t: 'cancel' })
    wait(300_000)
    expect(FakeSocket.all.map((s) => s.sent)).toEqual([['{"t":"ok"}'], ['{"t":"cancel"}']])
    expect(saved()).toEqual([])
  })

  it('is told nothing before its hello', async () => {
    await page()
    throwAt(stacked('Error', 'a.js', 1, 1))
    last().open()
    wait(60_000)
    expect(last().sent).toEqual([])
  })
})

describe('the buffer', () => {
  it('outlives a refresh, for this table only', async () => {
    await page()
    last().open(['telemetry'])
    wait(1000)
    last().drop()
    wait(0)
    expect(saved().map((e) => e.ev)).toEqual(['fe.ws_close'])
    leave()
    await page()
    last().open(['telemetry'])
    expect(events().map((e) => e.ev)).toEqual(['fe.ws_close'])
    wait(0)
    expect(saved()).toEqual([])
  })

  it('keeps the newest 100, and sends them oldest first, 30 a minute and 4 KB a message at most', async () => {
    const old = Array.from({ length: 130 }, (_, i) => ({ ev: 'fe.slow', at_ms: i, ms: 2000, type: 'ok', turn: i }))
    sessionStorage.setItem(`forge.telemetry:${PATH}`, JSON.stringify(old))
    await page()
    // connections that flap must not add up to more
    const sentAt: { at: number; n: number }[] = []
    const seen: unknown[] = []
    for (let s = 0; s < 600; s++) {
      if (s % 7 === 0 && s < 60) {
        if (s) { last().drop(); wait(500) }
        last().open(['telemetry'])
      }
      wait(1000)
      const now = events()
      if (now.length > seen.length) sentAt.push({ at: Date.now(), n: now.length - seen.length })
      seen.splice(0, seen.length, ...now)
    }
    const slow = events().filter((e) => e.ev === 'fe.slow').map((e) => e.turn as number)
    expect(slow).toEqual(old.slice(-slow.length).map((e) => e.turn))
    expect(slow.length).toBeGreaterThan(80)
    for (const { at } of sentAt) {
      const minute = sentAt.filter((x) => x.at > at - 60_000 && x.at <= at)
      expect(minute.reduce((n, x) => n + x.n, 0)).toBeLessThanOrEqual(30)
    }
    for (const s of FakeSocket.all) for (const m of s.sent) expect(m.length).toBeLessThan(4096)
  })

  it('drops the oldest when it fills up while nothing can be sent', async () => {
    await page()
    for (let i = 0; i < 120; i++) {
      last().open()
      wait(1000)
      last().drop()
      wait(500)
    }
    expect(saved()).toHaveLength(100)
    expect(saved().at(-1)).toMatchObject({ ev: 'fe.ws_close', at_ms: Date.now() - 500 })
    expect(saved()[0].at_ms).toBeGreaterThan(T0 + 60_000)
  })

  it('takes nothing from storage it does not know', async () => {
    sessionStorage.setItem(`forge.telemetry:${PATH}`, JSON.stringify([null, 5, { ev: 'x', at_ms: 1 }, { ev: 'constructor', at_ms: 1 },
      { ev: 'fe.slow', at_ms: 1, ms: 5, type: 'ok', turn: {}, card: 'Kumena' }]))
    await page()
    last().open(['telemetry'])
    expect(events()).toEqual([{ ev: 'fe.slow', at_ms: 1, ms: 5, type: 'ok' }])
  })
})

describe('click-to-state', () => {
  const minute = () => {
    wait(60_000)
    const { clicks, no_reply, click_p95_ms } = events().filter((e) => e.ev === 'fe.min').at(-1)!
    return { clicks, no_reply, click_p95_ms }
  }

  it('takes a prompt with a button to press as the answer, so thinking about it is not waiting', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'cancel' })
    wait(40)
    last().get(buttons(true, true))
    wait(9000)
    send({ t: 'ok' })
    wait(60)
    last().get(state)
    expect(minute()).toEqual({ clicks: 2, no_reply: 0, click_p95_ms: 60 })
    expect(events().filter((e) => e.ev === 'fe.slow')).toEqual([])
  })

  it('waits for the state or question after a decision, not for "Waiting for …" before it', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'ok' })
    wait(10)
    last().get({ ...prompt, message: 'Waiting for Ann...' })
    last().get(buttons(false, false))
    wait(290)
    last().get({ t: 'ask', id: 1, kind: 'confirm', title: '', message: '', options: [], defaultIndex: 0, cardId: null })
    expect(minute()).toEqual({ clicks: 1, no_reply: 0, click_p95_ms: 300 })
  })

  it('takes a new prompt as the answer, whether or not it has a button to press', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'answer', id: 1, value: [0] }) // a mode; its target is next
    wait(70)
    last().get({ ...prompt, message: 'Select target creature' })
    last().get(buttons(false, false))
    wait(20_000) // looking for one
    last().get(state)
    expect(minute()).toEqual({ clicks: 1, no_reply: 0, click_p95_ms: 70 })
    expect(events().filter((e) => e.ev === 'fe.slow')).toEqual([])
  })

  it('does not time a cancelled question, which may get no answer', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'answer', id: 1, value: null })
    wait(12_000)
    last().get(state)
    expect(minute()).toEqual({ clicks: 0, no_reply: 0, click_p95_ms: undefined })
  })

  it('counts what got no answer in 10 s, or before the connection dropped, and times neither', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'ok' })
    wait(10_001)
    last().get(state)
    expect(minute()).toEqual({ clicks: 1, no_reply: 1, click_p95_ms: undefined })
    send({ t: 'ok' })
    last().drop()
    wait(500)
    last().open(['telemetry'])
    last().get(state)
    wait(20_000)
    expect(events().filter((e) => e.ev === 'fe.min')[1]).toMatchObject({ clicks: 1, no_reply: 1 })
  })

  it('does not take a pick the engine refused, which it does without a word, for a slow one', async () => {
    const { send } = await page()
    last().open(['telemetry'])
    send({ t: 'selectCard', cardId: 5, shift: false, button: 1 })
    wait(6000)
    send({ t: 'ok' })
    wait(80)
    last().get(state)
    send({ t: 'selectCard', cardId: 5, shift: false, button: 1 })
    wait(12_000)
    last().get(state)
    expect(minute()).toEqual({ clicks: 3, no_reply: 0, click_p95_ms: 80 })
    expect(events().filter((e) => e.ev === 'fe.slow')).toEqual([])
  })

  it('does not time messages answered in another way, or never sent', async () => {
    const { send } = await page()
    send({ t: 'ok' })
    last().open(['telemetry'])
    send({ t: 'moreTime' })
    send({ t: 'undoPoints' })
    send({ t: 'holdPriority', on: true })
    expect(minute()).toEqual({ clicks: 0, no_reply: 0, click_p95_ms: undefined })
  })
})

it('a second hello on the socket (taking over a seat) starts nothing twice', async () => {
  await page()
  last().open(['telemetry'])
  last().get({ t: 'hello', version: 2, caps: ['telemetry'], inMatch: true, seat: 1 })
  wait(20_000)
  expect(last().json().filter((m) => m.t === 'ping')).toHaveLength(1)
})

it('telemetry that fails leaves the game alone', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['longtask']
    constructor() { throw new Error('no') }
  })
  const { send } = await page()
  last().open(['telemetry'])
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => { throw new Error('no clock') })
  const { useForge } = await import('./store')
  expect(send({ t: 'ok' })).toBe(true)
  last().get(state)
  expect(useForge.getState().game?.turn).toBe(7)
  expect(last().sent).toEqual(['{"t":"ok"}'])
  clock.mockRestore()
  last().drop()
  wait(500)
  expect(FakeSocket.all).toHaveLength(2)
})
