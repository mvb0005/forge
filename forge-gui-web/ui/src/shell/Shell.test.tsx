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
