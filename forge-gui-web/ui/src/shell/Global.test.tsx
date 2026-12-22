// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { GameDto } from '../protocol'
import { useForge } from '../store'
import { GameOverModal } from './Global'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const initial = useForge.getState()
const names = ['You', 'Ann', 'Bob', 'Cy']
let root: Root | undefined
let host: HTMLDivElement | undefined

function mount(winner: string | null, summary: string, lost: string[]) {
  useForge.setState({
    ...initial,
    game: { localPlayerIds: [0] } as unknown as GameDto,
    players: Object.fromEntries(names.map((name, id) => [id, { id, name, hasLost: lost.includes(name) }])) as never,
    gameOver: { winner, summary },
  }, true)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(<GameOverModal />))
  const headline = host.querySelector('.font-title')!
  return { headline: headline.textContent, tone: headline.className, line: headline.nextElementSibling!.textContent }
}

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  useForge.setState(initial, true)
})

describe('the game-over headline', () => {
  it('is a defeat when you concede and the others were still in, with no winner named', () => {
    const { headline, tone, line } = mount(null, 'The game ended on turn 7 without a winner', ['You'])
    expect(headline).toBe('Defeat')
    expect(tone).toContain('text-danger')
    expect(line).toBe('You lost, and the game ended without a winner')
  })

  it('is a draw when everyone lost', () => {
    const { headline, tone, line } = mount(null, 'The game is a draw', names)
    expect(headline).toBe('Draw')
    expect(tone).toContain('text-ink')
    expect(line).toBe('Nobody won')
  })

  it('is a defeat that names the winner when someone else won', () => {
    const { headline, tone, line } = mount('Ann', 'Ann won on turn 9', ['You', 'Bob', 'Cy'])
    expect(headline).toBe('Defeat')
    expect(tone).toContain('text-danger')
    expect(line).toBe('Ann wins the game')
  })

  it('is a victory when you win', () => {
    const { headline, tone, line } = mount('You', 'You won on turn 9', ['Ann', 'Bob', 'Cy'])
    expect(headline).toBe('Victory')
    expect(tone).toContain('text-playable')
    expect(line).toBe('You won the game')
  })
})
