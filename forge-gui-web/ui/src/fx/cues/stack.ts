import { card, stackItem, type CueTable } from './cue'
import type { At } from '../events'

/** Aiming and the stack. */
export const stackCues: CueTable<'picked' | 'cast' | 'activated' | 'triggered' | 'targeted' | 'leftStack'> = {
  picked: { tier: 'a', look: 'arrow', ms: 120, live: true, sound: 'pick', at: (e) => [`${e.ref.kind}:${e.ref.id}` as At] },
  cast: { tier: 'a', look: 'pop', tone: 'gold', ms: 160, live: true, sound: 'cast', at: (e) => [stackItem(e.stackId)] },
  activated: { tier: 'a', look: 'pop', tone: 'frost', ms: 160, live: true, sound: 'activate', at: (e) => [stackItem(e.stackId)] },
  // the source flashes too, so you can see where a trigger came from
  triggered: { tier: 'a', look: 'pop', tone: 'gold', ms: 300, live: true, sound: 'trigger', at: (e) => [stackItem(e.stackId), ...(e.cardId == null ? [] : [card(e.cardId)])] },
  targeted: { tier: 'a', look: 'arrow', tone: 'ember', ms: 200, hold: 200, live: true, sound: 'target', at: (e) => [e.to] },
  leftStack: { tier: 'a', look: 'none', ms: 200, sound: 'resolve', at: () => [] },
}
