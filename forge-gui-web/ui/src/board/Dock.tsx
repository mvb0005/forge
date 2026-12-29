import { useState } from 'react'
import { useForge } from '../store'
import { MoreTime } from './Callouts'
import { useHolder, usePrompt, useRespondCountdown, useThreatLine } from './situation'
import { ThreatNote } from '../shell/PromptBar'
import { columnHeights } from './column'
import { combatStory, type CombatMemo } from './combatStory'
import { StackList } from './Stack'
import { PhaseGems } from '../look/PhaseGems'
import { isCombat, stepWords, turnOf } from '../look/phase'

/** At most n lines of text, the rest cut with an ellipsis. */
const clamp = (n: number) => ({ display: '-webkit-box', WebkitLineClamp: n, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' })

/**
 * The middle of the right-hand column: the turn and its step, who holds priority, and the current ask.
 * Its height is the window's to decide (column.ts), never its words', so it and the stack under it never move.
 */
export function Status({ height = columnHeights(Infinity).status, short = false }: { height?: number; short?: boolean }) {
  const { text, instruction, waiting, passing, stopped, head, refused, notes, picked, card, rules } = usePrompt()
  const left = useRespondCountdown()
  const threat = useThreatLine()
  const game = useForge((s) => s.game)
  const activeId = game?.activePlayerId ?? null
  const prioId = useHolder()
  const activeName = useForge((s) => (activeId == null ? '' : s.players[activeId]?.name ?? ''))
  const prio = useForge((s) => (prioId == null ? undefined : s.players[prioId]))
  const local = game?.localPlayerIds ?? []
  const yourTurn = activeId != null && local.includes(activeId)
  const yours = !waiting
  const todo = instruction || text || 'The table is quiet'
  const combat = isCombat(game?.phase ?? null)
  const accent = combat ? 'var(--lk-ember-light)' : 'var(--lk-gold)'
  const words = stepWords(game?.phase ?? null)
  return (
    <div className="lk-text" style={{ flex: 'none', height, padding: '10px 0', boxSizing: 'border-box' }}>
      <div
        data-status=""
        style={{
          position: 'relative', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', borderRadius: 7, overflow: 'hidden',
          background: yours ? 'linear-gradient(rgb(245 213 138 / .16), rgb(245 213 138 / .04)), rgb(18 14 10 / .96)' : 'rgb(18 14 10 / .92)',
          boxShadow: yours ? '0 0 0 1.5px var(--lk-gold), 0 0 22px rgb(245 213 138 / .14)' : '0 0 0 1px var(--lk-metal-line)',
        }}
      >
        <div style={{ flex: 'none', height: short ? 66 : 90, boxSizing: 'border-box', padding: short ? '5px 12px 0' : '10px 12px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: short ? 1 : 6, borderBottom: '1px solid var(--lk-metal-line)' }}>
          <div className="lk-title" style={{ display: 'flex', alignItems: 'baseline', gap: 8, maxWidth: '100%' }}>
            <span style={{ fontSize: short ? 15 : 17, lineHeight: short ? 1.3 : undefined, fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: yourTurn ? accent : 'var(--lk-parchment)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {activeName || yourTurn ? turnOf(activeName, yourTurn) : 'Opening Hands'}
            </span>
            {game && game.turn > 0 && <span className="lk-label" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--lk-parchment-mute)', flex: 'none' }}>Turn {game.turn}</span>}
          </div>
          {game?.phase && <PhaseGems phase={game.phase} size={short ? 11 : 12} />}
          <div className="lk-title" style={{ fontSize: short ? 13 : 14, lineHeight: short ? 1.35 : undefined, fontWeight: 700, whiteSpace: 'nowrap', minHeight: 18, color: combat ? 'var(--lk-ember-light)' : 'var(--lk-parchment)' }}>{words}</div>
        </div>
        <div
          data-priority=""
          className="lk-label"
          style={{
            flex: 'none', height: 30, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px 0 12px', whiteSpace: 'nowrap',
            fontSize: 11.5, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase',
            background: yours ? 'rgb(245 213 138 / .16)' : 'rgb(10 8 6 / .5)', color: yours ? 'var(--lk-gold)' : 'var(--lk-parchment-dim)',
          }}
        >
          <span
            className={yours ? 'lk-breathe' : undefined}
            style={{ width: 9, height: 9, borderRadius: 99, flex: 'none', background: yours ? 'var(--lk-gold)' : 'var(--lk-parchment-mute)', boxShadow: yours ? '0 0 9px var(--lk-gold)' : undefined }}
          />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{game?.gameOver ? 'Game over' : passing ? 'Passing' : yours ? head ?? (game?.priorityPlayerId != null && local.includes(game.priorityPlayerId) ? 'Your priority' : 'Your move') : prio && !local.includes(prio.id) ? `${prio.name} has priority` : 'Waiting'}</span>
          {left != null && !waiting && <span style={{ marginLeft: 'auto', color: left <= 3 ? 'var(--lk-ember-light)' : 'var(--lk-parchment-dim)', fontVariantNumeric: 'tabular-nums' }}>{left}s</span>}
          {left != null && !waiting && <MoreTime />}
        </div>
        {/* What to do comes first and is never cut: what doesn't fit scrolls. The card's own words come last, a few lines of them. */}
        <div
          key={text}
          className="bf-scroll"
          title={[text, ...(notes ?? []), picked && `Targets: ${picked}`, threat, stopped && `Stopped passing: ${stopped}`, card, rules].filter(Boolean).join(' · ')}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 12px 10px', textAlign: 'center' }}
        >
          <div data-instruction="" className="lk-title" style={{ fontWeight: 700, fontSize: waiting || threat || todo.length > 80 ? 14.5 : 16, lineHeight: 1.25, whiteSpace: 'pre-line', color: waiting ? 'var(--lk-parchment-dim)' : 'var(--lk-parchment)' }}>
            {todo}
          </div>
          {refused && <div style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-ember-light)' }}>{refused}</div>}
          {threat && <div style={{ textAlign: 'left' }}><ThreatNote text={threat} size={12} /></div>}
          {picked && <div style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-parchment)' }}><span style={{ color: 'var(--lk-parchment-dim)' }}>Targets:</span> {picked}</div>}
          {notes?.map((n) => <div key={n} style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-parchment-dim)' }}>{n}</div>)}
          {stopped && <div style={{ ...clamp(1), marginTop: 3, fontSize: 12, color: 'var(--lk-ember-light)' }}>Stopped passing: {stopped}</div>}
          {(card || rules) && (
            <div style={{ ...clamp(3), marginTop: 5, fontSize: 12, lineHeight: 1.3, color: 'var(--lk-parchment-mute)' }}>
              {card && <b>{card}</b>}{card && rules && ' · '}{rules}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** The foot of the right-hand column: the spell you're casting and the whole stack. */
export function Dock({ height }: { height: number }) {
  return (
    <div className="lk-text" style={{ flex: 'none', height, boxSizing: 'border-box', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 10, borderTop: '1px solid var(--lk-metal-line)' }}>
      <StackList />
    </div>
  )
}

/**
 * Combat step by step: Attack, Block, Damage, and a few lines on what's happening or what just happened. In a short
 * column the turn box names the step instead, the lines scroll when they don't fit, and the last combat is one line
 * that opens on a click.
 */
export function CombatStrip({ short = false }: { short?: boolean }) {
  const [opened, setOpened] = useState<CombatMemo | null>(null)
  const game = useForge((s) => s.game)
  const players = useForge((s) => s.players)
  const cards = useForge((s) => s.cards)
  const combat = useForge((s) => s.combat)
  const assist = useForge((s) => s.combatAssist)
  const memo = useForge((s) => s.combatMemo)
  const story = combatStory({
    phase: game?.phase ?? null, turn: game?.turn ?? 0, activeId: game?.activePlayerId ?? null, localIds: game?.localPlayerIds ?? [],
    players, cards, combat, assist, memo,
  })
  if (!story) return null
  const [head, ...others] = story.lines
  // what kills comes first: the end of a long list may be out of sight
  const rest = [...others.filter((l) => l.includes('lethal')), ...others.filter((l) => !l.includes('lethal'))]
  const folds = short && story.over
  const open = opened != null && opened === memo
  if (folds && !open) {
    return (
      <button
        type="button"
        data-combat-strip="folded"
        aria-expanded={false}
        aria-label={story.lines.join(', ')}
        title={story.lines.join('\n')}
        onClick={() => setOpened(memo)}
        style={{ flex: 'none', display: 'flex', gap: 6, alignItems: 'baseline', width: '100%', padding: '5px 8px', border: 0, borderRadius: 5, cursor: 'pointer', textAlign: 'left', font: 'inherit', fontSize: 12, whiteSpace: 'nowrap', color: 'var(--lk-parchment-dim)', background: 'rgb(18 14 10 / .7)', boxShadow: '0 0 0 1px var(--lk-metal-line)' }}
      >
        <span aria-hidden style={{ flex: 'none', color: 'var(--lk-ember-light)' }}>⚔</span>
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' }}>{others.join(' · ')}</span>
        <span aria-hidden style={{ flex: 'none' }}>▾</span>
      </button>
    )
  }
  return (
    <div
      data-combat-strip=""
      className="bf-scroll"
      style={{ flex: '0 1 auto', minHeight: 0, overflowY: 'auto', position: 'relative', padding: '7px 10px 8px', borderRadius: 5, background: story.over ? 'rgb(18 14 10 / .7)' : 'linear-gradient(rgb(226 112 64 / .16), rgb(226 112 64 / .05)), rgb(18 14 10 / .94)', boxShadow: `0 0 0 1px ${story.over ? 'var(--lk-metal-line)' : 'var(--lk-ember-line)'}` }}
    >
      {folds && (
        <button type="button" aria-expanded onClick={() => setOpened(null)} title="Fold the last combat"
          style={{ position: 'absolute', top: 2, right: 2, padding: '4px 8px', border: 0, background: 'none', cursor: 'pointer', fontSize: 12.5, color: 'var(--lk-parchment-dim)' }}>
          <span aria-hidden>▴</span>
        </button>
      )}
      {!short && <div className="lk-label" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', whiteSpace: 'nowrap', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase' }}>
        {story.steps.map((st, i) => (
          <span key={st.label} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {i > 0 && <span aria-hidden style={{ color: 'var(--lk-parchment-mute)' }}>›</span>}
            <span
              data-step={st.state}
              style={{
                padding: '1px 6px', borderRadius: 99,
                color: st.state === 'now' ? '#1a120c' : st.state === 'done' ? 'var(--lk-parchment-dim)' : 'var(--lk-parchment-mute)',
                background: st.state === 'now' ? 'var(--lk-ember-light)' : 'transparent',
                boxShadow: st.state === 'next' ? 'inset 0 0 0 1px var(--lk-metal-faint)' : undefined,
              }}
            >
              {st.state === 'done' ? '✓ ' : ''}{st.label}
            </span>
          </span>
        ))}
      </div>}
      {head && <div className="lk-title" style={{ marginTop: short ? 0 : 5, paddingRight: folds ? 18 : 0, fontWeight: 700, fontSize: 14, lineHeight: 1.25, color: 'var(--lk-parchment)' }}>{head}</div>}
      {rest.map((l) => (
        <div key={l} style={{ marginTop: 2, fontSize: 12.5, lineHeight: 1.35, color: l.includes('lethal') ? 'var(--lk-ember-light)' : 'var(--lk-parchment-dim)', fontVariantNumeric: 'tabular-nums' }}>{l}</div>
      ))}
    </div>
  )
}
