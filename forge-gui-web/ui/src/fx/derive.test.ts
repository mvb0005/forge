import { beforeEach, describe, expect, it } from 'vitest'
import { FIXTURES } from '../board/fixtures'
import { card, creature, player } from '../board/fixtures/factory'
import type { CardDto, GameWire, PlayerDto, ServerMessage, StackItemDto } from '../protocol'
import { useForge } from '../store'
import { derive } from './derive'
import type { FxEvent } from './events'

// Short message sequences through the real store: what each one tells. You are player 1, the opponent is 2.

const initial = useForge.getState()
const game = (p: Partial<GameWire> = {}): GameWire => ({ turn: 5, phase: 'MAIN1', activePlayerId: 1, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, ...p })
const zones = { hand: [], battlefield: [10, 20], graveyard: [], exile: [], command: [] }
const you = (p: Partial<PlayerDto> = {}) => player({ id: 1, name: 'Ann', isAI: false, handCount: 2, zones, ...p })
const opp = (p: Partial<PlayerDto> = {}) => player({ id: 2, name: 'Ben', handCount: 2, ...p })
const bear = (p: Partial<CardDto> = {}) => ({ ...creature('Bear', '', 'G', 'Bear', 2, 2, ''), id: 10, controllerId: 1, ...p })
const wolf = (p: Partial<CardDto> = {}) => ({ ...creature('Wolf', '', 'G', 'Wolf', 2, 2, ''), id: 20, controllerId: 2, ownerId: 2, ...p })
const item = (id: number, p: Partial<StackItemDto> = {}): StackItemDto => ({ id, sourceCardId: null, activatorId: 2, text: '', isAbility: false, isTrigger: false, targets: [], ...p })
const state = (m: Partial<Extract<ServerMessage, { t: 'state' }>>): ServerMessage => ({ t: 'state', seq: 1, full: false, ...m })
const prompt = (message: string): ServerMessage => ({ t: 'prompt', playerId: 1, message, cardId: null })
const buttons = (enabled: boolean): ServerMessage => ({ t: 'buttons', playerId: 1, ok: { label: 'OK', enabled }, cancel: { label: '', enabled: false }, focusOk: true })

/** What the last of these messages tells. */
function tell(...ms: ServerMessage[]): FxEvent[] {
  let out: FxEvent[] = []
  for (const m of ms) {
    const before = useForge.getState()
    before.apply(m)
    out = derive(before, m, useForge.getState())
  }
  return out
}
beforeEach(() => {
  useForge.setState(initial, true)
  tell(state({ full: true, game: game(), players: [you(), opp()], cards: [bear(), wolf()], stack: [], combat: null }))
})

describe('turn and what needs you', () => {
  it('a new turn, whose it is, and the step', () => {
    expect(tell(state({ game: game({ turn: 6, activePlayerId: 2, phase: 'UPKEEP' }) }))).toEqual([{ e: 'turn', player: 2, yours: false }, { e: 'step', phase: 'UPKEEP' }])
  })
  it('your move once, when the buttons come alive', () => {
    expect(tell(buttons(true))).toEqual([{ e: 'yourMove', player: 1 }])
    expect(tell(buttons(true))).toEqual([])
  })
  it('a dialog, and targets to choose', () => {
    const ask: ServerMessage = { t: 'ask', id: 4, kind: 'option', title: '', message: '', options: [], defaultIndex: 0 }
    expect(tell(ask)).toEqual([{ e: 'choice' }])
    expect(tell(ask)).toEqual([]) // sent again after a reconnect
    expect(tell(prompt('Bolt (3) - Select target creature'), { t: 'selectables', cardIds: [10, 20], min: 1, max: 1 })).toEqual([{ e: 'choice' }])
  })
  it('a threat to your cards or to you, told once', () => {
    const wipe: ServerMessage = { t: 'threat', stackId: 5, cardIds: [10] }
    expect(tell(wipe)).toEqual([{ e: 'threatened', cardIds: [10], player: null }])
    expect(tell(wipe)).toEqual([])
    expect(tell({ t: 'threat', stackId: 6, targeting: 'you' })).toEqual([{ e: 'threatened', cardIds: [], player: 1 }])
    expect(tell({ t: 'threat' })).toEqual([])
  })
  it('a yield that ended early', () => {
    expect(tell({ t: 'autopass', yield: null, hold: false, stopped: 'Ben cast Bolt', stackId: 5 })).toEqual([{ e: 'yieldStopped', stackId: 5 }])
  })
})

describe('the stack', () => {
  it('a spell of theirs at your creature: cast, then what it aims at', () => {
    expect(tell(state({ stack: [item(5, { sourceCardId: 33, targets: [{ kind: 'card', id: 10 }, { kind: 'player', id: 2 }] })] }))).toEqual([
      { e: 'cast', stackId: 5, cardId: 33 },
      { e: 'targeted', stackId: 5, to: 'card:10', yours: true },
      { e: 'targeted', stackId: 5, to: 'player:2', yours: false },
    ])
  })
  it('a counterspell at your spell', () => {
    const shock = item(5, { activatorId: 1 })
    expect(tell(state({ stack: [shock] }), state({ stack: [item(6, { targetStackIds: [5] }), shock] }))).toEqual([{ e: 'cast', stackId: 6, cardId: null }, { e: 'targeted', stackId: 6, to: 'stack:5', yours: true }])
  })
  it('an ability and a trigger, oldest first; what you aim at your own things is no threat', () => {
    expect(tell(state({ stack: [item(7, { isAbility: true, isTrigger: true }), item(6, { isAbility: true, activatorId: 1, targets: [{ kind: 'card', id: 10 }] })] }))).toEqual([
      { e: 'activated', stackId: 6, cardId: null },
      { e: 'targeted', stackId: 6, to: 'card:10', yours: false },
      { e: 'triggered', stackId: 7, cardId: null },
    ])
  })
  it('an item that left', () => {
    expect(tell(state({ stack: [item(5)] }), state({ stack: [] }))).toEqual([{ e: 'leftStack', stackId: 5 }])
  })
  it('a target you picked, not a cost you picked', () => {
    const on: ServerMessage = { t: 'highlight', entities: [{ kind: 'card', id: 20 }], on: true }
    expect(tell(prompt('Sacrifice a creature'), on)).toEqual([])
    expect(tell({ ...on, on: false }, prompt('Bolt (3) - Select target creature'), on)).toEqual([{ e: 'picked', ref: { kind: 'card', id: 20 } }])
    expect(tell(on)).toEqual([])
  })
})

describe('cards that move', () => {
  const land = card({ id: 30, name: 'Forest', types: ['Land'], zone: 'hand' })
  it('a land played, a creature entering, a token', () => {
    expect(tell(state({ cards: [land] }), state({ cards: [{ ...land, zone: 'battlefield' }] }))).toEqual([{ e: 'landPlayed', cardId: 30 }])
    expect(tell(state({ cards: [bear({ id: 31, zone: 'stack' })] }), state({ cards: [bear({ id: 31 })] }))).toEqual([{ e: 'entered', cardId: 31 }])
    expect(tell(state({ cards: [bear({ id: 32, token: true })] }))).toEqual([{ e: 'tokenMade', cardId: 32 }])
  })
  it.each(['graveyard', 'exile', 'hand', 'library'] as const)('from the battlefield to the %s', (zone) => {
    expect(tell(state({ cards: [bear({ zone })] }))).toEqual([{ e: 'left', cardId: 10, to: zone }])
  })
  it('out of sight: a token is gone, a card went to a hand or library', () => {
    expect(tell(state({ removedCards: [20] }))).toEqual([{ e: 'left', cardId: 20, to: 'hidden' }])
    expect(tell(state({ cards: [bear({ id: 32, token: true })] }), state({ removedCards: [32] }))).toEqual([{ e: 'left', cardId: 32, to: 'gone' }])
  })
  it('into a graveyard from elsewhere, but not a spell that resolved', () => {
    expect(tell(state({ cards: [bear({ id: 40, zone: 'graveyard' })] }))).toEqual([{ e: 'binned', cardId: 40, to: 'graveyard' }])
    expect(tell(state({ cards: [bear({ id: 41, zone: 'stack' })] }), state({ cards: [bear({ id: 41, zone: 'graveyard' })] }))).toEqual([])
  })
  it('draws, by count; a card returned to hand is no draw', () => {
    expect(tell(state({ players: [opp({ handCount: 4, libraryCount: 38 })] }))).toEqual([{ e: 'drew', player: 2, n: 2, yours: false }])
    expect(tell(state({ players: [you({ handCount: 3 })] }))).toEqual([])
  })
  it('a reveal, once', () => {
    const r: ServerMessage = { t: 'reveal', title: 'Ben reveals', cardIds: [20] }
    expect(tell(r)).toEqual([{ e: 'revealed', cardIds: [20] }])
    expect(tell(r)).toEqual([])
  })
})

describe('combat', () => {
  const band = (blockerIds: number[] = [], plannedBlockerIds: number[] = []) => ({ bands: [{ attackerIds: [20], defender: { kind: 'player' as const, id: 1 }, blockerIds, plannedBlockerIds }] })
  const theirs = game({ activePlayerId: 2, phase: 'COMBAT_DECLARE_ATTACKERS' })
  it('their attack on you, then your blocks when you confirm them and not click by click', () => {
    expect(tell(state({ game: theirs }), state({ combat: band() }))).toEqual([{ e: 'attacked', attackerIds: [20], defender: { kind: 'player', id: 1 }, you: true }])
    expect(tell(prompt('Select creatures to block Wolf'), state({ combat: band([], [10]) }))).toEqual([])
    expect(tell(state({ combat: band([10]) }))).toEqual([])
    expect(tell(prompt('Waiting for Ben...'))).toEqual([{ e: 'blocked', attackerIds: [20], blockerIds: [10] }])
    expect(tell(state({ combat: null }))).toEqual([{ e: 'combatEnded' }])
  })
  it('your own attack when you confirm it', () => {
    const mine = { bands: [{ attackerIds: [10], defender: { kind: 'player' as const, id: 2 }, blockerIds: [], plannedBlockerIds: [] }] }
    expect(tell(state({ game: game({ phase: 'COMBAT_DECLARE_ATTACKERS' }) }), prompt('Select creatures to attack Ben or select player/card you wish to attack.'), state({ combat: mine }))).toEqual([])
    expect(tell(prompt('Priority: Ann'))).toEqual([{ e: 'attacked', attackerIds: [10], defender: { kind: 'player', id: 2 }, you: false }])
  })
  it('damage before what it killed, and the life last', () => {
    expect(tell(state({ game: theirs }), state({ game: { ...theirs, phase: 'COMBAT_DAMAGE' }, players: [you({ life: 16 })], cards: [bear({ zone: 'graveyard' }), wolf({ damage: 2 })] }))).toEqual([
      { e: 'step', phase: 'COMBAT_DAMAGE' },
      { e: 'damaged', cardId: 20, n: 2, combat: true },
      { e: 'left', cardId: 10, to: 'graveyard' },
      { e: 'life', player: 1, d: -4, yours: true },
    ])
  })
})

describe('what changes on what stays', () => {
  it('counters, tapping, attaching, turning over', () => {
    expect(tell(state({ cards: [bear({ counters: { P1P1: 2 } })] }))).toEqual([{ e: 'counters', cardId: 10, d: 2 }])
    expect(tell(state({ cards: [bear({ counters: { P1P1: 1 }, tapped: true })] }))).toEqual([{ e: 'tapped', cardId: 10 }, { e: 'counters', cardId: 10, d: -1 }])
    expect(tell(state({ cards: [wolf({ attachedToId: 10 })] }))).toEqual([{ e: 'attached', cardId: 20, to: 10 }])
    expect(tell(state({ cards: [wolf({ attachedToId: 10, name: 'Werewolf' })] }))).toEqual([{ e: 'turnedOver', cardId: 20 }])
  })
  it('poison, commander damage, a player out, the end', () => {
    expect(tell(state({ players: [you({ poison: 1, commanderDamage: [{ cardId: 20, damage: 5 }] })] }))).toEqual([{ e: 'poison', player: 1, d: 1 }, { e: 'commanderDamage', player: 1, cardId: 20, d: 5 }])
    expect(tell(state({ players: [opp({ hasLost: true })] }))).toEqual([{ e: 'playerOut', player: 2 }])
    expect(tell({ t: 'gameOver', winner: 'Ann', summary: '' })).toEqual([{ e: 'gameOver', won: true }])
  })
})

describe('silence', () => {
  it('a full state tells nothing: connecting, a rewind and a seek are not news', () => {
    expect(tell(state({ full: true, game: game({ turn: 2 }), players: [you({ life: 3 }), opp()], cards: [bear({ zone: 'graveyard' })], stack: [item(5)] }))).toEqual([])
  })
  it('the same state again', () => {
    expect(tell(state({ game: game(), players: [you(), opp()], cards: [bear(), wolf()] }))).toEqual([])
  })
})

describe('cost', () => {
  it('a one-card change on the 600-card board is well inside the budget', () => {
    useForge.setState({ ...initial, ...FIXTURES.find((f) => f.id === 'commander')!.state() }, true)
    const c = Object.values(useForge.getState().cards).find((x) => x.zone === 'battlefield')!
    const ms: number[] = []
    for (let i = 0; i < 400; i++) {
      const before = useForge.getState()
      const m = state({ cards: [{ ...c, damage: i + 1 }] })
      before.apply(m)
      const after = useForge.getState()
      const t = performance.now()
      derive(before, m, after)
      ms.push(performance.now() - t)
    }
    expect(ms.sort((a, b) => a - b)[380]).toBeLessThan(0.3)
  })
})
