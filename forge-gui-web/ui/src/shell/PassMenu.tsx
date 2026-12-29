import { useEffect, useRef, useState } from 'react'
import type { AlwaysDto, ClientMessage, PlayerDto } from '../protocol'
import { send } from '../net'
import { useBoardUi } from '../board/uiStore'
import { useForge, NO_IDS } from '../store'
import { useOverlay } from './overlayKeys'
import { YIELD_KEYS, atPriority, canYield, settled } from './plate'

export type PassChoice = { label: string; msg: ClientMessage }

const keyOf = (m: ClientMessage) => (m.t === 'yield' ? Object.keys(YIELD_KEYS).find((k) => YIELD_KEYS[k] === m.kind) : undefined)

/**
 * The "pass until …" choices for now: the engine decides when each one ends (docs/AUTOPASS.md); this only lists them.
 * Opponents' end steps in turn order from you; "the stack resolves" only with something on it.
 */
export function passChoices(players: Record<number, PlayerDto>, mine: number[], turnOrder: number[] | undefined, stackSize: number): PassChoice[] {
  const order = turnOrder?.length ? turnOrder : Object.keys(players).map(Number)
  const me = order.findIndex((id) => mine.includes(id))
  const after = me < 0 ? order : [...order.slice(me + 1), ...order.slice(0, me)]
  const out: PassChoice[] = []
  if (stackSize > 0) out.push({ label: 'Until the stack resolves', msg: { t: 'yield', kind: 'stack' } })
  out.push({ label: 'Until end of turn', msg: { t: 'yield', kind: 'turn' } })
  for (const id of after) {
    const p = players[id]
    if (p && !p.hasLost && !mine.includes(id)) out.push({ label: `Until ${p.name}’s end step`, msg: { t: 'yield', kind: 'endStep', playerId: id } })
  }
  out.push({ label: 'Until my next turn', msg: { t: 'yield', kind: 'nextTurn' } })
  return out
}

const small = { border: '1px solid rgb(239 228 204 / .4)', borderRadius: 3, background: 'transparent', color: 'var(--lk-parchment)', cursor: 'pointer', fontSize: 12, padding: '2px 8px' } as const

const rowButton = { flex: '1 1 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 28, padding: '0 4px', borderRadius: 3, cursor: 'pointer', fontWeight: 600, fontSize: 13, letterSpacing: '0.02em', whiteSpace: 'nowrap', background: 'transparent' } as const

/**
 * Beside the pass button: while passing, what you wait for and Stop; otherwise a small "Pass until…" menu (tap, no
 * hover, so it works in the Discord Activity). Shown only when the server has the `autopass` cap.
 */
export function PassMenu() {
  const can = useForge(canYield)
  const auto = useForge((s) => s.autopass)
  const stack = useForge((s) => (atPriority(s) ? s.stack.length : 0))
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  // A yield that ended early points at what stopped it, as a cancelled pass ahead does.
  useEffect(() => {
    const id = auto.stackId
    if (!auto.stopped || id == null) return
    useBoardUi.getState().setHoverStack(id)
    const t = setTimeout(() => {
      if (useBoardUi.getState().hoverStackId === id) useBoardUi.getState().setHoverStack(null)
    }, 3500)
    return () => clearTimeout(t)
  }, [auto.stopped, auto.stackId])

  useOverlay(open && can && !auto.yield, 30, () => setOpen(false), true)
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => {
      if (YIELD_KEYS[e.key]) setOpen(false)
    }
    const down = (e: PointerEvent) => {
      if (!(e.target instanceof Node && root.current?.contains(e.target))) setOpen(false)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', down, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', down, true)
    }
  }, [open])

  if (!can) return null
  if (auto.yield) {
    return (
      <div className="lk-text" style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30, padding: '0 10px', borderRadius: 3, border: '1px solid var(--lk-gold-soft)', fontSize: 13 }}>
        <span aria-hidden style={{ color: 'var(--lk-gold)' }}>⏩</span>
        <span style={{ color: 'var(--lk-parchment)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={auto.yield.label}>{auto.yield.label}</span>
        <button type="button" onClick={() => send({ t: 'unyield' })} style={small}>Stop</button>
      </div>
    )
  }
  const choose = (m: ClientMessage) => {
    setOpen(false)
    send(m)
  }
  // Choosing takes a moment: the respond timer mustn't pass for you meanwhile.
  const toggle = () => {
    if (!open && useForge.getState().respondBy != null) send({ t: 'moreTime' })
    setOpen(!open)
  }
  // One row whatever it holds: the seat keeps no room for a second (Seat.tsx BUTTONS_H).
  return (
    <div ref={root} style={{ position: 'relative', display: 'flex', gap: 6 }}>
      {open && <PassList onChoose={choose} hold={auto.hold} />}
      {stack > 1 && (
        <button type="button" onClick={() => settled() && choose({ t: 'yield', kind: 'stack' })} className="lk-title"
          title={`Pass until all ${stack} on the stack have resolved. An attack on you, or a spell at you or yours, stops it.`}
          style={{ ...rowButton, color: 'var(--lk-parchment)', border: '1px solid rgb(239 228 204 / .4)' }}>
          Resolve all{stack < 100 && ` ${stack}`}
        </button>
      )}
      <button type="button" aria-expanded={open} onClick={toggle} className="lk-title"
        title="Let the server pass priority for you until something you choose"
        style={{ ...rowButton, color: 'var(--lk-parchment-dim)', border: '1px solid rgb(239 228 204 / .22)' }}>
        Pass until… <span aria-hidden style={{ fontSize: 10 }}>{open ? '▼' : '▲'}</span>
      </button>
    </div>
  )
}

/** An optional trigger answered for good, and the way back. */
export function AlwaysLine({ a, name }: { a: AlwaysDto; name?: boolean }) {
  const replaying = useBoardUi((s) => s.replaying)
  return (
    <span className="lk-text" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--lk-parchment-dim)' }}>
      <span title={a.text} style={{ flex: 1, minWidth: 0 }}>{name ? a.card : 'Trigger'}: <b style={{ color: 'var(--lk-parchment)' }}>always {a.yes ? 'yes' : 'no'}</b></span>
      {!replaying && <button type="button" onClick={() => send({ t: 'trigger', id: a.id, answer: 'ask' })} title={`Be asked again: ${a.text}`} style={{ ...small, flex: 'none' }}>Ask again</button>}
    </span>
  )
}

function PassList({ onChoose, hold }: { onChoose: (m: ClientMessage) => void; hold: boolean }) {
  const players = useForge((s) => s.players)
  const mine = useForge((s) => s.game?.localPlayerIds ?? NO_IDS)
  const order = useForge((s) => s.game?.turnOrder)
  const stackSize = useForge((s) => s.stack.length)
  const always = useForge((s) => s.always)
  const choices = passChoices(players, mine, order, stackSize)
  const item = { display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', minHeight: 34, background: 'transparent', border: 0, color: 'var(--lk-parchment)', cursor: 'pointer', fontSize: 13.5 } as const
  return (
    <div role="menu" className="lk-text bf-pop" style={{ position: 'absolute', left: 0, right: 0, bottom: 'calc(100% + 6px)', zIndex: 30, borderRadius: 4, padding: '4px 0', background: 'linear-gradient(var(--lk-panel), var(--lk-panel)), var(--lk-ink)', boxShadow: '0 0 0 1px var(--lk-metal-line), 0 8px 24px rgb(0 0 0 / .45)' }}>
      {choices.map((c) => (
        <button key={c.label} type="button" role="menuitem" onClick={() => onChoose(c.msg)} style={{ ...item, display: 'flex', justifyContent: 'space-between', gap: 8 }}>{c.label}{keyOf(c.msg) && <span style={{ opacity: 0.55 }}>{keyOf(c.msg)}</span>}</button>
      ))}
      <div style={{ height: 1, margin: '4px 10px', background: 'var(--lk-metal-line)' }} />
      <label style={{ ...item, display: 'flex', gap: 8, alignItems: 'center', color: 'var(--lk-parchment-dim)', fontSize: 12.5 }}
        title="After you cast a spell or activate an ability, be asked again with it on top (to respond to yourself)">
        <input type="checkbox" checked={hold} onChange={(e) => onChoose({ t: 'holdPriority', on: e.target.checked })} />
        Hold priority after my spells
      </label>
      {always.length > 0 && (
        <div className="bf-scroll" style={{ maxHeight: 132, overflowY: 'auto', padding: '2px 12px 6px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {always.map((a) => <AlwaysLine key={a.id} a={a} name />)}
        </div>
      )}
    </div>
  )
}
