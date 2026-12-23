import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FIXTURES } from '../board/fixtures'
import { MatchTable } from '../board/MatchTable'
import { useForge } from '../store'
import { CUES } from './cues'
import type { FxName } from './events'
import { stage } from './play'
import { presenter, type Presenter } from './present'
import { SCRIPTS, unasked } from './scripts'
import { useFxSettings, type MotionChoice } from './settings'
import { findEntity, locator } from './where'

// /?fx: every cue on a fixture board, one at a time or thirty at once, at full speed or slowly. No server needed.
// &board=pod picks the board, &play=life starts with one (&n=30, &rate=0.25). The board is put back before each.

const q = new URLSearchParams(location.search)
const NAMES = Object.keys(CUES) as FxName[]
const initial = useForge.getState()
const chip = (on: boolean) => `rounded border px-2 py-0.5 text-left ${on ? 'border-accent bg-accent/20 text-ink' : 'border-line text-ink-dim hover:text-ink'}`

export function DevFx() {
  const [board, setBoard] = useState(q.get('board') ?? 'quiet')
  const [rate, setRate] = useState(Number(q.get('rate')) || 1)
  const [n, setN] = useState(Number(q.get('n')) || 1)
  const [last, setLast] = useState<FxName | null>(null)
  const { motion, setMotion } = useFxSettings()
  const root = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const fx = useRef<Presenter | null>(null)
  const [ready, setReady] = useState(false)

  const reset = (id: string) => useForge.setState({ ...initial, inMatch: true, ...unasked(FIXTURES.find((f) => f.id === id)!.state()) }, true)
  useLayoutEffect(() => {
    reset(board)
    setReady(true)
  }, [board])
  useEffect(() => {
    const s = stage(host.current!, rate)
    const at = (name: string) => findEntity(root.current!, name)
    // Cues the table plays by itself in a game are left to it here too.
    fx.current = presenter({ read: useForge.getState, stage: s, where: () => locator(root.current!), element: at, plays: (name) => !CUES[name].live })
    return () => s.clear()
  }, [rate, ready])

  const play = (name: FxName) => {
    fx.current!.skip()
    reset(board)
    setLast(name)
    // The board settles first, or cards still flying back would be measured on their way.
    setTimeout(() => SCRIPTS[name](useForge.getState(), n).forEach((m) => fx.current!.present(m)), 500)
  }
  useEffect(() => {
    const first = q.get('play') as FxName | null
    if (ready && first && first in SCRIPTS) setTimeout(() => play(first), 400)
  }, [ready])

  return (
    <div className="flex h-full">
      <div ref={root} className="relative min-w-0 flex-1 overflow-hidden">
        {ready && <MatchTable key={board} centerSlot={null} />}
        <div ref={host} data-fx-stage="" className="pointer-events-none absolute inset-0 z-[21] overflow-hidden" />
      </div>
      <div className="lk-text w-52 shrink-0 overflow-y-auto border-l border-line bg-panel p-3 text-xs text-ink">
        <select value={board} onChange={(e) => setBoard(e.target.value)} className="mb-2 w-full bg-panel-2 p-1">{FIXTURES.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
        <div className="mb-2 flex flex-wrap gap-1">
          {[1, 3, 30].map((x) => <button key={x} type="button" className={chip(n === x)} onClick={() => setN(x)}>×{x}</button>)}
          {[1, 0.25].map((x) => <button key={x} type="button" className={chip(rate === x)} onClick={() => setRate(x)}>{x === 1 ? 'full speed' : 'slow'}</button>)}
          {(['system', 'full', 'reduced', 'off'] as MotionChoice[]).map((m) => <button key={m} type="button" className={chip(motion === m)} onClick={() => setMotion(m)}>{m}</button>)}
        </div>
        <div className="flex flex-col gap-1">
          {NAMES.map((name) => {
            const c = CUES[name]
            return <button key={name} type="button" data-cue={name} className={chip(last === name)} onClick={() => play(name)} title={`tier ${c.tier}, ${c.ms} ms${c.hold ? `, holds ${c.hold}` : ''}, sound: ${c.sound ?? 'none'}`}>{name} <span className="text-ink-dim">{c.live ? 'in the game' : c.look}</span></button>
          })}
        </div>
      </div>
    </div>
  )
}
