import { inDiscord } from './discord'
import type { BackgroundMessage, ClientMessage, ServerMessage, TelemetryEvent } from './protocol'

// How the table feels to play, sent to the game server over the game's own socket (PROTOCOL.md "telemetry"): load
// times, dropped connections, click-to-state, round trips, a blocked main thread, and where an error happened. Never
// a card, a name, a ticket, a URL or an error's text. Events wait here (and in sessionStorage, so a refresh keeps
// them) until the server has said it takes them. Nothing here may break the game: every way in goes through safe().

const CAP = 'telemetry'
const KEEP = 100
const TICK_MS = 20_000
const PER_FLUSH = 7 // with a flush every 20 s at most, under the server's 30 events a minute
const SLOW_MS = 1000
const NO_REPLY_MS = 10_000
const MAX_ERRORS = 20 // a page: an error loop must not push everything else out

type Kind = TelemetryEvent['ev']
type Body = TelemetryEvent extends infer E ? E extends TelemetryEvent ? Omit<E, 'at_ms'> : never : never

/** Everything an event may carry; anything else is dropped, whoever put it there. */
const FIELDS: { [K in Kind]: Exclude<keyof Extract<TelemetryEvent, { ev: K }>, 'ev' | 'at_ms'>[] } = {
  'fe.load': ['load_ms', 'state_ms', 'build', 'w', 'h', 'discord'],
  'fe.ws_close': ['code', 'open_s', 'hidden'],
  'fe.ws_open': ['down_s', 'attempts'],
  'fe.min': ['clicks', 'click_p50_ms', 'click_p95_ms', 'no_reply', 'rtt_p95_ms', 'long_ms'],
  'fe.slow': ['ms', 'type', 'turn'],
  'fe.err': ['name', 'at', 'build'],
}

type Move = 'decision' | 'pick'
/**
 * The player's moves that the game answers, and what counts as the answer. A decision is answered by the next state or
 * question: an ask, a new prompt (choosing targets starts with both buttons off), or a button to press (one optional
 * trigger after another sends no state). "Waiting for …" asks nothing, so it isn't an answer. An ask answered with
 * nothing (cancelled) isn't timed: the engine often has nothing to say to that. A pick (a target, a card to cast) often changes only the prompt or what is
 * selected, so those count too. The engine refuses a pick without a word (a card you can't play now), so one with no
 * answer before the next click is neither slow nor "no reply": it isn't timed. Other messages have answers of their own.
 */
const TIMED: Partial<Record<ClientMessage['t'], Move>> = {
  ok: 'decision', cancel: 'decision', answer: 'decision',
  selectCard: 'pick', selectPlayer: 'pick', useMana: 'pick', alphaStrike: 'pick',
}
const PICK_REPLIES = new Set<ServerMessage['t']>(['prompt', 'buttons', 'selectables', 'highlight', 'notice'])

const safe = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
  try {
    fn(...a)
  } catch {
    // telemetry never breaks the game
  }
}

const now = () => performance.now()
const seconds = (since: number) => (now() - since) / 1000

// ---- the buffer

// This table's own (its path has the match id): the server prints events under the match they arrive at.
const storageKey = () => `forge.telemetry:${location.pathname.replace(/[^/]*$/, '')}`

/** null until the server's hello says; false: it doesn't take telemetry, so nothing is kept or sent. */
let wanted: boolean | null = null
let buffer: TelemetryEvent[] = readBuffer()
let saving = false

function readBuffer(): TelemetryEvent[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(storageKey()) ?? '[]')
    return Array.isArray(kept) ? kept.map(clean).filter((e) => e !== null).slice(-KEEP) : []
  } catch {
    return []
  }
}

function clean(e: Record<string, unknown> | null): TelemetryEvent | null {
  if (!e || !Object.hasOwn(FIELDS, String(e.ev)) || typeof e.at_ms !== 'number') return null
  const out: Record<string, unknown> = { ev: e.ev, at_ms: e.at_ms }
  for (const f of FIELDS[e.ev as Kind] as string[]) {
    const v = e[f]
    if (typeof v === 'number' && Number.isFinite(v)) out[f] = Math.max(0, Math.round(v))
    else if (typeof v === 'boolean') out[f] = v
    else if (typeof v === 'string') out[f] = v.slice(0, 100)
  }
  return out as TelemetryEvent
}

function save() {
  saving = false
  if (buffer.length) sessionStorage.setItem(storageKey(), JSON.stringify(buffer))
  else sessionStorage.removeItem(storageKey())
}
const saveNow = safe(save)

function saveSoon() {
  if (saving) return
  saving = true
  setTimeout(saveNow, 0)
}

function add(body: Body) {
  if (wanted === false) return
  const e = clean({ ...body, at_ms: Date.now() })
  if (!e) return
  buffer.push(e)
  if (buffer.length > KEEP) buffer.splice(0, buffer.length - KEEP)
  saveSoon()
}

// ---- the link

let socket: WebSocket | null = null // open, whether or not its server takes telemetry
let live = false // its hello announced the capability
let timer: ReturnType<typeof setInterval> | undefined
let lastFlush = -Infinity
let openedAt = 0
let downSince: number | null = null
let failed = 0

function post(m: BackgroundMessage): boolean {
  if (!live || socket?.readyState !== 1) return false
  socket.send(JSON.stringify(m))
  return true
}

function flush() {
  if (!buffer.length || now() - lastFlush < TICK_MS - 1000) return
  const events = buffer.slice(0, PER_FLUSH)
  if (!post({ t: 'telemetry', events })) return
  lastFlush = now()
  buffer.splice(0, events.length)
  saveSoon()
}

const tick = safe(() => {
  expireClicks()
  if (now() - minuteAt >= 60_000 - 1000) endMinute()
  flush()
  ping = { id: ping.id + 1, at: now() }
  if (!post({ t: 'ping', id: ping.id })) ping.at = null
})

function unlink() {
  clearInterval(timer)
  timer = undefined
  socket = null
  live = false
  ping.at = null
}

export const socketOpened = safe((ws: WebSocket) => {
  const back = downSince
  const attempts = failed + 1
  socket = ws
  openedAt = now()
  downSince = null
  failed = 0
  if (back !== null) add({ ev: 'fe.ws_open', down_s: seconds(back), attempts })
})

/** Also called for a connection that never opened. */
export const socketClosed = safe((code: number) => {
  if (!socket) {
    failed++
    downSince ??= now()
    return
  }
  downSince = now()
  if (live) {
    // An answer after the reconnect is the whole table again, not the answer to the click.
    noReply += clicks.filter(isDecision).length
    clicks = []
    if (clickCount || rtts.length) endMinute()
  }
  const open_s = seconds(openedAt)
  unlink()
  add({ ev: 'fe.ws_close', code, open_s, hidden: document.hidden })
})

/** The table is leaving the page. */
export const socketDropped = safe(unlink)

/** A hello, which also comes on an open socket when a spectator takes over a seat. */
export const helloReceived = safe((caps: string[] | undefined) => {
  wanted = !!caps?.includes(CAP)
  live = wanted && !!socket
  if (!wanted) {
    clearInterval(timer)
    timer = undefined
    clicks = []
    buffer = []
    saveSoon()
    return
  }
  if (timer !== undefined) return
  startMinute()
  watchLongTasks()
  timer = setInterval(tick, TICK_MS)
  flush()
})

// ---- the minute: clicks, round trips, a blocked main thread

let minuteAt = 0
let clicks: { type: ClientMessage['t']; at: number; move: Move }[] = [] // sent, not answered yet
let clickCount = 0
let noReply = 0
let clickMs: number[] = []
let ping: { id: number; at: number | null } = { id: 0, at: null }
let rtts: number[] = []
let longMs: number | undefined // undefined where the browser doesn't report long tasks

const percentile = (ms: number[], p: number) => (ms.length ? [...ms].sort((a, b) => a - b)[Math.ceil(p * ms.length) - 1] : undefined)

function startMinute() {
  minuteAt = now()
  clickCount = noReply = 0
  clickMs = []
  rtts = []
  if (longMs !== undefined) longMs = 0
}

function endMinute() {
  add({
    ev: 'fe.min', clicks: clickCount, click_p50_ms: percentile(clickMs, 0.5), click_p95_ms: percentile(clickMs, 0.95),
    no_reply: noReply, rtt_p95_ms: percentile(rtts, 0.95), long_ms: longMs,
  })
  startMinute()
}

const watchLongTasks = safe(() => {
  if (longMs !== undefined || typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return
  new PerformanceObserver(safe((list: PerformanceObserverEntryList) => {
    for (const e of list.getEntries()) longMs = (longMs ?? 0) + e.duration
  })).observe({ type: 'longtask' })
  longMs = 0
})

/** The engine asks something, rather than saying whom it waits for or that it is passing for you. */
const asks = (message: string) => message !== '' && !/^(Waiting for|Yielding until) /.test(message)

const isDecision = (c: { move: Move }) => c.move === 'decision'

function expireClicks() {
  const waiting = clicks.filter((c) => now() - c.at <= NO_REPLY_MS)
  noReply += clicks.filter(isDecision).length - waiting.filter(isDecision).length
  clicks = waiting
}

/** A message the player's action is about to send. */
export const clicked = safe((m: ClientMessage) => {
  const type = m.t
  const move = TIMED[type]
  if (!live || !move || (m.t === 'answer' && m.value == null)) return
  clicks = clicks.filter(isDecision)
  clicks.push({ type, at: now(), move })
  clickCount++
})

/** The store has just applied this message (React hasn't drawn it yet). */
export const applied = safe((m: ServerMessage, turn: number | undefined) => {
  if (m.t === 'state') firstState()
  if (!clicks.length) return
  const all = m.t === 'state' || m.t === 'ask' || (m.t === 'prompt' && asks(m.message)) || (m.t === 'buttons' && (m.ok.enabled || m.cancel.enabled))
  if (!all && !PICK_REPLIES.has(m.t)) return
  expireClicks()
  const waiting: typeof clicks = []
  for (const c of clicks) {
    if (!all && isDecision(c)) {
      waiting.push(c)
      continue
    }
    const ms = now() - c.at
    clickMs.push(ms)
    if (ms > SLOW_MS) add({ ev: 'fe.slow', ms, type: c.type, turn })
  }
  clicks = waiting
})

export const pongReceived = safe((id: number) => {
  if (ping.at === null || id !== ping.id) return
  rtts.push(now() - ping.at)
  ping.at = null
})

// ---- the page: loading and errors

let sawState = false

function firstState() {
  if (sawState) return
  sawState = true
  const state_ms = now()
  const report = safe(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    add({ ev: 'fe.load', load_ms: nav?.loadEventEnd || undefined, state_ms, build, w: innerWidth, h: innerHeight, discord: inDiscord })
  })
  if (document.readyState === 'complete') report()
  else window.addEventListener('load', () => setTimeout(report, 0), { once: true })
}

/** This page's build: the bundle's hashed file name ("index-BNaXmpjo"). */
export const build = /\/assets\/([\w-]+)\.js$/.exec(import.meta.url.split('?')[0])?.[1] ?? 'dev'

const seenErrors = new Set<string>()

/** "index-BNaXmpjo.js:1:2345" for a script of ours. The page's own URL and other sites' scripts have no place. */
function place(url: string, line: string | number, col: string | number): string | undefined {
  if (!URL.canParse(url)) return undefined
  const u = new URL(url)
  if (u.origin !== location.origin) return undefined
  const file = u.pathname.split('/').pop() ?? ''
  return /^[\w.-]{1,60}\.(m?js|tsx?)$/.test(file) ? `${file}:${line}:${col}` : undefined
}

/** Where the stack starts. Its first lines quote the error's message, so only lines that are frames count. */
function topFrame(stack: unknown): string | undefined {
  if (typeof stack !== 'string') return undefined
  for (const line of stack.split('\n')) {
    const m = /^(?:\s*at (?:.*\()?|[^\s@]*@)([a-z-]+:\/\/[^\s()]+):(\d+):(\d+)\)?$/.exec(line)
    if (m) return place(m[1], m[2], m[3])
  }
  return undefined
}

/** Reports an error's class and place, never its message. The same one counts once per page. */
export const errorSeen = safe((error: unknown, from?: { filename: string; lineno: number; colno: number }) => {
  const e = error as { name?: unknown; stack?: unknown } | null | undefined
  const name = typeof e?.name === 'string' && /^([A-Z][A-Za-z]{0,30})?(Error|Exception)$/.test(e.name) ? e.name : 'other'
  const at = topFrame(e?.stack) ?? (from && place(from.filename, from.lineno, from.colno))
  const key = `${name} ${at}`
  if (seenErrors.has(key) || seenErrors.size >= MAX_ERRORS) return
  seenErrors.add(key)
  add({ ev: 'fe.err', name, at, build })
})

export const watchPage = safe(() => {
  window.addEventListener('error', (e) => errorSeen(e.error, e))
  window.addEventListener('unhandledrejection', (e) => errorSeen(e.reason))
  window.addEventListener('pagehide', saveNow)
})
