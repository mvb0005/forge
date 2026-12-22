import type { ForgeState } from '../../store'
import type { CombatDto } from '../../protocol'
import { basic, buildTable, creature, many, player } from './factory'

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
