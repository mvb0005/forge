// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardDto, StackItemDto } from '../protocol'
import { useForge, type ForgeState } from '../store'
import { FIXTURES } from './fixtures'
import { SidePanel } from './Preview'
import { effect } from './Stack'
import { useBoardUi } from './uiStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The right-hand column at a laptop's height and a desktop's. jsdom has no layout: every measured box is `size`, and
// how it looks is for screenshots; column.test.ts has the heights.

const LAPTOP = [188, 736] as const
const DESKTOP = [256, 1048] as const
const initial = useForge.getState()
let root: Root | undefined
let host: HTMLDivElement
let size: readonly [number, number]

beforeEach(() => {
  size = LAPTOP
  vi.stubGlobal('ResizeObserver', class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    // the stack's box is the column's foot, the column itself the whole height
    observe(el: Element) {
      const height = el.querySelector('[data-status]') ? size[1] : size[1] * 0.36
      this.cb([{ contentRect: { width: size[0], height } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  host.remove()
  vi.unstubAllGlobals()
})

const named = (name: string) => Object.values(useForge.getState().cards).find((c) => c.name === name)!
function show(change: (s: ForgeState) => Partial<ForgeState> = () => ({}), fixture = 'quiet') {
  useForge.setState({ ...initial, inMatch: true, ...FIXTURES.find((f) => f.id === fixture)!.state() }, true)
  useForge.setState(change(useForge.getState()))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<SidePanel />))
}
const item = (id: number, name: string, more: Partial<StackItemDto> = {}): StackItemDto =>
  ({ id, sourceCardId: named(name).id, activatorId: named(name).controllerId, text: '', isAbility: false, isTrigger: false, targets: [], ...more })
const trigger = (id: number, name: string, text: string) => item(id, name, { isAbility: true, isTrigger: true, text })
const row = (id: number) => host.querySelector<HTMLElement>(`[data-entity="stack:${id}"]`)!
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-stack] > *')]
const chips = (el: Element) => [...el.querySelectorAll('[data-targets] > *')].map((e) => e.textContent)

describe('the stack', () => {
  const five = () => [
    item(5, 'Counterspell', { text: 'Counterspell (71) - Counter target spell.' }),
    item(4, 'Swords to Plowshares', { targets: [{ kind: 'card', id: named('Murktide Regent').id }, { kind: 'player', id: 1 }] }),
    trigger(3, 'Bitterblossom', 'At the beginning of your upkeep, you lose 1 life. [Phase: Forge AI]'),
    trigger(2, 'Phyrexian Arena', 'You draw a card.'),
    trigger(1, 'Phyrexian Arena', 'You draw a card.'),
  ]

  it('has a row for every item, the newest on top, and says how many there are', () => {
    show(() => ({ stack: five() }))
    expect(rows().map((r) => r.dataset.entity)).toEqual(['stack:5', 'stack:4', 'stack:3', 'stack:2', 'stack:1'])
    expect(host.querySelector('[data-stack-count]')!.textContent).toContain('5')
    expect(row(5).textContent).toMatch(/Counterspell.*Spell.*Forge AI.*next/)
    expect(row(4).textContent).toMatch(/Swords to Plowshares.*You/)
    expect(row(3).textContent).toMatch(/Bitterblossom.*Forge AI/)
  })

  it('puts whose a lower item is beside its name when they don’t all fit', () => {
    show(() => ({ stack: five() }))
    expect(row(4).textContent).toMatch(/^.*Swords to Plowshares.*You→/)
    expect(row(4).textContent).not.toContain('Spell')
    expect(row(3).querySelector('[title="Trigger"]')).not.toBeNull()
    act(() => useForge.setState({ stack: five().slice(3) }))
    expect(row(1).textContent).toContain('Trigger')
  })

  it('names the targets in the row, whose they are, and never says there are none', () => {
    show(() => ({ stack: five() }))
    expect(chips(row(4))).toEqual(['→ Murktide Regent · Forge AI', '→ You'])
    expect(host.textContent).not.toContain('No targets')
  })

  it('says what an item does without the engine’s ids and notes', () => {
    show(() => ({ stack: five() }))
    expect(row(5).textContent).toContain('Counter target spell.')
    expect(row(5).textContent).not.toContain('(71)')
    // a trigger's row says what it does; the whole of it is on hover
    expect(row(3).textContent).toContain('You lose 1 life.')
    expect(row(3).textContent).not.toContain('At the beginning')
    expect(row(3).querySelector('[title^="At the beginning of your upkeep"]')).not.toBeNull()
    expect(row(3).textContent).not.toContain('[')
  })

  it('goes back to the top when something new lands on it', () => {
    show(() => ({ stack: five().slice(1) }))
    const list = host.querySelector('[data-stack]')!
    list.scrollTop = 40
    act(() => useForge.setState((s) => ({ stack: [...s.stack] })))
    expect(list.scrollTop).toBe(40)
    act(() => useForge.setState({ stack: five() }))
    expect(list.scrollTop).toBe(0)
  })

  it('lets no arrow start from a row scrolled out of sight', () => {
    show(() => ({ stack: five() }))
    const list = host.querySelector('[data-stack]')!
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this === list ? new DOMRect(0, 0, 180, 100) : new DOMRect(0, rows().indexOf(this as HTMLElement) * 45, 180, 40)
    })
    act(() => { list.dispatchEvent(new Event('scroll', { bubbles: true })) })
    expect(rows().map((r) => r.hasAttribute('data-ghost'))).toEqual([false, false, true, true, true])
    // and they come back, with the arrows measured again, when the list gets its height
    const before = useBoardUi.getState().settled
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(() => new DOMRect(0, 0, 180, 40))
    act(() => useForge.setState((s) => ({ stack: [...s.stack] })))
    expect(rows().some((r) => r.hasAttribute('data-ghost'))).toBe(false)
    expect(useBoardUi.getState().settled).toBe(before + 1)
    vi.restoreAllMocks()
  })

  it('shows the only item as its whole card where there is room, and as a row where there isn’t', () => {
    show()
    expect(host.querySelector('[data-targets]')).not.toBeNull()
    act(() => root!.unmount())
    host.remove()
    size = DESKTOP
    show()
    expect(host.querySelector('[data-targets]')).toBeNull()
    expect(host.textContent).toMatch(/Target.*Steel Leaf Champion/)
  })

  it('names the spell a counterspell targets', () => {
    for (const s of [LAPTOP, DESKTOP]) {
      size = s
      show(() => ({ stack: [item(5, 'Counterspell', { targetStackIds: [4] }), item(4, 'Swords to Plowshares')] }))
      expect(chips(row(5))).toEqual(['→ Swords to Plowshares · on the stack'])
      // the target has left the stack
      act(() => useForge.setState((x) => ({ stack: x.stack.slice(0, 1) })))
      expect(row(5).textContent).not.toContain('Swords')
      act(() => root!.unmount())
      host.remove()
    }
    show()
  })

  it('calls a targeted ability by its card', () => {
    show(() => ({ stack: [item(5, 'Counterspell', { targetStackIds: [3, 2] }), trigger(3, 'Bitterblossom', 'x'), { ...trigger(2, 'Phyrexian Arena', 'A nameless ability'), sourceCardId: null }] }))
    expect(chips(row(5))).toEqual(['→ Bitterblossom · on the stack', '→ A nameless ability · on the stack'])
  })
})

describe('what a trigger does', () => {
  it('starts after what set it off', () => {
    expect(effect('At the beginning of your upkeep, you draw a card and you lose 1 life.', 'Phyrexian Arena')).toBe('You draw a card and you lose 1 life.')
    expect(effect('Counter target spell.', 'Counterspell')).toBe('Counter target spell.')
  })

  it('is not cut inside a name with a comma', () => {
    const name = 'Thalia, Guardian of Thraben'
    expect(effect(`When ${name} enters the battlefield, draw a card.`, name)).toBe('Draw a card.')
    expect(effect(`Whenever a creature dies, ${name} gets +1/+1.`, name)).toBe(`${name} gets +1/+1.`)
  })

  it('is left whole when the first comma is a list’s', () => {
    for (const t of ['Whenever you cast an artifact, instant, or sorcery spell, draw a card.', 'Whenever you cast an instant, or sorcery spell, draw a card.']) expect(effect(t, 'Archmage')).toBe(t)
  })
})

describe('the timeline', () => {
  it('leaves what is now to the turn box in a short column', () => {
    show()
    expect(host.textContent).not.toContain('Now: ')
    act(() => root!.unmount())
    host.remove()
    size = DESKTOP
    show()
    expect(host.textContent).toContain('Now: Your turn · Main Phase')
  })
})

describe('the spell you are casting', () => {
  const cast = (instruction: string, more: Partial<ForgeState> = {}) => (s: ForgeState): Partial<ForgeState> => {
    const c = named('Swords to Plowshares')
    return {
      stack: [], cards: { ...s.cards, [c.id]: { ...c, zone: 'stack' } as CardDto }, highlighted: new Set([`card:${named('Murktide Regent').id}`, `card:${c.id}`]),
      prompt: { playerId: 1, cardId: c.id, message: `Swords to Plowshares (${c.id}) - Exile target creature.\n\n${instruction}` }, ...more,
    }
  }
  const casting = () => host.querySelector<HTMLElement>('[data-casting]')

  it('is on top of the stack from the click on, with what it targets so far', () => {
    show(cast('Pay Mana Cost: {W}'))
    expect(casting()!.textContent).toContain('Swords to Plowshares')
    expect(chips(casting()!)).toEqual(['→ Murktide Regent · Forge AI'])
    expect(host.textContent).not.toContain('nothing to resolve')
  })

  it('is above what it answers, which still resolves first until it is cast', () => {
    show((s) => ({ ...cast('Select target creature')(s), stack: s.stack }))
    expect(rows()[0]).toBe(casting())
    expect(rows()).toHaveLength(2)
  })

  it('does not call what is picked to pay a cost a target', () => {
    show(cast('Select a creature to sacrifice'))
    expect(casting()).not.toBeNull()
    expect(chips(casting()!)).toEqual([])
  })

  it('is there while a dialog asks about it, when the prompt is an older one', () => {
    show(cast('', { prompt: { playerId: 1, cardId: null, message: 'Priority: You' } }))
    expect(casting()).not.toBeNull()
  })

  it('gives way to its stack item, though the old prompt is still there', () => {
    show(cast('Pay Mana Cost: {W}'))
    act(() => useForge.setState({ stack: [item(9, 'Swords to Plowshares')] }))
    expect(casting()).toBeNull()
    expect(rows()).toHaveLength(1)
  })

  it('goes away when you cancel', () => {
    show(cast('Pay Mana Cost: {W}'))
    act(() => useForge.setState((s) => ({ cards: { ...s.cards, [named('Swords to Plowshares').id]: { ...named('Swords to Plowshares'), zone: 'hand' } } })))
    expect(casting()).toBeNull()
    expect(host.textContent).toContain('nothing to resolve')
  })

  it('is only ever yours', () => {
    show((s) => ({ ...cast('Pay Mana Cost: {W}')(s), game: { ...s.game!, localPlayerIds: [] } }))
    expect(casting()).toBeNull()
  })
})

describe('the combat box', () => {
  const strip = () => host.querySelector<HTMLElement>('[data-combat-strip]')!
  const memo = { turn: 12, attackerId: 2, life: { 1: 40 }, ids: [-1, -2], names: { [-1]: 'Hill Giant', [-2]: 'Hill Giant' } }
  const over = (s: ForgeState): Partial<ForgeState> => ({ combat: null, combatAssist: null, combatMemo: memo, game: { ...s.game!, turn: 12, phase: 'MAIN2' } })

  it('is one line once combat is over in a short column, and opens on a click', () => {
    show(over, 'pod')
    expect(strip().dataset.combatStrip).toBe('folded')
    expect(strip().textContent).toContain('Died: Hill Giant ×2')
    expect(strip().getAttribute('aria-label')).toMatch(/^Last combat/)
    act(() => strip().click())
    expect(strip().dataset.combatStrip).toBe('')
    expect(strip().textContent).toContain('Died: Hill Giant ×2')
    act(() => strip().querySelector('button')!.click())
    expect(strip().dataset.combatStrip).toBe('folded')
  })

  it('folds again for the next combat', () => {
    show(over, 'pod')
    act(() => strip().click())
    act(() => useForge.setState({ combatMemo: { ...memo, turn: 13 } }))
    expect(strip().dataset.combatStrip).toBe('folded')
  })

  it('stays open on a desktop', () => {
    size = DESKTOP
    show(over, 'pod')
    expect(strip().dataset.combatStrip).toBe('')
    expect(strip().querySelectorAll('[data-step]')).toHaveLength(3)
  })

  it('says lethal damage before anything else', () => {
    show((s) => ({ combatAssist: { attackers: [], blockers: [], players: [{ id: s.game!.localPlayerIds[0], lifeAfter: -3, poisonAfter: 0, lethal: true }] } }), 'pod')
    expect(strip().children[1].textContent).toContain('lethal')
  })
})

describe('the turn box', () => {
  it('is as high whatever it says and whatever is on the stack', () => {
    const height = () => host.querySelector<HTMLElement>('[data-status]')!.parentElement!.style.height
    show()
    const h = height()
    act(() => useForge.setState({ stack: [], prompt: { playerId: 1, cardId: null, message: 'word '.repeat(200) } }))
    expect(height()).toBe(h)
  })
})
