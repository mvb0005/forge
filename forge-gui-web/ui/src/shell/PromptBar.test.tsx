// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSendTap } from '../net'
import type { Ask, ClientMessage, GameDto } from '../protocol'
import { useBoardUi } from '../board/uiStore'
import { MoreTime } from '../board/Callouts'
import { useForge } from '../store'
import { cardPeek } from '../popover/providers/card'
import { PromptBar, PromptHeadline } from './PromptBar'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The control panel as it is: what its buttons are called, which keys press them, and the moment after a change
// when neither does (a click aimed at the old question must not answer the new one).

const SETTLE = 451
const initial = useForge.getState()
let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  setSendTap((m) => { sent.push(m) })
  useForge.setState({
    ...initial, inMatch: true, caps: ['autopass'],
    game: { turn: 4, phase: 'MAIN1', activePlayerId: 1, priorityPlayerId: 1, localPlayerIds: [1], gameOver: false } as unknown as GameDto,
    players: { 1: { id: 1, name: 'You' }, 2: { id: 2, name: 'Ann' } } as never,
  }, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<><PromptBar /><MoreTime /></>))
  act(() => { vi.advanceTimersByTime(SETTLE) })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSendTap(null)
  useBoardUi.setState({ hoverStackId: null, zoneView: null })
  vi.useRealTimers()
})

const buttons = (ok: string, cancel: string, okOn = true, cancelOn = true) =>
  act(() => useForge.getState().apply({ t: 'buttons', playerId: 1, ok: { label: ok, enabled: okOn }, cancel: { label: cancel, enabled: cancelOn }, focusOk: true }))
const prompt = (message: string) => act(() => useForge.getState().apply({ t: 'prompt', playerId: 1, message, cardId: null }))
const settle = () => act(() => { vi.advanceTimersByTime(SETTLE) })
const labels = () => [...host.querySelectorAll('button')].map((b) => b.textContent)
const click = (text: string) => {
  const b = [...host.querySelectorAll<HTMLElement>('button, [role=menuitem], label')].find((el) => el.textContent?.startsWith(text))
  if (!b) throw new Error(`no "${text}" in ${labels().join(' | ')}`)
  act(() => (b.querySelector('input') ?? b).click())
}
const press = (key: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!
/** A real mouse click: it leaves the focus on the button, and counts (`detail`), unlike `click()`. */
const mouse = (text: string) => act(() => {
  button(text).focus()
  button(text).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
})
/** A key where the focus is. Returns whether the browser's own action (pressing a focused button) is left alone. */
const pressFocused = (key: string) => {
  let native = false
  act(() => { native = (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  return native
}

describe('the control panel', () => {
  it('shows both labels, each with its key, Cancel above OK', () => {
    buttons('OK', 'End Turn')
    expect(labels()).toEqual(['Pass until… ▲', 'End TurnEsc', 'OKSpace', 'In response'])
    buttons('', '', true, true)
    expect(labels().slice(1, 3)).toEqual(['CancelEsc', 'OKSpace'])
  })

  it('keeps a switched-off button in its slot without its key, and drops one with no label', () => {
    buttons('OK', '', false, false)
    expect(labels()).toEqual(['Pass until… ▲', 'OK', 'In response'])
  })

  it('Space and Enter press OK, Esc presses Cancel (End Turn too)', () => {
    buttons('OK', 'End Turn')
    settle()
    press(' ')
    press('Enter')
    press('Escape')
    expect(sent.map((m) => m.t)).toEqual(['ok', 'ok', 'cancel'])
  })

  it.each(['', 'Cancel', 'Call Back', 'Undo', 'Undo (2)', 'No', 'Decline', 'End Turn'])('Esc presses "%s" and the button says so', (label) => {
    buttons('OK', label)
    settle()
    expect(labels()[1]).toBe(`${label || 'Cancel'}Esc`)
    press('Escape')
    expect(sent).toEqual([{ t: 'cancel' }])
  })

  it.each(['Mulligan', 'Auto', 'Accept Hand', 'Graveyard', 'Draw'])('Esc leaves "%s" alone: it does something, so it has no key', (label) => {
    buttons('OK', label)
    settle()
    expect(labels()[1]).toBe(label)
    press('Escape')
    expect(sent).toEqual([])
    click(label)
    expect(sent).toEqual([{ t: 'cancel' }])
  })

  it('Esc never attacks: Alpha Strike has no key, and OK says it attacks with nobody', () => {
    buttons('OK', 'Alpha Strike')
    settle()
    expect(labels().slice(1, 3)).toEqual(['Attack with all', 'No attackSpace'])
    press('Escape')
    expect(sent).toEqual([])
    click('Attack with all')
    expect(sent).toEqual([{ t: 'cancel' }])
  })

  it('counts the attackers as they are declared', () => {
    buttons('OK', 'Call Back')
    act(() => useForge.setState({ combat: { bands: [{ attackerIds: [10], defender: null, blockerIds: [], plannedBlockerIds: [] }, { attackerIds: [11], defender: null, blockerIds: [], plannedBlockerIds: [] }] } }))
    expect(labels().slice(1, 3)).toEqual(['Call BackEsc', 'Attack with 2Space'])
  })

  it('says what passing does, and still sends ok and cancel', () => {
    prompt('Priority: You')
    buttons('OK', 'End Turn')
    settle()
    expect(labels().slice(1, 3)).toEqual(['End TurnEsc', 'Pass prioritySpace'])
    press(' ')
    press('Escape')
    expect(sent.map((m) => m.t)).toEqual(['ok', 'cancel'])
  })

  it('cards shown to you: Space is "Got it", Esc leaves the turn alone, End Turn is still there to click', () => {
    prompt("Looking at cards in Ann's hand")
    buttons('OK', 'End Turn')
    settle()
    expect(labels().slice(1, 3)).toEqual(['End Turn', 'Got itSpace'])
    press('Escape')
    expect(sent).toEqual([])
    press(' ')
    click('End Turn')
    expect(sent.map((m) => m.t)).toEqual(['ok', 'cancel'])
  })

  it.each([' ', 'Enter'])('"%s" is OK after a mouse click on the other button', (key) => {
    buttons('OK', 'Alpha Strike')
    settle()
    mouse('Attack with all')
    buttons('OK', 'Call Back')
    settle()
    expect(pressFocused(key)).toBe(false)
    expect(sent.map((m) => m.t)).toEqual(['cancel', 'ok'])
  })

  it('on a button reached with Tab, Enter presses that button and Space is still OK', () => {
    buttons('OK', 'Alpha Strike')
    settle()
    act(() => button('Attack with all').focus())
    expect(pressFocused('Enter')).toBe(true)
    expect(sent).toEqual([])
    expect(pressFocused(' ')).toBe(false)
    expect(sent).toEqual([{ t: 'ok' }])
  })

  it('leaves Space to a focused button while OK is off', () => {
    buttons('OK', 'Cancel', false)
    settle()
    act(() => button('Cancel').focus())
    expect(pressFocused(' ')).toBe(true)
    expect(sent).toEqual([])
  })

  it('takes neither clicks nor keys for 450 ms after the question changes', () => {
    buttons('OK', 'End Turn')
    click('OK')
    press(' ')
    press('Escape')
    expect(sent).toEqual([])
    settle()
    click('OK')
    click('End Turn')
    expect(sent.map((m) => m.t)).toEqual(['ok', 'cancel'])
  })

  it('leaves the keys to a dialog', () => {
    buttons('OK', 'Cancel')
    settle()
    act(() => useForge.setState({ ask: { t: 'ask', id: 1, kind: 'option' } as unknown as Ask }))
    press(' ')
    press('Escape')
    expect(sent).toEqual([])
  })

  it('Z opens the undo dialog', () => {
    press('z')
    expect(useForge.getState().undoOpen).toBe(true)
  })

  it('gives a spectator the way back instead of buttons', () => {
    act(() => useForge.setState((s) => ({ game: { ...s.game!, localPlayerIds: [] }, returnUrl: '/play' })))
    expect(host.textContent).toContain('Spectating')
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/play')
    act(() => useForge.setState((s) => ({ game: { ...s.game!, gameOver: true } })))
    expect(host.textContent).toContain('Game over')
  })

  it('"In response" stops the timer at once', () => {
    click('In response')
    expect(sent).toEqual([{ t: 'moreTime' }])
  })
})

describe('the respond timer', () => {
  const timer = (seconds: number | null) => act(() => useForge.getState().apply({ t: 'timer', seconds }))
  const seats = (...ai: boolean[]) => act(() => useForge.setState({ players: Object.fromEntries(ai.map((isAI, i) => [i + 1, { id: i + 1, name: `P${i + 1}`, isAI }])) as never }))

  it('alone against AIs there is none: each one is stopped as it starts', () => {
    seats(false, true, true)
    timer(10)
    expect(sent).toEqual([{ t: 'moreTime' }])
    expect(useForge.getState().respondBy).toBeNull()
    timer(null)
    expect(sent).toHaveLength(1)
    timer(10)
    expect(sent).toHaveLength(2)
  })

  it('runs with another person at the table', () => {
    seats(false, false, true)
    timer(10)
    expect(sent).toEqual([])
    expect(useForge.getState().respondBy).not.toBeNull()
  })

  it('counts on the button it will press, in place of its key', () => {
    seats(false, false)
    prompt('Priority: You')
    buttons('OK', 'End Turn')
    timer(10)
    expect(labels()).toContain('Pass priority10s')
    timer(null)
    expect(labels()).toContain('Pass prioritySpace')
  })

  it('stops when you open "Pass until…", and closing it sends nothing', () => {
    seats(false, false)
    timer(10)
    click('Pass until')
    expect(sent).toEqual([{ t: 'moreTime' }])
    timer(null)
    click('Pass until')
    click('Pass until')
    expect(sent).toHaveLength(1)
  })

  it('isn’t a spectator’s to stop', () => {
    seats(false, true)
    act(() => useForge.setState((s) => ({ game: { ...s.game!, localPlayerIds: [] } })))
    timer(10)
    expect(sent).toEqual([])
  })

  it('still counts down when the message can’t be sent, since the server will pass', () => {
    seats(false, true)
    setSendTap(null)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    timer(10)
    warn.mockRestore()
    expect(useForge.getState().respondBy).not.toBeNull()
  })
})

describe('the headline', () => {
  const headline = () => {
    act(() => root.render(<PromptHeadline />))
    return host.textContent
  }

  it('names what is shown to you instead of calling it your move', () => {
    prompt("Looking at cards in Ann's hand")
    buttons('OK', 'End Turn')
    expect(headline()).toMatch(/^Shown to you.*Ann reveals cards from their hand$/)
  })

  it('leads with the instruction, whole, and keeps the card’s words after it', () => {
    prompt('Shock (3) - Shock deals 2 damage to any target.\n\nSelect any target\nTargeted: \nAnn')
    buttons('OK', 'Cancel')
    expect(headline()).toMatch(/^Your move.*Select any targetTargets: Ann/)
    expect(host.innerHTML).not.toContain('line-clamp')
  })
})

describe('pass until…', () => {
  it('sends the choice and closes; Esc closes it without pressing Cancel', () => {
    buttons('OK', 'End Turn')
    settle()
    click('Pass until')
    expect([...host.querySelectorAll('[role=menuitem]')].map((b) => b.textContent)).toEqual(['Until end of turnF2', 'Until Ann’s end step', 'Until my next turnF3'])
    press('Escape')
    expect(host.querySelector('[role=menu]')).toBeNull()
    expect(sent).toEqual([])
    click('Pass until')
    click('Until Ann')
    expect(host.querySelector('[role=menu]')).toBeNull()
    expect(sent).toEqual([{ t: 'yield', kind: 'endStep', playerId: 2 }])
  })

  const stack = (n: number) => act(() => useForge.setState({ stack: Array.from({ length: n }, (_, id) => ({ id, targets: [] })) as never }))

  it('with two or more on the stack, "Resolve all" is one click; not for one, nor for another question', () => {
    prompt('Priority: You')
    buttons('OK', 'End Turn')
    stack(1)
    expect(labels().join()).not.toContain('Resolve all')
    stack(3)
    click('Resolve all 3')
    expect(sent).toEqual([])
    settle()
    click('Resolve all 3')
    expect(sent).toEqual([{ t: 'yield', kind: 'stack' }])
    prompt('Shock (3) - Select any target')
    expect(labels().join()).not.toContain('Resolve all')
  })

  it.each([['F2', 'turn'], ['F3', 'nextTurn']])('%s passes until %s', (key, kind) => {
    buttons('OK', 'End Turn')
    press(key)
    expect(sent).toEqual([])
    settle()
    press(key)
    expect(sent).toEqual([{ t: 'yield', kind }])
  })

  it('its keys close the open menu, and leave a dialog, a running yield and a server without the cap alone', () => {
    settle()
    click('Pass until')
    press('F2')
    expect(host.querySelector('[role=menu]')).toBeNull()
    expect(sent).toHaveLength(1)
    act(() => useForge.setState({ ask: { t: 'ask', id: 1, kind: 'option' } as unknown as Ask }))
    press('F2')
    act(() => useForge.setState({ ask: null }))
    act(() => useForge.getState().apply({ t: 'autopass', yield: { kind: 'turn', label: 'Passing until end of turn' }, hold: false }))
    settle()
    expect(pressFocused('F3')).toBe(false) // or the browser's find would open
    act(() => useForge.getState().apply({ t: 'autopass', yield: null, hold: false }))
    act(() => useForge.setState({ caps: [] }))
    press('F3')
    expect(sent).toHaveLength(1)
  })

  it('holds priority after your own spells from the same menu', () => {
    click('Pass until')
    click('Hold priority after my spells')
    expect(sent).toEqual([{ t: 'holdPriority', on: true }])
  })

  it('while one runs, says what it waits for, with Stop in place of the menu', () => {
    act(() => useForge.getState().apply({ t: 'autopass', yield: { kind: 'endStep', label: 'Passing until Ann’s end step', playerId: 2 }, hold: false }))
    expect(host.textContent).toContain('Passing until Ann’s end step')
    expect(labels()).not.toContain('Pass until… ▲')
    click('Stop')
    expect(sent).toEqual([{ t: 'unyield' }])
  })

  it('points at what stopped it for a moment', () => {
    act(() => useForge.getState().apply({ t: 'autopass', yield: null, hold: false, stopped: 'Ann cast Shock targeting you', stackId: 7 }))
    expect(useBoardUi.getState().hoverStackId).toBe(7)
    act(() => { vi.advanceTimersByTime(3500) })
    expect(useBoardUi.getState().hoverStackId).toBeNull()
  })

  it('needs the server’s autopass cap', () => {
    act(() => useForge.setState({ caps: [] }))
    expect(labels()).not.toContain('Pass until… ▲')
  })
})

describe('pass ahead', () => {
  const offer = (round: number, passed = false) => act(() => useForge.getState().apply({ t: 'ahead', round, open: !passed, passed }))

  it('is offered while someone else decides, and Space takes it once it has settled', () => {
    buttons('OK', 'Cancel', false, false)
    offer(4)
    expect(labels()).toContain('Pass aheadSpace')
    press(' ')
    expect(sent).toEqual([])
    settle()
    press(' ')
    expect(sent).toEqual([{ t: 'passAhead', round: 4 }])
  })

  it('once passed, says so and can be taken back', () => {
    buttons('OK', 'Cancel', false, false)
    offer(4, true)
    expect(host.textContent).toContain('Passed aheadcancelled if anyone acts first')
    click('Undo')
    expect(sent).toEqual([{ t: 'unpassAhead' }])
  })

  it('goes away when the decision is yours', () => {
    offer(4)
    buttons('OK', 'End Turn')
    expect(labels().join()).not.toContain('Pass ahead')
  })

  it('points at what cancelled it', () => {
    act(() => useForge.getState().apply({ t: 'notice', level: 'info', title: 'Pass cancelled', message: 'Ann cast Shock', stackId: 12 }))
    expect(useBoardUi.getState().hoverStackId).toBe(12)
  })
})

describe('a "you may" trigger', () => {
  const confirm = (trigger?: number) => act(() => useForge.getState().apply({ t: 'buttons', playerId: 1, ok: { label: 'Yes', enabled: true }, cancel: { label: 'No', enabled: true }, focusOk: true, trigger }))
  const quest = { id: 3, card: 'Quest for Renewal', text: 'Whenever a creature you control becomes tapped, you may put a quest counter on Quest for Renewal.', yes: true, cardIds: [10] }
  const triggers = (...always: (typeof quest)[]) => act(() => useForge.getState().apply({ t: 'triggers', always }))

  it('has "always" beside each answer, and only while the trigger is asked', () => {
    confirm()
    expect(labels().slice(1, 3)).toEqual(['NoEsc', 'YesSpace'])
    confirm(3)
    expect(labels().slice(1, 5)).toEqual(['NoEsc', 'Always no', 'YesSpace', 'Always yes'])
    buttons('OK', 'End Turn')
    expect(labels().some((l) => l?.startsWith('Always'))).toBe(false)
  })

  it('sends the answer for that trigger; Space and Esc still answer once', () => {
    confirm(3)
    click('Always yes')
    expect(sent).toEqual([]) // too soon: meant for the buttons before
    settle()
    click('Always yes')
    click('Always no')
    press(' ')
    press('Escape')
    expect(sent).toEqual([{ t: 'trigger', id: 3, answer: 'yes' }, { t: 'trigger', id: 3, answer: 'no' }, { t: 'ok' }, { t: 'cancel' }])
  })

  it('a spectator has none', () => {
    act(() => useForge.setState({ game: { ...useForge.getState().game!, localPlayerIds: [] } }))
    confirm(3)
    expect(labels().some((l) => l?.startsWith('Always'))).toBe(false)
  })

  it('has none once the game is over', () => {
    confirm(3)
    act(() => useForge.setState({ game: { ...useForge.getState().game!, gameOver: true } }))
    expect(labels().some((l) => l?.startsWith('Always'))).toBe(false)
  })

  it('the pass menu lists what is remembered, with the way back', () => {
    click('Pass until')
    expect(host.textContent).not.toContain('Ask again')
    triggers(quest, { ...quest, id: 4, card: 'Soul Warden', yes: false })
    expect(host.textContent).toContain('Quest for Renewal: always yes')
    expect(host.textContent).toContain('Soul Warden: always no')
    click('Ask again')
    expect(sent).toEqual([{ t: 'trigger', id: 3, answer: 'ask' }])
    triggers()
    expect(host.textContent).not.toContain('Ask again')
  })

  it('the card says so in its peek, and can undo it once pinned', () => {
    triggers(quest)
    const state = { ...useForge.getState(), cards: { 10: { id: 10, name: 'Quest for Renewal', zone: 'battlefield', keywords: [], counters: {}, text: '' }, 11: { id: 11, name: 'Bear', zone: 'battlefield', keywords: [], counters: {}, text: '' } } as never }
    const show = (id: number, depth: 'peek' | 'inspect') => {
      const s = cardPeek.sections({ kind: 'card', id }, { phase: null, mode: 'main', state, depth }).find((x) => x.key === 'always')
      act(() => root.render(<>{s?.body}</>))
      return host.textContent
    }
    expect(show(11, 'inspect')).toBe('')
    expect(show(10, 'peek')).toBe('Trigger: always yes')
    expect(show(10, 'inspect')).toBe('Trigger: always yesAsk again')
    click('Ask again')
    expect(sent).toEqual([{ t: 'trigger', id: 3, answer: 'ask' }])
    act(() => useBoardUi.setState({ replaying: true })) // a replay shows it, with nothing to press
    expect(show(10, 'inspect')).toBe('Trigger: always yes')
    act(() => useBoardUi.setState({ replaying: false }))
  })

  it('a new connection starts with none', () => {
    triggers(quest)
    act(() => useForge.getState().apply({ t: 'hello', version: 2, inMatch: true, caps: ['triggers'] }))
    expect(useForge.getState().always).toEqual([])
  })
})
