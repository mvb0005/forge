import { card, player, type CueTable } from './cue'

/** Cards that come and go. The card layer moves them (CardLayer); these only say what kind of move it was. */
export const zoneCues: CueTable<'drew' | 'landPlayed' | 'entered' | 'tokenMade' | 'left' | 'binned'> = {
  drew: { tier: 'b', look: 'number', tone: 'gold', ms: 500, sound: 'draw', at: (e) => [player(e.player)], say: (e) => `+${e.n} card${e.n > 1 ? 's' : ''}` },
  landPlayed: { tier: 'b', look: 'ring', tone: 'steel', ms: 240, sound: 'land', at: (e) => [card(e.cardId)] },
  entered: { tier: 'a', look: 'ring', tone: 'gold', ms: 260, sound: 'enter', at: (e) => [card(e.cardId)] },
  tokenMade: { tier: 'a', look: 'ring', tone: 'steel', ms: 220, sound: 'token', at: (e) => [card(e.cardId)] },
  left: { tier: 'a', look: 'flash', tone: 'ash', ms: 260, sound: 'leave', at: (e) => [card(e.cardId)] },
  binned: { tier: 'b', look: 'none', ms: 240, sound: 'slide', at: () => [] },
}
