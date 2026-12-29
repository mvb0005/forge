// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardDto, CombatDto, PlayerDto } from '../protocol'
import { useForge, type ForgeState } from '../store'
import { FIXTURES } from './fixtures'
import { card } from './fixtures/factory'
import { PlayerBorder } from './Seat'
import { useBoardUi } from './uiStore'

const sent = vi.hoisted(() => [] as unknown[])
vi.mock('../net', () => ({ send: (m: unknown) => sent.push(m) }))
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// One seat of a 4-player table at 1280x720: your band is about 108 px high, an opponent's too when it isn't their turn.
const MINE = { x: 832, y: 477, w: 220, h: 243 }
const THEIRS = { x: 832, y: 244, w: 220, h: 108 }
const CMD_W = 77
const AI_1 = { cardIds: new Set<number>(), playerIds: new Set([2]), min: 1, max: 1 }

const initial = useForge.getState()
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  sent.length = 0
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 720)
  const s = FIXTURES.find((f) => f.id === 'four')!.state()
  useForge.setState({ ...initial, inMatch: true, ...s, game: { ...s.game!, phase: 'MAIN1' }, stack: [], combat: null, combatAssist: null, selectable: { cardIds: new Set(), min: 0, max: 0 }, highlighted: new Set() } as ForgeState, true)
  useBoardUi.setState({ zoneView: null, hoverStackId: null, focus: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function seat(id: number, change: Partial<PlayerDto> = {}, cmdW = CMD_W) {
  const player = { ...useForge.getState().players[id], ...change }
  const isMe = id === 1
  useForge.setState((s) => ({ players: { ...s.players, [id]: player } }))
  act(() => root.render(<PlayerBorder player={player} isMe={isMe} region={isMe ? MINE : THEIRS} cmdW={cmdW} turn={3} bodyH={isMe ? 108 : undefined} />))
  return host.firstElementChild as HTMLElement
}
const life = (id: number) => host.querySelector<HTMLElement>(`[data-entity="player:${id}"]`)!

// 20 s: the first one waits for the whole board's modules, seconds when every core is busy with other files
vi.setConfig({ testTimeout: 20_000 })

describe('a seat', () => {
  it('opens your graveyard upward, inside the window, when your seat is at the bottom', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 935, top: 537, right: 970, bottom: 553, width: 35, height: 16, x: 935, y: 537 } as DOMRect)
    const ids = Object.keys(useForge.getState().cards).slice(0, 10).map(Number)
    seat(1, { zones: { ...useForge.getState().players[1].zones, graveyard: ids } })
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'GY 10')!.click())
    const v = host.querySelector<HTMLElement>('[data-zone-viewer]')!
    expect(v.querySelectorAll('[data-zone-card]')).toHaveLength(10)
    expect(v.style.top).toBe('')
    expect(v.style.bottom).toContain('100%')
    expect(parseFloat(v.style.maxHeight)).toBeLessThanOrEqual(537)
  })

  it('shows the commander damage nearest to killing you, and says what else there is', () => {
    seat(1, {
      commanderDamage: [{ cardId: -1, name: 'Omnath', damage: 9 }, { cardId: -2, name: 'Talrand', damage: 14 }, { cardId: -3, name: 'Kenrith', damage: 6 }],
      counters: { experience: 2 },
    })
    expect(host.textContent).toContain('Talrand 14')
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent === '+3')!
    act(() => more.click())
    const list = document.querySelector('[data-facts]')!.textContent
    for (const f of ['Talrand: commander damage14', 'Omnath: commander damage9', 'Kenrith: commander damage6', 'xperience2']) expect(list).toContain(f)
  })

  it('closes an open graveyard on Escape, which then doesn’t reach Cancel or End Turn', () => {
    const ids = Object.values(useForge.getState().cards).slice(0, 3).map((c) => c.id)
    seat(1, { zones: { ...useForge.getState().players[1].zones, graveyard: ids } })
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'GY 3')!.click())
    const passed = vi.fn()
    window.addEventListener('keydown', passed)
    const esc = () => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    esc()
    expect(host.querySelector('[data-zone-viewer]')).toBeNull()
    expect(passed).not.toHaveBeenCalled()
    esc()
    expect(passed).toHaveBeenCalledOnce()
    window.removeEventListener('keydown', passed)
  })

  it('closes that list on Escape, which then doesn’t reach Cancel or End Turn, and on a click elsewhere', () => {
    seat(1, { counters: { experience: 2, energy: 3, rad: 1 } })
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent === '+2')!
    const passed = vi.fn()
    window.addEventListener('keydown', passed)
    act(() => more.click())
    expect(document.querySelector('[data-facts]')).not.toBeNull()
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.querySelector('[data-facts]')).toBeNull()
    expect(passed).not.toHaveBeenCalled()
    window.removeEventListener('keydown', passed)
    act(() => more.click())
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(document.querySelector('[data-facts]')).toBeNull()
    expect(sent).toEqual([])
  })

  it('shows every chip where there is room, without a "+n"', () => {
    seat(2, { poison: 3, counters: {}, commanderDamage: [] }, 0) // no commander beside them
    expect(host.textContent).toContain('Poison 3')
    expect([...host.querySelectorAll('button')].some((b) => /^\+/.test(b.textContent!))).toBe(false)
  })

  it('has a gold edge all around while you can choose that player', () => {
    useForge.setState({ selectable: AI_1 })
    expect(seat(2).style.boxShadow).toMatch(/^inset 0 0 0 2.5px var\(--lk-gold\)/)
  })

  it('is one click target while you can choose that player', () => {
    useForge.setState({ selectable: AI_1 })
    const plate = seat(2)
    act(() => plate.click())
    expect(sent).toEqual([{ t: 'selectPlayer', playerId: 2, shift: false, button: 1 }])
  })

  it('is a click target too when the spell on top of the stack already targets that player', () => {
    useForge.setState({
      selectable: AI_1,
      stack: [{ id: 9, sourceCardId: null, activatorId: 1, text: '', isAbility: false, isTrigger: false, targets: [{ kind: 'player', id: 2 }] }] as unknown as ForgeState['stack'],
    })
    const plate = seat(2)
    act(() => plate.click())
    expect(sent).toEqual([{ t: 'selectPlayer', playerId: 2, shift: false, button: 1 }])
  })

  it('shows the table of a player you can’t choose when clicked', () => {
    const plate = seat(2)
    act(() => plate.click())
    expect(sent).toEqual([])
    expect(useBoardUi.getState().focus).toEqual({ playerId: 2, turn: 3 })
  })

  it('keeps the real life large in combat, with what it would become after an arrow', () => {
    useForge.setState({
      combat: { bands: [{ defender: { kind: 'player', id: 1 }, attackerIds: [], blockerIds: [] }] } as unknown as CombatDto,
      combatAssist: { players: [{ id: 1, lifeAfter: 11 }] } as unknown as ForgeState['combatAssist'],
    })
    seat(1, { life: 20 })
    expect(life(1).textContent).toBe('20')
    expect(host.textContent).toContain('→ 11')
  })

  it('swaps your piles for counts when they would leave no room for your chips above the buttons', () => {
    const attacked = { x: 832, y: 368, w: 220, h: 352 }
    useForge.setState({ combat: { bands: [{ defender: { kind: 'player', id: 1 }, attackerIds: [], blockerIds: [] }] } as unknown as CombatDto })
    const draw = (change: Partial<PlayerDto>) => {
      const player = { ...useForge.getState().players[1], poison: 0, counters: {}, commanderDamage: [], ...change }
      act(() => root.render(<PlayerBorder player={player} isMe region={attacked} cmdW={CMD_W} turn={3} bodyH={216} />))
      return host.textContent!
    }
    expect(draw({})).not.toContain('Exile')
    const text = draw({ poison: 9, counters: { energy: 3 } })
    expect(text).toContain('Exile')
    expect(text).toContain('Poison 9')
  })
})

describe('exiled cards with counters', () => {
  const exiled = (id: number, name: string, counters: Record<string, number> = {}, p: Partial<CardDto> = {}) => card({ id, name, zone: 'exile', counters, ...p })
  // The zone's order: the last one in is the newest, which the viewer shows first.
  const exile = (id: number, cards: CardDto[]) => {
    useForge.setState((s) => ({ cards: { ...s.cards, ...Object.fromEntries(cards.map((c) => [c.id, c])) } }))
    seat(id, { counters: {}, poison: 0, commanderDamage: [], zones: { ...useForge.getState().players[id].zones, exile: cards.map((c) => c.id) } })
  }
  const button = (re: RegExp) => [...host.querySelectorAll('button')].find((b) => re.test(b.textContent!))!
  const mark = () => host.querySelector<HTMLElement>('[data-counting]')
  const shown = () => [...host.querySelectorAll<HTMLElement>('[data-zone-viewer] [data-zone-card], [data-zone-viewer] [data-group]')].map((e) => e.dataset.zoneCard ?? e.textContent)
  const badges = (id: number) => [...host.querySelectorAll(`[data-zone-viewer] [data-zone-card="${id}"] [title$="counter"], [data-zone-viewer] [data-zone-card="${id}"] [title$="counters"]`)].map((e) => e.textContent)
  const some = [exiled(901, 'Ponder'), exiled(902, 'Ancestral Vision', { time: 4 }), exiled(903, 'Opt'), exiled(904, 'Rift Bolt', { time: 1, void: 2 }), exiled(905, 'Terror', { void: 1 })]

  it.each([1, 2])('come first in the viewer, soonest first, apart from the rest (seat %i)', (id) => {
    exile(id, some)
    act(() => button(/^Exile/).click())
    expect(shown()).toEqual(['With counters', '904', '902', '905', 'The rest', '903', '901'])
    expect(badges(904)).toEqual(['Time 1', 'Void 2'])
    expect(badges(902)).toEqual(['Time 4'])
    expect(badges(905)).toEqual(['Void 1'])
    expect(badges(901)).toEqual([])
  })

  it('leave the viewer as it was when no card has any', () => {
    exile(1, [exiled(901, 'Ponder'), exiled(903, 'Opt')])
    expect(mark()).toBeNull()
    act(() => button(/^Exile/).click())
    expect(shown()).toEqual(['903', '901'])
  })

  it('mark the seat with the lowest time count, which follows the cards; a click lists them', () => {
    exile(2, some)
    expect(mark()!.textContent).toBe('1')
    act(() => mark()!.click())
    expect(document.querySelector('[data-facts]')!.textContent).toBe('Time counters in exileRift Bolt1Ancestral Vision4')
    expect(useBoardUi.getState().zoneView).toBeNull()
    expect(useBoardUi.getState().focus).toBeNull()
    act(() => useForge.setState((s) => ({ cards: { ...s.cards, 902: { ...s.cards[902], counters: { time: 3 } }, 904: { ...s.cards[904], counters: {} } } })))
    expect(mark()!.textContent).toBe('3')
  })

  it('don’t mark the seat for counters that don’t count down', () => {
    exile(2, [exiled(905, 'Terror', { void: 1 })])
    expect(mark()).toBeNull()
  })

  it('say nothing of a face-down card you can’t see', () => {
    exile(2, [exiled(901, 'Ponder'), exiled(906, '', { time: 2 }, { hidden: true, faceDown: true })])
    expect(mark()).toBeNull()
    act(() => button(/^Exile/).click())
    expect(shown()).toEqual(['906', '901'])
    expect(badges(906)).toEqual([])
  })
})
