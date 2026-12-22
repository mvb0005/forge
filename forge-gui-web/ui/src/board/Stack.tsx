import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { CardDto, EntityRef, StackItemDto } from '../protocol'
import { Icon, MARK_GLYPH } from '../look/glyphs'
import { usePeek } from '../popover/usePeek'
import { useForge, type ForgeState } from '../store'
import { CardImage } from './CardImage'
import { Face } from './Face'
import { CARD_RATIO } from './layout'
import { useSeatColors } from './Seat'
import { abilityText, bare, splitPrompt } from './situation'
import { useBoardUi } from './uiStore'
import { useSize } from './useSize'

/** A row of name, whose it is, and words or targets, at most. When they don't all fit at that, the lower ones take two lines. */
const ROW_H = 68

/** Narrower than this, the only item's card can't be read: a row says more. */
const CARD_MIN = 120

/** At most n lines of text, the rest cut with an ellipsis. */
const clamp = (n: number) => ({ display: '-webkit-box', WebkitLineClamp: n, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' })

/**
 * The spell you're casting: the engine moves its card to the stack first, then asks for targets and payment, and only
 * then makes it a stack item. So: a card of yours in the stack zone that no item comes from.
 */
function castingId(s: Pick<ForgeState, 'cards' | 'stack' | 'game' | 'prompt'>): number | null {
  const mine = s.game?.localPlayerIds
  if (!mine?.length) return null
  const casting = (c: CardDto | undefined) => c?.zone === 'stack' && mine.includes(c.controllerId) && !s.stack.some((i) => i.sourceCardId === c.id)
  if (s.prompt?.cardId != null && casting(s.cards[s.prompt.cardId])) return s.prompt.cardId
  for (const id in s.cards) if (casting(s.cards[id])) return s.cards[id].id
  return null
}

/** What an item says: without its card's name and ids in front, or what set a trigger off behind ("[Phase: Player 1]"). */
function itemText(item: StackItemDto, source: string | undefined, players: string[]) {
  return abilityText(bare(item.text, players).replace(/(?:\s*\[[A-Z][A-Za-z ]*: [^\]]*\])+\s*$/, ''), source).text
}

/** In a row there's space for what a trigger does, not for what set it off: the timeline and its card say that. */
export function effect(text: string, name: string) {
  const own = '\u0001' // the card's own name may have a comma in it
  const m = text.replaceAll(name, own).match(/^(?:At the beginning of|When(?:ever)?) [^,]+, (.+)$/s)
  // "an artifact, instant, or sorcery spell, …": that comma was a list's, so where the effect starts isn't clear
  if (!m || /^(?:[^,.]+, )*(?:or|and) /.test(m[1])) return text
  const does = m[1].replaceAll(own, name)
  return does[0].toUpperCase() + does.slice(1)
}

/** What it targets so far: the engine marks what's been picked. It marks cards picked to pay a cost too, so only while it asks for targets or mana. */
function pickedTargets(message: string | undefined, highlighted: Set<string>, castId: number): EntityRef[] {
  if (!message || !/^Pay Mana Cost|\btarget/i.test(splitPrompt(message).instruction)) return []
  return [...highlighted]
    .map((k) => ({ kind: k.slice(0, k.indexOf(':')), id: Number(k.slice(k.indexOf(':') + 1)) }) as EntityRef)
    .filter((r) => r.kind !== 'card' || r.id !== castId)
}

/** The whole stack, newest on top, over it the spell you're casting. It scrolls inside its own height. */
export function StackList() {
  const stack = useForge((s) => s.stack)
  const casting = useForge(castingId)
  const box = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { W, H } = useSize(box)
  // The only item shows its whole card, as big as the height left after the headings and its targets (a chip is about 42px).
  const only = casting == null && stack.length === 1 ? stack[0] : undefined
  const targets = only ? only.targets.length + (only.targetStackIds?.length ?? 0) : 0
  const cardW = Math.floor(Math.min(W - 24, (H - 92 - (targets ? 26 + 42 * targets : 0)) / CARD_RATIO))

  const rows = stack.length + (casting != null ? 1 : 0)
  const dense = rows > 1 && rows * ROW_H + 40 > H

  // Something new on top is what matters now, wherever you had scrolled to.
  const top = casting ?? stack[0]?.id
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [top])

  // No arrow starts from a row that's scrolled out of sight (Arrows skips data-ghost).
  const mark = (moved: boolean) => {
    const el = list.current
    if (!el) return
    const view = el.getBoundingClientRect()
    let changed = moved
    for (const row of el.children as Iterable<HTMLElement> & HTMLCollection) {
      const r = row.getBoundingClientRect()
      const out = r.top + r.height / 2 > view.bottom || r.top + r.height / 2 < view.top
      if (row.hasAttribute('data-ghost') !== out) changed = true
      row.toggleAttribute('data-ghost', out)
    }
    if (changed) useBoardUi.setState((s) => ({ settled: s.settled + 1 })) // the arrows measure again
  }
  useLayoutEffect(() => mark(false))

  const n = stack.length
  return (
    <div ref={box} style={{ minHeight: 0, flex: '1 1 auto', display: 'flex', flexDirection: 'column' }}>
      <div className="lk-title" style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 6, whiteSpace: 'nowrap' }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>The stack{n > 1 && <span data-stack-count="" style={{ color: 'var(--lk-gold)' }}> · {n}</span>}</span>
        <span style={{ fontSize: 11.5, color: 'var(--lk-parchment-mute)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{n ? 'top resolves first' : casting != null ? 'not cast yet' : 'nothing to resolve'}</span>
      </div>
      {n || casting != null ? (
        <div ref={list} data-stack="" onScroll={() => mark(true)} className="bf-scroll" style={{ overflowY: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 5, paddingRight: 2 }}>
          {casting != null && <CastingRow key={`c${casting}`} id={casting} />}
          {stack.map((item, i) => <StackItem key={item.id} item={item} next={i === 0} cardW={only && cardW >= CARD_MIN ? cardW : 0} dense={dense} />)}
        </div>
      ) : (
        <div style={{ padding: '8px 6px', borderRadius: 5, border: '1px dashed var(--lk-metal-faint)', fontSize: 12.5, color: 'var(--lk-parchment-mute)' }}>
          Spells and abilities will pile here. The top one resolves first.
        </div>
      )}
    </div>
  )
}

/** An item of the stack: a small picture (the whole card on hover), the name, whose it is, a few words, the targets. */
function Row({ card, name, aside, tone, label, lines, text, children }: { card?: CardDto; name: string; aside?: ReactNode; tone: string; label?: ReactNode; lines: number; text: string; children?: ReactNode }) {
  const peek = usePeek({ kind: 'card', id: card?.id ?? -1 })
  const w = label ? 30 : 25
  const h = w * CARD_RATIO
  return (
    <div style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
      <div {...(card ? peek : {})} style={{ flex: 'none', width: w, height: h * 0.8, marginTop: 1, overflow: 'hidden', borderRadius: 3, cursor: card ? 'help' : undefined, boxShadow: '0 0 0 1px var(--lk-metal-line)' }}>
        {/* the art: the name at the top of so small a card can't be read */}
        {card ? <div style={{ marginTop: -h * 0.2 }}><CardImage card={card} width={w} bare /></div> : <div style={{ height: '100%', background: 'var(--lk-ink-3)' }} />}
      </div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 5, lineHeight: 1.2, whiteSpace: 'nowrap' }}>
          <span {...(card ? peek : {})} className="lk-title" style={{ fontWeight: 700, fontSize: label ? 13.5 : 13, color: 'var(--lk-parchment)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
          {aside}
        </div>
        {label && <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, lineHeight: 1.3, color: tone, whiteSpace: 'nowrap', overflow: 'hidden' }}>{label}</div>}
        {text && lines > 0 && <div title={text} style={{ ...clamp(lines), marginTop: 1, fontSize: 12, lineHeight: 1.3, color: 'var(--lk-parchment-dim)', wordBreak: lines === 1 ? 'break-all' : undefined }}>{effect(text, name)}</div>}
        {children}
      </div>
    </div>
  )
}

const plate = (rim: string, dashed = false) => ({
  flex: 'none', padding: '5px 7px', borderRadius: 6, background: 'linear-gradient(var(--lk-plate-top), var(--lk-ink-2))',
  ...(dashed ? { outline: `1.5px dashed ${rim}`, outlineOffset: -1.5 } : { boxShadow: `inset 0 0 0 1.5px ${rim}` }),
})

function CastingRow({ id }: { id: number }) {
  const card = useForge((s) => s.cards[id])
  const message = useForge((s) => (s.prompt?.cardId === id ? s.prompt.message : undefined))
  const highlighted = useForge((s) => s.highlighted)
  return (
    <div data-casting={id} data-entity={`casting:${id}`} style={plate('var(--lk-gold)', true)}>
      <Row card={card} name={card.name} tone="var(--lk-gold)" label="You are casting this" lines={0} text="">
        <Chips refs={pickedTargets(message, highlighted, id)} />
      </Row>
    </div>
  )
}

function StackItem({ item, next, cardW, dense }: { item: StackItemDto; next: boolean; cardW: number; dense: boolean }) {
  const source = useForge((s) => (item.sourceCardId != null ? s.cards[item.sourceCardId] : undefined))
  const players = useForge((s) => s.players)
  const who = useForge((s) => (item.activatorId == null ? '' : s.game?.localPlayerIds.includes(item.activatorId) ? 'You' : s.players[item.activatorId]?.name ?? ''))
  const hovered = useBoardUi((s) => s.hoverStackId === item.id)
  const setHoverStack = useBoardUi((s) => s.setHoverStack)
  const kind = item.isTrigger ? 'Trigger' : item.isAbility ? 'Ability' : 'Spell'
  const tone = item.isTrigger ? 'var(--lk-gold)' : item.isAbility ? 'var(--lk-frost)' : 'var(--lk-parchment)'
  const text = itemText(item, source?.name, Object.values(players).map((p) => p.name))
  const onStack = item.targetStackIds ?? []
  const own = item.isAbility || item.isTrigger
  const aimed = item.targets.length + onStack.length > 0
  const label = (
    <>
      {item.isTrigger && <Icon g={MARK_GLYPH.trigger} size={11} color={tone} />}
      <span className="lk-label" style={{ flex: 'none', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>{kind}</span>
      {who && <span style={{ color: 'var(--lk-parchment-dim)', overflow: 'hidden', textOverflow: 'ellipsis' }}>· {who}</span>}
      {next && <span style={{ flex: 'none', marginLeft: 'auto', color: 'var(--lk-parchment-mute)' }}>{cardW ? 'resolves next' : 'next'}</span>}
    </>
  )
  return (
    <div
      data-entity={`stack:${item.id}`}
      onMouseEnter={() => setHoverStack(item.id)}
      onMouseLeave={() => setHoverStack(null)}
      style={{ ...plate(hovered ? 'var(--lk-gold)' : next ? 'var(--lk-metal)' : 'var(--lk-metal-line)'), ...(cardW ? { padding: '8px 10px 9px' } : {}) }}
    >
      {cardW && source ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: tone }}>{label}</div>
          <WholeCard card={source} width={cardW} text={own ? text : ''} />
          <Targets refs={item.targets} onStack={onStack} />
        </>
      ) : dense && !next ? (
        // Two lines: whose it is moves up beside the name, and what it aims at or does is the second.
        <Row
          card={source} name={source?.name ?? 'Ability'} tone={tone} lines={aimed ? 0 : 1} text={text}
          aside={<>
            {item.isTrigger && <span title="Trigger" style={{ flex: 'none', alignSelf: 'center' }}><Icon g={MARK_GLYPH.trigger} size={10} color={tone} /></span>}
            {who && <span style={{ flex: '0 1000 auto', minWidth: 24, marginLeft: 'auto', fontSize: 11.5, color: 'var(--lk-parchment-mute)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{who}</span>}
          </>}
        >
          <Chips refs={item.targets} onStack={onStack} />
        </Row>
      ) : (
        // What a spell under the top one does is its card's to say, unless it aims at nothing we can name.
        <Row card={source} name={source?.name ?? 'Ability'} tone={tone} label={label} lines={next && !dense ? 2 : next || own || !aimed ? 1 : 0} text={text}>
          <Chips refs={item.targets} onStack={onStack} />
        </Row>
      )}
    </div>
  )
}

/** The only thing on the stack: its whole card, centred, and an ability's or trigger's own words under it. */
function WholeCard({ card, width, text }: { card: CardDto; width: number; text: string }) {
  const peek = usePeek({ kind: 'card', id: card.id })
  return (
    <div style={{ marginTop: 7 }}>
      <div {...peek} style={{ width, margin: '0 auto', cursor: 'help', borderRadius: width * 0.05, boxShadow: '0 0 0 1px var(--lk-metal), 0 6px 22px rgb(0 0 0 / .55)' }}>
        <CardImage card={card} width={width} />
      </div>
      {text && <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.4, color: 'var(--lk-parchment-dim)', whiteSpace: 'pre-line' }}>{text}</div>}
    </div>
  )
}

/** The name of a targeted stack item: its card's, or what an item without a known card says. */
const itemName = (s: ForgeState, id: number) => {
  const item = s.stack.find((i) => i.id === id)
  return item && ((item.sourceCardId != null ? s.cards[item.sourceCardId]?.name : undefined) ?? item.text)
}

/** Targets as a row has them: names, each with its card or player on hover. */
function Chips({ refs, onStack = [] }: { refs: EntityRef[]; onStack?: number[] }) {
  if (!refs.length && !onStack.length) return null
  return (
    <div data-targets="" style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 4px', marginTop: 2 }}>
      {onStack.map((id) => <StackChip key={`s${id}`} id={id} />)}
      {refs.map((t, i) => <Chip key={`${t.kind}:${t.id}:${i}`} entity={t} />)}
    </div>
  )
}

const chip = {
  maxWidth: '100%', boxSizing: 'border-box' as const, padding: '0 4px', borderRadius: 4, fontSize: 11.5, lineHeight: 1.4, whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis',
  color: 'var(--lk-parchment)', background: 'rgb(10 8 6 / .45)', boxShadow: 'inset 0 0 0 1px var(--lk-ember-line)', cursor: 'help',
}
const Aim = () => <span aria-label="targets" style={{ color: 'var(--lk-ember-light)' }}>→ </span>

function Chip({ entity }: { entity: EntityRef }) {
  const peek = usePeek({ kind: entity.kind, id: entity.id })
  const name = useForge((s) => (entity.kind === 'player' ? (s.game?.localPlayerIds.includes(entity.id) ? 'You' : s.players[entity.id]?.name) : s.cards[entity.id]?.name))
  const ctl = useForge((s) => {
    const c = entity.kind === 'card' ? s.cards[entity.id] : undefined
    return !c ? '' : s.game?.localPlayerIds.includes(c.controllerId) ? 'yours' : s.players[c.controllerId]?.name ?? ''
  })
  return <span {...peek} data-ghost="" style={chip}><Aim />{name || `Unknown ${entity.kind}`}{ctl && <span style={{ color: 'var(--lk-parchment-mute)' }}> · {ctl}</span>}</span>
}

function StackChip({ id }: { id: number }) {
  const name = useForge((s) => itemName(s, id))
  const source = useForge((s) => s.stack.find((i) => i.id === id)?.sourceCardId ?? -1)
  const peek = usePeek({ kind: 'card', id: source })
  if (!name) return null
  return <span {...(source >= 0 ? peek : {})} data-ghost="" style={chip}><Aim />{name}<span style={{ color: 'var(--lk-parchment-mute)' }}> · on the stack</span></span>
}

/** Targets under a whole card, each with its picture. */
function Targets({ refs, onStack }: { refs: EntityRef[]; onStack: number[] }) {
  const n = refs.length + onStack.length
  if (!n) return null
  return (
    <div style={{ marginTop: 8 }}>
      <div className="lk-label" style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: 'var(--lk-ember-light)', marginBottom: 5 }}>
        {n === 1 ? 'Target' : `Targets · ${n}`}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {onStack.map((id) => <div key={`s${id}`} style={{ display: 'flex' }}><StackChip id={id} /></div>)}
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
