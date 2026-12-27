import type { CardDto, PlayerDto } from '../protocol'

// Exiled cards that carry counters: suspend, Alaundo the Seer, Dauthi Voidwalker. Shown, never computed.

/** The counters to show on an exiled card. A card you can't see has none to show, whatever it carries. */
export const countersOn = (c: CardDto): [string, number][] => (c.hidden ? [] : Object.entries(c.counters).filter(([, n]) => n > 0))

/** Its time counters, or null when it isn't counting down. */
export const timeOn = (c: CardDto): number | null => countersOn(c).find(([name]) => name.toLowerCase() === 'time')?.[1] ?? null

/** Cards with counters, the lowest time count first and those without time counters last; then the rest. Ties keep their order. */
export function splitCounting(cards: CardDto[]) {
  const at = (c: CardDto) => timeOn(c) ?? Infinity
  return {
    counting: cards.filter((c) => countersOn(c).length > 0).sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b))),
    rest: cards.filter((c) => countersOn(c).length === 0),
  }
}

/** A player's exiled cards that are counting down, soonest first. */
export const countingDown = (p: PlayerDto, cards: Record<number, CardDto>) =>
  splitCounting([...p.zones.exile].reverse().map((id) => cards[id]).filter((c): c is CardDto => !!c)).counting.filter((c) => timeOn(c) != null)
