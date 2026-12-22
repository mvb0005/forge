import type { ForgeState } from '../../store'
import type { CombatDto } from '../../protocol'
import { attach, basic, buildTable, creature, many, player, spell } from './factory'

/** Token fights, to see how identical attackers and blockers are drawn while you declare blockers.
 *  `attackers` identical 3/3 Beasts attack you and `per` identical 1/1 Soldiers of yours block each of the
 *  first `blocked` of them. `opponents`: 1 for a duel, 3 for a pod. */
export function tokenBlocks({ attackers, blocked, per, opponents }: { attackers: number; blocked: number; per: number; opponents: number }): Partial<ForgeState> {
  const beasts = many(attackers, () => creature('Beast', '', 'G', 'Beast', 3, 3, '', [], { token: true, tapped: true }))
  const soldiers = many(blocked * per + 4, () => creature('Soldier', '', 'W', 'Soldier', 1, 1, '', [], { token: true }))
  const t = buildTable([
    {
      player: player({ id: 1, name: 'You', isAI: false, life: 20 }),
      battlefield: [...many(5, () => basic('Plains')), ...soldiers],
      hand: many(4, () => basic('Plains')),
    },
    ...Array.from({ length: opponents }, (_, i) => ({
      player: player({ id: 2 + i, name: `Beast AI ${i + 1}` }),
      battlefield: [...many(5, () => basic('Forest')), ...(i === 0 ? beasts : many(3, () => creature('Bear', '', 'G', 'Bear', 2, 2, '', [], { token: true })))],
    })),
  ])
  const combat: CombatDto = {
    bands: beasts.map((b, i) => ({
      attackerIds: [b.id], defender: { kind: 'player' as const, id: 1 }, blockerIds: [],
      plannedBlockerIds: i < blocked ? soldiers.slice(i * per, (i + 1) * per).map((s) => s.id) : [],
    })),
  }
  return {
    ...t,
    game: { turn: 8, phase: 'COMBAT_DECLARE_BLOCKERS', activePlayerId: 2, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] },
    stack: [],
    combat,
    playable: new Set(),
    selectable: { cardIds: new Set(soldiers.map((s) => s.id)), min: 0, max: 99 },
    highlighted: new Set(),
    prompt: { playerId: 1, message: 'Declare blockers: choose creatures to block with', cardId: null },
    buttons: { ok: { label: 'Done', enabled: true }, cancel: { label: 'Reset', enabled: true }, focusOk: true },
  }
}

/** Every kind of fight at once: an attacker with an aura and equipment under four different blockers (one of them
 *  equipped), a lone menace attacker, and identical tokens split between you and your planeswalker. */
export function mixedFight(opponents: number): Partial<ForgeState> {
  const giant = creature('Hill Giant', '{3}{R}', 'R', 'Giant', 7, 3, '', ['trample'], { tapped: true })
  const rancor = spell('Rancor', '{G}', 'G', 'Enchantment — Aura', 'Enchanted creature gets +2/+0 and has trample.')
  const splitter = spell('Bonesplitter', '{1}', '', 'Artifact — Equipment', 'Equipped creature gets +2/+0.')
  attach(rancor, giant)
  attach(splitter, giant)
  const brute = creature('Boggart Brute', '{2}{R}', 'R', 'Goblin Warrior', 3, 2, 'Menace', ['menace'], { tapped: true })
  const goblins = many(7, () => creature('Goblin', '', 'R', 'Goblin', 1, 1, '', [], { token: true, tapped: true }))
  const bear = creature('Grizzly Bears', '{1}{G}', 'G', 'Bear', 2, 2)
  const plate = spell('Accorder\'s Shield', '{0}', '', 'Artifact — Equipment', 'Equipped creature gets +0/+3 and has vigilance.')
  attach(plate, bear)
  const blockers = [bear, creature('Elvish Mystic', '{G}', 'G', 'Elf Druid', 1, 1), creature('Wall of Omens', '{1}{W}', 'W', 'Wall', 0, 4, '', ['defender']), creature('Selfless Spirit', '{1}{W}', 'W', 'Spirit', 2, 1, '', ['flying'])]
  const jace = spell('Jace Beleren', '{1}{U}{U}', 'U', 'Legendary Planeswalker — Jace', '+2: Each player draws a card.', { loyalty: 3 })
  const home = [...many(3, () => creature('Soldier', '', 'W', 'Soldier', 1, 1, '', [], { token: true })), creature('Serra Angel', '{3}{W}{W}', 'W', 'Angel', 4, 4, '', ['flying', 'vigilance'])]
  const t = buildTable([
    { player: player({ id: 1, name: 'You', isAI: false }), battlefield: [...many(5, () => basic('Plains')), ...blockers, plate, jace, ...home], hand: many(4, () => basic('Plains')) },
    ...Array.from({ length: opponents }, (_, i) => ({
      player: player({ id: 2 + i, name: `Goblin AI ${i + 1}` }),
      battlefield: [...many(5, () => basic('Mountain')), ...(i === 0 ? [giant, rancor, splitter, brute, ...goblins] : many(3, () => creature('Bear', '', 'G', 'Bear', 2, 2, '', [], { token: true })))],
    })),
  ])
  const at = (id: number, planned: number[] = [], defender: CombatDto['bands'][0]['defender'] = { kind: 'player', id: 1 }) => ({ attackerIds: [id], defender, blockerIds: [], plannedBlockerIds: planned })
  return {
    ...t,
    game: { turn: 8, phase: 'COMBAT_DECLARE_BLOCKERS', activePlayerId: 2, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false, winner: null, log: [] },
    stack: [],
    combat: { bands: [at(giant.id, blockers.map((c) => c.id)), at(brute.id), ...goblins.map((g, i) => at(g.id, [], i < 3 ? { kind: 'card', id: jace.id } : undefined))] },
    blockersAssist: { attackers: [giant, brute, ...goblins].map((a) => ({ attackerId: a.id, canBlock: [...blockers, ...home].map((c) => c.id), cannotBlock: [], minBlockers: a === brute ? 2 : 1 })) },
    playable: new Set(),
    selectable: { cardIds: new Set(), min: 0, max: 0 },
    highlighted: new Set(),
    prompt: { playerId: 1, message: 'Declare blockers: choose creatures to block with', cardId: null },
    buttons: { ok: { label: 'Done', enabled: true }, cancel: { label: 'Reset', enabled: true }, focusOk: true },
  }
}
