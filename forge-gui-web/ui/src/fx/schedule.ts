import { cueFor } from './cues'
import type { Cue, Look, Tone } from './cues/cue'
import type { SoundName } from './audio'
import type { At, FxEvent, FxName } from './events'
import type { Motion } from './settings'

// When each cue plays. Pure: events and the clock in, timed cues out. The table itself never waits for any of this.

/** One update's cues, for as long as they hold each other up. */
export const UPDATE_MS = 600
/** The same when you're being asked something: OK is locked that long anyway (PromptBar SETTLE_MS). */
export const ACTING_MS = 450
/** Cues waiting longer than this are behind the game: the small ones go, the rest are cut to how they end. */
export const BACKLOG_MS = 900
/** Four of a kind at once are a swarm: the first few are decorated, all start within SPREAD_MS, and one label counts them. */
export const SWARM = 4
export const DECORATED = 6
export const SPREAD_MS = 180
const LABEL_MS = 700
/** With reduced motion a cue is a still mark, shown this long. */
export const STILL_MS = 700

export type Shot = {
  name: FxName
  look: Look | 'label'
  tone?: Tone
  at: At[]
  text?: string
  /** ms from now. */
  start: number
  ms: number
  /** Shown whole, without moving. */
  still?: boolean
  sound?: SoundName
  /** How many like events its sound stands for. */
  count: number
}

export type Clock = { now: number; busyUntil: number; last: Partial<Record<FxName, number>> }
export const freshClock = (): Clock => ({ now: 0, busyUntil: 0, last: {} })

export type Context = {
  now: number
  motion: Motion
  hidden?: boolean // the tab is in the background
  acting?: boolean // you're being asked something
  yielding?: boolean // the server passes for you
}

/** The cues of one update, placed after what is still playing. Returns them with the clock for the next update. */
export function schedule(events: FxEvent[], ctx: Context, clock: Clock): { shots: Shot[]; clock: Clock } {
  const { now } = ctx
  if (ctx.hidden || ctx.motion === 'off') return { shots: [], clock: { ...clock, now, busyUntil: now } }
  const wait = Math.max(0, clock.busyUntil - now)
  const behind = wait > BACKLOG_MS
  const big = ctx.acting || ctx.yielding || behind || ctx.motion === 'reduced'
  const last = { ...clock.last }

  // Like events keep together, in the order the first of them came.
  const groups = new Map<FxName, { cue: Cue; events: FxEvent[] }>()
  for (const e of events) {
    const cue = cueFor(e)
    if (big && cue.tier === 'b') continue
    const g = groups.get(e.e)
    if (g) {
      g.events.push(e)
      continue
    }
    if (cue.every && now - (last[e.e] ?? -Infinity) < cue.every) continue
    last[e.e] = now
    groups.set(e.e, { cue, events: [e] })
  }

  const shots: Shot[] = []
  let at = 0
  for (const [name, { cue, events: es }] of groups) {
    const n = es.length
    const shown = n >= SWARM ? es.slice(0, DECORATED) : es
    const gap = n > 1 ? Math.min(45, SPREAD_MS / (shown.length - 1)) : 0
    shown.forEach((e, i) => {
      shots.push({ name, look: cue.look, tone: cue.tone, at: cue.at(e), text: cue.say?.(e), start: at + i * gap, ms: cue.ms, count: i ? 0 : n, ...(i ? {} : { sound: cue.sound }) })
    })
    if (n >= SWARM && cue.look !== 'none' && cue.look !== 'arrow') shots.push({ name, look: 'label', tone: cue.tone, at: shown.flatMap((e) => cue.at(e)), text: `×${n}`, start: at, ms: LABEL_MS, count: 0 })
    at += cue.hold ?? 0
  }

  if (ctx.motion === 'reduced') {
    for (const s of shots) Object.assign(s, { start: 0, ms: STILL_MS, still: true })
    return { shots, clock: { now, busyUntil: now, last } }
  }
  if (ctx.yielding) for (const s of shots) Object.assign(s, { start: s.start / 2, ms: s.ms / 2 })
  // The label lingers: it holds nothing up, so it doesn't count.
  const end = Math.max(0, ...shots.filter((s) => s.look !== 'label').map((s) => s.start + s.ms))
  const limit = ctx.acting ? ACTING_MS : UPDATE_MS
  const k = end > limit ? limit / end : 1
  // Asked something, you see its cues now, beside whatever is still playing.
  const from = ctx.acting ? 0 : Math.min(wait, BACKLOG_MS)
  for (const s of shots) Object.assign(s, { start: from + s.start * k, ms: behind ? 0 : s.ms * k })
  const holds = behind ? 0 : at * k * (ctx.yielding ? 0.5 : 1)
  return { shots, clock: { now, busyUntil: now + from + holds, last } }
}
