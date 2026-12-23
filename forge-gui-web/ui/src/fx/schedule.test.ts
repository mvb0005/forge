import { describe, expect, it } from 'vitest'
import type { FxEvent } from './events'
import { ACTING_MS, freshClock, schedule, SPREAD_MS, STILL_MS, UPDATE_MS, type Context } from './schedule'

const ctx = (p: Partial<Context> = {}): Context => ({ now: 1000, motion: 'full', ...p })
const cast = (stackId: number): FxEvent => ({ e: 'cast', stackId, cardId: null })
const aim = (id: number): FxEvent => ({ e: 'targeted', stackId: 5, to: `card:${id}`, yours: false })
const hit = (id: number): FxEvent => ({ e: 'damaged', cardId: id, n: 1, combat: true })
const dies = (id: number): FxEvent => ({ e: 'left', cardId: id, to: 'graveyard' })
const life: FxEvent = { e: 'life', player: 1, d: -4, yours: true }
const token = (id: number): FxEvent => ({ e: 'tokenMade', cardId: id })
const plan = (events: FxEvent[], c = ctx(), clock = freshClock()) => schedule(events, c, clock)

describe('the order of one update', () => {
  it('a cue that holds makes the next wait; the others overlap', () => {
    const { shots } = plan([cast(5), aim(10), dies(10)])
    expect(shots.map((s) => [s.name, s.start])).toEqual([['cast', 0], ['targeted', 0], ['left', 200]])
  })
  it('all of it fits the update, squeezed when it must', () => {
    const { shots } = plan([aim(10), hit(10), dies(10), life])
    expect(shots.map((s) => s.name)).toEqual(['targeted', 'damaged', 'left', 'life'])
    expect(Math.max(...shots.map((s) => s.start + s.ms))).toBeCloseTo(UPDATE_MS)
  })
  it('the next update starts when this one lets go', () => {
    const first = plan([hit(10)])
    expect(plan([dies(10)], ctx({ now: 1050 }), first.clock).shots[0].start).toBe(150)
    expect(plan([dies(10)], ctx({ now: 1300 }), first.clock).shots[0].start).toBe(0)
  })
})

describe('you come first', () => {
  it('asked something, the small cues go and the rest fit the moment OK is locked', () => {
    const { shots } = plan([aim(10), hit(10), { e: 'counters', cardId: 10, d: 1 }, dies(10), life], ctx({ acting: true }), { ...freshClock(), busyUntil: 1500 })
    expect(shots.map((s) => s.name)).toEqual(['targeted', 'damaged', 'left', 'life'])
    expect(shots[0].start).toBe(0)
    expect(Math.max(...shots.map((s) => s.start + s.ms))).toBeCloseTo(ACTING_MS)
  })
  it('while you yield, the big ones only, at half length', () => {
    const { shots } = plan([dies(10), { e: 'drew', player: 2, n: 1, yours: false }], ctx({ yielding: true }))
    expect(shots.map((s) => [s.name, s.ms])).toEqual([['left', 130]])
  })
  it('more than 900 ms behind, nothing more is acted out', () => {
    const { shots, clock } = plan([dies(10), { e: 'counters', cardId: 1, d: 1 }], ctx(), { ...freshClock(), busyUntil: 2500 })
    expect(shots.map((s) => [s.name, s.ms])).toEqual([['left', 0]])
    expect(clock.busyUntil).toBe(1900) // and it never falls further behind
  })
  it('your move is said once in four seconds', () => {
    const mine: FxEvent = { e: 'yourMove', player: 1 }
    const first = plan([mine])
    expect(first.shots).toHaveLength(1)
    expect(plan([mine], ctx({ now: 3000 }), first.clock).shots).toEqual([])
    expect(plan([mine], ctx({ now: 5001 }), first.clock).shots).toHaveLength(1)
  })
})

describe('a swarm', () => {
  it('thirty tokens: six decorated within the spread, one label, one sound for all', () => {
    const { shots } = plan(Array.from({ length: 30 }, (_, i) => token(i)))
    const rings = shots.filter((s) => s.look === 'ring')
    expect(rings).toHaveLength(6)
    expect(rings[5].start).toBeLessThanOrEqual(SPREAD_MS)
    expect(shots.filter((s) => s.look === 'label').map((s) => s.text)).toEqual(['×30'])
    expect(shots.filter((s) => s.sound).map((s) => s.count)).toEqual([30])
  })
  it('three are just three', () => {
    expect(plan([token(1), token(2), token(3)]).shots.map((s) => s.look)).toEqual(['ring', 'ring', 'ring'])
  })
})

describe('less motion', () => {
  it('reduced: the big ones as still marks, all at once', () => {
    const { shots } = plan([hit(10), { e: 'counters', cardId: 1, d: 1 }, dies(10)], ctx({ motion: 'reduced' }))
    expect(shots.map((s) => [s.name, s.start, s.ms, s.still])).toEqual([['damaged', 0, STILL_MS, true], ['left', 0, STILL_MS, true]])
  })
  it('off, or in a tab nobody sees: nothing', () => {
    expect(plan([hit(10)], ctx({ motion: 'off' })).shots).toEqual([])
    expect(plan([hit(10)], ctx({ hidden: true })).shots).toEqual([])
  })
})
