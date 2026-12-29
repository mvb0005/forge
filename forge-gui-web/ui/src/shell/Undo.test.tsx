// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { send, setSendTap } from '../net'
import type { Ask, ClientMessage, GameDto, UndoRequest } from '../protocol'
import { useForge } from '../store'
import { AskHost } from './Overlays'
import { PromptBar, PromptHeadline } from './PromptBar'
import { undoHasKeys, UndoHost } from './Undo'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const discard = { t: 'ask', id: 3, kind: 'confirm', title: 'Discard?', message: 'Discard a card?', options: ['Yes', 'No'], defaultIndex: 0, cardId: null } as unknown as Ask
const request = (waiting: number[]): UndoRequest => ({ id: 9, by: 2, turn: 3, phase: 'MAIN1', active: 2, priority: 2, waiting, approved: false })

let root: Root | undefined
let host: HTMLDivElement | undefined
let sent: ClientMessage[] = []

function mount(ask: Ask | null, req: UndoRequest | null) {
  sent = []
  setSendTap((m) => { sent.push(m) })
  useForge.setState({
    game: { localPlayerIds: [1] } as unknown as GameDto,
    players: { 1: { id: 1, name: 'You' }, 2: { id: 2, name: 'Ann' } } as never,
    ask, undoRequest: req, undoOpen: false, undoPoints: null,
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<><AskHost /><UndoHost /></>))
}

const press = (key: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
const dialogs = () => [...document.querySelectorAll('[role=dialog]')].filter((d) => !d.closest('.hidden')).map((d) => d.getAttribute('aria-label'))

afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = undefined
  setSendTap(null)
})

describe('an undo request to answer', () => {
  it('has the keys: Esc declines it and nothing else', () => {
    mount(discard, request([1]))
    expect(dialogs()).toEqual(['Undo?'])
    press('Escape')
    expect(sent).toEqual([{ t: 'undoAnswer', id: 9, accept: false }])
  })

  it('Enter accepts it, and does not answer the ask behind it', () => {
    mount(discard, request([1]))
    press('Enter')
    expect(sent).toEqual([{ t: 'undoAnswer', id: 9, accept: true }])
  })

  it('says whose choice an accepted undo waits for', () => {
    mount(null, { ...request([]), approved: true, waitingOn: 1 })
    expect(document.body.textContent).toContain('once you finish your choice')
    act(() => useForge.setState({ undoRequest: { ...request([]), approved: true, waitingOn: 2 } }))
    expect(document.body.textContent).toContain('once Ann finishes their choice')
  })

  it('gives the ask back once answered', () => {
    mount(discard, request([1]))
    act(() => useForge.setState({ undoRequest: null }))
    expect(dialogs()).toEqual(['Discard?'])
  })

  it('takes no keys while it waits on someone else', () => {
    mount(null, request([3]))
    expect(undoHasKeys(useForge.getState())).toBe(false)
    expect(dialogs()).toEqual([])
  })
})

describe('while the game is rewound', () => {
  const running: UndoRequest = { ...request([]), approved: true, running: true }
  const buttons = { t: 'buttons', playerId: 1, ok: { label: 'OK', enabled: true }, cancel: { label: 'End Turn', enabled: true }, focusOk: true } as const
  const apply = useForge.getState().apply
  const plate = () => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => /OK|Pass|End/.test(b.textContent ?? ''))

  function rewinding() {
    mount(discard, null)
    act(() => root!.render(<><PromptHeadline /><PromptBar /><AskHost /><UndoHost /></>))
    act(() => { useForge.setState({ caps: ['autopass'] }); apply(buttons); apply({ t: 'undo', request: running }) })
  }

  it('says so, takes back what was asked, and presses nothing', () => {
    rewinding()
    expect(document.body.textContent).toContain('Rewinding…')
    expect(document.querySelector('[data-undo-request]')?.textContent).toContain('Rewinding to')
    expect(dialogs()).toEqual([])
    expect(plate().length).toBeGreaterThan(0)
    expect(plate().every((b) => b.disabled || b.closest('[inert]'))).toBe(true)
    expect(plate().map((b) => b.textContent).join()).toContain('Pass until')
    press(' ')
    press('Escape')
    press('F2')
    expect(sent).toEqual([])
  })

  it('drops moves instead of keeping them, and lets a concession through', () => {
    rewinding()
    expect(send({ t: 'selectCard', cardId: 5, shift: false, button: 1 })).toBe(false)
    expect(send({ t: 'answer', id: 3, value: true })).toBe(false)
    expect(send({ t: 'concede' })).toBe(true)
    act(() => { apply({ t: 'undo' }); apply(buttons) })
    expect(sent).toEqual([{ t: 'concede' }])
    expect(plate().every((b) => !b.disabled && !b.closest('[inert]'))).toBe(true)
    expect(send({ t: 'ok' })).toBe(true)
  })

  it('takes "always yes" and "always no" away, and drops "ask again"', () => {
    rewinding()
    act(() => { apply({ t: 'undo' }); apply({ ...buttons, trigger: 4 }) })
    expect(document.body.textContent).toContain('Always yes')
    act(() => apply({ t: 'undo', request: running }))
    expect(document.body.textContent).not.toContain('Always')
    expect(send({ t: 'trigger', id: 4, answer: 'yes' })).toBe(false)
    expect(send({ t: 'trigger', id: 4, answer: 'ask' })).toBe(false)
    expect(sent).toEqual([])
  })

  it('listens again after a reconnect that missed the end', () => {
    rewinding()
    act(() => apply({ t: 'hello', version: 2, caps: [], inMatch: true, seat: 0 } as never))
    expect(send({ t: 'ok' })).toBe(true)
  })

  it('does not stop anyone while it only waits for a choice', () => {
    mount(null, { ...request([]), approved: true, waitingOn: 1 })
    expect(send({ t: 'ok' })).toBe(true)
  })
})
