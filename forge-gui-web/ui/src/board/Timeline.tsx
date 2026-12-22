import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usePeek } from '../popover/usePeek'
import type { PlayerDto } from '../protocol'
import { NO_IDS, useForge, type Reveal } from '../store'
import { CardImage } from './CardImage'
import { Sym } from './mana'
import { revealHeadline } from './RevealFlyout'
import { stepWords } from '../look/phase'
import { byTurn, KINDS, kindOf, OTHER, tidy } from './timelineLog'

// The right-hand column: the game as a timeline. The engine's log, grouped by turn (its TURN entries), one
// row per event with a mark for its kind (from the entry's type) and the cards in it hoverable. Mana and
// phase lines are noise most of the time; "All" shows them. Only displays the log (and the reveals, where they
// came): nothing is inferred.

/** A card the log names as "Name (id)": hover shows the card, as anywhere else on the table. */
function CardRef({ id, name }: { id: number; name: string }) {
  const known = useForge((s) => !!s.cards[id])
  const peek = usePeek({ kind: 'card', id })
  if (!known) return <>{name}</>
  return (
    <span {...peek} style={{ color: 'var(--lk-parchment)', textDecoration: 'underline', textDecorationColor: 'var(--lk-metal-line)', textUnderlineOffset: 2, cursor: 'help' }}>
      {name}
    </span>
  )
}

const CARD_ID = / \((\d+)\)/g

/** A log message with its cards hoverable (the engine writes "Name (id)") and the players' names picked out. */
function Message({ text, names }: { text: string; names: string[] }) {
  const cards = useForge((s) => s.cards)
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(CARD_ID)) {
    const id = Number(m[1])
    const name = cards[id]?.name
    const before = text.slice(last, m.index)
    if (name && before.endsWith(name)) {
      parts.push(...withNames(before.slice(0, -name.length), names, parts.length))
      parts.push(<CardRef key={`c${m.index}`} id={id} name={name} />)
    } else {
      parts.push(...withNames(before, names, parts.length))
    }
    last = m.index + m[0].length
  }
  parts.push(...withNames(text.slice(last), names, parts.length))
  return <>{parts}</>
}

const MANA = /\{(\d+|[WUBRGCXSTQE](?:\/[WUBRGCP2])*)\}/

/** Mana symbols drawn ("{R}"), and in the words between them the players' names. */
function withNames(text: string, names: string[], k: number): ReactNode[] {
  return text.split(MANA).flatMap<ReactNode>((s, i) => (i % 2 ? [<Sym key={`${k}m${i}`} s={s} size={13} />] : boldNames(s, names, `${k}-${i}`)))
}

function boldNames(text: string, names: string[], k: string): ReactNode[] {
  if (!names.length || !text) return [text]
  const re = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g')
  return text.split(re).map((s, i) => (i % 2 ? <b key={`${k}n${i}`} className="lk-title" style={{ color: 'var(--lk-parchment)' }}>{s}</b> : s))
}

/** A reveal in the timeline: who, and the cards as revealed; click to see them large again. */
function RevealRow({ r }: { r: Reveal }) {
  const players = useForge((s) => s.players)
  const localIds = useForge((s) => s.game?.localPlayerIds ?? NO_IDS)
  const open = useForge((s) => s.revealOpen === r.key)
  const openReveal = useForge((s) => s.openReveal)
  const cards = useForge((s) => s.cards)
  return (
    <button
      type="button"
      data-reveal-row={r.key}
      onClick={() => openReveal(open ? null : r.key)}
      title="Show these cards again"
      style={{ display: 'grid', gridTemplateColumns: '14px 1fr', gap: 4, padding: '3px 0', width: '100%', textAlign: 'left', border: 0, background: 'none', cursor: 'pointer', color: 'inherit', font: 'inherit' }}
    >
      <span aria-hidden style={{ color: 'var(--lk-frost)', textAlign: 'center' }}>◉</span>
      <span>
        <span style={{ color: open ? 'var(--lk-parchment)' : undefined }}>{revealHeadline(r, players, localIds, cards)}</span>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
          {r.cards.slice(0, 8).map((c) => (
            <span key={c.id} style={{ width: 34, borderRadius: 3, overflow: 'hidden', boxShadow: open ? '0 0 0 1px var(--lk-frost)' : '0 0 0 1px var(--lk-metal-line)' }}>
              <CardImage card={{ ...c, hidden: false }} width={34} bare />
            </span>
          ))}
          {r.cards.length > 8 && <span style={{ alignSelf: 'center', fontSize: 11.5, color: 'var(--lk-parchment-mute)' }}>+{r.cards.length - 8}</span>}
        </span>
      </span>
    </button>
  )
}

/** `short`: a laptop's column, where the turn box right under it says what's now and the lines are few. */
export function Timeline({ short = false }: { short?: boolean }) {
  const log = useForge((s) => s.game?.log)
  const players = useForge((s) => s.players)
  const phase = useForge((s) => s.game?.phase ?? null)
  const activeId = useForge((s) => s.game?.activePlayerId ?? null)
  const meIds = useForge((s) => s.game?.localPlayerIds)
  const [all, setAll] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true) // follow the newest event unless the reader scrolled back
  const top = useRef(0) // where the panel last was: only going up from there is the reader scrolling back
  const names = useMemo(() => Object.values(players).map((p: PlayerDto) => p.name).filter(Boolean), [players])
  const reveals = useForge((s) => s.reveals)
  const turns = useMemo(() => byTurn(log ?? [], all, reveals), [log, all, reveals])
  const follow = useCallback(() => {
    const el = ref.current
    if (!el || !stuck.current) return
    el.scrollTop = el.scrollHeight
    top.current = el.scrollTop
  }, [])
  useEffect(follow, [turns, follow])
  // The panel shrinks and grows with the combat box below it, which moves the end without a new event.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(follow)
    ro.observe(ref.current!)
    ro.observe(content.current!)
    return () => ro.disconnect()
  }, [follow])
  // A scroll event comes a frame late, when the end may have moved on already: being short of it isn't scrolling back.
  const onScroll = () => {
    const el = ref.current!
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) stuck.current = true
    else if (el.scrollTop < top.current) stuck.current = false
    top.current = el.scrollTop
  }
  const active = activeId != null ? players[activeId] : undefined
  const now = active ? `${meIds?.includes(active.id) ? 'Your' : `${active.name}'s`} turn${stepWords(phase) ? ` · ${stepWords(phase)}` : ''}` : null
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="lk-title mb-2 flex items-baseline justify-between border-b pb-2" style={{ borderColor: 'var(--lk-metal-line)' }}>
        <span style={{ fontWeight: 700, fontSize: 17 }}>Timeline</span>
        <button type="button" onClick={() => setAll((a) => !a)} title="Mana and phase lines too"
          style={{ border: 0, background: 'none', cursor: 'pointer', fontSize: 12, color: all ? 'var(--lk-parchment)' : 'var(--lk-parchment-mute)' }}>
          {all ? 'Everything' : 'Key events'}
        </button>
      </div>
      <div ref={ref} onScroll={onScroll}
        className="bf-scroll min-h-0 flex-1 overflow-y-auto pr-1" style={{ fontSize: 12.5, lineHeight: 1.4, color: 'var(--lk-parchment-dim)' }}>
        <div ref={content}>
        {turns.map((t) => (
          <section key={t.key} style={{ position: 'relative', paddingLeft: 14, marginBottom: 10 }}>
            <span aria-hidden style={{ position: 'absolute', left: 4, top: 22, bottom: 0, width: 1, background: 'var(--lk-metal-faint)' }} />
            <div className="lk-title" style={{ position: 'sticky', top: 0, zIndex: 1, margin: '0 0 4px -14px', padding: '3px 0 3px 0', background: '#100c08', display: 'flex', gap: 6, alignItems: 'baseline' }}>
              <span aria-hidden style={{ width: 9, height: 9, borderRadius: 99, border: '1.5px solid var(--lk-metal)', background: '#100c08', flex: 'none', transform: 'translateY(1px)' }} />
              <span style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--lk-parchment)' }}>{t.title}</span>
              {t.who && <span style={{ fontSize: 12.5, color: 'var(--lk-parchment-dim)' }}>{meIds?.some((id) => players[id]?.name === t.who) ? 'You' : t.who}</span>}
            </div>
            {t.events.map((ev) => {
              if ('r' in ev) return <RevealRow key={ev.i} r={ev.r} />
              const { i, e } = ev
              const k = KINDS[kindOf(e.type)] ?? OTHER
              return (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '14px 1fr', gap: 4, padding: '2px 0' }}>
                  <span aria-hidden style={{ color: k.tone, textAlign: 'center' }}>{k.mark}</span>
                  <span>
                    <Message text={tidy(e.message)} names={names} />
                  </span>
                </div>
              )
            })}
          </section>
        ))}
        {now && !short && (
          <div className="lk-title" style={{ display: 'flex', gap: 6, alignItems: 'baseline', paddingTop: 2, color: 'var(--lk-gold)', fontSize: 13 }}>
            <span aria-hidden style={{ width: 9, height: 9, borderRadius: 99, background: 'var(--lk-gold)', flex: 'none', boxShadow: '0 0 8px var(--lk-gold-soft)' }} />
            Now: {now}
          </div>
        )}
        </div>
      </div>
    </div>
  )
}
