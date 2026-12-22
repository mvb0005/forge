// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardDto, GameDto } from '../protocol'
import { useForge, type ForgeState } from '../store'
import { abilityText, PRIORITY_SETTLE_MS, promptText, threatLine, useHolder, usePrompt, useRespondCountdown } from './situation'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

  it('an ability alone', () => {
    expect(promptText('Priority: You', undefined, { land: false, spell: false, ability: true })).toBe('Use an ability or pass')
  })

  it('asks the commander question as a question', () => {
    expect(promptText("Atraxa, Praetors' Voice: If a commander is in a graveyard or in exile and that object was put into that zone since the last time state-based actions were checked, its owner may put it into the command zone.", undefined, ALL))
      .toBe("Move Atraxa, Praetors' Voice to the command zone?")
  })

  it('has nothing to say without a prompt', () => {
    expect(promptText(undefined, 'Shock', ALL)).toBeUndefined()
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

describe('abilityText', () => {
  it('drops its own source’s name and splits off the targets', () => {
    expect(abilityText('Prodigal Pyromancer - Prodigal Pyromancer deals 1 damage to any target. (Targeting: Bear)', 'Prodigal Pyromancer'))
      .toEqual({ text: 'Prodigal Pyromancer deals 1 damage to any target.', targeting: 'Bear' })
    expect(abilityText('Draw a card.')).toEqual({ text: 'Draw a card.', targeting: '' })
  })

  it('today: a target with brackets in its name isn’t split off', () => {
    expect(abilityText('Tap it. (Targeting: Ann (2))').targeting).toBe('')
  })
})

describe('whose move it is', () => {
  const initial = useForge.getState()
  let unmount = () => {}
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    unmount()
    vi.useRealTimers()
  })
  function watch<T>(hook: () => T, s: Partial<ForgeState>) {
    useForge.setState({ ...initial, players: { 1: { id: 1, name: 'You' }, 2: { id: 2, name: 'Ann' } } as never, ...s }, true)
    const got: { now: T } = { now: undefined as T }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(() => { got.now = hook(); return null })))
    unmount = () => act(() => root.unmount())
    return got
  }
  const game = (priorityPlayerId: number | null) => ({ priorityPlayerId, localPlayerIds: [1], phase: 'MAIN1' }) as GameDto
  const on = { ok: { label: 'OK', enabled: true }, cancel: { label: '', enabled: false }, focusOk: true }
  const off = { ...on, ok: { label: 'OK', enabled: false } }
  const yielding = { yield: { kind: 'turn' as const, label: 'Passing until end of turn' }, hold: false, stopped: null, stackId: null }

  const offered = (typeLine: string) => {
    const cards = { 5: { id: 5, zone: 'hand', typeLine }, 6: { id: 6, zone: 'battlefield', typeLine: 'Creature' } } as unknown as Record<number, CardDto>
    return watch(usePrompt, { game: game(1), buttons: on, cards, playable: new Set([5, 6, 99]), prompt: { playerId: 1, message: 'Priority: You', cardId: null } }).now
  }

  it('the prompt offers what the engine says is playable', () => {
    expect(offered('Instant')).toEqual({ text: 'Cast a spell, use an ability, or pass', waiting: false, passing: null, stopped: null })
  })

  // A bug, not a choice: usePrompt's /Land/ test holds two backspace characters where \b was meant, so it never matches
  // and a land in hand reads "Cast a spell". When that is fixed this fails: drop the .fails.
  it.fails('the prompt offers to play a land when a land is playable', () => {
    expect(offered('Basic Land — Forest').text).toBe('Play a land, use an ability, or pass')
  })

  it('names who you wait for when nothing is asked of you', () => {
    expect(watch(usePrompt, { game: game(2), buttons: off }).now).toMatchObject({ text: 'Waiting for Ann…', waiting: true })
  })

  it('a running yield speaks for itself, except over a real question', () => {
    expect(watch(usePrompt, { game: game(1), buttons: off, autopass: yielding }).now).toMatchObject({ text: 'Passing until end of turn', waiting: true })
    unmount()
    const ask = { game: game(1), buttons: on, autopass: yielding, prompt: { playerId: 1, message: 'Discard a card', cardId: null } }
    expect(watch(usePrompt, ask).now).toMatchObject({ text: 'Discard a card', waiting: false, passing: null })
  })

  it('a player holds priority only once it has stayed with them, and nobody does while you answer something', () => {
    const got = watch(useHolder, { game: game(2), buttons: off })
    expect(got.now).toBeNull()
    act(() => { vi.advanceTimersByTime(PRIORITY_SETTLE_MS) })
    expect(got.now).toBe(2)
    act(() => useForge.setState({ buttons: on }))
    expect(got.now).toBeNull()
  })

  it('the respond countdown ticks down to 0 and no further', () => {
    const got = watch(useRespondCountdown, { respondBy: Date.now() + 2400 })
    expect(got.now).toBe(3)
    act(() => { vi.advanceTimersByTime(1500) })
    expect(got.now).toBe(1)
    act(() => { vi.advanceTimersByTime(5000) })
    expect(got.now).toBe(0)
    act(() => useForge.getState().apply({ t: 'timer', seconds: null } as never))
    expect(got.now).toBeNull()
  })
})
