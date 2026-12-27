import { describe, expect, it } from 'vitest'
import { countersOn, countingDown, splitCounting, timeOn } from './exile'
import { card, player } from './fixtures/factory'

const exiled = (id: number, counters: Record<string, number> = {}, p = {}) => card({ id, name: `Card ${id}`, zone: 'exile', counters, ...p })
const ids = (cards: { id: number }[]) => cards.map((c) => c.id)

describe('exiled cards with counters', () => {
  it('come first, the lowest time count first, and the rest keep their order', () => {
    const { counting, rest } = splitCounting([exiled(1), exiled(2, { time: 10 }), exiled(3), exiled(4, { void: 1 }), exiled(5, { time: 2 }), exiled(6, { void: 3, time: 6 }), exiled(7)])
    expect(ids(counting)).toEqual([5, 6, 2, 4])
    expect(ids(rest)).toEqual([1, 3, 7])
  })

  it('keep their order when the counts are equal', () => {
    expect(ids(splitCounting([exiled(3, { time: 2 }), exiled(1, { time: 2 }), exiled(9, { void: 1 }), exiled(8, { egg: 1 })]).counting)).toEqual([3, 1, 9, 8])
  })

  it('show every kind of counter that is on them, and none that has run out', () => {
    expect(countersOn(exiled(1, { time: 1, void: 2, loyal: 3 }))).toEqual([['time', 1], ['void', 2], ['loyal', 3]])
    expect(countersOn(exiled(1, { time: 0 }))).toEqual([])
    expect(timeOn(exiled(1, { time: 0 }))).toBeNull()
  })

  it('say nothing of a card you can’t see', () => {
    const hidden = exiled(1, { time: 2 }, { hidden: true, faceDown: true, name: '' })
    expect(countersOn(hidden)).toEqual([])
    expect(ids(splitCounting([hidden]).rest)).toEqual([1])
  })

  it('are counting down only with time counters', () => {
    const cards = Object.fromEntries([exiled(1, { time: 4 }), exiled(2, { void: 1 }), exiled(3), exiled(4, { time: 1 })].map((c) => [c.id, c]))
    const p = player({ id: 1, name: 'You' })
    p.zones.exile = [1, 2, 3, 4, 99]
    expect(ids(countingDown(p, cards))).toEqual([4, 1])
  })
})
