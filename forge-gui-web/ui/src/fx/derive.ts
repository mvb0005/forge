import type { CardDto, CombatDto, PhaseName, PlayerDto, ServerMessage, StackItemDto } from '../protocol'
import { isCombat } from '../look/phase'
import type { ForgeState } from '../store'
import type { At, FxEvent } from './events'

/** The parts of the store the events come from. */
export type FxState = Pick<ForgeState, 'game' | 'players' | 'cards' | 'stack' | 'combat' | 'prompt' | 'buttons' | 'selectable' | 'highlighted' | 'ask' | 'threat' | 'autopass' | 'reveal' | 'gameOver'>

const mine = (s: FxState, id: number | null | undefined) => id != null && !!s.game?.localPlayerIds.includes(id)
/** You're being asked something: a button or a card or player to click. */
export const asked = (s: Pick<ForgeState, 'buttons' | 'selectable' | 'ask'>) =>
  !!(s.buttons?.ok.enabled || s.buttons?.cancel.enabled || s.selectable.cardIds.size || s.selectable.playerIds?.size || s.ask)

/**
 * What one message changed on the table, in the order cues should tell it: announce, aim, impact, moves, numbers.
 * Pure. It reads only what the message names. A full state (connecting, a rewind, a seek) tells nothing: it isn't news.
 */
export function derive(before: FxState, m: ServerMessage, after: FxState): FxEvent[] {
  switch (m.t) {
    case 'state':
      return m.full || !before.game || !after.game ? [] : ofState(before, m, after)
    case 'prompt':
      // Your attackers and blocks count once you've confirmed them: the question goes away with no new state.
      return combatEvents(before, after)
    case 'buttons':
      return !asked(before) && asked(after) && mine(after, m.playerId) ? [{ e: 'yourMove', player: m.playerId }] : []
    case 'selectables':
      return after.game?.localPlayerIds.length && m.cardIds.length + (m.playerIds?.length ?? 0) && aiming(after) && !(before.selectable.cardIds.size || before.selectable.playerIds?.size) ? [{ e: 'choice' }] : []
    case 'highlight':
      return m.on && aiming(after) ? m.entities.filter((r) => !before.highlighted.has(`${r.kind}:${r.id}`)).map((ref) => ({ e: 'picked', ref })) : []
    case 'ask':
      return before.ask?.id === m.id ? [] : [{ e: 'choice' }]
    case 'threat': {
      if (m.stackId == null || before.threat?.stackId === m.stackId) return []
      const you = m.targeting === 'you' ? after.game?.localPlayerIds[0] ?? null : null
      return m.cardIds?.length || m.targeting ? [{ e: 'threatened', cardIds: m.cardIds ?? [], player: you }] : []
    }
    case 'autopass':
      return m.stopped && m.stopped !== before.autopass.stopped ? [{ e: 'yieldStopped', stackId: m.stackId ?? null }] : []
    case 'reveal':
      return m.cardIds.length && after.reveal !== before.reveal ? [{ e: 'revealed', cardIds: m.cardIds }] : []
    case 'milestone':
      return [{ e: 'milestone', cardId: m.cardId }]
    case 'gameOver': {
      const me = after.game?.localPlayerIds[0]
      return before.gameOver ? [] : [{ e: 'gameOver', won: me == null ? null : after.players[me]?.name === m.winner }]
    }
    default:
      return []
  }
}

/** Choosing targets, as the engine words it. */
const aiming = (s: Pick<FxState, 'prompt'>) => !!s.prompt && !s.prompt.message.startsWith('Priority:') && /\btarget\b/i.test(s.prompt.message)

type StateMessage = Extract<ServerMessage, { t: 'state' }>

function ofState(before: FxState, m: StateMessage, after: FxState): FxEvent[] {
  const out: FxEvent[] = []
  const a = before.game!
  const b = after.game!
  if (m.game) {
    if (b.turn !== a.turn && b.activePlayerId != null) out.push({ e: 'turn', player: b.activePlayerId, yours: mine(after, b.activePlayerId) })
    if (b.phase && b.phase !== a.phase) out.push({ e: 'step', phase: b.phase })
  }
  if (m.stack) out.push(...stackEvents(before.stack, after.stack, after))
  if (m.combat !== undefined || m.game) out.push(...combatEvents(before, after))
  const cards: FxEvent[] = []
  for (const c of m.cards ?? []) cardEvents(before.cards[c.id], c, b.phase, cards)
  for (const id of m.removedCards ?? []) {
    const c = before.cards[id]
    if (c?.zone === 'battlefield') cards.push({ e: 'left', cardId: id, to: c.token ? 'gone' : 'hidden' })
  }
  const players: FxEvent[] = []
  for (const p of m.players ?? []) if (before.players[p.id]) playerEvents(before.players[p.id], p, mine(after, p.id), players)
  // A wound is told before what left because of it, and the totals come last.
  const wounds = cards.filter((x) => x.e === 'damaged')
  return [...out, ...wounds, ...cards.filter((x) => x.e !== 'damaged'), ...players]
}

/** What went onto the stack and what each aims at, oldest first, and what left it. */
export function stackEvents(before: StackItemDto[], after: StackItemDto[], s: Pick<FxState, 'game' | 'cards'>): FxEvent[] {
  if (before === after) return []
  const out: FxEvent[] = []
  const had = new Set(before.map((i) => i.id))
  const has = new Set(after.map((i) => i.id))
  const local = s.game?.localPlayerIds ?? []
  const own = (id: number | null | undefined) => id != null && local.includes(id)
  for (let i = after.length - 1; i >= 0; i--) {
    const item = after[i]
    if (had.has(item.id)) continue
    out.push({ e: item.isTrigger ? 'triggered' : item.isAbility ? 'activated' : 'cast', stackId: item.id, cardId: item.sourceCardId })
    const theirs = !own(item.activatorId)
    for (const id of item.targetStackIds ?? []) out.push({ e: 'targeted', stackId: item.id, to: `stack:${id}`, yours: theirs && own(after.find((x) => x.id === id)?.activatorId) })
    for (const t of item.targets) out.push({ e: 'targeted', stackId: item.id, to: `${t.kind}:${t.id}` as At, yours: theirs && own(t.kind === 'player' ? t.id : s.cards[t.id]?.controllerId) })
  }
  for (const item of before) if (!has.has(item.id)) out.push({ e: 'leftStack', stackId: item.id })
  return out
}

function cardEvents(was: CardDto | undefined, c: CardDto, phase: PhaseName | null, out: FxEvent[]) {
  if (was?.zone !== c.zone) {
    if (c.zone === 'battlefield') out.push({ e: c.token ? 'tokenMade' : c.types.includes('Land') && was?.zone !== 'library' ? 'landPlayed' : 'entered', cardId: c.id })
    else if (was?.zone === 'battlefield') {
      if (c.zone !== 'stack' && c.zone !== 'other') out.push({ e: 'left', cardId: c.id, to: c.zone })
    } else if ((c.zone === 'graveyard' || c.zone === 'exile') && was?.zone !== 'stack') out.push({ e: 'binned', cardId: c.id, to: c.zone })
    return
  }
  if (c.zone !== 'battlefield' || was === c) return
  if (c.damage > was.damage) out.push({ e: 'damaged', cardId: c.id, n: c.damage - was.damage, combat: isCombat(phase) })
  if (c.tapped !== was.tapped) out.push({ e: c.tapped ? 'tapped' : 'untapped', cardId: c.id })
  if (c.faceDown !== was.faceDown || c.name !== was.name) out.push({ e: 'turnedOver', cardId: c.id })
  if (c.attachedToId != null && c.attachedToId !== was.attachedToId) out.push({ e: 'attached', cardId: c.id, to: c.attachedToId })
  const d = total(c.counters) - total(was.counters)
  if (d) out.push({ e: 'counters', cardId: c.id, d })
}

const total = (counters: Record<string, number>) => Object.values(counters).reduce((n, x) => n + x, 0)

function playerEvents(was: PlayerDto, p: PlayerDto, yours: boolean, out: FxEvent[]) {
  const n = Math.min(p.handCount - was.handCount, was.libraryCount - p.libraryCount)
  if (n > 0) out.push({ e: 'drew', player: p.id, n, yours })
  if (p.life !== was.life) out.push({ e: 'life', player: p.id, d: p.life - was.life, yours })
  if (p.poison !== was.poison) out.push({ e: 'poison', player: p.id, d: p.poison - was.poison })
  for (const c of p.commanderDamage ?? []) {
    const d = c.damage - (was.commanderDamage?.find((x) => x.cardId === c.cardId)?.damage ?? 0)
    if (d > 0) out.push({ e: 'commanderDamage', player: p.id, cardId: c.cardId, d })
  }
  if (p.hasLost && !was.hasLost) out.push({ e: 'playerOut', player: p.id })
}

// While you choose attackers or blockers the server sends each click as it is: those aren't declared yet.
const ASKS = { attack: /\bcreatures to attack\b/i, block: /\bcreatures to block\b|\bdeclare blockers for\b/i }
const choosing = (s: FxState, what: keyof typeof ASKS) => ASKS[what].test(s.prompt?.message ?? '')

function combatEvents(before: FxState, after: FxState): FxEvent[] {
  if (before.combat === after.combat && before.prompt === after.prompt) return []
  const out: FxEvent[] = []
  const attackers = (c: CombatDto | null) => new Set(c?.bands.flatMap((b) => b.attackerIds))
  const declared = (s: FxState) => (choosing(s, 'attack') && mine(s, s.game?.activePlayerId) ? new Set<number>() : attackers(s.combat))
  const had = declared(before)
  const has = declared(after)
  const byDefender = new Map<string, Extract<FxEvent, { e: 'attacked' }>>()
  for (const b of after.combat?.bands ?? []) {
    const fresh = b.attackerIds.filter((id) => has.has(id) && !had.has(id))
    if (!fresh.length) continue
    const key = b.defender ? `${b.defender.kind}:${b.defender.id}` : ''
    const at = byDefender.get(key)
    if (at) at.attackerIds.push(...fresh)
    else byDefender.set(key, { e: 'attacked', attackerIds: fresh, defender: b.defender, you: b.defender?.kind === 'player' && mine(after, b.defender.id) })
  }
  out.push(...byDefender.values())
  if (!choosing(after, 'block')) {
    const blocked = new Set(choosing(before, 'block') ? [] : before.combat?.bands.flatMap((b) => b.blockerIds))
    for (const b of after.combat?.bands ?? []) {
      const fresh = b.blockerIds.filter((id) => !blocked.has(id))
      if (fresh.length) out.push({ e: 'blocked', attackerIds: b.attackerIds, blockerIds: fresh })
    }
  }
  if (before.combat?.bands.length && !after.combat?.bands.length && had.size) out.push({ e: 'combatEnded' })
  return out
}
