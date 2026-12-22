import { useRef } from 'react'
import type { CardDto, EntityRef, StackItemDto } from '../protocol'
import { CARD_RATIO } from './layout'
import { useSize } from './useSize'
import { useForge } from '../store'
import { CardImage } from './CardImage'
import { Icon, MARK_GLYPH } from '../look/glyphs'
import { usePeek } from '../popover/usePeek'
import { useBoardUi } from './uiStore'
import { MoreTime } from './Callouts'
import { abilityText, useHolder, usePrompt, useRespondCountdown, useThreatLine } from './situation'
import { ThreatNote } from '../shell/PromptBar'
import { combatStory } from './combatStory'
import { Face } from './Face'
import { useSeatColors } from './Seat'
import { PhaseGems } from '../look/PhaseGems'
import { isCombat, stepWords, turnOf } from '../look/phase'

/**
 * The middle of the right-hand column: the turn and its step, who holds priority, and the current ask.
 * Always the same height, so it and the stack under it never move: long words are cut to a few lines.
 */
const STATUS_H = 256

/** At most n lines of text, the rest cut with an ellipsis. */
const clamp = (n: number) => ({ display: '-webkit-box', WebkitLineClamp: n, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' })

export function Status() {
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
    <div className="lk-text" style={{ flex: 'none', height: STATUS_H, padding: '10px 0', boxSizing: 'border-box' }}>
      <div
        data-status=""
        style={{
          position: 'relative', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', borderRadius: 7, overflow: 'hidden',
          background: yours ? 'linear-gradient(rgb(245 213 138 / .16), rgb(245 213 138 / .04)), rgb(18 14 10 / .96)' : 'rgb(18 14 10 / .92)',
          boxShadow: yours ? '0 0 0 1.5px var(--lk-gold), 0 0 22px rgb(245 213 138 / .14)' : '0 0 0 1px var(--lk-metal-line)',
        }}
      >
        <div style={{ flex: 'none', height: 90, boxSizing: 'border-box', padding: '10px 12px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, borderBottom: '1px solid var(--lk-metal-line)' }}>
          <div className="lk-title" style={{ display: 'flex', alignItems: 'baseline', gap: 8, maxWidth: '100%' }}>
            <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: yourTurn ? accent : 'var(--lk-parchment)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {activeName || yourTurn ? turnOf(activeName, yourTurn) : 'Opening Hands'}
            </span>
            {game && game.turn > 0 && <span className="lk-label" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--lk-parchment-mute)', flex: 'none' }}>Turn {game.turn}</span>}
          </div>
          {game?.phase && <PhaseGems phase={game.phase} size={12} />}
          <div className="lk-title" style={{ fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap', minHeight: 18, color: combat ? 'var(--lk-ember-light)' : 'var(--lk-parchment)' }}>{words}</div>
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
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{passing ? 'Passing' : yours ? head ?? (game?.priorityPlayerId != null && local.includes(game.priorityPlayerId) ? 'Your priority' : 'Your move') : prio && !local.includes(prio.id) ? `${prio.name} has priority` : 'Waiting'}</span>
          {left != null && !waiting && <span style={{ marginLeft: 'auto', color: left <= 3 ? 'var(--lk-ember-light)' : 'var(--lk-parchment-dim)', fontVariantNumeric: 'tabular-nums' }}>{left}s</span>}
          {left != null && !waiting && <MoreTime />}
        </div>
        {/* What to do comes first and is never cut: what doesn't fit scrolls. The card's own words come last, a few lines of them. */}
        <div
          key={text}
          className="bf-scroll"
          title={[text, ...(notes ?? []), picked && `Targeted so far: ${picked}`, threat, stopped && `Stopped passing: ${stopped}`, card, rules].filter(Boolean).join(' · ')}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 12px 10px', textAlign: 'center' }}
        >
          <div data-instruction="" className="lk-title" style={{ fontWeight: 700, fontSize: waiting || todo.length > 80 ? 14.5 : 16, lineHeight: 1.25, whiteSpace: 'pre-line', color: waiting ? 'var(--lk-parchment-dim)' : 'var(--lk-parchment)' }}>
            {todo}
          </div>
          {refused && <div style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-ember-light)' }}>{refused}</div>}
          {picked && <div style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-parchment)' }}><span style={{ color: 'var(--lk-parchment-dim)' }}>Targeted so far:</span> {picked}</div>}
          {notes?.map((n) => <div key={n} style={{ marginTop: 3, fontSize: 12.5, lineHeight: 1.3, color: 'var(--lk-parchment-dim)' }}>{n}</div>)}
          {threat && <div style={{ maxHeight: 64, overflow: 'hidden', textAlign: 'left' }}><ThreatNote text={threat} size={12} /></div>}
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

/** The bottom half of the right-hand column: the whole stack, each item's card and its targets, the top one's card whole. */
export function Dock() {
  return (
    <div className="lk-text" style={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 10, borderTop: '1px solid var(--lk-metal-line)' }}>
      <StackList />
    </div>
  )
}

/** Combat step by step: Attack, Block, Damage, and a few lines on what's happening or what just happened. */
export function CombatStrip() {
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
  const [head, ...rest] = story.lines
  return (
    <div
      data-combat-strip=""
      style={{ flex: 'none', padding: '7px 10px 8px', borderRadius: 5, background: story.over ? 'rgb(18 14 10 / .7)' : 'linear-gradient(rgb(226 112 64 / .16), rgb(226 112 64 / .05)), rgb(18 14 10 / .94)', boxShadow: `0 0 0 1px ${story.over ? 'var(--lk-metal-line)' : 'var(--lk-ember-line)'}` }}
    >
      <div className="lk-label" style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase' }}>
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
      </div>
      {head && <div className="lk-title" style={{ marginTop: 5, fontWeight: 700, fontSize: 14, lineHeight: 1.25, color: 'var(--lk-parchment)' }}>{head}</div>}
      {rest.map((l) => (
        <div key={l} style={{ marginTop: 2, fontSize: 12.5, lineHeight: 1.35, color: l.includes('lethal') ? 'var(--lk-ember-light)' : 'var(--lk-parchment-dim)', fontVariantNumeric: 'tabular-nums' }}>{l}</div>
      ))}
    </div>
  )
}

function StackList() {
  const stack = useForge((s) => s.stack)
  const ref = useRef<HTMLDivElement>(null)
  const { W, H } = useSize(ref)
  // The top item's card is as big as the half allows: the column's width, or the height left after the
  // headings and its targets (each target chip about 42px).
  const targets = stack[0]?.targets.length ?? 0
  const fit = { w: W - 24, h: H - 92 - (targets ? 26 + 42 * targets : 0) }
  return (
    <div ref={ref} style={{ minHeight: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column' }}>
      <div className="lk-title" style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6 }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>The stack</span>
        <span style={{ fontSize: 11.5, color: 'var(--lk-parchment-mute)' }}>{stack.length ? 'top resolves first' : 'empty · nothing to resolve'}</span>
      </div>
      {stack.length ? (
        <div className="bf-scroll" style={{ overflowY: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 2 }}>
          {stack.map((item, i) => <StackItem key={item.id} item={item} next={i === 0} fit={fit} />)}
        </div>
      ) : (
        <div style={{ padding: '8px 6px', borderRadius: 5, border: '1px dashed var(--lk-metal-faint)', fontSize: 12.5, color: 'var(--lk-parchment-mute)' }}>
          Spells and abilities will pile here. The top one resolves first.
        </div>
      )}
    </div>
  )
}

function StackItem({ item, next, fit }: { item: StackItemDto; next: boolean; fit: { w: number; h: number } }) {
  const source = useForge((s) => (item.sourceCardId != null ? s.cards[item.sourceCardId] : undefined))
  const peek = usePeek({ kind: 'card', id: item.sourceCardId ?? -1 })
  const who = useForge((s) => (item.activatorId == null ? '' : s.game?.localPlayerIds.includes(item.activatorId) ? 'You' : s.players[item.activatorId]?.name ?? ''))
  const hovered = useBoardUi((s) => s.hoverStackId === item.id)
  const setHoverStack = useBoardUi((s) => s.setHoverStack)
  const kind = item.isTrigger ? 'Trigger' : item.isAbility ? 'Ability' : 'Spell'
  const tone = item.isTrigger ? 'var(--lk-gold)' : item.isAbility ? 'var(--lk-frost)' : 'var(--lk-parchment)'
  const { text } = abilityText(item.text, source?.name)
  return (
    <div
      data-entity={`stack:${item.id}`}
      onMouseEnter={() => setHoverStack(item.id)}
      onMouseLeave={() => setHoverStack(null)}
      style={{
        flex: 'none', padding: '8px 10px 9px', borderRadius: 6, background: 'linear-gradient(var(--lk-plate-top), var(--lk-ink-2))',
        boxShadow: `inset 0 0 0 1.5px ${hovered ? 'var(--lk-gold)' : next ? 'var(--lk-metal)' : 'var(--lk-metal-line)'}`,
      }}
    >
      <div className="lk-label" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, letterSpacing: '0.06em', textTransform: 'uppercase', color: tone }}>
        {item.isTrigger && <Icon g={MARK_GLYPH.trigger} size={11} color={tone} />}
        <span style={{ fontWeight: 700 }}>{kind}</span>
        {who && <span style={{ color: 'var(--lk-parchment-dim)', textTransform: 'none', letterSpacing: 0 }}>· {who}</span>}
        {next && <span style={{ marginLeft: 'auto', color: 'var(--lk-parchment-mute)', textTransform: 'none', letterSpacing: 0 }}>resolves next</span>}
      </div>
      {next && source ? (
        <TopCard card={source} peek={peek} fit={fit} text={item.isAbility || item.isTrigger ? text : ''} />
      ) : (
      <div style={{ display: 'flex', gap: 9, marginTop: 6, alignItems: 'flex-start' }}>
        <div {...(source ? peek : {})} style={{ flex: 'none', width: 46, overflow: 'hidden', borderRadius: 4, cursor: source ? 'help' : undefined, boxShadow: '0 0 0 1px var(--lk-metal-line)' }}>
          {source ? <CardImage card={source} width={46} bare /> : <div style={{ width: 46, height: 64, background: 'var(--lk-ink-3)' }} />}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="lk-title" style={{ fontWeight: 700, fontSize: 14.5, lineHeight: 1.15, color: 'var(--lk-parchment)' }}>{source?.name ?? 'Ability'}</div>
          {source?.typeLine && <div style={{ fontSize: 11.5, color: 'var(--lk-parchment-mute)', marginTop: 1 }}>{source.typeLine}</div>}
          {text && <div style={{ marginTop: 5, fontSize: 12.5, lineHeight: 1.4, color: 'var(--lk-parchment-dim)', whiteSpace: 'pre-line' }}>{text}</div>}
        </div>
      </div>
      )}
      <Targets refs={item.targets} />
    </div>
  )
}

/** The top of the stack: its whole card, centred, and an ability's or trigger's own words under it. */
function TopCard({ card, peek, fit, text }: { card: CardDto; peek: ReturnType<typeof usePeek>; fit: { w: number; h: number }; text: string }) {
  const width = Math.max(96, Math.floor(Math.min(fit.w, fit.h / CARD_RATIO)))
  return (
    <div style={{ marginTop: 7 }}>
      <div {...peek} style={{ width, margin: '0 auto', cursor: 'help', borderRadius: width * 0.05, boxShadow: '0 0 0 1px var(--lk-metal), 0 6px 22px rgb(0 0 0 / .55)' }}>
        <CardImage card={card} width={width} />
      </div>
      {text && <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.4, color: 'var(--lk-parchment-dim)', whiteSpace: 'pre-line' }}>{text}</div>}
    </div>
  )
}

function Targets({ refs }: { refs: EntityRef[] }) {
  if (!refs.length) {
    return <div style={{ marginTop: 6, fontSize: 12, color: 'var(--lk-parchment-mute)' }}>No targets</div>
  }
  return (
    <div style={{ marginTop: 8 }}>
      <div className="lk-label" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--lk-ember-light)', marginBottom: 5 }}>
        {refs.length === 1 ? 'Target' : `Targets · ${refs.length}`}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {refs.map((t, i) => <TargetChip key={`${t.kind}:${t.id}:${i}`} entity={t} />)}
      </div>
    </div>
  )
}

function TargetChip({ entity }: { entity: EntityRef }) {
  if (entity.kind === 'player') return <PlayerChip id={entity.id} />
  return <CardChip id={entity.id} />
}

function CardChip({ id }: { id: number }) {
  const card = useForge((s) => s.cards[id] as CardDto | undefined)
  const peek = usePeek({ kind: 'card', id })
  const ctl = useForge((s) => {
    const c = s.cards[id]
    if (!c) return ''
    return s.game?.localPlayerIds.includes(c.controllerId) ? 'you' : s.players[c.controllerId]?.name ?? ''
  })
  if (!card) {
    return <div style={{ fontSize: 12.5, color: 'var(--lk-parchment-dim)' }}>Unknown card</div>
  }
  return (
    <div {...peek} data-ghost="" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px', borderRadius: 4, background: 'rgb(10 8 6 / .45)', boxShadow: 'inset 0 0 0 1px var(--lk-ember-line)', cursor: 'help' }}>
      <div style={{ flex: 'none', width: 28, overflow: 'hidden', borderRadius: 3 }}>
        <CardImage card={card} width={28} bare />
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="lk-title" style={{ fontWeight: 700, fontSize: 13, lineHeight: 1.15, color: 'var(--lk-parchment)' }}>{card.name}</div>
        <div style={{ fontSize: 11, color: 'var(--lk-parchment-mute)' }}>{[card.power != null ? `${card.power}/${card.toughness}` : null, ctl && `controlled by ${ctl}`].filter(Boolean).join(' · ')}</div>
      </div>
    </div>
  )
}

function PlayerChip({ id }: { id: number }) {
  const player = useForge((s) => s.players[id])
  const mine = useForge((s) => !!s.game?.localPlayerIds.includes(id))
  const colors = useSeatColors(player)
  const peek = usePeek({ kind: 'player', id })
  if (!player) return <div style={{ fontSize: 12.5, color: 'var(--lk-parchment-dim)' }}>Unknown player</div>
  return (
    <div {...peek} data-ghost="" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 6px', borderRadius: 4, background: 'rgb(10 8 6 / .45)', boxShadow: 'inset 0 0 0 1px var(--lk-ember-line)', cursor: 'help' }}>
      <Face player={player} colors={colors} size={28} />
      <div className="lk-title" style={{ fontWeight: 700, fontSize: 13, color: 'var(--lk-parchment)' }}>
        {mine ? 'You' : player.name} <span style={{ fontWeight: 500, color: 'var(--lk-parchment-dim)' }}>· {player.life} life</span>
      </div>
    </div>
  )
}
