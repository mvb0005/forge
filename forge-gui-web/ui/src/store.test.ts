import { beforeEach, describe, expect, it } from 'vitest'
import type { CombatDto, GameWire, PhaseName, PlayerDto, ServerMessage } from './protocol'
import { liveThreat, useForge } from './store'

const game = (turn: number, phase: PhaseName, activePlayerId = 2) =>
  ({ turn, phase, activePlayerId, priorityPlayerId: null, localPlayerIds: [1], gameOver: false, winner: null }) as GameWire
const players = (me: number, them = 20) => [{ id: 1, name: 'Matt', life: me }, { id: 2, name: 'AI 1', life: them }] as PlayerDto[]
const attack = (ids: number[]): CombatDto => ({ bands: [{ attackerIds: ids, defender: { kind: 'player', id: 1 }, blockerIds: [], plannedBlockerIds: [] }] })
let seq = 0
const state = (m: Partial<Extract<ServerMessage, { t: 'state' }>>) => useForge.getState().apply({ t: 'state', seq: ++seq, full: false, ...m } as ServerMessage)

describe('combat memo', () => {
  beforeEach(() => {
    useForge.getState().apply({ t: 'state', seq: ++seq, full: true, game: game(4, 'MAIN1'), players: players(20),
      cards: [{ id: 7, name: 'Hill Giant', zone: 'battlefield' }] as never } as ServerMessage)
  })

  it('keeps the life from before combat and who attacked, until something attacks in a later combat', () => {
    state({ game: game(4, 'COMBAT_DECLARE_ATTACKERS'), combat: attack([7]) })
    state({ game: game(4, 'COMBAT_END'), players: players(17) })
    state({ game: game(4, 'MAIN2'), combat: null })
    expect(useForge.getState().combatMemo).toMatchObject({ turn: 4, attackerId: 2, life: { 1: 20, 2: 20 }, ids: [7], names: { 7: 'Hill Giant' } })

    state({ game: game(5, 'COMBAT_BEGIN', 1) }) // a combat with no attacks leaves the recap alone
    state({ game: game(5, 'MAIN2', 1) })
    expect(useForge.getState().combatMemo?.turn).toBe(4)

    state({ game: game(6, 'COMBAT_DECLARE_ATTACKERS'), combat: attack([7]) })
    expect(useForge.getState().combatMemo).toMatchObject({ turn: 6, life: { 1: 17 } })
  })
})

describe('reveals', () => {
  beforeEach(() => {
    useForge.getState().apply({ t: 'state', seq: ++seq, full: true, game: game(3, 'MAIN1'), players: players(20), logReset: true, logAppend: [{ type: 'LAND', message: 'AI 1 played Island' }],
      cards: [{ id: 7, name: 'Hill Giant', zone: 'hand', ownerId: 2, hidden: false }, { id: 8, name: 'Island', zone: 'library', ownerId: 2, hidden: false }] as never } as ServerMessage)
  })

  it('keeps each reveal with its revealer, the cards as revealed, and the log entry before it', () => {
    const { apply } = useForge.getState()
    apply({ t: 'reveal', title: '', cardIds: [7, 8] })
    const r = useForge.getState().reveal!
    expect(r).toMatchObject({ ownerId: 2, cardIds: [7, 8], after: { message: 'AI 1 played Island' } })
    expect(r.cards.map((c) => c.name)).toEqual(['Hill Giant', 'Island'])
    state({ cards: [{ id: 7, name: '', zone: 'hand', ownerId: 2, hidden: true }] as never }) // back to a hidden hand
    expect(useForge.getState().reveals.at(-1)!.cards[0].name).toBe('Hill Giant')

    apply({ t: 'reveal', title: '', cardIds: [7, 8] }) // re-sent after a full state: not a second reveal
    apply({ t: 'reveal', title: 'Looking at cards in AI 1 hand', cardIds: [7, 8] }) // the engine's second word on it
    expect(useForge.getState().reveals.filter((x) => x.cardIds.join() === '7,8')).toHaveLength(1)
    apply({ t: 'reveal', title: 'Matt reveals', cardIds: [8] })
    expect(useForge.getState().reveal!.ownerId).toBe(1) // a player named in the title wins
    apply({ t: 'reveal', title: '', cardIds: [] }) // hidden again
    expect(useForge.getState().reveal).toBeNull()
  })
})

describe('threat', () => {
  it('holds while its stack item is on top, and clears', () => {
    const { apply } = useForge.getState()
    apply({ t: 'threat', stackId: 5, cardIds: [7, 8], targeting: null })
    expect(liveThreat({ threat: useForge.getState().threat, stack: [{ id: 5 } as never] })?.cardIds.has(7)).toBe(true)
    expect(liveThreat({ threat: useForge.getState().threat, stack: [{ id: 6 } as never] })).toBeNull() // something else on top
    apply({ t: 'threat' })
    expect(useForge.getState().threat).toBeNull()
  })
})

describe('state messages', () => {
  const card = (id: number, name = 'Bear') => ({ id, name, zone: 'battlefield', counters: {} }) as never
  const full = (m: object = {}) => useForge.getState().apply({ t: 'state', seq: ++seq, full: true, game: game(2, 'MAIN1'), players: players(20), cards: [card(1), card(2)], ...m } as ServerMessage)
  const s = () => useForge.getState()

  it('a full state replaces everything; a change adds, updates and removes', () => {
    full({ stack: [{ id: 3 }], combat: attack([1]) })
    state({ cards: [card(2, 'Wolf'), card(4)], removedCards: [1] })
    expect(Object.values(s().cards).map((c) => c.name)).toEqual(['Wolf', 'Bear'])
    expect(s().stack).toHaveLength(1) // not mentioned: as it was
    expect(s().combat).not.toBeNull()
    state({ combat: null, stack: [] })
    expect([s().combat, s().stack]).toEqual([null, []])
    full({ cards: [card(9)] })
    expect(Object.keys(s().cards)).toEqual(['9'])
  })

  it('a card sent again unchanged stays the same object, so nothing redraws', () => {
    full()
    const [before, me] = [s().cards[1], s().players[1]]
    state({ cards: [card(1)], players: players(20) })
    expect(s().cards[1]).toBe(before)
    expect(s().players[1]).toBe(me)
    state({ cards: [card(1, 'Wolf')] })
    expect(s().cards[1]).not.toBe(before)
  })

  it('the log grows by what is appended, and never past its limit', () => {
    const lines = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ type: 'LAND', message: `${from + i}` }))
    full({ logReset: true, logAppend: lines(3) })
    state({ logAppend: lines(1, 3) as never })
    expect(s().game!.log.map((l) => l.message)).toEqual(['0', '1', '2', '3'])
    state({ logAppend: lines(500, 4) as never })
    expect(s().game!.log.length).toBe(200)
    expect(s().game!.log.at(-1)!.message).toBe('503')
  })
})

describe('messages around a decision', () => {
  const { apply } = useForge.getState()
  const s = () => useForge.getState()

  it('highlights are switched on and off one by one', () => {
    useForge.setState({ highlighted: new Set() })
    apply({ t: 'highlight', on: true, entities: [{ kind: 'card', id: 7 }, { kind: 'player', id: 2 }] })
    apply({ t: 'highlight', on: false, entities: [{ kind: 'card', id: 7 }] })
    expect([...s().highlighted]).toEqual(['player:2'])
  })

  it('selectables, playable and buttons are replaced whole', () => {
    apply({ t: 'selectables', cardIds: [7, 8], playerIds: [2], min: 1, max: 1 } as ServerMessage)
    apply({ t: 'selectables', cardIds: [9], min: 0, max: 2 } as ServerMessage)
    expect(s().selectable).toEqual({ cardIds: new Set([9]), playerIds: new Set(), min: 0, max: 2 })
  })

  it('the end of the game clears the timer, the threat, the pass ahead and an open undo', () => {
    apply({ t: 'timer', seconds: 10 } as ServerMessage)
    apply({ t: 'threat', stackId: 5, cardIds: [7], targeting: null })
    apply({ t: 'ahead', round: 3, open: true, passed: false })
    s().setUndoOpen(true)
    apply({ t: 'gameOver', winner: 'Ann', summary: '' } as ServerMessage)
    expect(s()).toMatchObject({ respondBy: null, threat: null, ahead: null, undoOpen: false, gameOver: { winner: 'Ann' } })
  })

  it('a new connection starts without the old one’s timer, yield or undo', () => {
    apply({ t: 'timer', seconds: 10 } as ServerMessage)
    apply({ t: 'autopass', yield: { kind: 'turn', label: 'x' }, hold: true } as ServerMessage)
    apply({ t: 'hello', inMatch: true, caps: ['autopass'] } as ServerMessage)
    expect(s()).toMatchObject({ respondBy: null, caps: ['autopass'], autopass: { yield: null, hold: false } })
  })

  it('a new connection forgets what was selectable, lit up or predicted: the server only says what still is', () => {
    apply({ t: 'selectables', cardIds: [9], playerIds: [1], min: 1, max: 2 } as ServerMessage)
    apply({ t: 'highlight', entities: [{ kind: 'card', id: 9 }], on: true } as ServerMessage)
    apply({ t: 'playable', cardIds: [9] } as ServerMessage)
    apply({ t: 'reveal', title: 'Ann reveals', cardIds: [9] } as ServerMessage)
    apply({ t: 'assist', kind: 'blockers', blockers: { mustBlock: [] } } as unknown as ServerMessage)
    apply({ t: 'hello', inMatch: true, caps: [] } as unknown as ServerMessage)
    expect(s()).toMatchObject({ selectable: { cardIds: new Set(), playerIds: new Set(), min: 0, max: 0 }, highlighted: new Set(), playable: new Set(), reveal: null, blockersAssist: null })
    expect(s().reveals.at(-1)?.title).toBe('Ann reveals') // the Timeline keeps it
  })
})
