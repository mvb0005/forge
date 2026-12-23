import { splitPrompt } from '../board/situation'
import type { CombatDto, EntityRef, StackItemDto } from '../protocol'
import type { ForgeState } from '../store'
import type { At } from './events'

// What aims at what, from the store alone: the arrows (board/Arrows.tsx) only find the places. Whatever isn't in these
// lists any more isn't drawn any more.

export type Aim = {
  /** The same for a spell while it's being cast and once it's on the stack, so its arrow stays put. */
  key: string
  from: At | `casting:${number}`
  to: At
  stackId?: number
  /** Someone else's, at you or something of yours. */
  threat: boolean
  /** Not chosen yet: the legal target under the pointer. */
  pointed?: boolean
}

type AimState = Pick<ForgeState, 'game' | 'cards' | 'stack' | 'prompt' | 'highlighted' | 'selectable'>

/** The engine asks for targets, or for the mana after them. It marks cards picked to pay other costs the same way. */
const AIMING = /^Pay Mana Cost|\btargets?\b/i
export function aiming(message: string | undefined): boolean {
  return !!message && !message.startsWith('Priority:') && AIMING.test(splitPrompt(message).instruction)
}

/**
 * What you're casting or activating, before it's a stack item: a card of yours in the stack zone that no item comes
 * from (the same rule as the stack's casting row), else the permanent the prompt is about.
 */
export function castingFrom(s: Pick<AimState, 'game' | 'cards' | 'stack' | 'prompt'>): `casting:${number}` | `card:${number}` | null {
  if (!aiming(s.prompt?.message)) return null
  const mine = s.game?.localPlayerIds
  const id = s.prompt?.cardId
  if (!mine?.length || s.stack.some((i) => i.sourceCardId === id && id != null)) return null
  const waiting = (cid: number) => s.cards[cid]?.zone === 'stack' && mine.includes(s.cards[cid].controllerId) && !s.stack.some((i) => i.sourceCardId === cid)
  if (id != null && waiting(id)) return `casting:${id}`
  for (const cid in s.cards) if (waiting(Number(cid))) return `casting:${Number(cid)}`
  const c = id != null ? s.cards[id] : undefined
  return c && c.zone === 'battlefield' ? `card:${c.id}` : null
}

export function aimsOf(s: AimState, pointed: EntityRef | null, casting = castingFrom(s)): Aim[] {
  const out: Aim[] = []
  const used = new Set<string>()
  const local = s.game?.localPlayerIds ?? []
  const owns = (t: EntityRef) => local.includes(t.kind === 'player' ? t.id : s.cards[t.id]?.controllerId ?? -1)
  const add = (source: number | string, a: Omit<Aim, 'key'>) => {
    let key = `${source}>${a.to}`
    if (used.has(key)) key += `#${a.stackId}` // the same ability twice
    used.add(key)
    out.push({ key, ...a })
  }
  for (let i = s.stack.length - 1; i >= 0; i--) {
    const item: StackItemDto = s.stack[i]
    const theirs = !local.includes(item.activatorId ?? -1)
    const source = item.sourceCardId ?? `s${item.id}`
    const from: At = `stack:${item.id}`
    for (const id of item.targetStackIds ?? []) add(source, { from, to: `stack:${id}`, stackId: item.id, threat: theirs && local.includes(s.stack.find((x) => x.id === id)?.activatorId ?? -1) })
    for (const t of new Map(item.targets.map((t) => [`${t.kind}:${t.id}`, t])).values()) add(source, { from, to: `${t.kind}:${t.id}`, stackId: item.id, threat: theirs && owns(t) })
  }
  if (!casting) return out
  const id = Number(casting.split(':')[1])
  for (const k of s.highlighted) if (k !== `card:${id}`) add(id, { from: casting, to: k as At, threat: false })
  if (pointed && !s.highlighted.has(`${pointed.kind}:${pointed.id}`) && `${pointed.kind}:${pointed.id}` !== `card:${id}`) add(id, { from: casting, to: `${pointed.kind}:${pointed.id}`, threat: false, pointed: true })
  return out
}

/** A line of the combat: who attacks or blocks whom. */
export type FightLine = { kind: 'attack' | 'block'; from: number; to: EntityRef }

/**
 * An attack on you is told by its lane and block slot; so is any attack whose attacker already stands in its
 * defender's fight (`inFight`: does this attacker stand in that player's?), tagged with the planeswalker it goes for.
 */
export function fightLines(combat: CombatDto | null, me: number | undefined, inFight: (player: number, attacker: number) => boolean, controllerOf: (card: number) => number | undefined): FightLine[] {
  const out: FightLine[] = []
  for (const band of combat?.bands ?? []) {
    const d = band.defender
    const owner = d?.kind === 'card' ? controllerOf(d.id) : d?.id
    if (d && !(d.kind === 'player' && d.id === me) ) for (const from of band.attackerIds) if (owner == null || !inFight(owner, from)) out.push({ kind: 'attack', from, to: d })
    for (const from of new Set([...band.blockerIds, ...band.plannedBlockerIds])) for (const id of band.attackerIds) out.push({ kind: 'block', from, to: { kind: 'card', id } })
  }
  return out
}
