import { useEffect, useMemo, useState } from 'react'
import { stepWords, turnOf } from '../look/phase'
import { send } from '../net'
import type { PhaseName, PlayerDto, UndoPoint } from '../protocol'
import { useForge } from '../store'
import { EnterHint, Frame, MinimizeCtx, useMinimized } from './Frame'
import { Btn, Kbd, useDialogKeys } from './ui'

// Undo (docs/UNDO.md): pick a point of the game's history to rewind to. The server keeps the points and decides;
// this only shows them, and the request while the other people at the table answer it.

const NONE: number[] = []

/** An undo dialog or a request to answer is up: it has the keys, and the engine's own ask waits behind it. */
export const undoHasKeys = (s: ReturnType<typeof useForge.getState>) =>
  s.undoOpen || !!s.undoRequest?.waiting.some((id) => s.game?.localPlayerIds.includes(id))

/** Opens the undo dialog (Z, the menu). Seats only: a spectator has nothing to take back. */
export function openUndo() {
  const s = useForge.getState()
  if (!s.game?.localPlayerIds.length || s.gameOver) return
  s.setUndoOpen(true)
  send({ t: 'undoPoints' })
}

export function UndoHost() {
  const open = useForge((s) => s.undoOpen)
  const [minimized, setMinimized] = useState(false)
  return (
    <>
      {open && (
        <MinimizeCtx.Provider value={{ minimized, setMinimized }}>
          <UndoDialog />
        </MinimizeCtx.Provider>
      )}
      <UndoRequestView />
    </>
  )
}

const nameOf = (players: Record<number, PlayerDto>, local: number[], id: number | undefined) =>
  id == null || id < 0 ? '' : local.includes(id) ? 'You' : (players[id]?.name ?? '?')

function where(players: Record<number, PlayerDto>, local: number[], p: { turn?: number; phase?: PhaseName | ''; active?: number }) {
  const active = p.active == null ? undefined : players[p.active]
  const turn = active ? turnOf(active.name, local.includes(active.id)) : `Turn ${p.turn}`
  const step = stepWords(p.phase || null)
  return `${turn} ${p.turn}${step ? ` · ${step}` : ''}`
}

function UndoDialog() {
  const points = useForge((s) => s.undoPoints)
  const players = useForge((s) => s.players)
  const local = useForge((s) => s.game?.localPlayerIds ?? NONE)
  const logSize = useForge((s) => s.game?.log?.length ?? 0)
  const close = () => useForge.getState().setUndoOpen(false)
  // the newest point with nothing after it is where the game is now
  const pickable = useMemo(() => (points ?? []).filter((p) => p.after.length > 0), [points])
  const [chosen, setChosen] = useState<number | null>(null)
  const sel = chosen != null && pickable.some((p) => p.id === chosen) ? chosen : (pickable[0]?.id ?? null)

  useEffect(() => {
    send({ t: 'undoPoints' }) // the game moved on while the dialog was up
  }, [logSize])

  const go = () => {
    if (sel == null) return
    send({ t: 'undoTo', id: sel })
    close()
  }
  useDialogKeys(true, useMinimized() ? undefined : go, close)

  const turns: { turn: number; head: string; points: UndoPoint[] }[] = []
  for (const p of points ?? []) {
    const last = turns[turns.length - 1]
    if (last && last.turn === p.turn) last.points.push(p)
    else turns.push({ turn: p.turn, head: where(players, local, { turn: p.turn, active: p.active }), points: [p] })
  }

  return (
    <Frame
      title="Undo"
      message="Pick where to go back to. The game returns to exactly that moment; in a game with other people, they must accept."
      size="lg"
      hint={<span className="inline-flex gap-3"><EnterHint label="undo to here" /> <span><Kbd>Esc</Kbd> close</span></span>}
      footer={<>
        <Btn variant="ghost" onClick={close}>Cancel</Btn>
        <Btn variant="primary" disabled={sel == null} onClick={go}>Undo to here</Btn>
      </>}
    >
      {points == null && <p className="text-ink-dim">Loading the game's history…</p>}
      {points != null && pickable.length === 0 && <p className="text-ink-dim">Nothing to undo yet.</p>}
      <div className="flex flex-col gap-4">
        {turns.map((t) => (
          <section key={t.turn}>
            <h3 className="mb-1.5 font-title text-sm font-bold uppercase tracking-wide text-ink-dim">{t.head}</h3>
            <ol className="flex flex-col gap-1">
              {t.points.map((p) => {
                const now = p.after.length === 0
                const actor = nameOf(players, local, p.priority)
                const on = p.id === sel
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      disabled={now}
                      data-undo-point={p.id}
                      onClick={() => setChosen(p.id)}
                      onDoubleClick={() => { setChosen(p.id); send({ t: 'undoTo', id: p.id }); close() }}
                      className={`w-full rounded-lg border px-3 py-2 text-left transition ${on ? 'border-accent bg-panel-2' : 'border-line hover:bg-panel-2'} ${now ? 'opacity-60' : ''}`}
                    >
                      <div className="flex items-baseline gap-2 text-sm">
                        <span className="font-bold">{stepWords(p.phase || null) || 'Start'}</span>
                        {actor && <span className="text-ink-dim">{actor === 'You' ? 'your move' : `${actor} to act`}</span>}
                        {now && <span className="ml-auto text-xs text-ink-dim">now</span>}
                      </div>
                      {!now && (
                        <ul className="mt-1 text-[13px] text-ink-dim">
                          {p.after.slice(0, 3).map((e, i) => <li key={i} className="truncate">{e.message}</li>)}
                          {p.after.length > 3 && <li>+{p.after.length - 3} more</li>}
                        </ul>
                      )}
                    </button>
                  </li>
                )
              })}
            </ol>
          </section>
        ))}
      </div>
    </Frame>
  )
}

/** The open request: answer it, or see whom it waits for. */
function UndoRequestView() {
  const req = useForge((s) => s.undoRequest)
  const players = useForge((s) => s.players)
  const local = useForge((s) => s.game?.localPlayerIds ?? NONE)
  if (!req) return null
  const label = where(players, local, req)
  const mine = local.includes(req.by)
  const asked = req.waiting.some((id) => local.includes(id))
  if (asked) {
    return <UndoAsk id={req.id} who={nameOf(players, local, req.by)} label={label} />
  }
  const others = req.waiting.map((id) => nameOf(players, local, id)).join(', ')
  const status = req.running
    ? `Rewinding to ${label}…`
    : req.approved
    ? req.waitingOn != null ? `Undo to ${label}: once ${local.includes(req.waitingOn) ? 'you finish your' : `${nameOf(players, local, req.waitingOn)} finishes their`} choice` : `Undoing to ${label}…`
    : `Undo to ${label}: waiting for ${others}`
  return (
    <div data-undo-request className="shell-in lk-plate fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full px-5 py-2.5 text-sm">
      <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
      <span>{mine ? status : `${nameOf(players, local, req.by)} asked to undo. ${status}`}</span>
      {mine && !req.approved && <Btn variant="ghost" onClick={() => send({ t: 'undoWithdraw' })}>Withdraw</Btn>}
    </div>
  )
}

function UndoAsk({ id, who, label }: { id: number; who: string; label: string }) {
  const [minimized, setMinimized] = useState(false)
  const answer = (accept: boolean) => send({ t: 'undoAnswer', id, accept })
  return (
    <MinimizeCtx.Provider value={{ minimized, setMinimized }}>
      <UndoAskBody who={who} label={label} answer={answer} />
    </MinimizeCtx.Provider>
  )
}

function UndoAskBody({ who, label, answer }: { who: string; label: string; answer: (accept: boolean) => void }) {
  useDialogKeys(!useMinimized(), () => answer(true), () => answer(false))
  return (
    <Frame
      title="Undo?"
      message={`${who} wants to go back to ${label}. Everything after that is taken back.`}
      size="sm"
      hint={<EnterHint label="accept" />}
      footer={<>
        <Btn variant="secondary" onClick={() => answer(false)}>Decline</Btn>
        <Btn variant="primary" autoFocus onClick={() => answer(true)}>Accept</Btn>
      </>}
    />
  )
}
