import { goBack, inLobby } from '../discord'
import { useEffect, useState } from 'react'
import { milestoneLine } from '../popover/stats'
import { useForge } from '../store'
import { useOverlay } from './overlayKeys'
import { Btn, IconBtn } from './ui'

const NONE: number[] = []
const toastLife = { info: 4000, flash: 2500, error: 9000 }
const toastTone = { info: 'border-line', flash: 'border-target/60', error: 'border-danger/70' }

function Toast({ n }: { n: { id: number; level: 'info' | 'error' | 'flash'; title: string; message: string } }) {
  const dismiss = useForge((s) => s.dismissNotice)
  useEffect(() => {
    const t = setTimeout(() => dismiss(n.id), toastLife[n.level])
    return () => clearTimeout(t)
  }, [n.id, n.level, dismiss])
  return (
    <div className={`shell-in pointer-events-auto flex items-start gap-3 rounded-xl border bg-panel/95 px-4 py-3 shadow-xl shadow-black/40 backdrop-blur ${toastTone[n.level]}`}>
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.level === 'error' ? 'bg-danger' : n.level === 'flash' ? 'bg-target' : 'bg-accent'}`} />
      <div className="min-w-0 flex-1">
        {n.title && <div className="text-sm font-medium">{n.title}</div>}
        {n.message && <div className="whitespace-pre-line text-sm text-ink-dim">{n.message}</div>}
      </div>
      <IconBtn title="Dismiss" onClick={() => dismiss(n.id)}>×</IconBtn>
    </div>
  )
}

export function MilestoneBanner() {
  const m = useForge((s) => s.milestone)
  const clear = useForge((s) => s.clearMilestone)
  useEffect(() => {
    if (!m) return
    const t = setTimeout(() => clear(m.id), 6500)
    return () => clearTimeout(t)
  }, [m, clear])
  if (!m) return null
  return (
    <div className="pointer-events-none fixed left-1/2 top-14 z-40 -translate-x-1/2">
      <div className="shell-in rounded-xl border border-accent/50 bg-panel/95 px-5 py-3 text-center shadow-xl shadow-black/40">
        <div className="font-title text-lg font-semibold">{m.card}</div>
        <div className="text-sm text-ink-dim">{milestoneLine(m.stat, m.value)}</div>
      </div>
    </div>
  )
}

export function Toasts() {
  const notices = useForge((s) => s.notices)
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
      {notices.slice(-4).map((n) => <Toast key={n.id} n={n} />)}
    </div>
  )
}

const LOBBY_SECONDS = 8

export function GameOverModal() {
  const over = useForge((s) => s.gameOver)
  const local = useForge((s) => s.game?.localPlayerIds ?? NONE)
  const players = useForge((s) => s.players)
  const close = useForge((s) => s.clearGameOver)
  const back = useForge((s) => s.returnUrl)
  useOverlay(!!over, 50, close, true)
  useEffect(() => {
    if (!over) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Enter') close()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [over, close])
  // In the Discord Activity the game hands everyone back to the lobby (its deck select) on its own; "See the
  // board" stays to look first. The wait gives the result time to reach the tracker, so the lobby is picking again.
  const [left, setLeft] = useState(LOBBY_SECONDS)
  useEffect(() => {
    if (!over || !inLobby) return
    setLeft(LOBBY_SECONDS)
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(t)
  }, [over, back])
  useEffect(() => {
    if (over && inLobby && left === 0) goBack(back)
  }, [over, back, left])
  if (!over) return null
  const won = over.winner != null && local.some((id) => players[id]?.name === over.winner)
  // The game ends without a winner when you leave a pod to the bots; that is still a loss, not a draw.
  const out = over.winner == null && local.some((id) => players[id]?.hasLost) && Object.values(players).some((p) => !p.hasLost)
  const headline = out ? 'Defeat' : over.winner == null ? 'Draw' : local.length === 0 ? 'Game over' : won ? 'Victory' : 'Defeat'
  return (
    <div className="shell-fade fixed inset-0 z-50 grid place-items-center bg-table/70 p-6 backdrop-blur-sm">
      <div className="shell-in w-full max-w-md lk-plate rounded-2xl p-8 text-center">
        <div className={`font-title text-5xl font-bold ${over.winner == null && !out ? 'text-ink' : won ? 'text-playable' : 'text-danger'}`}>{headline}</div>
        <div className="mt-2 text-sm text-ink-dim">{won ? 'You won the game' : over.winner ? `${over.winner} wins the game` : out ? 'You lost, and the game ended without a winner' : 'Nobody won'}</div>
        {over.summary && <p className="mt-5 whitespace-pre-line rounded-lg bg-felt px-4 py-3 text-left text-sm text-ink-dim">{over.summary}</p>}
        {back
          ? <a href={back} onClick={(e) => { if (inLobby) { e.preventDefault(); goBack(back) } }} className="mt-6 block w-full"><Btn variant="primary" className="w-full py-2.5" autoFocus>{inLobby ? `Back to the lobby (${left}s)` : 'Back to the tracker'}</Btn></a>
          : <Btn variant="primary" className="mt-6 w-full py-2.5" autoFocus onClick={close}>See the board</Btn>}
        {back && <button type="button" className="mt-3 text-sm text-ink-dim hover:text-ink" onClick={close}>See the board</button>}
      </div>
    </div>
  )
}
