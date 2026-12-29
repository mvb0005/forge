import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { goBack, inLobby } from '../discord'
import { send } from '../net'
import { stepWords } from '../look/phase'
import { MoreTime } from '../board/Callouts'
import { PassAhead } from './PassAhead'
import { overlayTakes } from './overlayKeys'
import { PassMenu } from './PassMenu'
import { openUndo, undoHasKeys } from './Undo'
import { SETTLE_MS, YIELD_KEYS, canYield, plateWords, settled, unsettle } from './plate'
import { usePrompt, useRespondCountdown, useThreatLine } from '../board/situation'
import { useForge } from '../store'

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)
}

/** The current action, in large type above OK and Cancel. Gold while the decision is yours. */
export function PromptHeadline() {
  const { text, instruction, waiting, passing, stopped, head, refused, notes, picked } = usePrompt()
  const phase = useForge((s) => s.game?.phase ?? null)
  const over = useForge((s) => !!s.game?.gameOver)
  const left = useRespondCountdown()
  const threat = useThreatLine()
  if (!text) return null
  const step = stepWords(phase)
  return (
    <div
      key={text}
      className="bf-pop lk-text"
      style={{
        position: 'relative', padding: '9px 12px 10px 15px', borderRadius: 4, color: 'var(--lk-parchment)',
        background: waiting ? 'var(--lk-panel)' : 'linear-gradient(rgb(245 213 138 / .13), rgb(245 213 138 / .04)), var(--lk-panel)',
        boxShadow: waiting ? '0 0 0 1px var(--lk-metal-line)' : '0 0 0 1px var(--lk-gold-soft), 0 0 22px rgb(245 213 138 / .14)',
      }}
    >
      <span style={{ position: 'absolute', left: 0, top: 6, bottom: 6, width: 3, borderRadius: 2, background: waiting ? 'var(--lk-parchment-mute)' : 'var(--lk-gold)' }} />
      <div className="lk-label" style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 11.5, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: waiting ? 'var(--lk-parchment-dim)' : 'var(--lk-gold)' }}>
        <span style={{ whiteSpace: 'nowrap' }}>{over ? 'Game over' : passing ? 'Passing' : waiting ? 'Waiting' : head ?? 'Your move'}</span>
        {step && <span style={{ fontWeight: 500, letterSpacing: '0.04em', color: 'var(--lk-parchment-mute)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{step}</span>}
        {left != null && !waiting && (
          <span title="The server passes priority for you when this runs out" style={{ marginLeft: 'auto', whiteSpace: 'nowrap', color: left <= 3 ? 'var(--lk-danger, #e0695c)' : 'var(--lk-parchment-dim)', fontVariantNumeric: 'tabular-nums' }}>
            Passing in {left}s
          </span>
        )}
        {left != null && !waiting && <MoreTime />}
      </div>
      <div
        className="lk-title bf-scroll"
        title={text}
        style={{ marginTop: 3, maxHeight: 98, overflowY: 'auto', fontSize: waiting ? 17 : 20, fontWeight: 700, lineHeight: 1.22, whiteSpace: 'pre-line', color: waiting ? 'var(--lk-parchment-dim)' : 'var(--lk-parchment)' }}
      >
        {instruction || text}
      </div>
      {[refused, picked && `Targets: ${picked}`, ...(notes ?? [])].filter(Boolean).map((line) => (
        <div key={line} style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: line === refused ? 'var(--lk-ember-light)' : 'var(--lk-parchment-dim)' }}>{line}</div>
      ))}
      {threat && <ThreatNote text={threat} size={13.5} />}
      {stopped && (
        <div className="lk-text" style={{ marginTop: 4, fontSize: 12.5, color: 'var(--lk-ember-text, #e8a15c)' }}>Stopped passing: {stopped}</div>
      )}
    </div>
  )
}

/** The threat to your board, in ember, with why there's no timer. */
export function ThreatNote({ text, size }: { text: string; size: number }) {
  return (
    <div className="lk-text" style={{ marginTop: 6, padding: '5px 8px', borderRadius: 4, background: 'rgb(255 106 61 / .14)', boxShadow: '0 0 0 1px var(--lk-ember-line)', fontSize: size, lineHeight: 1.3 }}>
      <span style={{ fontWeight: 700, color: 'var(--lk-ember-light)' }}>{text}</span>
      <span style={{ color: 'var(--lk-parchment-dim)' }}> · no timer, take your time</span>
    </div>
  )
}

export const plateButton = (primary: boolean): CSSProperties => ({
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', minHeight: primary ? 40 : 34, padding: '0 12px', borderRadius: 3, cursor: 'pointer',
  fontFamily: 'var(--lk-font-title)', fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', letterSpacing: '0.03em',
  color: primary ? '#2c261c' : 'var(--lk-parchment)',
  background: primary ? '#efe4cc' : 'transparent',
  border: primary ? '1px solid #b7ab93' : '1px solid rgb(239 228 204 / .4)',
  boxShadow: 'none',
})

/** Beside another button in its slot. */
const half = { flex: '1 1 0', width: 'auto', padding: '0 6px' } as const

/** Nobody else is waiting: you are the only human at the table. */
const alone = (s: ReturnType<typeof useForge.getState>) => {
  const humans = Object.values(s.players).filter((p) => !p.isAI)
  return humans.length === 1 && !!s.game?.localPlayerIds.includes(humans[0].id)
}

/** The control panel: the engine's OK and Cancel, said in words (plate.ts), held in two fixed slots. Space/Enter, Esc, Z, F2, F3. */
export function PromptBar() {
  const buttons = useForge((s) => s.buttons)
  const notices = useForge((s) => s.notices)
  const prompt = useForge((s) => s.prompt?.message ?? '')
  const change = `${prompt}|${buttons?.ok.label}|${buttons?.ok.enabled}|${buttons?.cancel.label}|${buttons?.cancel.enabled}|${buttons?.trigger}`
  const [settling, setSettling] = useState(false)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    unsettle()
    setSettling(true)
    const t = setTimeout(() => setSettling(false), SETTLE_MS)
    return () => clearTimeout(t)
  }, [change])

  // Alone at the table there is no respond timer: the server still starts one, so stop it before it shows.
  const respondBy = useForge((s) => s.respondBy)
  const solo = useForge(alone)
  useLayoutEffect(() => {
    if (solo && respondBy != null && send({ t: 'moreTime' })) useForge.setState({ respondBy: null })
  }, [solo, respondBy])

  // Shake when a new flash notice arrives (the player clicked something invalid).
  const [shake, setShake] = useState(0)
  const lastFlash = useRef(0)
  useEffect(() => {
    const f = notices.findLast((n) => n.level === 'flash')
    if (f && f.id > lastFlash.current) {
      lastFlash.current = f.id
      setShake((k) => k + 1)
    }
  }, [notices])

  const root = useRef<HTMLDivElement>(null)
  const rewinding = useForge((s) => !!s.undoRequest?.running)
  const ok = buttons?.ok
  const cancel = buttons?.cancel
  const words = useForge(useShallow(plateWords))
  const spectating = useForge((s) => !!s.game && s.game.localPlayerIds.length === 0)
  const over = useForge((s) => !!s.game?.gameOver) // still true after "See the board" closes the result
  const backUrl = useForge((s) => s.returnUrl)

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const s = useForge.getState()
      if (s.ask || undoHasKeys(s) || s.gameOver || isTyping(e.target) || e.altKey || e.metaKey) return
      if ((e.key === ' ' || e.key === 'Enter') && overlayTakes(e)) return
      const b = s.buttons
      const pass = canYield(s) && !e.ctrlKey && !e.shiftKey ? YIELD_KEYS[e.key] : undefined
      if ((e.key === ' ' || e.key === 'Enter' || e.key === 'Escape' || pass) && !settled()) {
        e.preventDefault() // the buttons just changed: this key was meant for the old ones
        return
      }
      if (pass) {
        e.preventDefault() // always: F3 is the browser's find, and would take the keyboard from the table
        if (!e.repeat && !s.autopass.yield) send({ t: 'yield', kind: pass })
      } else if ((e.key === ' ' || e.key === 'Enter') && !e.ctrlKey) {
        // Enter presses a button of the plate reached with Tab; Space is always OK
        if (e.key === 'Enter' && e.target instanceof Node && root.current?.contains(e.target)) return
        if (b?.ok.enabled) {
          e.preventDefault()
          send({ t: 'ok' })
        }
      } else if (e.key === 'Escape') {
        if (b?.cancel.enabled && plateWords(s).esc) {
          e.preventDefault()
          send({ t: 'cancel' })
        }
      } else if (e.key === 'z' || e.key === 'Z') {
        e.preventDefault()
        openUndo()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  // A "you may" trigger: each answer has its "always" beside it, which the server remembers for this ability.
  const trigger = buttons?.trigger
  const always = (yes: boolean) => trigger != null && !spectating && !over && (
    <button type="button" onClick={() => settled() && send({ t: 'trigger', id: trigger, answer: yes ? 'yes' : 'no' })}
      title={`${yes ? 'Yes' : 'No'} to this trigger now and every time for the rest of the game. Undo it under “Pass until…”.`}
      style={{ ...plateButton(false), flex: '1 1 0', minHeight: yes ? 40 : 34, padding: '0 6px', fontSize: 13.5, letterSpacing: '0.02em', opacity: settling ? 0.6 : 1 }}>
      {yes ? 'Always yes' : 'Always no'}
    </button>
  )

  const left = useRespondCountdown()
  const counting = left != null && !solo && !!ok?.enabled

  const showOk = ok && (ok.enabled || ok.label)
  const showCancel = cancel && (cancel.enabled || cancel.label)

  if ((spectating || over) && (backUrl || inLobby)) {
    return (
      <div className="lk-text" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 6, width: '100%', height: '100%' }}>
        <div className="lk-label" style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--lk-parchment-mute)', textAlign: 'center' }}>{over ? 'Game over' : 'Spectating'}</div>
        <a
          href={backUrl ?? undefined}
          onClick={(e) => { if (inLobby) { e.preventDefault(); goBack(backUrl) } }}
          style={{ ...plateButton(false), textDecoration: 'none' }}
        >
          {inLobby ? 'Back to the lobby' : 'Back to the tracker'}
        </a>
      </div>
    )
  }

  // A mouse click (`detail` counts clicks, 0 from the keyboard) must not keep the focus, or Enter would press that button again.
  const dropFocus = (e: MouseEvent) => {
    if (e.detail > 0 && document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  // Both slots stay, so OK does not jump when End Turn appears or combat opens.
  return (
    <div ref={root} key={shake} onClick={dropFocus} className={`lk-text ${shake ? 'shell-shake' : ''}`} style={{ position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 8, width: '100%', height: '100%' }}>
      {settling && <span key={change} aria-hidden className="settle-bar" style={{ position: 'absolute', left: 0, right: 0, top: -6, height: 2, borderRadius: 1, background: 'var(--lk-gold)', transformOrigin: 'left', animation: `settle ${SETTLE_MS}ms linear forwards` }} />}
      {rewinding ? <div inert style={{ opacity: 0.4 }}><PassMenu /></div> : <><PassMenu /><PassAhead /></>}
      <div style={{ display: 'flex', gap: 6 }}>
        {showCancel ? (
          <button type="button" disabled={!cancel.enabled} onClick={() => settled() && send({ t: 'cancel' })} style={{ ...plateButton(false), ...(trigger != null && half), opacity: cancel.enabled ? (settling ? 0.6 : 1) : 0.4, cursor: cancel.enabled ? 'pointer' : 'default' }}>
            {words.cancel}
            {cancel.enabled && words.esc && <span style={{ fontWeight: 500, opacity: 0.55 }}>Esc</span>}
          </button>
        ) : <div style={{ minHeight: 34 }} />}
        {always(false)}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        {showOk ? (
          <button type="button" disabled={!ok.enabled} onClick={() => settled() && send({ t: 'ok' })} title={counting ? `The server passes for you in ${left} seconds. “In response” or “Pass until…” stops the timer.` : undefined} style={{ ...plateButton(true), ...(trigger != null && half), opacity: ok.enabled ? (settling ? 0.6 : 1) : 0.4, cursor: ok.enabled ? 'pointer' : 'default' }}>
            {words.ok}
            {counting
              ? <span data-countdown="" style={{ fontVariantNumeric: 'tabular-nums', color: left <= 3 ? '#a3261a' : '#6b4a12' }}>{left}s</span>
              : ok.enabled && <span style={{ fontWeight: 500, opacity: 0.5 }}>Space</span>}
          </button>
        ) : <div style={{ minHeight: 40 }} />}
        {always(true)}
      </div>
    </div>
  )
}
