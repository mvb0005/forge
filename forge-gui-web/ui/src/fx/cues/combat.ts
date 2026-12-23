import { card, player, type CueTable } from './cue'

export const combatCues: CueTable<'attacked' | 'blocked' | 'combatEnded' | 'damaged'> = {
  attacked: { tier: 'a', look: 'flash', tone: 'ember', ms: 300, hold: 200, sound: 'attack', at: (e) => (e.you && e.defender ? [player(e.defender.id)] : e.attackerIds.map(card)) },
  blocked: { tier: 'a', look: 'ring', tone: 'steel', ms: 160, sound: 'block', at: (e) => e.blockerIds.map(card) },
  combatEnded: { tier: 'b', look: 'none', ms: 300, at: () => [] },
  damaged: { tier: 'a', look: 'number', tone: 'ember', ms: 500, hold: 200, sound: 'hit', at: (e) => [card(e.cardId)], say: (e) => `−${e.n}` },
}
