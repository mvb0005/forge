import { describe, expect, it } from 'vitest'
import { promptText, threatLine } from './situation'

const ALL = { land: true, spell: true, ability: true }

describe('promptText', () => {
  it('rewrites a priority dump to a stack response', () => {
    expect(promptText('Priority: You / Turn: 8 / Stack: Empty', 'Counterspell', ALL))
      .toBe('Respond to Counterspell, or pass to let it resolve')
  })

  it('asks for an OK when there is nothing to respond with', () => {
    expect(promptText('Priority: You / Turn: 8 / Stack: 1', 'Wrath of God', { land: false, spell: false, ability: false }))
      .toBe('Nothing to respond to Wrath of God with: OK to let it resolve')
  })

  it('rewrites an empty stack to what you could play, or pass', () => {
    const empty = 'Priority: You / Turn: 4 / Phase: Main1 / Stack: Empty'
    expect(promptText(empty, undefined, { land: true, spell: true, ability: false })).toBe('Play a land, cast a spell, or pass')
    expect(promptText(empty, undefined, { land: false, spell: true, ability: false })).toBe('Cast a spell or pass')
    expect(promptText(empty, undefined, { land: false, spell: true, ability: true })).toBe('Cast a spell, use an ability, or pass')
    expect(promptText(empty, undefined, { land: true, spell: false, ability: false })).toBe('Play a land or pass')
    expect(promptText(empty, undefined, { land: false, spell: false, ability: false })).toBe('Nothing to play: pass')
  })

  it('leaves a real instruction alone', () => {
    expect(promptText('Choose target creature', 'Go for the Throat', ALL)).toBe('Choose target creature')
  })
})

describe('threatLine', () => {
  it('counts the permanents a wipe would take', () => {
    expect(threatLine('Wrath of God', 6, null)).toBe('Wrath of God would take 6 of your permanents')
    expect(threatLine('Swords to Plowshares', 1, 'your Llanowar Elves')).toBe('Swords to Plowshares would take one of your permanents')
  })

  it('names what it targets when it takes nothing', () => {
    expect(threatLine('Duress', 0, 'you')).toBe('Duress targets you')
    expect(threatLine('Giant Growth', 0, null)).toBeNull()
  })
})
