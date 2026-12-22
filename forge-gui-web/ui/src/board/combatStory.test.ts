import { describe, expect, it } from 'vitest'
import type { CardDto, CombatAssist, CombatDto, PhaseName, PlayerDto } from '../protocol'
import { combatStory, type CombatMemo } from './combatStory'

const player = (id: number, name: string, life: number) => ({ id, name, life }) as PlayerDto
const card = (id: number, name: string, zone: CardDto['zone'] = 'battlefield') => ({ id, name, zone }) as CardDto
const cards = { 10: card(10, 'Serra Angel'), 11: card(11, 'Hill Giant'), 20: card(20, 'Grizzly Bears') }
const players = { 1: player(1, 'Matt', 20), 2: player(2, 'AI 1', 20) }
const attack: CombatDto = { bands: [{ attackerIds: [10, 11], defender: { kind: 'player', id: 1 }, blockerIds: [], plannedBlockerIds: [] }] }
const base = { turn: 4, activeId: 2, localIds: [1], players, cards, memo: null }

describe('combatStory', () => {
  it('says who attacks whom and what gets through if nothing blocks', () => {
    const assist: CombatAssist = { attackers: [], blockers: [], players: [{ id: 1, lifeAfter: 13, poisonAfter: 0, lethal: false }] }
    const s = combatStory({ ...base, phase: 'COMBAT_DECLARE_ATTACKERS', combat: attack, assist })!
    expect(s.steps.map((x) => x.state)).toEqual(['now', 'next', 'next'])
    expect(s.lines).toEqual(['AI 1 attacks you with 2 creatures', 'You: 20 → 13 if unblocked'])
  })

  it('says how many are blocked and what would die, from the engine', () => {
    const blocked: CombatDto = { bands: [{ ...attack.bands[0], attackerIds: [11], blockerIds: [20] }, { ...attack.bands[0], attackerIds: [10] }] }
    const assist: CombatAssist = { attackers: [{ id: 11, dies: false, damage: 0 }], blockers: [{ id: 20, dies: true }], players: [{ id: 1, lifeAfter: 16, poisonAfter: 0, lethal: false }] }
    const s = combatStory({ ...base, phase: 'COMBAT_DECLARE_BLOCKERS', combat: blocked, assist })!
    expect(s.steps.map((x) => x.state)).toEqual(['done', 'now', 'next'])
    expect(s.lines).toEqual(['AI 1 attacks you with 2 creatures', 'You block 1 of 2', 'You: 20 → 16', 'Would die: Grizzly Bears'])
  })

  it('recaps what happened after damage: life since combat began and who died', () => {
    const memo: CombatMemo = { turn: 4, attackerId: 2, life: { 1: 20, 2: 20 }, ids: [10, 11, 20], names: { 10: 'Serra Angel', 11: 'Hill Giant', 20: 'Grizzly Bears' } }
    const after = { ...base, players: { ...players, 1: player(1, 'Matt', 16) }, cards: { ...cards, 20: card(20, 'Grizzly Bears', 'graveyard') }, memo }
    expect(combatStory({ ...after, phase: 'COMBAT_END', combat: attack, assist: null })!.lines).toEqual(['Damage dealt', 'You: 20 → 16', 'Died: Grizzly Bears'])
    const later = combatStory({ ...after, phase: 'MAIN2', combat: null, assist: null })!
    expect(later.over).toBe(true)
    expect(later.lines[0]).toBe('Last combat')
    // on the defender's own turn, until the next combat begins
    expect(combatStory({ ...after, turn: 5, activeId: 1, phase: 'MAIN1', combat: null, assist: null })!.lines[0]).toBe('Last combat · AI 1’s turn')
  })

  it('says a name once, with how many', () => {
    const swarm = Object.fromEntries([30, 31, 32, 33].map((id) => [id, card(id, 'Scute Swarm', 'graveyard')]))
    const memo: CombatMemo = { turn: 4, attackerId: 2, life: { 1: 20, 2: 20 }, ids: [30, 11, 31, 32, 33], names: {} }
    const dead = { ...cards, ...swarm, 11: card(11, 'Hill Giant', 'graveyard') }
    expect(combatStory({ ...base, phase: 'COMBAT_END', combat: attack, assist: null, memo, cards: dead })!.lines).toContain('Died: Scute Swarm ×4 and Hill Giant')
  })

  it('names both sides when you only watch', () => {
    const pod = { ...base, players: { ...players, 3: player(3, 'AI 2', 20) } }
    const fight: CombatDto = { bands: [{ attackerIds: [10], defender: { kind: 'player', id: 3 }, blockerIds: [], plannedBlockerIds: [] }] }
    const assist: CombatAssist = { attackers: [], blockers: [], players: [{ id: 3, lifeAfter: 16, poisonAfter: 0, lethal: false }] }
    expect(combatStory({ ...pod, phase: 'COMBAT_DECLARE_ATTACKERS', combat: fight, assist })!.lines).toEqual(['AI 1 attacks AI 2 with 1 creature', 'AI 2: 20 → 16 if unblocked'])
  })

  it('says whose choice it is before attackers are declared', () => {
    expect(combatStory({ ...base, phase: 'COMBAT_DECLARE_ATTACKERS', combat: null, assist: null })!.lines).toEqual(['AI 1 is choosing attackers'])
    expect(combatStory({ ...base, activeId: 1, phase: 'COMBAT_DECLARE_ATTACKERS', combat: null, assist: null })!.lines).toEqual(['Choose attackers'])
  })

  // One combat, state by state, as the server sends it. The memo is the store's: the same object from blocks on.
  const memo = (): CombatMemo => ({ turn: 4, attackerId: 2, life: { 1: 20, 2: 20 }, ids: [10, 11, 20], names: { 10: 'Serra Angel', 11: 'Hill Giant', 20: 'Grizzly Bears' } })
  const blocks: CombatDto = { bands: [{ ...attack.bands[0], attackerIds: [11], blockerIds: [20] }, { ...attack.bands[0], attackerIds: [10] }] }
  const hurt = { ...players, 1: player(1, 'Matt', 16) }
  const bearsDied = { ...cards, 20: card(20, 'Grizzly Bears', 'graveyard') }
  const lines = (m: CombatMemo, x: Partial<Parameters<typeof combatStory>[0]> & { phase: PhaseName }) => combatStory({ ...base, combat: blocks, assist: null, memo: m, ...x })!.lines

  it('keeps the recap as it was when combat ended, whatever happens later', () => {
    for (const seenTheEnd of [true, false]) {
      const m = memo()
      lines(m, { phase: 'COMBAT_DECLARE_BLOCKERS' })
      lines(m, { phase: 'COMBAT_DAMAGE', players: hurt, cards: bearsDied })
      if (seenTheEnd) lines(m, { phase: 'COMBAT_END', players: hurt, cards: bearsDied })
      const recap = ['You: 20 → 16', 'Died: Grizzly Bears']
      expect(lines(m, { phase: 'MAIN2', combat: null, players: hurt, cards: bearsDied })).toEqual(['Last combat', ...recap])
      // the Angel is exiled and someone gains life in the second main phase
      const later = { players: { 1: player(1, 'Matt', 19), 2: player(2, 'AI 1', 23) }, cards: { ...bearsDied, 10: card(10, 'Serra Angel', 'exile') } }
      expect(lines(m, { phase: 'MAIN2', combat: null, ...later })).toEqual(['Last combat', ...recap])
      expect(lines(m, { phase: 'MAIN1', turn: 5, activeId: 1, combat: null, ...later })).toEqual(['Last combat · AI 1’s turn', ...recap])
      // a combat without attacks on the next turn doesn't touch it either
      expect(lines(m, { phase: 'COMBAT_END', turn: 5, activeId: 1, combat: null, ...later })).toEqual(['No attacks'])
      expect(lines(m, { phase: 'MAIN2', turn: 5, activeId: 1, combat: null, ...later })).toEqual(['Last combat · AI 1’s turn', ...recap])
    }
  })

  it('recaps a second combat in the same turn anew', () => {
    const m = memo()
    lines(m, { phase: 'COMBAT_END', players: hurt })
    lines(m, { phase: 'MAIN2', combat: null, players: hurt })
    lines(m, { phase: 'COMBAT_DECLARE_ATTACKERS', combat: attack, players: hurt })
    const twice = { ...players, 1: player(1, 'Matt', 9) }
    lines(m, { phase: 'COMBAT_END', combat: attack, players: twice })
    expect(lines(m, { phase: 'MAIN2', combat: null, players: twice })).toEqual(['Last combat', 'You: 20 → 9', 'No creatures died'])
  })

  it('says damage is being assigned until some has been dealt', () => {
    const m = memo()
    // an attack trigger took a life before any damage
    const pinged = { ...players, 1: player(1, 'Matt', 19) }
    lines(m, { phase: 'COMBAT_DECLARE_BLOCKERS', players: pinged })
    expect(lines(m, { phase: 'COMBAT_FIRST_STRIKE_DAMAGE', players: pinged })).toEqual(['Assigning damage'])
    expect(lines(m, { phase: 'COMBAT_DAMAGE', players: pinged })).toEqual(['Assigning damage'])
    // damage that only marks a creature is damage dealt
    const marked = { ...cards, 11: { ...cards[11], damage: 2 } }
    expect(lines(m, { phase: 'COMBAT_DAMAGE', players: pinged, cards: marked })).toEqual(['Damage dealt', 'You: 20 → 19', 'No creatures died'])
    // and a combat that dealt none says so once it's over
    expect(lines(m, { phase: 'COMBAT_END' })).toEqual(['Damage dealt', 'No one lost life', 'No creatures died'])
  })

  it('says so too when the damage step is the first thing seen', () => {
    expect(lines(memo(), { phase: 'COMBAT_DAMAGE' })).toEqual(['Assigning damage'])
    expect(lines(memo(), { phase: 'COMBAT_DAMAGE', players: hurt })).toEqual(['Damage dealt', 'You: 20 → 16', 'No creatures died'])
  })
})
