import { card, player, signed, type CueTable } from './cue'

/** Life, counters and what changes on a permanent that stays. */
export const numberCues: CueTable<'life' | 'poison' | 'commanderDamage' | 'counters' | 'attached' | 'tapped' | 'untapped' | 'turnedOver'> = {
  life: { tier: 'a', look: 'number', tone: 'ember', ms: 500, sound: 'life', at: (e) => [player(e.player)], say: (e) => signed(e.d) },
  poison: { tier: 'a', look: 'number', tone: 'ash', ms: 500, sound: 'poison', at: (e) => [player(e.player)], say: (e) => `${signed(e.d)} poison` },
  commanderDamage: { tier: 'a', look: 'none', ms: 160, sound: 'commander', at: (e) => [player(e.player)] },
  counters: { tier: 'b', look: 'number', tone: 'frost', ms: 400, sound: 'counter', at: (e) => [card(e.cardId)], say: (e) => signed(e.d) },
  attached: { tier: 'b', look: 'ring', tone: 'steel', ms: 240, sound: 'attach', at: (e) => [card(e.to)] },
  tapped: { tier: 'b', look: 'none', ms: 260, sound: 'tap', at: () => [] },
  untapped: { tier: 'b', look: 'none', ms: 260, sound: 'untap', at: () => [] },
  turnedOver: { tier: 'a', look: 'flash', tone: 'frost', ms: 260, sound: 'turnOver', at: (e) => [card(e.cardId)] },
}
