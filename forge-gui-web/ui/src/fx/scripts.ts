import { creature } from '../board/fixtures/factory'
import type { CardDto, CombatDto, GameWire, PlayerDto, ServerMessage, StackItemDto } from '../protocol'
import type { ForgeState } from '../store'
import type { FxName } from './events'

// For /?fx: the messages that make each event happen on a fixture board, `n` times over where it can.

type Script = (s: ForgeState, n: number) => ServerMessage[]
const state = (m: Partial<Extract<ServerMessage, { t: 'state' }>>): ServerMessage => ({ t: 'state', seq: 0, full: false, ...m })
const game = (s: ForgeState, p: Partial<GameWire>): ServerMessage => state({ game: { ...s.game!, ...p } })
const me = (s: ForgeState) => s.players[s.game!.localPlayerIds[0]]
const foe = (s: ForgeState) => Object.values(s.players).find((p) => p !== me(s))!
const field = (s: ForgeState, p: PlayerDto) => p.zones.battlefield.map((id) => s.cards[id]).filter((c): c is CardDto => !!c)
const creatures = (s: ForgeState, p: PlayerDto) => field(s, p).filter((c) => c.types.includes('Creature'))
const seat = (p: PlayerDto, x: Partial<PlayerDto>): ServerMessage => state({ players: [{ ...p, ...x }] })
const prompt = (message: string): ServerMessage => ({ t: 'prompt', playerId: 1, message, cardId: null })
const buttons = (enabled: boolean): ServerMessage => ({ t: 'buttons', playerId: 1, ok: { label: 'OK', enabled }, cancel: { label: 'Cancel', enabled: false }, focusOk: true })

/** A board on which nobody asks you anything: being asked would drop the small cues. */
export const unasked = (s: Partial<ForgeState>): Partial<ForgeState> => ({ ...s, prompt: null, buttons: null, ask: null, highlighted: new Set(), playable: new Set(), selectable: { cardIds: new Set(), min: 0, max: 0 } })

let fresh = 90000
function onStack(s: ForgeState, n: number, p: Partial<StackItemDto>): ServerMessage[] {
  const source = field(s, foe(s))[0]
  const items = Array.from({ length: n }, (): StackItemDto => ({ id: ++fresh, sourceCardId: source.id, activatorId: foe(s).id, text: source.text, isAbility: false, isTrigger: false, targets: [], ...p }))
  return [state({ stack: [...items, ...s.stack] })]
}
/** Your first n creatures leave for a zone. */
const leave = (s: ForgeState, n: number, zone: 'graveyard' | 'exile') => {
  const gone = creatures(s, me(s)).slice(0, n)
  const z = me(s).zones
  return [state({ cards: gone.map((c) => ({ ...c, zone })), players: [{ ...me(s), zones: { ...z, battlefield: z.battlefield.filter((id) => !gone.some((c) => c.id === id)), [zone]: [...z[zone], ...gone.map((c) => c.id)] } }] })]
}
const arrive = (s: ForgeState, n: number, p: Partial<CardDto>) => {
  const made = Array.from({ length: n }, () => ({ ...creature('Bear', '{1}{G}', 'G', 'Bear', 2, 2, ''), id: ++fresh, ownerId: me(s).id, controllerId: me(s).id, ...p }))
  const z = me(s).zones
  return [state({ cards: made, players: [{ ...me(s), zones: { ...z, battlefield: [...z.battlefield, ...made.map((c) => c.id)] } }] })]
}
const attack = (s: ForgeState, n: number): CombatDto => ({ bands: creatures(s, foe(s)).slice(0, n).map((c) => ({ attackerIds: [c.id], defender: { kind: 'player', id: me(s).id }, blockerIds: [], plannedBlockerIds: [] })) })
const attacking = (s: ForgeState, n: number): ServerMessage[] => [state({ combat: null }), game(s, { phase: 'COMBAT_DECLARE_ATTACKERS', activePlayerId: foe(s).id }), state({ combat: attack(s, n) })]
const each = (s: ForgeState, n: number, f: (c: CardDto) => Partial<CardDto>) => [state({ cards: creatures(s, me(s)).slice(0, n).map((c) => ({ ...c, ...f(c) })) })]

export const SCRIPTS: { [K in FxName]: Script } = {
  turn: (s) => [game(s, { turn: s.game!.turn + 1, activePlayerId: foe(s).id })],
  step: (s) => [game(s, { phase: 'END_OF_TURN' })],
  yourMove: () => [buttons(false), buttons(true)],
  choice: () => [prompt('Select target creature'), { t: 'selectables', cardIds: [], min: 0, max: 0 }, { t: 'selectables', cardIds: [1], min: 1, max: 1 }],
  threatened: (s, n) => [{ t: 'threat' }, { t: 'threat', stackId: s.stack[0]?.id ?? 1, cardIds: creatures(s, me(s)).slice(0, n).map((c) => c.id), targeting: 'you' }],
  yieldStopped: (s) => [{ t: 'autopass', yield: null, hold: false }, { t: 'autopass', yield: null, hold: false, stopped: 'Forge AI cast something', stackId: s.stack[0]?.id }],
  picked: (s, n) => [{ t: 'highlight', entities: [...s.highlighted].map((k) => ({ kind: k.split(':')[0] as 'card', id: Number(k.split(':')[1]) })), on: false }, prompt('Select target creature'), { t: 'highlight', entities: creatures(s, foe(s)).slice(0, n).map((c) => ({ kind: 'card', id: c.id })), on: true }],
  cast: (s, n) => onStack(s, n, {}),
  activated: (s, n) => onStack(s, n, { isAbility: true }),
  triggered: (s, n) => onStack(s, n, { isAbility: true, isTrigger: true }),
  targeted: (s, n) => onStack(s, 1, { targets: [...creatures(s, me(s)).slice(0, n).map((c) => ({ kind: 'card' as const, id: c.id })), ...(n > 1 ? [{ kind: 'player' as const, id: me(s).id }] : [])] }),
  leftStack: (s) => [...onStack(s, 1, {}), state({ stack: [] })],
  drew: (s, n) => [seat(foe(s), { handCount: foe(s).handCount + n, libraryCount: foe(s).libraryCount - n })],
  landPlayed: (s) => arrive(s, 1, { name: 'Forest', types: ['Land'], typeLine: 'Basic Land — Forest', power: null, toughness: null }),
  entered: (s, n) => arrive(s, n, {}),
  tokenMade: (s, n) => arrive(s, n, { token: true }),
  left: (s, n) => leave(s, n, 'graveyard'),
  binned: (s) => arrive(s, 1, { zone: 'graveyard' }).map((m) => ({ ...m, players: undefined }) as ServerMessage),
  revealed: (s) => [{ t: 'reveal', title: `${foe(s).name} reveals`, cardIds: field(s, foe(s)).slice(0, 3).map((c) => c.id) }],
  attacked: attacking,
  blocked: (s, n) => [...attacking(s, 1), state({ combat: { bands: [{ ...attack(s, 1).bands[0], blockerIds: creatures(s, me(s)).slice(0, n).map((c) => c.id) }] } })],
  combatEnded: (s) => [...attacking(s, 1), state({ combat: null })],
  damaged: (s, n) => each(s, n, (c) => ({ damage: c.damage + 3 })),
  life: (s, n) => [seat(me(s), { life: me(s).life - 4 * n })],
  poison: (s) => [seat(me(s), { poison: me(s).poison + 1 })],
  commanderDamage: (s) => [seat(me(s), { commanderDamage: [{ cardId: creatures(s, foe(s))[0].id, damage: 6 }] })],
  counters: (s, n) => each(s, n, (c) => ({ counters: { ...c.counters, P1P1: (c.counters.P1P1 ?? 0) + 1 } })),
  attached: (s) => { const [a, b] = creatures(s, me(s)).filter((c) => c.attachedToId == null); return [state({ cards: [{ ...a, attachedToId: b.id }] })] },
  tapped: (s, n) => [...each(s, n, () => ({ tapped: false })), ...each(s, n, () => ({ tapped: true }))],
  untapped: (s, n) => [...each(s, n, () => ({ tapped: true })), ...each(s, n, () => ({ tapped: false }))],
  turnedOver: (s, n) => each(s, n, (c) => ({ name: `${c.name} (night)` })),
  playerOut: (s) => [seat(foe(s), { hasLost: true })],
  gameOver: (s) => [{ t: 'gameOver', winner: me(s).name, summary: '' }],
  milestone: (s) => { const c = creatures(s, me(s))[0]; return [{ t: 'milestone', seat: 0, cardId: c.id, card: c.name, stat: 'damage', value: 50 }] },
}
