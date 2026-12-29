import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type DragEvent, type ReactNode } from 'react'
import { CardImage } from '../board/CardImage'
import { usePeek } from '../popover/usePeek'
import { send } from '../net'
import type { CardDto, ManaColor } from '../protocol'
import { useForge } from '../store'
import { useOverlay } from './overlayKeys'
import './shell.css'

export function answer(id: number, value: unknown) {
  if (send({ t: 'answer', id, value })) useForge.getState().clearAsk()
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
const variants: Record<Variant, string> = {
  primary: 'lk-btn-metal font-title font-bold',
  secondary: 'lk-btn-plate font-title font-bold text-ink',
  ghost: 'text-ink-dim hover:text-ink hover:bg-panel-2',
  danger: 'lk-btn-ember font-title font-bold',
}

export function Btn({ variant = 'secondary', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-[15px] transition duration-150 select-none
        disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2
        ${variants[variant]} ${className}`}
    />
  )
}

export const manaBg: Record<ManaColor, string> = {
  W: 'bg-mana-w text-table',
  U: 'bg-mana-u text-white',
  B: 'bg-mana-b text-white',
  R: 'bg-mana-r text-white',
  G: 'bg-mana-g text-white',
  C: 'bg-mana-c text-table',
}

export function Pip({ c, size = 16, children }: { c: ManaColor; size?: number; children?: ReactNode }) {
  return (
    <span
      className={`inline-grid place-items-center rounded-full font-bold ring-1 ring-black/30 ${manaBg[c]}`}
      style={{ width: size, height: size, fontSize: size * 0.58 }}
    >
      {children}
    </span>
  )
}

export function ColorPips({ colors, size = 14 }: { colors: string; size?: number }) {
  const cs = [...colors.toUpperCase()].filter((c): c is ManaColor => 'WUBRG'.includes(c))
  if (cs.length === 0) return <Pip c="C" size={size} />
  return <span className="inline-flex gap-1">{cs.map((c) => <Pip key={c} c={c} size={size} />)}</span>
}

// A card face; hovering peeks it and grows it (D-09).
export function CardTile({ card, width, state, onClick, onDoubleClick, children }: {
  card: CardDto
  width: number
  state?: 'idle' | 'choice' | 'selected' | 'disabled'
  onClick?: () => void
  onDoubleClick?: () => void
  children?: ReactNode
}) {
  const peek = usePeek({ kind: 'card', id: card.id })
  const ring =
    state === 'selected' ? 'ring-4 ring-[#fff4dc] shadow-[0_0_22px_6px_rgb(255_244_220/.55)] -translate-y-2'
    : state === 'choice' ? 'ring-2 ring-target/60 hover:ring-target hover:-translate-y-0.5'
    : state === 'disabled' ? 'opacity-40 grayscale'
    : ''
  return (
    <div
      className={`relative rounded-[6%] transition duration-150 ${onClick ? 'cursor-pointer' : ''} ${ring}`}
      style={{ width }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      {...peek}
    >
      <CardImage card={card} width={width} />
      {state === 'selected' && (
        <span title="Chosen" className="absolute left-1/2 -top-3 grid h-7 w-7 -translate-x-1/2 place-items-center rounded-full bg-[#fff4dc] shadow-[0_0_0_2px_#0a0806,0_3px_8px_rgb(0_0_0/.7)]">
          <svg aria-hidden width="18" height="18" viewBox="0 0 24 24"><path d="M5 12l5 5 9-10" fill="none" stroke="#0a0806" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      )}
      {children}
    </div>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-current/30 px-1.5 py-px font-sans text-[11px] leading-none">{children}</kbd>
}

export function Stepper({ value, onChange, min, max }: { value: number; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-line bg-table">
      <button type="button" className="h-8 w-8 rounded-l-lg text-lg text-ink-dim hover:bg-panel-2 hover:text-ink disabled:opacity-30"
        disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <span className="w-9 text-center font-mono text-sm tabular-nums">{value}</span>
      <button type="button" className="h-8 w-8 rounded-r-lg text-lg text-ink-dim hover:bg-panel-2 hover:text-ink disabled:opacity-30"
        disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  )
}

export function IconBtn({ title, onClick, children, disabled }: { title: string; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick}
      className="grid h-7 w-7 place-items-center rounded-md text-ink-dim transition hover:bg-line hover:text-ink disabled:pointer-events-none disabled:opacity-25">
      {children}
    </button>
  )
}

export function move<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice()
  const [x] = next.splice(from, 1)
  next.splice(to, 0, x)
  return next
}

// Native HTML5 drag-and-drop reordering for a list. Returns per-row props and the row being dragged over.
export function useDragReorder(onMove: (from: number, to: number) => void) {
  const from = useRef<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const row = (i: number, enabled = true) =>
    enabled
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            from.current = i
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', String(i))
          },
          onDragOver: (e: DragEvent) => {
            if (from.current === null) return
            e.preventDefault()
            setOver(i)
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault()
            if (from.current !== null && from.current !== i) onMove(from.current, i)
            from.current = null
            setOver(null)
          },
          onDragEnd: () => {
            from.current = null
            setOver(null)
          },
        }
      : {}
  return { row, over }
}

const SETTLE_MS = 450 // as PromptBar's: Space is the key that passes, so one in a dialog's first moment was for the table

// Enter / Escape for the open dialog, and Space with `space`. Ignored while minimised.
export function useDialogKeys(active: boolean, onEnter?: () => void, onEsc?: () => void, space = false) {
  const ref = useRef({ onEnter })
  useOverlay(active, 40, onEsc, true)
  useLayoutEffect(() => {
    ref.current = { onEnter }
  })
  useEffect(() => {
    if (!active) return
    const since = Date.now()
    const h = (e: KeyboardEvent) => {
      if ((e.key === 'Enter' || (space && e.key === ' ')) && ref.current.onEnter) {
        if (e.target instanceof HTMLButtonElement && e.target.closest('[role=dialog]')) return // that button handles it
        e.preventDefault()
        if (e.key === ' ' && (e.repeat || Date.now() - since < SETTLE_MS)) return
        ref.current.onEnter()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [active, space])
}
