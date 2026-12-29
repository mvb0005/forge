// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RevealFlyout } from '../board/RevealFlyout'
import { useBoardUi } from '../board/uiStore'
import { setSendTap } from '../net'
import { PeekRoot } from '../popover/PeekRoot'
import { peekTimer, usePopover } from '../popover/store'
import type { Ask, CardDto, ClientMessage, GameDto } from '../protocol'
import { useForge } from '../store'
import { cards } from './fixtures'
import { GameOverModal } from './Global'
import { Overlays } from './Overlays'
import { PromptBar } from './PromptBar'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Esc closes the topmost open thing and nothing else; a key meant for something open over the table never answers the
// prompt too. The prompt here is a priority pass: Space sends ok, Esc is End Turn.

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
    cards: Object.fromEntries(cards.map((c): [number, CardDto] => [c.id, c])),
    prompt: { playerId: 1, message: 'Priority: You', cardId: null },
    buttons: { t: 'buttons', playerId: 1, ok: { label: 'OK', enabled: true }, cancel: { label: 'End Turn', enabled: true }, focusOk: true } as never,
  }, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<><PromptBar /><Overlays /><GameOverModal /><PeekRoot /><RevealFlyout area={() => ({ x: 0, y: 0, w: 600, h: 400 })} /></>))
  act(() => { vi.advanceTimersByTime(SETTLE) })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSendTap(null)
  peekTimer.close()
  usePopover.setState({ peek: null, pinned: null, grownCardId: null })
  useBoardUi.setState({ zoneView: null })
  vi.useRealTimers()
})

const settle = () => act(() => { vi.advanceTimersByTime(SETTLE) })
const buttons = () => [...document.querySelectorAll('button')].filter((b) => !b.closest('.hidden'))
const button = (text: string) => buttons().find((b) => b.textContent?.startsWith(text) || b.title === text)
/** As a mouse does: the focus goes to the button. */
const click = (text: string) => act(() => {
  const b = button(text)
  if (!b) throw new Error(`no "${text}" in ${buttons().map((x) => x.textContent).join(' | ')}`)
  b.focus()
  b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
})
/** A key where the focus is, with what the browser does unless it's prevented: a focused button is pressed. */
const press = (key: string, repeat = false) => act(() => {
  const at = document.activeElement ?? document.body
  if (at.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })) && at instanceof HTMLButtonElement && (key === ' ' || key === 'Enter')) at.click()
})
const target = { key: 'card:10', entity: { kind: 'card', id: 10 }, anchor: { x: 0, y: 0, w: 10, h: 10 } } as const
const types = () => sent.map((m) => m.t)
const confirm = { t: 'ask', id: 3, kind: 'confirm', title: 'Discard?', message: 'Discard a card?', options: ['Yes', 'No'], defaultIndex: 0, cardId: null } as unknown as Ask

const open: [string, () => void, () => boolean][] = [
  ['the ••• menu', () => click('•••'), () => !!button('Concede…')],
  ['the concede question', () => { click('•••'); click('Concede…') }, () => !!button('Keep playing')],
  ['the pass menu', () => click('Pass until'), () => !!document.querySelector('[role=menu]')],
  ['a card’s peek', () => act(() => peekTimer.show(target.key, target)), () => !!usePopover.getState().peek],
  ['a pinned card', () => act(() => usePopover.setState({ pinned: target })), () => !!usePopover.getState().pinned],
  ['a reveal reopened from the Timeline', () => act(() => useForge.setState({ reveals: [{ key: 5, title: '', cardIds: [10], cards: [cards[0]], ownerId: 2, after: null }], revealOpen: 5 } as never)), () => !!document.querySelector('[data-reveal]')],
  ['the undo dialog', () => act(() => useForge.setState({ undoOpen: true })), () => useForge.getState().undoOpen],
  ['the game’s result', () => act(() => useForge.setState({ gameOver: { winner: 'Ann', summary: '' } })), () => !!useForge.getState().gameOver],
]

describe('Esc', () => {
  it.each(open)('closes %s and doesn’t end the turn; the next Esc does', (_, show, shown) => {
    show()
    sent = []
    expect(shown()).toBe(true)
    press('Escape')
    expect(shown()).toBe(false)
    expect(sent).toEqual([])
    press('Escape')
    expect(types()).toEqual(['cancel'])
  })

  it('closes one thing at a time, the top one first', () => {
    click('•••')
    act(() => usePopover.setState({ pinned: target }))
    act(() => useForge.setState({ undoOpen: true }))
    sent = []
    press('Escape')
    expect([usePopover.getState().pinned, useForge.getState().undoOpen, !!button('Concede…')]).toEqual([null, true, true])
    press('Escape')
    expect([useForge.getState().undoOpen, !!button('Concede…')]).toEqual([false, true])
    press('Escape')
    expect(button('Concede…')).toBeUndefined()
    expect(sent).toEqual([])
  })

  it('held down, it closes one thing and goes no further', () => {
    click('•••')
    press('Escape')
    settle()
    press('Escape', true)
    press('Escape', true)
    expect(sent).toEqual([])
    press('Escape')
    expect(types()).toEqual(['cancel'])
  })

  it('does nothing in a question that can’t be declined, not to what is under it either', () => {
    click('•••')
    act(() => useForge.setState({ ask: confirm }))
    press('Escape')
    expect(sent).toEqual([])
    expect(useForge.getState().ask).not.toBeNull()
    expect(button('Concede…')).toBeDefined()
  })

  it('a pass menu that a running yield replaced isn’t open', () => {
    click('Pass until')
    act(() => useForge.setState({ autopass: { ...useForge.getState().autopass, yield: { kind: 'turn', label: 'Passing' } } as never }))
    press('Escape')
    expect(types()).toEqual(['cancel'])
  })
})

describe('Space and Enter', () => {
  for (const key of [' ', 'Enter']) {
    const name = key === ' ' ? 'Space' : key
    it.each([['•••', 'Concede…'], ['Pass until', 'Until end of turn']])(`${name}: an open "%s" menu doesn’t pass priority`, (menu) => {
      click(menu)
      press(key)
      expect(sent).toEqual([])
    })

    it(`${name} presses the menu item reached with Tab, once`, () => {
      click('•••')
      act(() => button('Undo…')!.focus())
      press(key)
      expect(types()).toEqual(['undoPoints', 'undoPoints']) // asked for as it opens, and by the dialog
      expect(useForge.getState().undoOpen).toBe(true)
    })

    it(`${name} right after "Concede…" keeps you in the game`, () => {
      click('•••')
      click('Concede…')
      press(key)
      expect(sent).toEqual([])
    })

    it(`${name} presses the button reached with Tab in a pinned card, not the prompt’s`, () => {
      act(() => usePopover.setState({ pinned: target }))
      act(() => document.querySelector<HTMLElement>('[aria-label=Inspect] button')!.focus())
      press(key)
      expect(usePopover.getState().pinned).toBeNull()
      expect(sent).toEqual([])
    })

    it(`${name} still passes with a card’s peek or a pinned card on screen`, () => {
      act(() => usePopover.setState({ peek: target, pinned: target }))
      press(key)
      expect(types()).toEqual(['ok'])
    })

    it(`${name} after the menu was closed with Esc passes, and doesn’t open it again`, () => {
      click('•••')
      press('Escape')
      press(key)
      expect(types()).toEqual(['ok'])
      expect(button('Concede…')).toBeUndefined()
    })
  }

  it('the Enter that answers a dialog, held down, doesn’t answer the prompt after it', () => {
    act(() => useForge.setState({ ask: { t: 'ask', id: 4, kind: 'input', title: 'X?', message: '', initial: '3', options: null, numeric: true } as unknown as Ask }))
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    press('Enter')
    expect(types()).toEqual(['answer'])
    settle()
    press('Enter', true)
    expect(types()).toEqual(['answer'])
    press('Enter')
    expect(types()).toEqual(['answer', 'ok'])
  })

  it('Enter doesn’t undo while the undo dialog is minimised to look at the board', () => {
    const point = (id: number, after: unknown[]) => ({ id, turn: 3, phase: 'MAIN1', active: 1, priority: 1, after })
    act(() => useForge.setState({ undoOpen: true, undoPoints: [point(2, []), point(1, [{ message: 'x' }])] as never }))
    click('Minimise to look at the board')
    sent = []
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    press('Enter')
    expect(sent).toEqual([])
  })
})
