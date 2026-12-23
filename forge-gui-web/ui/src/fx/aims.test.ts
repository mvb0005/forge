import { describe, expect, it } from 'vitest'
import { creature } from '../board/fixtures/factory'
import type { CardDto, EntityRef, GameDto, StackItemDto } from '../protocol'
import { aimsOf, aiming, fightLines } from './aims'

// You are player 1. Card 10 is yours, 20 theirs; 30 is what you cast.
const card = (id: number, controllerId: number, zone: CardDto['zone'] = 'battlefield') => ({ ...creature(`C${id}`, '', '', '', 1, 1, ''), id, controllerId, zone })
const item = (id: number, activatorId: number, p: Partial<StackItemDto> = {}): StackItemDto => ({ id, sourceCardId: null, activatorId, text: '', isAbility: false, isTrigger: false, targets: [], ...p })
const c = (id: number): EntityRef => ({ kind: 'card', id })
const table = (p: Partial<Parameters<typeof aimsOf>[0]> = {}) => ({
  game: { localPlayerIds: [1] } as GameDto, cards: { 10: card(10, 1), 20: card(20, 2) } as Record<number, CardDto>, stack: [] as StackItemDto[],
  prompt: null, highlighted: new Set<string>(), selectable: { cardIds: new Set<number>(), min: 0, max: 0 }, ...p,
})
const ask = (message: string, cardId: number | null = 30) => ({ playerId: 1, message, cardId })
const bolt = card(30, 1, 'stack')

describe('while you choose', () => {
  it('from the spell you cast to what is picked, and to the legal target you point at', () => {
    const s = table({ prompt: ask('Bolt (30) - Bolt deals 3 damage.\n\nSelect any target'), highlighted: new Set(['card:20']) })
    s.cards[30] = bolt
    expect(aimsOf(s, { kind: 'player', id: 2 })).toEqual([
      { key: '30>card:20', from: 'casting:30', to: 'card:20', threat: false },
      { key: '30>player:2', from: 'casting:30', to: 'player:2', threat: false, pointed: true },
    ])
    expect(aimsOf(s, c(20)).map((a) => a.pointed)).toEqual([undefined]) // already picked
  })
  it('still while you pay, and under the same key once it is on the stack', () => {
    const s = table({ prompt: ask('Pay Mana Cost: {R}'), highlighted: new Set(['card:20']) })
    s.cards[30] = bolt
    const [paying] = aimsOf(s, null)
    const [cast] = aimsOf({ ...s, stack: [item(5, 1, { sourceCardId: 30, targets: [c(20)] })] }, null)
    expect(paying).toMatchObject({ from: 'casting:30' })
    expect(cast).toMatchObject({ from: 'stack:5', key: paying.key })
  })
  it('an ability aims from its permanent, until it is on the stack itself', () => {
    const s = table({ prompt: ask('Select any target', 10), highlighted: new Set(['card:20', 'card:10']) })
    expect(aimsOf(s, null)).toEqual([{ key: '10>card:20', from: 'card:10', to: 'card:20', threat: false }])
    expect(aimsOf({ ...s, stack: [item(5, 1, { sourceCardId: 10, targets: [c(20)] })] }, null).map((a) => a.from)).toEqual(['stack:5'])
  })
  it('not for a cost, a combat choice or a priority prompt', () => {
    for (const m of ['Sacrifice a creature', 'Select creatures to block C20', 'Discard 1 card', 'Priority: You\nStack: Bolt (Targeting: C10)']) {
      expect(aiming(m)).toBe(false)
      expect(aimsOf(table({ prompt: ask(m, 10), highlighted: new Set(['card:20']) }), c(20))).toEqual([])
    }
  })
  it('nothing is left once the spell is gone, though the engine leaves its question standing', () => {
    const s = table({ prompt: ask('Pay Mana Cost: {R}'), highlighted: new Set(['card:20']) })
    s.cards[30] = card(30, 1, 'graveyard')
    expect(aimsOf(s, null)).toEqual([])
  })
})

describe('on the stack', () => {
  it('every item at its targets, a counterspell at the spell; theirs at yours is a threat', () => {
    const s = table({ stack: [item(6, 2, { sourceCardId: 40, targetStackIds: [5] }), item(5, 1, { sourceCardId: 30, targets: [c(20), { kind: 'player', id: 2 }] })] })
    expect(aimsOf(s, null).map((a) => [a.from, a.to, a.threat])).toEqual([['stack:5', 'card:20', false], ['stack:5', 'player:2', false], ['stack:6', 'stack:5', true]])
    expect(aimsOf(table({ stack: [item(6, 2, { targets: [c(10), c(20), { kind: 'player', id: 1 }] })] }), null).map((a) => a.threat)).toEqual([true, false, true])
  })
  it('the same ability twice at one target is two arrows; one item naming it twice is one', () => {
    const two = [item(6, 2, { sourceCardId: 20, targets: [c(10)] }), item(5, 2, { sourceCardId: 20, targets: [c(10), c(10)] })]
    expect(aimsOf(table({ stack: two }), null).map((a) => a.key)).toEqual(['20>card:10', '20>card:10#6'])
  })
})

describe('combat', () => {
  const band = (defender: EntityRef, p = {}) => ({ bands: [{ attackerIds: [20, 21], defender, blockerIds: [], plannedBlockerIds: [], ...p }] })
  const lines = (combat: Parameters<typeof fightLines>[0], fights: number[] = []) => fightLines(combat, 1, (p) => fights.includes(p), (id) => (id < 20 ? 1 : 2)).map((l) => `${l.kind} ${l.from}>${l.to.kind}:${l.to.id}`)
  it('an attack elsewhere has its arrows until its attackers stand in the fight', () => {
    expect(lines(band({ kind: 'player', id: 3 }))).toEqual(['attack 20>player:3', 'attack 21>player:3'])
    expect(lines(band({ kind: 'player', id: 3 }), [3])).toEqual([])
    expect(lines(band(c(10)))).toEqual(['attack 20>card:10', 'attack 21>card:10'])
    expect(lines(band(c(10)), [1])).toEqual([]) // your planeswalker: the fight's tag names it
  })
  it('one attacker in the fight and one not: only the other has its arrow', () => {
    expect(fightLines(band({ kind: 'player', id: 3 }), 1, (_, a) => a === 20, () => 2).map((l) => l.from)).toEqual([21])
  })
  it('never one at you; blockers, planned or declared, once each', () => {
    expect(lines(band({ kind: 'player', id: 1 }, { attackerIds: [20], blockerIds: [10], plannedBlockerIds: [10, 11] }))).toEqual(['block 10>card:20', 'block 11>card:20'])
  })
})
