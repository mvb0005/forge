// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIXTURES } from '../board/fixtures'
import { advanceReplay, indexReplay, seekReplay, type Replay } from '../replay'
import type { ServerMessage } from '../protocol'
import { useForge } from '../store'
import { CUES } from './cues'
import type { FxName } from './events'
import type { Stage } from './play'
import { presenter } from './present'
import type { Shot } from './schedule'
import { SCRIPTS, unasked } from './scripts'

const initial = useForge.getState()
const played: Shot[] = []
const sounds: string[] = []
const stage: Stage = { play: (shots) => { played.push(...shots) }, clear: vi.fn() }
let frames: (() => void)[] = []
const make = (over = {}) => presenter({ read: useForge.getState, stage, where: () => () => null, motion: () => 'full', now: () => 0, frame: (f) => { frames.push(f) }, audio: { play: (s) => { sounds.push(s) }, stop: vi.fn() }, ...over })
const paint = () => frames.splice(0).forEach((f) => f())
const life = (n: number): ServerMessage => ({ t: 'state', seq: 1, full: false, players: [{ ...useForge.getState().players[1], life: n }] })

beforeEach(() => {
  played.length = sounds.length = 0
  frames = []
  useForge.setState({ ...initial, ...unasked(FIXTURES[0].state()) }, true)
})

describe('present', () => {
  it('the table is true at once; the cue comes after the paint, with its sound', () => {
    make().present(life(3))
    expect(useForge.getState().players[1].life).toBe(3)
    expect(played).toEqual([])
    paint()
    expect(played.map((s) => [s.name, s.text])).toEqual([['life', '−14']])
    expect(sounds).toEqual(['life'])
  })
  it('a click drops what was waiting', () => {
    const p = make()
    p.present(life(3))
    p.skip()
    paint()
    expect(played).toEqual([])
    expect(stage.clear).toHaveBeenCalled()
  })
  it('a cue that throws never stops the game', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    make({ motion: () => { throw new Error('boom') } }).present(life(3))
    expect(useForge.getState().players[1].life).toBe(3)
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
  it('a full state, and indexing, seeking or advancing a replay, are silent', () => {
    const p = make()
    const s = useForge.getState()
    const full: ServerMessage = { t: 'state', seq: 1, full: true, game: s.game!, players: Object.values(s.players), cards: Object.values(s.cards), stack: s.stack }
    p.present(full)
    const r = { header: { version: 1, caps: [], seat: 0, who: 'x' }, lines: [{ ms: 0, m: full }, { ms: 1, m: { ...life(5), seq: 2 } }, { ms: 2, m: { ...life(4), seq: 3 } }], end: null } as unknown as Replay
    const idx = indexReplay(r, initial)
    seekReplay(r, idx, 1)
    advanceReplay(r, 1, 3)
    paint()
    expect(useForge.getState().players[1].life).toBe(4)
    expect(played).toEqual([])
  })
})

describe('the /?fx page', () => {
  it.each(Object.keys(CUES) as FxName[])('has a script that makes "%s" happen', (name) => {
    const p = make({ now: () => performance.now() })
    for (const m of SCRIPTS[name](useForge.getState(), 1)) p.present(m)
    paint()
    expect(played.map((s) => s.name)).toContain(name)
  })
})
