// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ask, CardDto, GameDto } from '../protocol'
import { useForge, type ForgeState } from '../store'
import { Status } from './Dock'
import { abilityText, askParts, PRIORITY_SETTLE_MS, promptText, splitPrompt, threatLine, useHolder, usePrompt, useRespondCountdown } from './situation'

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

// Every kind of prompt seen in recorded games (cards are real, players are not): what to do, and what goes under it.
describe('splitPrompt', () => {
  const PLAYERS = ['Ann', 'Bo (2)']
  const cases: [string, string, Omit<ReturnType<typeof splitPrompt>, 'instruction'>][] = [
    ['Path to Exile (109) - Exile target creature. Its controller may search their library. \n\nSelect target creature', 'Select target creature',
      { card: 'Path to Exile', rules: 'Exile target creature. Its controller may search their library.' }],
    ['Blood Artist (58) - Whenever a creature dies, target player loses 1 life. [Zone Changer: Reassembling Skeleton (40)]\n\nSelect target player', 'Select target player',
      { card: 'Blood Artist', rules: 'Whenever a creature dies, target player loses 1 life.' }],
    ['Casualties of War (79) - Destroy target land.\n\nSelect target land\nParent Targeted:[Kumena, Tyrant of Orazca (595), Arcane Signet (552)]', 'Select target land',
      { picked: 'Kumena, Tyrant of Orazca, Arcane Signet', card: 'Casualties of War', rules: 'Destroy target land.' }],
    ['Ms. Bumbleflower (100) -   \n\nSelect target creature\nParent Targeted:[Bo (2)]', 'Select target creature', { picked: 'Bo (2)', card: 'Ms. Bumbleflower', rules: undefined }],
    ['Whirlwind Technique (62) - Draw two cards.\n\nSelect target creature\nTargeted: \nWood Elves (55)\nParent Targeted:[Ann]\n(1 more can be targeted)', 'Select target creature',
      { notes: ['1 more can be targeted'], picked: 'Wood Elves, Ann', card: 'Whirlwind Technique', rules: 'Draw two cards.' }],
    ['Arcane Signet\n\nPay Mana Cost: {2}', 'Pay Mana Cost: {2}', { card: undefined, rules: 'Arcane Signet' }],
    ['Casualties of War (79) -  Destroy target artifact. (Targeting: Arcane Signet (552)) Destroy target land. (Targeting: Bo (2))\n\nPay Mana Cost: {2}{B}{B}', 'Pay Mana Cost: {2}{B}{B}',
      { picked: 'Arcane Signet, Bo (2)', card: 'Casualties of War', rules: 'Destroy target artifact. Destroy target land.' }],
    ['Duress (3) - Look at a hand. (Targeting: [[Ann]])\n\nPay Mana Cost: {B}', 'Pay Mana Cost: {B}', { picked: 'Ann', card: 'Duress', rules: 'Look at a hand.' }],
    ["Marath, Will of the Wild (100) - {X}: Choose one. X can't be 0.\r\n• Put counters on it.\r\n\r\n Put counters on it.\n\nPay Mana Cost: {1}", 'Pay Mana Cost: {1}',
      { card: 'Marath, Will of the Wild', rules: "{X}: Choose one. X can't be 0.\r\n• Put counters on it.\r\n\r\n Put counters on it." }],
    ['Dismember (9) - Shrink it.\n\nPay Mana Cost: {1}{B/P}\n(Click on your life total to pay life for phyrexian mana.)', 'Pay Mana Cost: {1}{B/P}',
      { notes: ['Click on your life total to pay life for phyrexian mana.'], card: 'Dismember', rules: 'Shrink it.' }],
    ['Cleanup Phase\nSelect 1 card(s) to discard to bring your hand down to the maximum of 7 cards.', 'Select 1 card(s) to discard to bring your hand down to the maximum of 7 cards.',
      { card: undefined, rules: 'Cleanup Phase' }],
    ['Fling (79)\n - As an additional cost, sacrifice a creature.\n\nFling deals damage.\nSelect creature to sacrifice (1 left)', 'Select creature to sacrifice (1 left)',
      { card: 'Fling', rules: 'As an additional cost, sacrifice a creature.\n\nFling deals damage.' }],
    ['Butcher of Malakir (346)\n\nSelect 1 creature(s) to sacrifice.', 'Select 1 creature(s) to sacrifice.', { card: 'Butcher of Malakir', rules: undefined }],
    ['Kappa Cannoneer (96)\n - Kappa Cannoneer - Creature 4 / 4\nChoose artifact to tap for Improvise.\nRemaining mana cost is {5}{U}', 'Choose artifact to tap for Improvise.',
      { notes: ['Remaining mana cost is {5}{U}'], card: 'Kappa Cannoneer', rules: 'Kappa Cannoneer - Creature 4 / 4' }],
    ['Use triggered ability of Fecundity (40)?\nTriggered by: Egg Token (753)', 'Use triggered ability of Fecundity?', { notes: ['Triggered by: Egg Token'] }],
    ['Apply replacement effect of Clone?\r\nYou may have Clone enter as a copy of a creature.', 'Apply replacement effect of Clone?', { rules: 'You may have Clone enter as a copy of a creature.' }],
    ['Ann is going first.\nBo (2), you are going 2nd.\n\nDo you want to keep your hand?', 'Do you want to keep your hand?', { card: undefined, rules: 'Ann is going first.\nBo (2), you are going 2nd.' }],
    ['Select creatures to block Zacama, Primal Calamity (106) or select another attacker to declare blockers for.', 'Select creatures to block Zacama, Primal Calamity', { notes: ['or pick another attacker'] }],
    ['Select creatures to attack Bo (2) or select player/card you wish to attack.', 'Select creatures to attack Bo (2)', { notes: ['or pick another player or card to attack'] }],
    ['Select creatures to attack null or select player/card you wish to attack.', 'Select creatures to attack', { notes: ['or pick another player or card to attack'] }],
    ['Ann, you have won the coin toss.\n\nWho would you like to start this game? (Click on the portrait.)', 'Who would you like to start this game? (Click on the portrait.)',
      { card: undefined, rules: 'Ann, you have won the coin toss.' }],
    ['Do you want to pay 1 life?', 'Do you want to pay 1 life?', {}],
  ]
  it.each(cases)('%j', (message, instruction, rest) => {
    expect(splitPrompt(message, PLAYERS)).toEqual({ instruction, ...rest })
  })

  it('shows the whole message when it can’t tell which part is the instruction', () => {
    const vote = "Council's Judgment (396)\n - Each player votes.\nCouncil's Judgment (396) Vote:"
    expect(splitPrompt(vote)).toEqual({ instruction: "Council's Judgment\n - Each player votes.\nCouncil's Judgment Vote:" })
  })
})

describe('askParts', () => {
  const cards = { 5: { id: 5, name: 'Hill Giant' } } as unknown as Record<number, CardDto>
  const parts = (ask: object) => askParts({ t: 'ask', id: 1, message: '', items: [], ...ask } as unknown as Ask, cards)
  it('says each kind of dialog', () => {
    expect(parts({ kind: 'ability', cardId: 5 })).toEqual({ instruction: 'Choose what to play', card: 'Hill Giant' })
    expect(parts({ kind: 'damage', attackerId: 5, damage: 3 })).toEqual({ instruction: 'Assign 3 combat damage', card: 'Hill Giant' })
    expect(parts({ kind: 'amount', sourceCardId: null, amount: 4, label: '' }).instruction).toBe('Distribute 4')
    expect(parts({ kind: 'confirm', title: 'Clone (5)', message: 'Copy it?' }).instruction).toBe('Copy it?')
    expect(parts({ kind: 'choose', title: 'Tivit, Seller of Secrets (547) Vote: ' }).instruction).toBe('Tivit, Seller of Secrets Vote')
    expect(parts({ kind: 'arrange', title: '' }).instruction).toBe('Make a choice')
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
    expect(offered('Instant')).toMatchObject({ text: 'Cast a spell, use an ability, or pass', waiting: false, passing: null, stopped: null })
  })

  it('the prompt offers to play a land when a land is playable', () => {
    expect(offered('Basic Land — Forest').text).toBe('Play a land, use an ability, or pass')
  })

  it('names who you wait for when nothing is asked of you', () => {
    expect(watch(usePrompt, { game: game(2), buttons: off }).now).toMatchObject({ text: 'Waiting for Ann…', waiting: true })
  })

  const asks = (message: string, more: Partial<ForgeState> = {}) => watch(usePrompt, { game: game(1), buttons: on, prompt: { playerId: 1, message, cardId: null }, ...more })
  const bolt = 'Lightning Bolt (12) - Lightning Bolt deals 3 damage to any target. \n\nSelect any target'

  it('says the instruction, not the card text the engine puts before it', () => {
    expect(asks(bolt).now).toMatchObject({ text: 'Select any target', waiting: false })
  })

  it('keeps the instruction when the engine turns a click down, and says why', () => {
    const got = asks(bolt)
    const say = (message: string) => act(() => useForge.setState({ prompt: { playerId: 1, message, cardId: null } }))
    say('Lightning Bolt (12) - Cannot target this player (Hexproof? Protection? Restrictions?).')
    expect(got.now.text).toBe('Select any target · Cannot target this player (Hexproof? Protection? Restrictions?).')
    say('Lightning Bolt (12) - The selected card is not a player.')
    expect(got.now.text).toBe('Select any target · The selected card is not a player.')
    say(bolt)
    expect(got.now.text).toBe('Select any target')
  })

  it('shows a refusal by itself when it came before we did (a reconnect)', () => {
    expect(asks('Lightning Bolt (12) - Cannot target this player - already lost.').now.text).toContain('Cannot target this player - already lost.')
  })

  it('an open dialog is your decision, whoever the engine last waited for', () => {
    const ask = { t: 'ask', id: 1, kind: 'choose', title: 'You activated Boros Charm - Choose a mode', message: '', min: 1, max: 1, items: [], selected: [] } as Ask
    const waits = { buttons: off, prompt: { playerId: 1, message: 'Waiting for Ann...', cardId: null } }
    expect(watch(usePrompt, { game: game(2), ...waits, ask }).now).toMatchObject({ text: 'Choose a mode', waiting: false })
    unmount()
    expect(asks('Priority: You', { ask, buttons: off, autopass: yielding }).now).toMatchObject({ text: 'Choose a mode', waiting: false, passing: null })
  })

  it('waits for the player who has priority now, not the one the engine named a while ago', () => {
    const players = { 1: { id: 1, name: 'You' }, 2: { id: 2, name: 'Ann' }, 3: { id: 3, name: 'Bo' } } as never
    const prompt = { playerId: 1, message: 'Waiting for Bo...', cardId: null }
    expect(watch(usePrompt, { game: game(2), buttons: off, players, prompt }).now).toMatchObject({ text: 'Waiting for Ann…', waiting: true })
    unmount()
    expect(watch(usePrompt, { game: game(1), buttons: off, players, prompt }).now).toMatchObject({ text: 'Waiting for Bo…', waiting: true })
    unmount()
    expect(watch(usePrompt, { game: game(2), buttons: off, players, prompt: { ...prompt, message: 'Priority: You' } }).now).toMatchObject({ text: 'Waiting for Ann…', waiting: true })
  })

  it('is never your move while it says who it waits for', () => {
    expect(watch(usePrompt, { game: game(2), buttons: on, prompt: { playerId: 1, message: '', cardId: null } }).now).toMatchObject({ text: 'Waiting for Ann…', waiting: true })
  })

  it('words an opponent’s revealed cards as a reveal', () => {
    const reveal = (names: string[]) => ({ key: 1, title: '', cardIds: [], ownerId: 2, after: null, cards: names.map((name) => ({ name })) }) as unknown as ForgeState['reveal']
    const looking = "Looking at cards in Ann's hand"
    expect(asks(looking, { reveal: reveal(['Swamp']) }).now.text).toBe('Ann reveals Swamp')
    unmount()
    expect(asks(looking, { reveal: reveal(['Swamp', 'Shock', 'Duress', 'Opt']) }).now.text).toBe('Ann reveals 4 cards from their hand')
    unmount()
    expect(asks("Looking at cards in Chris' hand", { reveal: reveal(['Swamp']) }).now.text).toBe('Chris reveals cards from their hand')
    unmount()
    const top = (activatorId: number, text: string) => [{ id: 7, text, activatorId, sourceCardId: null, targets: [] }] as unknown as ForgeState['stack']
    expect(asks(looking, { reveal: reveal(['Swamp']), stack: top(1, "You looks at Ann's hand. You draws a card.") }).now.text).toBe('You look at Ann’s hand: Swamp')
    unmount()
    const dig = 'Ann looks at the top five cards of their library. They may reveal a creature card from among them and put it into their hand.'
    expect(asks(looking, { reveal: reveal(['Hill Giant']), stack: top(2, dig) }).now.text).toBe('Ann reveals Hill Giant')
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

describe('the status box', () => {
  const initial = useForge.getState()
  const host = document.createElement('div')
  const root = createRoot(host)
  afterEach(() => act(() => root.render(null)))
  const show = (s: Partial<ForgeState>) => {
    const players = { 1: { id: 1, name: 'You' }, 2: { id: 2, name: 'Ann' }, 3: { id: 3, name: 'Bo' } } as never
    const game = { turn: 4, priorityPlayerId: 2, activePlayerId: 3, localPlayerIds: [1], phase: 'MAIN1' } as unknown as GameDto
    const off = { ok: { label: 'OK', enabled: false }, cancel: { label: '', enabled: false }, focusOk: true }
    useForge.setState({ ...initial, players, game, buttons: off, ...s }, true)
    act(() => root.render(createElement(Status)))
    return { head: host.querySelector('[data-priority]')?.textContent, body: host.querySelector('[data-instruction]')?.parentElement?.textContent, instruction: host.querySelector('[data-instruction]')?.textContent }
  }
  const prompt = (message: string) => ({ playerId: 1, message, cardId: null })

  it('names one player to wait for, not the one whose turn it is beside the one with priority', () => {
    expect(show({ prompt: prompt('Waiting for Bo...') })).toMatchObject({ head: 'Waiting', instruction: 'Waiting for Ann…' })
  })

  it('waits for nobody once the game is over', () => {
    const game = { turn: 9, priorityPlayerId: 2, activePlayerId: 3, localPlayerIds: [1], phase: 'MAIN1', gameOver: true } as unknown as GameDto
    expect(show({ game, prompt: prompt('Waiting for Ann...') })).toMatchObject({ head: 'Game over', instruction: 'The game is over' })
  })

  it('says a dialog is your decision', () => {
    const ask = { t: 'ask', id: 1, kind: 'arrange', title: 'Move cards to top or bottom of library', cardIds: [] } as unknown as Ask
    expect(show({ ask, prompt: prompt('Waiting for Ann...') })).toMatchObject({ head: 'Your decision', instruction: 'Move cards to top or bottom of library' })
  })

  it('puts the whole instruction first and the card’s words last', () => {
    const buttons = { ok: { label: 'OK', enabled: false }, cancel: { label: 'Cancel', enabled: true }, focusOk: false }
    const { instruction, body } = show({ buttons, prompt: prompt('Shock (4) - Shock deals 2 damage to any target.\n\nSelect any target\n(2 more can be targeted)') })
    expect(instruction).toBe('Select any target')
    expect(body).toBe('Select any target2 more can be targetedShock · Shock deals 2 damage to any target.')
  })
})
