// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useForge, type ForgeState } from '../store'
import { CardLayer, useTableLayout } from '../table/CardLayer'
import { FIXTURES } from './fixtures'
import { CommandSlots } from './Seat'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 20_000 })

// What the server calls `playable` glows (frost) on the table, and nothing else does.

const initial = useForge.getState()
let root: Root
let host: HTMLDivElement

function Table() {
  const { layout } = useTableLayout({ w: 1366, h: 768 })
  return <div><CardLayer layout={layout} /><CommandSlots regions={layout.regions} /></div>
}
/** The table with one of your hand cards as your commander, in the command zone. */
function mount() {
  const s = FIXTURES.find((f) => f.id === 'four')!.state()
  const me = s.players![1]
  const [commander, ...hand] = me.zones.hand
  useForge.setState({
    ...initial, inMatch: true, ...s, stack: [], combat: null, combatAssist: null, playable: new Set(), selectable: { cardIds: new Set(), playerIds: new Set(), min: 0, max: 0 }, highlighted: new Set(),
    cards: { ...s.cards, [commander]: { ...s.cards![commander], zone: 'command' } },
    players: { ...s.players, 1: { ...me, zones: { ...me.zones, hand, command: [commander] }, commanders: [{ cardId: commander, tax: 2, casts: 1 }] } },
  } as ForgeState, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Table />))
  return { commander, hand }
}
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const glows = (e: Element) => [e, ...e.querySelectorAll('*')].some((x) => (x.getAttribute('style') ?? '').includes('--lk-frost-soft'))
const lit = (id: number) => glows(host.querySelector(`[data-ids~="${id}"]:not([data-ghost])`)!)
const chip = () => glows(host.querySelector('[title*="Commander tax"]')!)
const play = (...ids: number[]) => act(() => useForge.setState({ playable: new Set(ids) }))

describe('what is playable', () => {
  it('glows in the hand and in the command zone, until it no longer is', () => {
    const { commander, hand } = mount()
    expect([lit(hand[0]), lit(commander), chip()]).toEqual([false, false, false])
    play(hand[0])
    expect([lit(hand[0]), lit(hand[1]), lit(commander), chip()]).toEqual([true, false, false, false])
    play(commander)
    expect([lit(hand[0]), lit(commander), chip()]).toEqual([false, true, true])
  })

  it('gives way while you are choosing cards', () => {
    const { commander, hand } = mount()
    play(hand[0], commander)
    act(() => useForge.setState({ selectable: { cardIds: new Set([hand[1]]), playerIds: new Set(), min: 1, max: 1 } }))
    expect([lit(hand[0]), lit(commander), chip()]).toEqual([false, false, false])
  })
})
