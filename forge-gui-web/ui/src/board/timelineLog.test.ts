import { describe, expect, it } from 'vitest'
import type { LogEntry } from '../protocol'
import type { Reveal } from '../store'
import { byTurn, tidy } from './timelineLog'

const line = (message: string, type = 'LAND'): LogEntry => ({ type, message })
const turn = (n: number, who = 'AI 1') => line(`Turn ${n} (${who})`, 'TURN')
const titles = (log: LogEntry[], reveals: Reveal[] = []) => byTurn(log, false, reveals).map((t) => [t.title, t.who, t.events.length])

describe('tidy', () => {
  it('drops engine bookkeeping', () => {
    expect(tidy('Soul Warden (12) - You gain 1 life. [Zone Changer: Grizzly Bears (14)]')).toBe('Soul Warden (12) - You gain 1 life.')
    expect(tidy('Life: AI 1 39 > 35')).toBe('AI 1 39 → 35')
    expect(tidy('AI 1 was hit: 3 > -2')).toBe('AI 1 was hit: 3 → -2')
  })

  it('keeps what a spell targets', () => {
    expect(tidy('AI 1 cast Chaos Warp targeting [Elephant Token (95)]')).toBe('AI 1 cast Chaos Warp targeting Elephant Token (95)')
    expect(tidy('AI 1 cast Boros Charm targeting [You]')).toBe('AI 1 cast Boros Charm targeting You')
    // two targets of one ability, then a second ability's own
    expect(tidy('You cast Friendly Rivalry targeting [Krenko, Mob Boss (12), Hill Giant (13)] [AI 2]')).toBe('You cast Friendly Rivalry targeting Krenko, Mob Boss (12), Hill Giant (13), AI 2')
    // a hidden card has an id of its own, which says nothing
    expect(tidy('AI 3 triggered Vengeful Ancestor targeting [Face-down card (H1)]')).toBe('AI 3 triggered Vengeful Ancestor targeting Face-down card')
    expect(tidy('It deals X damage to any target. (Targeting: [[Hill Giant (13)]]) [Zone Changer: Scourge of Valkas (552)]')).toBe('It deals X damage to any target. (Targeting: Hill Giant (13))')
  })

  it('drops the size a creature spell resolves with', () => {
    expect(tidy('Fell Beast - Creature 4 / 4')).toBe('Fell Beast')
    expect(tidy('Tarmogoyf - Creature * / 1+*')).toBe('Tarmogoyf')
  })

  it('speaks to you in the second person', () => {
    expect(tidy('You has kept a hand of 7 cards')).toBe('You have kept a hand of 7 cards')
    expect(tidy('Lifelink (4) - You gains 3 life.')).toBe('Lifelink (4) - You gain 3 life.')
    expect(tidy('You searches your library. You discards a card.')).toBe('You search your library. You discard a card.')
  })

  it('leaves the rest of the engine’s words alone', () => {
    for (const s of [
      'AI 1 has kept a hand of 7 cards',
      'You have kept it',
      'You lose 3 life and AI 1 gains 3 life.',
      'Friendly Rivalry (37) - Elephant Token (132) until end of turn. Each deals 0 damage to Elephant Token (95).',
      'AI 3 picked {R}',
      'Hill Giant (4) - Creature Bond',
    ]) expect(tidy(s)).toBe(s)
  })
})

describe('byTurn', () => {
  it('files what comes before the first turn under the opening', () => {
    expect(titles([line('You kept', 'MULLIGAN'), turn(1), line('AI 1 played Island'), turn(2, 'You')])).toEqual([['Opening', null, 1], ['Turn 1', 'AI 1', 1], ['Turn 2', 'You', 0]])
  })

  it('leaves mana and phases to "Everything"', () => {
    const log = [turn(1), line('Island (3) - {T}: Add {U}.', 'MANA'), line('AI 1’s Upkeep', 'PHASE')]
    expect(byTurn(log, false)[0].events).toHaveLength(0)
    expect(byTurn(log, true)[0].events).toHaveLength(2)
  })

  it('puts a reveal after the line that was newest when it came', () => {
    const log = [turn(1), line('a'), line('b')]
    const r = { key: 5, after: log[1] } as Reveal
    expect(byTurn(log, false, [r])[0].events.map((e) => e.i)).toEqual([1, 'r5', 2])
  })

  // The client keeps the last 200 lines: the oldest turn loses its heading first.
  const many = (n: number) => Array.from({ length: n }, (_, i) => line(`line ${i}`))

  it('does not call the oldest turn the opening once its heading has scrolled off', () => {
    expect(titles([...many(150), turn(33), ...many(49)])).toEqual([['Earlier', null, 150], ['Turn 33', 'AI 1', 49]])
    expect(titles(many(200))).toEqual([['Earlier', null, 200]])
  })

  it('drops an opening reveal once the opening has scrolled off', () => {
    expect(titles([...many(150), turn(33), ...many(49)], [{ key: 1, after: null } as Reveal])).toEqual([['Earlier', null, 150], ['Turn 33', 'AI 1', 49]])
  })

  it('still has the opening when a full log begins with it', () => {
    expect(titles([...many(3), turn(1), ...many(196)])[0]).toEqual(['Opening', null, 3])
  })
})
