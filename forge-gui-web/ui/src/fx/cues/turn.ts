import { card, player, stackItem, type CueTable } from './cue'

/** Turn, priority, and what needs you. */
export const turnCues: CueTable<'turn' | 'step' | 'yourMove' | 'choice' | 'threatened' | 'yieldStopped' | 'playerOut' | 'gameOver' | 'milestone' | 'revealed'> = {
  turn: { tier: 'a', look: 'flash', tone: 'gold', ms: 400, sound: 'turn', at: (e) => [player(e.player)] },
  step: { tier: 'b', look: 'none', ms: 160, at: () => [] },
  yourMove: { tier: 'a', look: 'none', ms: 300, every: 4000, sound: 'yourMove', at: () => [] },
  choice: { tier: 'a', look: 'none', ms: 0, sound: 'choice', at: () => [] },
  threatened: { tier: 'a', look: 'ring', tone: 'ember', ms: 260, sound: 'threat', at: (e) => [...e.cardIds.map(card), ...(e.player == null ? [] : [player(e.player)])] },
  yieldStopped: { tier: 'a', look: 'ring', tone: 'gold', ms: 200, sound: 'yourMove', at: (e) => (e.stackId == null ? [] : [stackItem(e.stackId)]) },
  playerOut: { tier: 'a', look: 'flash', tone: 'ash', ms: 500, sound: 'playerOut', at: (e) => [player(e.player)] },
  gameOver: { tier: 'a', look: 'none', ms: 0, sound: 'gameOver', at: () => [] },
  milestone: { tier: 'b', look: 'ring', tone: 'frost', ms: 300, every: 5000, sound: 'milestone', at: (e) => [card(e.cardId)] },
  revealed: { tier: 'a', look: 'none', ms: 170, sound: 'reveal', at: (e) => e.cardIds.map(card) },
}
