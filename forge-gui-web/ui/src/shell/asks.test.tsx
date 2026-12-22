// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { afterEach, describe, expect, it } from 'vitest'
import { setSendTap } from '../net'
import type { Ask, ClientMessage } from '../protocol'
import { useForge } from '../store'
import { asks, setup } from './fixtures'
import { AskHost } from './Overlays'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Every question the engine can ask (the /?dialogs fixtures): what pressing Enter at once answers, and Esc.

const initial = useForge.getState()
let root: Root | undefined
let host: HTMLDivElement
let sent: ClientMessage[]

function open(name: string, change: Partial<Ask> = {}) {
  close()
  sent = []
  setSendTap((m) => { sent.push(m) })
  useForge.setState(initial, true)
  for (const m of setup) useForge.getState().apply(m)
  const ask = { ...asks.find((a) => a.name === name)!.make(), ...change } as Ask
  useForge.setState({ ask })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<AskHost />))
}
function close() {
  if (root) act(() => root!.unmount())
  root = undefined
  host?.remove()
  setSendTap(null)
}
afterEach(close)

const press = (key: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const click = (text: string, nth = 0) => {
  const b = [...host.querySelectorAll('button')].filter((el) => el.textContent === text)[nth]
  if (!b) throw new Error(`no "${text}"`)
  act(() => b.click())
}
const answers = () => sent.map((m) => (m.t === 'answer' ? m.value : m))

describe('every question opens as a dialog', () => {
  for (const { name } of asks) {
    it(name, () => {
      open(name)
      expect(host.querySelector('[role=dialog]')).not.toBeNull()
      expect(host.textContent).not.toContain('Unsupported question')
    })
  }
})

describe('Enter gives the default answer, Esc none', () => {
  const cases: [string, unknown][] = [
    ['confirm (card)', 0],
    ['option (many)', 2],
    ['input (numeric)', '3'],
    ['damage (trample)', { 'card:12': 3, 'card:13': 2, 'player:2': 1 }], // lethal in order, the rest tramples
    ['damage (no trample)', { 'card:11': 1, 'card:13': 5 }],
    ['arrange (scry)', { top: [20, 21, 22], bottom: [] }],
    ['arrange (top only)', { top: [24, 25], bottom: [] }],
  ]
  for (const [name, want] of cases) {
    it(name, () => {
      open(name)
      press('Enter')
      expect(answers()).toEqual([want])
      expect(useForge.getState().ask).toBeNull()
    })
  }

  for (const name of ['input (text)', 'ability', 'damage (no trample)']) {
    it(`${name}: Esc cancels`, () => {
      open(name)
      press('Escape')
      expect(answers()).toEqual([null])
    })
  }

  it('damage that has to be assigned can’t be escaped', () => {
    open('damage (trample)')
    press('Escape')
    expect(sent).toEqual([])
  })
})

describe('combat damage', () => {
  it('counts 1 as lethal with deathtouch', () => {
    open('damage (trample)')
    const s = useForge.getState()
    act(() => useForge.setState({ cards: { ...s.cards, 10: { ...s.cards[10], keywords: ['trample', 'deathtouch'] } } }))
    click('Lethal in order')
    click('Assign')
    expect(answers()).toEqual([{ 'card:12': 1, 'card:13': 1, 'player:2': 4 }])
  })

  it('can’t be answered until all of it is assigned', () => {
    open('damage (trample)')
    click('Reset')
    expect(host.textContent).toContain('6 left to assign')
    press('Enter')
    expect(sent).toEqual([])
    click('+rest', 1)
    press('Enter')
    expect(answers()).toEqual([{ 'card:12': 0, 'card:13': 6, 'player:2': 0 }])
  })
})

describe('sharing an amount', () => {
  it('starts at the least each may get, and Split evenly gives the rest to the first', () => {
    open('amount')
    expect(host.textContent).toContain('2 left to assign')
    press('Enter')
    expect(sent).toEqual([])
    click('Split evenly')
    press('Enter')
    expect(answers()).toEqual([{ 0: 2, 1: 2, 2: 1 }])
  })
})

describe('arranging cards', () => {
  it('moves a card to the bottom, and an arrow changes its place', () => {
    open('arrange (scry)')
    click('⤓', 0) // the first card
    click('→', 0) // the new first card goes one later
    press('Enter')
    expect(answers()).toEqual([{ top: [22, 21], bottom: [20] }])
  })

  it('draws only the cards that move, and counts the rest', () => {
    open('arrange (scry)')
    expect(host.querySelectorAll('[draggable]').length).toBe(3)
    expect(host.textContent).toContain('The other 87 cards of the pile stay in between')
  })

  it('an old replay’s whole pile shows as the cards that move and a count', () => {
    open('arrange (old replay)')
    expect(host.querySelectorAll('[draggable]').length).toBe(2)
    expect(host.textContent).toContain('The other 3 cards of the pile stay in between')
  })
})
