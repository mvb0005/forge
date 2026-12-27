import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { CardFrame, RING } from '../look/CardFrame'
import type { CommanderHit } from '../look/LifeShield'
import { foldLands, type RibbonSource } from '../look/ManaRibbon'
import { ManaSymbol } from '../look/ManaSymbol'
import { CounterGem } from '../look/CounterGem'
import { Icon, MARK_GLYPH } from '../look/glyphs'
import { countersOn, countingDown, splitCounting, timeOn } from './exile'
import { Face } from './Face'
import { LandTray } from './LandTray'
import { SHELF_INSET, isRock, isShelfCard, rockSym, trayGroups, type TrayGroup } from './lands'
import { boardIdentity, identity } from '../look/tones'
import { send } from '../net'
import type { Rect } from '../popover/place'
import { usePeek } from '../popover/usePeek'
import type { CardDto, ManaColor, PlayerDto, ZoneName } from '../protocol'
import type { Region } from '../table/contract'
import { COMMAND } from '../table/layouts'
import { useForge, type ForgeState } from '../store'
import { CardImage } from './CardImage'
import { CARD_RATIO, pickFromGroup } from './layout'
import { CHIP, COUNTING_GAP, COUNTS_H, COUNTS_OUT, MANA_CHIP, POPUP_GAP, chipWidth, countingWidth, countsBelow, placePopup, seatRows } from './seatPlace'
import { clickCards, useCardLook } from './Tile'
import { useBoardUi } from './uiStore'
import { useHolder } from './situation'

// Seat chrome in the look: the life shield and name (clickable as a player), floating mana, the land
// shelf, your piles, and multiplayer seat strips. Everything here only displays the store.

const MANA: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C']

function clickPlayer(e: MouseEvent, id: number) {
  e.preventDefault()
  e.stopPropagation()
  send({ t: 'selectPlayer', playerId: id, shift: e.shiftKey, button: e.type === 'contextmenu' ? 3 : 1 })
}

type PlayerMark = 'choose' | 'chosen' | 'targeted' | null

function usePlayerMark(id: number): PlayerMark {
  const hs = useBoardUi((s) => s.hoverStackId)
  return useForge((s) => {
    const item = hs != null ? s.stack.find((i) => i.id === hs) : s.stack[0]
    if (item?.targets.some((t) => t.kind === 'player' && t.id === id)) return 'targeted'
    if (s.highlighted.has(`player:${id}`)) return 'chosen'
    if (s.selectable.playerIds?.has(id)) return 'choose'
    return null
  })
}

/** Whether you can choose this player now, also when a spell that already targets them marks them so. */
const useChoosable = (id: number) => useForge((s) => !!s.selectable.playerIds?.has(id))

/** The breathing gold edge legal cards have, on a whole seat. */
function ChooseRing({ radius }: { radius: number }) {
  return <span className="lk-breathe" style={{ position: 'absolute', inset: 0, borderRadius: radius, pointerEvents: 'none', boxShadow: '0 0 0 2px var(--lk-gold), 0 0 22px 5px var(--lk-gold-soft)' }} />
}

const MARK_SHADOW: Record<Exclude<PlayerMark, null>, string> = {
  choose: 'drop-shadow(0 0 6px var(--lk-gold)) drop-shadow(0 0 14px var(--lk-gold-soft))',
  chosen: 'drop-shadow(0 0 4px var(--lk-chosen)) drop-shadow(0 0 14px var(--lk-chosen-soft))',
  targeted: 'drop-shadow(0 0 5px var(--lk-ember)) drop-shadow(0 0 16px var(--lk-ember-soft))',
}

/** Lands folded by the mana they make, then mana rocks (presentation, from type line and text). */
export function ribbonSources(cards: CardDto[]): RibbonSource[] {
  const rocks = cards.filter(isRock).map((c) => ({ sym: rockSym(c), untapped: c.tapped ? 0 : 1, total: 1, label: c.name, ids: [c.id] }))
  return [...foldLands(cards), ...rocks]
}

/** The cards a land shelf is made of: lands and mana rocks only, so a creature's P/T change doesn't touch it. */
export function useRibbonCards(p: PlayerDto | undefined) {
  return useForge(useShallow((s: ForgeState) => (p ? p.zones.battlefield.map((id) => s.cards[id]).filter((c) => c && isShelfCard(c)) : [])))
}

/**
 * Untapped mana a player could make now: the engine's count (mana assist, which includes dorks) while it is
 * fresh, i.e. while you hold priority; otherwise the ribbon's own count, so the two never disagree on screen.
 */
export function useOpenMana(p: PlayerDto | undefined, sources: RibbonSource[]) {
  const sent = useForge((s) => (p && s.game?.priorityPlayerId != null && s.game.localPlayerIds.includes(s.game.priorityPlayerId) ? s.manaAssist?.players.find((x) => x.id === p.id)?.total : undefined))
  return sent ?? sources.reduce((n, s) => n + s.untapped, 0)
}

/** Colour identity for a player's half: from the server when it sends one, else from the board. */
export function useSeatColors(p: PlayerDto | undefined) {
  const sent = p?.colorIdentity
  const board = useForge(useShallow((s) => (p && sent == null ? boardIdentity(p.zones.battlefield.map((id) => s.cards[id]).filter(Boolean)) : [])))
  return sent != null ? identity(sent).join('') : board.join('')
}

/**
 * A player's land shelf, in the region the layout carved off the right of their battlefield. Your usable stacks
 * glow frost while you hold priority or the engine lists one of their lands as playable. Yours sits low and an
 * opponent's high: the back of the table, where lands go.
 */
export function Ribbon({ player, isMe, style }: { player: PlayerDto; isMe: boolean; compact?: boolean; style?: CSSProperties }) {
  const cards = useRibbonCards(player)
  const groups = useMemo(() => trayGroups(cards), [cards])
  const sources = useMemo(() => ribbonSources(cards), [cards])
  const open = useOpenMana(player, sources)
  const usable = useForge((s) => isMe && s.game?.priorityPlayerId != null && s.game.localPlayerIds.includes(s.game.priorityPlayerId))
  const playable = useForge((s) => s.playable)
  const opened = useBoardUi((s) => s.openLands.includes(player.id))
  const toggle = useBoardUi((s) => s.toggleLands)
  const glow = useMemo(() => (isMe ? (g: TrayGroup) => usable || g.open.some((id) => playable.has(id)) : undefined), [isMe, usable, playable])
  const w = typeof style?.width === 'number' ? style.width : 0
  const h = typeof style?.height === 'number' ? style.height : 110
  return (
    <div style={{ ...style, display: 'flex', alignItems: isMe ? 'flex-end' : 'flex-start', justifyContent: 'flex-end', paddingRight: SHELF_INSET, boxSizing: 'border-box', overflow: 'visible' }}>
      <LandTray groups={groups} w={w} h={h} open={open} glow={glow} opened={opened} onToggle={() => toggle(player.id)} onPick={isMe ? pickIds : undefined} />
    </div>
  )
}

function pickIds(ids: number[]) {
  const s = useForge.getState()
  const open = ids.filter((id) => !s.cards[id]?.tapped)
  const { cardId } = pickFromGroup(open.length ? open : ids, s.cards, s.selectable.cardIds, s.playable, s.highlighted)
  if (cardId != null) send({ t: 'selectCard', cardId, shift: false, button: 1 })
}

type Fact = { key: string; label: string; n: number; danger?: boolean; title?: string }

/** What the game has changed about a player, nearest to losing them the game first (10 poison, 21 from one commander). */
function playerFacts(p: PlayerDto, hits: CommanderHit[], mana: number | null): Fact[] {
  const out: (Fact & { near: number })[] = []
  if (p.poison > 0) out.push({ key: 'poison', label: 'Poison', n: p.poison, danger: true, near: p.poison / 10 })
  hits.forEach((h, i) => {
    if (h.amount > 0) out.push({ key: `cmd:${i}`, label: h.name, n: h.amount, danger: true, title: `${h.name}: commander damage`, near: h.amount / 21 })
  })
  out.sort((a, b) => b.near - a.near)
  for (const [k, n] of Object.entries(p.counters)) {
    if (n > 0) out.push({ key: k, label: k.charAt(0) + k.slice(1).toLowerCase().replace(/_/g, ' '), n, near: 0 })
  }
  if (mana != null) out.push({ key: 'mana', label: 'Mana', n: mana, near: 0 })
  return out
}

/** The same plaque at every seat: life, name, hand, library, then whatever the game has changed. */
export function SeatPlate({ player: p, isMe, compact = false }: { player: PlayerDto; isMe: boolean; compact?: boolean }) {
  const mark = usePlayerMark(p.id)
  const choosable = useChoosable(p.id)
  const active = useForge((s) => s.game?.activePlayerId === p.id)
  const phase = useForge((s) => s.game?.phase ?? null)
  const spectating = useForge((s) => !!s.game && s.game.localPlayerIds.length === 0)
  const replaying = useBoardUi((s) => s.replaying)
  const attacked = useForge((s) => !!s.combat?.bands.some((b) => b.defender?.kind === 'player' && b.defender.id === p.id))
  const after = useForge((s) => s.combatAssist?.players.find((x) => x.id === p.id)?.lifeAfter ?? null)
  const ribbon = useRibbonCards(isMe ? undefined : p)
  const sources = useMemo(() => ribbonSources(ribbon), [ribbon])
  const open = useOpenMana(isMe ? undefined : p, sources)
  const hits = useCommanderHits(p)
  const facts = playerFacts(p, hits, compact && !isMe ? open : null)
  const declaring = phase === 'COMBAT_DECLARE_ATTACKERS'
  const underAttack = attacked || (mark === 'chosen' && declaring)
  const edge = choosable ? 'var(--lk-gold)' : underAttack ? 'var(--lk-ember)' : active ? 'var(--lk-parchment)' : 'transparent'
  const preview = after != null && after !== p.life ? after : null
  const lifeColor = !underAttack && (mark === 'choose' || mark === 'chosen') ? 'var(--lk-gold)' : 'inherit'
  return (
    <div
      onClick={(e) => { if (choosable || mark === 'chosen') clickPlayer(e, p.id) }}
      onContextMenu={(e) => clickPlayer(e, p.id)}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: compact ? 8 : 12, minWidth: 0, maxWidth: '100%', padding: compact ? '2px 6px' : '6px 8px 6px 6px', borderRadius: 8, background: 'rgb(16 12 9 / .55)', boxShadow: choosable ? `inset 0 0 0 2.5px ${edge}` : `inset 3px 0 0 ${edge}`, opacity: p.hasLost ? 0.45 : 1, cursor: mark || choosable ? 'pointer' : undefined }}>
      {choosable && !declaring && <ChooseRing radius={8} />}
      <button
        type="button"
        data-entity={`player:${p.id}`}
        title={choosable ? `Choose ${isMe ? 'yourself' : p.name}` : `${p.name}: ${p.life} life`}
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, border: 0, padding: 0, background: 'none', cursor: 'pointer', filter: mark ? MARK_SHADOW[mark] : undefined, flex: 'none', color: lifeColor }}
        onClick={(e) => clickPlayer(e, p.id)}
        onContextMenu={(e) => clickPlayer(e, p.id)}
      >
        <span className="lk-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700, fontSize: compact ? 26 : 34, lineHeight: 0.9, fontVariantNumeric: 'tabular-nums' }}>
          {(underAttack || (mark === 'choose' && declaring)) && <AttackGlyph size={compact ? 15 : 19} color={underAttack ? 'var(--lk-ember)' : undefined} />}
          {p.life}
        </span>
        {preview != null && <LifeAfter life={p.life} after={preview} size={13} />}
      </button>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
        <div className="lk-title" style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: compact ? 15 : 18, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{isMe && !spectating ? 'You' : p.name}</span>
          {spectating && !replaying && p.isAI && !p.hasLost && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                send({ t: 'takeOver', playerId: p.id })
              }}
              className="lk-title"
              style={{ pointerEvents: 'auto', flex: 'none', border: '1px solid var(--lk-gold-soft)', borderRadius: 3, background: 'rgb(245 213 138 / .14)', color: 'var(--lk-gold)', cursor: 'pointer', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', padding: '1px 7px', lineHeight: '16px' }}
            >
              Take over
            </button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, fontSize: compact ? 11 : 12, color: 'var(--lk-parchment-dim)', whiteSpace: 'nowrap' }}>
          <HandCount player={p} />
          <span>Library <b className="lk-title" style={{ color: 'var(--lk-parchment)' }}>{p.libraryCount}</b></span>
          <LibraryTopChip player={p} />
        </div>
        {facts.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {facts.map((f) => (
              <span key={f.key} title={f.title} style={{ ...chip, color: f.danger ? 'var(--lk-ember-light)' : undefined }}>{f.label} {f.n}</span>
            ))}
          </div>
        )}
        {!compact && !isMe && <OppZones player={p} />}
        {!compact && <Pool player={p} isMe={isMe} />}
      </div>
    </div>
  )
}

const NO_HITS: CommanderHit[] = []

/**
 * A player's border (3-4 players): the framed left end of their band. Life (with the combat preview) and name,
 * hand and library, then whatever the game has changed; the command zone sits at its right edge (the card
 * layer draws the commanders there). Its edge is their colour identity; the active player's is lit, and an
 * attacked player's turns ember.
 */
export function PlayerBorder({ player: p, isMe, region, cmdW, cmdH = 0, turn, bodyH }: { player: PlayerDto; isMe: boolean; region: Region; cmdW: number; cmdH?: number; turn: number; bodyH?: number }) {
  const mark = usePlayerMark(p.id)
  const choosable = useChoosable(p.id)
  const active = useForge((s) => s.game?.activePlayerId === p.id)
  const priority = useHolder() === p.id
  const phase = useForge((s) => s.game?.phase ?? null)
  const local = useForge((s) => !!s.game?.localPlayerIds.includes(p.id))
  const spectating = useForge((s) => !!s.game && s.game.localPlayerIds.length === 0)
  const replaying = useBoardUi((s) => s.replaying)
  const attacked = useForge((s) => !!s.combat?.bands.some((b) => b.defender?.kind === 'player' && b.defender.id === p.id))
  const after = useForge((s) => s.combatAssist?.players.find((x) => x.id === p.id)?.lifeAfter ?? null)
  const viewing = useBoardUi((s) => s.zoneView?.playerId === p.id)
  const setFocus = useBoardUi((s) => s.setFocus)
  const colors = useSeatColors(p)
  const ribbon = useRibbonCards(isMe ? undefined : p)
  const sources = useMemo(() => ribbonSources(ribbon), [ribbon])
  const open = useOpenMana(isMe ? undefined : p, sources)
  const hits = useCommanderHits(p)
  const facts = playerFacts(p, hits, isMe ? null : open)
  const preview = after != null && after !== p.life ? after : null
  const declaring = phase === 'COMBAT_DECLARE_ATTACKERS'
  const attackPick = mark === 'choose' && declaring
  const underAttack = attacked || (mark === 'chosen' && declaring)
  const edge = choosable ? 'var(--lk-gold)' : underAttack ? 'var(--lk-ember)' : mark === 'chosen' ? 'var(--lk-chosen)' : active ? 'var(--lk-parchment)' : 'var(--lk-metal-line)'
  const lifeColor = !underAttack && (mark === 'choose' || mark === 'chosen') ? 'var(--lk-gold)' : 'var(--lk-parchment)'
  const pips = (colors || 'C').split('')
  const banner = attackPick ? `Attack ${local ? 'you' : p.name}` : underAttack ? `Attacking ${local ? 'you' : p.name}` : null
  const canTake = spectating && !replaying && p.isAI && !p.hasLost
  const shortTake = region.w - 24 - cmdW < 170
  const topBeside = p.libraryTop != null && countsBelow(region.w, bodyH ?? region.h)
  const soonest = useSoonest(p)
  const { tall, gap, inner, below, countsY, stop, long, swords, pipsBy, pipLap, bannerIsName, piles, drop, inline, shown, bottom, wide, poolAt, poolY, smallMana, counting } = seatRows(region, bodyH, cmdW, cmdH, {
    isMe, life: p.life, after: preview, priority, marked: underAttack || attackPick, pips: pips.length, banner,
    pool: MANA.map((c) => p.mana[c]).filter((n) => n > 0), extra: (canTake ? (shortTake ? 46 : 84) : 0) + (topBeside ? 40 : 0), chips: facts.map((f) => chipWidth(`${f.label} ${f.n}`)),
    counts: `Hand ${p.handCount} Lib ${p.libraryCount} GY ${p.zones.graveyard.length} Exile ${p.zones.exile.length}`.length + (p.libraryTop != null ? 20 : 0),
    counting: soonest == null ? 0 : countingWidth(soonest),
  })
  const bannerStyle: CSSProperties = { color: attackPick ? '#2c261c' : 'var(--lk-on-ember)', background: attackPick ? 'var(--lk-gold)' : 'var(--lk-ember)', borderRadius: 3 }
  const pipRow = (
    <span aria-label={`Color identity ${pips.join('')}`} style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 2, flex: 'none' }}>
      {pips.map((c, i) => <span key={c} style={{ display: 'inline-flex', marginLeft: i && pipsBy === 'name' ? -pipLap : undefined }}><ManaSymbol sym={c} size={tall ? 15 : 13} /></span>)}
    </span>
  )
  const chips = facts.length > 0 && <FactChips facts={facts} shown={shown} inline={inline} prefer={isMe ? 'up' : 'down'} />
  const under: CSSProperties | undefined = wide ? { marginRight: -cmdW } : undefined
  return (
    <>
    <div
      onClick={(e) => {
        if (e.shiftKey || choosable || mark === 'chosen') clickPlayer(e, p.id)
        else setFocus(p.id, turn)
      }}
      onContextMenu={(e) => clickPlayer(e, p.id)}
      title={attackPick ? `Attack ${local ? 'yourself' : p.name}` : choosable ? `Choose ${local ? 'yourself' : p.name}` : `${p.name}: ${p.life} life`}
      style={{
        position: 'absolute', left: region.x + 4, top: region.y + 3, width: region.w - 8, height: region.h - 6, zIndex: viewing ? 40 : 8, boxSizing: 'border-box',
        borderRadius: 6, background: underAttack ? 'linear-gradient(180deg, rgb(52 24 18 / .95), rgb(18 11 9 / .95))' : 'linear-gradient(180deg, rgb(28 22 16 / .94), rgb(14 11 8 / .94))',
        boxShadow: `inset 0 0 0 ${choosable && !attackPick ? 2.5 : attackPick || underAttack || mark === 'chosen' ? 2 : 1.5}px ${edge}, 0 2px 10px rgb(0 0 0 / .45)${underAttack ? ', 0 0 18px var(--lk-ember-soft)' : mark === 'chosen' ? ', 0 0 18px var(--lk-chosen-soft)' : active ? ', 0 0 18px rgb(242 234 214 / .12)' : ''}`,
        opacity: p.hasLost ? 0.5 : 1, cursor: 'pointer', overflow: 'visible',
      }}>
      {choosable && !attackPick && <ChooseRing radius={6} />}
      <div style={{ position: 'absolute', left: 10, top: 6, right: cmdW + 6, height: below ? bottom - 9 : bodyH != null ? Math.min(bodyH - 16, stop - 9) : region.h - 18, display: 'flex', flexDirection: 'column', gap, minWidth: 0 }}>
        {banner && !bannerIsName && (
          <div className="lk-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: tall ? 14 : 11.5, fontWeight: 700, letterSpacing: '0.09em', textTransform: 'uppercase', ...bannerStyle, lineHeight: tall ? '24px' : '19px', padding: '0 6px', flex: 'none' }}>
            {inner >= 118 && <AttackGlyph size={tall ? 13 : 11} />}
            <span style={tall ? undefined : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{banner}</span>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Face player={p} colors="C" size={tall ? 34 : 28} />
          <button
            type="button"
            data-entity={`player:${p.id}`}
            title={choosable ? `Choose ${local ? 'yourself' : p.name}` : `${p.name}: ${p.life} life`}
            onClick={(e) => clickPlayer(e, p.id)}
            onContextMenu={(e) => clickPlayer(e, p.id)}
            className="lk-title"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5, border: 0, padding: 0, background: 'none', cursor: 'pointer', filter: mark ? MARK_SHADOW[mark] : undefined, flex: 'none', fontWeight: 700, fontSize: tall ? 34 : 28, lineHeight: 0.95, fontVariantNumeric: 'tabular-nums', color: lifeColor }}
          >
            {swords && <AttackGlyph size={tall ? 20 : 16} color={underAttack ? 'var(--lk-ember)' : undefined} />}
            <span>{p.life}</span>
          </button>
          {preview != null && !long && <LifeAfter life={p.life} after={preview} size={tall ? 17 : 15} />}
          {priority && <span title="Holds priority" style={{ width: 7, height: 7, borderRadius: 99, flex: 'none', background: 'var(--lk-gold)', boxShadow: '0 0 8px var(--lk-gold-soft)', alignSelf: 'center' }} />}
          {pipsBy === 'life' && pipRow}
        </div>
        {poolAt !== 'name' && <div className="lk-title" title={p.name} style={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontWeight: 700, fontSize: 15, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: inline ? undefined : 'hidden', color: 'var(--lk-parchment)' }}>
          <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', ...(bannerIsName ? { ...bannerStyle, padding: '0 4px', fontSize: 12.5 } : {}) }}>{bannerIsName ? banner : local ? 'You' : p.name}</span>
          {preview != null && long && <LifeAfter life={p.life} after={preview} size={15} />}
          {canTake && (
            <button
              type="button"
              title={`Take over ${p.name}`}
              onClick={(e) => {
                e.stopPropagation()
                send({ t: 'takeOver', playerId: p.id })
              }}
              className="lk-title"
              style={{ pointerEvents: 'auto', flex: 'none', border: '1px solid var(--lk-gold-soft)', borderRadius: 3, background: 'rgb(245 213 138 / .14)', color: 'var(--lk-gold)', cursor: 'pointer', fontSize: 10.5, fontWeight: 700, letterSpacing: shortTake ? 0 : '0.06em', textTransform: 'uppercase', padding: shortTake ? '0 5px' : '1px 7px', lineHeight: shortTake ? '14px' : '16px' }}
            >
              {shortTake ? 'Take' : 'Take over'}
            </button>
          )}
          {below && <LibraryTopChip player={p} short />}
          {inline && chips}
          {pipsBy === 'name' && !inline && pipRow}
        </div>}
        {piles && <div style={{ flex: `1 0 ${Math.max(0, drop - gap)}px` }} />}
        {!below && <div style={{ flex: 'none', marginRight: wide ? -cmdW : piles ? undefined : -COUNTS_OUT }}><SeatZones player={p} isMe={isMe} piles={piles} counting={counting} /></div>}
        {!inline && chips && <div style={{ flex: 'none', ...under }}>{chips}</div>}
        {poolAt === 'rows' && <div style={{ flex: 'none', ...under }}><Pool player={p} isMe={isMe} small={smallMana} /></div>}
      </div>
      {below && (
        <div style={{ position: 'absolute', left: 10, right: 6, top: countsY - 3, height: COUNTS_H }}>
          <SeatZones player={p} isMe={isMe} piles={false} below counting={counting} />
        </div>
      )}
    </div>
    {(poolAt === 'row' || poolAt === 'name') && (
      // Over the card layer (z 10): a row this long reaches the commander, and mana has to stay in reach.
      <div style={{ position: 'absolute', left: region.x + 14, top: region.y + poolY, width: region.w - 24, height: MANA_CHIP.small.h, zIndex: viewing ? 41 : 12, display: 'flex', gap: 6, alignItems: 'center', pointerEvents: 'none' }}>
        <div style={{ pointerEvents: 'auto' }}><Pool player={p} isMe={isMe} small /></div>
        {poolAt === 'name' && <div style={{ pointerEvents: 'auto' }}>{chips}</div>}
      </div>
    )}
    </>
  )
}

/** The seat's chips: the first `shown`, then "+n", which lists them all. */
function FactChips({ facts, shown, inline, prefer }: { facts: Fact[]; shown: number; inline: boolean; prefer: 'up' | 'down' }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const rest = facts.slice(shown)
  const small: CSSProperties = { ...chip, fontSize: 11.5, lineHeight: `${CHIP.h}px`, padding: `0 ${CHIP.pad}px` }
  return (
    <div ref={root} style={{ display: 'flex', flexWrap: inline ? 'nowrap' : 'wrap', gap: CHIP.gap, flex: inline ? '0 1 auto' : 'none', maxWidth: inline ? 'calc(100% - 54px)' : undefined, fontWeight: 400 }}>
      {facts.slice(0, shown).map((f) => (
        <span key={f.key} title={f.title} style={{ ...small, boxSizing: 'border-box', maxWidth: rest.length ? `calc(100% - ${CHIP.more + CHIP.gap}px)` : '100%', color: f.danger ? 'var(--lk-ember-light)' : undefined }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.label}</span> <span style={{ flex: 'none' }}>{f.n}</span>
        </span>
      ))}
      {rest.length > 0 && (
        <button
          type="button"
          title={rest.map((f) => `${f.title ?? f.label} ${f.n}`).join('\n')}
          onClick={(e) => {
            e.stopPropagation()
            setOpen(!open)
          }}
          style={{ ...small, flex: 'none', border: 0, fontFamily: 'inherit', cursor: 'pointer', color: rest.some((f) => f.danger) ? 'var(--lk-ember-light)' : 'inherit' }}
        >
          +{rest.length}
        </button>
      )}
      {rest.length > 0 && open && <FactList facts={facts} prefer={prefer} anchor={root} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** Everything the chips say, above the table: in the seat it would be under the cards and the buttons. */
function FactList({ title, facts, prefer, anchor, onClose }: { title?: string; facts: Fact[]; prefer: 'up' | 'down'; anchor: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const at = useAnchor(() => anchor.current)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation() // Escape is also Cancel / End Turn
      onClose()
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!root.current?.contains(t) && !anchor.current?.contains(t)) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [anchor, onClose])
  const w = 270
  const p = at && placePopup(at, { w, h: (facts.length + (title ? 1 : 0)) * 24 + 20 }, { w: window.innerWidth, h: window.innerHeight }, prefer)
  return createPortal(
    <div
      ref={root}
      data-facts
      className="bf-pop bf-scroll lk-text"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}
      style={{ position: 'fixed', left: p?.x, top: p?.y, width: w, maxHeight: p?.h, visibility: p ? undefined : 'hidden', boxSizing: 'border-box', overflowY: 'auto', zIndex: 60, padding: '10px 14px', borderRadius: 10, background: 'linear-gradient(#211a13, var(--lk-ink-2))', boxShadow: '0 0 0 2px var(--lk-ink), 0 0 0 3.5px var(--lk-metal), 0 16px 34px rgb(0 0 0 / .65)', color: 'var(--lk-parchment)', fontSize: 14, lineHeight: '24px' }}
    >
      {title && <div className="lk-label" style={{ fontSize: 13, color: 'var(--lk-parchment-dim)' }}>{title}</div>}
      {facts.map((f) => (
        <div key={f.key} style={{ display: 'flex', gap: 12, justifyContent: 'space-between', color: f.danger ? 'var(--lk-ember-light)' : undefined }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.title ?? f.label}</span>
          <b className="lk-title" style={{ flex: 'none' }}>{f.n}</b>
        </div>
      ))}
    </div>,
    document.body,
  )
}

/** A small crown, the command zone's mark. */
function CommandGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden style={{ flex: 'none' }}>
      <path d="M1 9.5 L1.6 3.5 L4.2 6 L6 2 L7.8 6 L10.4 3.5 L11 9.5 Z" fill="var(--lk-brass)" stroke="var(--lk-ink)" strokeWidth="0.7" strokeLinejoin="round" />
    </svg>
  )
}

/** What combat would leave of a player's life, beside the real number (the life shield's colours). */
function LifeAfter({ life, after, size }: { life: number; after: number; size: number }) {
  return <span className="lk-title" title={`${after} life after this combat, as it stands`} style={{ flex: 'none', fontWeight: 700, fontSize: size, lineHeight: 1, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: after < life ? 'var(--lk-ember-light)' : 'var(--lk-frost)' }}>→ {after}</span>
}

/** Crossed swords, the attack mark on a seat. */
function AttackGlyph({ size, color = 'currentColor' }: { size: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden style={{ flex: 'none' }}>
      <path d="M2 2 L12 12 M9.5 12 L12 9.5 M12 2 L2 12 M2 9.5 L4.5 12" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Every player's command zone: a slot per commander at the left of their battlefield. While the commander
 * is here the card layer draws it in the slot; once it has been cast, a faded copy stays behind, saying
 * where it went, so every commander is always on the table. The chip under it says which, with the tax.
 */
export function CommandSlots({ regions }: { regions: Record<string, Region> }) {
  const meId = useForge((s) => s.game?.localPlayerIds[0])
  const seats = useForge(useShallow((s) => Object.values(s.players).flatMap((p) => (p.commanders ?? []).map((c) => `${p.id}:${c.cardId}:${c.tax}:${c.casts}`))))
  return (
    <>
      {seats.map((k) => {
        const [pid, id, tax, casts] = k.split(':').map(Number)
        const r = regions[`command:${id}`]
        return r ? <CommandSlot key={id} id={id} owner={pid} tax={tax} casts={casts} mine={pid === meId} r={r} inBorder={!!regions[`border:${pid}`] && r.x < regions[`border:${pid}`].x + regions[`border:${pid}`].w} /> : null
      })}
    </>
  )
}

function CommandSlot({ id, owner, tax, casts, mine, r, inBorder }: { id: number; owner: number; tax: number; casts: number; mine: boolean; r: Region; inBorder: boolean }) {
  const card = useForge((s) => s.cards[id])
  const who = useForge((s) => (mine ? 'You' : s.players[owner]?.name ?? ''))
  const castable = useForge((s) => mine && card?.zone === 'command' && !s.selectable.cardIds.size && s.playable.has(id))
  const peek = usePeek({ kind: 'card', id })
  if (!card) return null
  const home = card.zone === 'command'
  const status = home ? (casts === 0 ? 'Not cast' : 'Command zone') : ZONE_SHORT[card.zone] ?? card.zone
  const small = inBorder && r.w < 80
  return (
    <>
    <div style={{ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h + (inBorder ? 0 : COMMAND.chipH), zIndex: 8, pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: r.w, height: r.h, borderRadius: 7, background: 'rgb(10 8 6 / .45)', boxShadow: 'inset 0 0 0 1.5px var(--lk-metal-line)' }} />
      {!home && (
        // The commander is elsewhere: a faded copy holds its place. Hover peeks the real card, click finds it.
        // data-ghost: arrows must not treat this as the live card (the card layer has that).
        <div {...peek} data-ghost="" onClick={(e) => clickCards(e, [id])}
          style={{ position: 'absolute', left: 0, top: 0, width: r.w, height: r.h, opacity: 0.38, filter: 'grayscale(.7)', pointerEvents: 'auto', cursor: 'pointer' }}>
          <CardFrame card={card} width={r.w} mini />
        </div>
      )}
    </div>
    {/* Over the card layer (z 10), which draws the commander here, and under the buttons (22). */}
    <div style={{ position: 'absolute', left: r.x, top: r.y, width: r.w, height: 0, zIndex: 11, pointerEvents: 'none' }}>
      <span
        className="lk-title"
        title={`${status}. Commander tax: {2} more for each earlier cast from the command zone`}
        style={{
          position: 'absolute', left: '50%', top: inBorder ? r.h - 10 : r.h + 3, transform: 'translateX(-50%)', ...chip, display: 'flex', flexDirection: inBorder ? 'row' : 'column', alignItems: 'center',
          gap: inBorder ? 5 : undefined, padding: small ? '0 5px' : inBorder ? '0 6px' : '1px 8px', whiteSpace: 'nowrap', fontSize: inBorder ? 10 : 11, lineHeight: '14px', 
          color: castable ? 'var(--lk-frost)' : home ? 'var(--lk-parchment)' : 'var(--lk-parchment-dim)',
          boxShadow: castable ? '0 0 0 1.5px var(--lk-frost), 0 0 10px var(--lk-frost-soft)' : home ? '0 0 0 1.5px var(--lk-brass)' : chip.boxShadow,
        }}
      >
        {inBorder ? (
          <>{home && !small && <CommandGlyph size={10} />}<span style={{ fontWeight: 700 }}>{home ? `Tax ${tax}` : small ? ZONE_TINY[card.zone] ?? status : status}</span></>
        ) : (
          <>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>{home && <CommandGlyph size={11} />}{who}</span>
            <span style={{ fontSize: 10, opacity: 0.85 }}>{status} · Tax {tax}</span>
          </>
        )}
      </span>
    </div>
    </>
  )
}

// The same where the card is too narrow for that, in the words the seat's own counts use.
const ZONE_TINY: Partial<Record<ZoneName, string>> = { battlefield: 'In play', stack: 'Cast', graveyard: 'In GY', exile: 'Exiled', hand: 'In hand', library: 'In lib' }
const ZONE_SHORT: Partial<Record<ZoneName, string>> = { battlefield: 'On battlefield', stack: 'Being cast', graveyard: 'In graveyard', exile: 'In exile', hand: 'In hand', library: 'In library' }

/** A zone's cards as the piles show them: the command zone leaves out commanders, which have their own slot or chip. */
function zoneIds(p: PlayerDto, zone: Zone) {
  const ids = p.zones[zone]
  if (zone !== 'command' || !p.commanders?.length) return ids
  const cmd = new Set(p.commanders.map((c) => c.cardId))
  return ids.filter((id) => !cmd.has(id))
}

/** Commander damage this player took, per commander (server: PlayerDto.commanderDamage). */
function useCommanderHits(p: PlayerDto): CommanderHit[] {
  const names = useForge(useShallow((s) => (p.commanderDamage ?? []).map((d) => (s.cards[d.cardId]?.name || d.name || 'Commander').split(',')[0])))
  return useMemo(() => (p.commanderDamage?.length ? p.commanderDamage.map((d, i) => ({ name: names[i], amount: d.damage })) : NO_HITS), [p.commanderDamage, names])
}

const chip: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0 8px', borderRadius: 999, background: 'var(--lk-chip)', boxShadow: '0 0 0 1px var(--lk-metal-line)', fontSize: 13, lineHeight: '22px', whiteSpace: 'nowrap' }

/** Floating mana; yours can be spent by clicking it. */
function Pool({ player: p, isMe, small = false }: { player: PlayerDto; isMe: boolean; small?: boolean }) {
  const m = small ? MANA_CHIP.small : MANA_CHIP.full
  const pool = MANA.filter((c) => p.mana[c] > 0)
  if (!pool.length) return null
  return (
    <div title="Floating mana" style={{ display: 'flex', flexWrap: 'wrap', gap: m.gap, alignItems: 'center' }}>
      {pool.map((c) => (
        <button
          key={c}
          type="button"
          disabled={!isMe}
          title={isMe ? `Spend ${c} from your pool` : undefined}
          onClick={(e) => {
            e.stopPropagation()
            send({ t: 'useMana', color: c })
          }}
          className="lk-title"
          style={{ ...chip, cursor: isMe ? 'pointer' : 'default', color: 'var(--lk-parchment)', fontWeight: 700, fontSize: small ? 13 : 15, padding: small ? '0 4px 0 2px' : '2px 8px 2px 3px', ...(small ? { gap: 3, lineHeight: `${m.h}px` } : {}), boxShadow: '0 0 0 1.5px var(--lk-frost), 0 0 10px var(--lk-frost-soft)', border: 0 }}
        >
          <ManaSymbol sym={c} size={m.sym} shadow={false} />
          {p.mana[c]}
        </button>
      ))}
    </div>
  )
}

type Zone = 'graveyard' | 'exile' | 'command' | 'hand'
const VIEWER_HEAD = 50 // the zone viewer's title bar
const VIEWER_GROUP = 16 // a heading between its cards
const ZONE_TITLE = { graveyard: 'Graveyard', exile: 'Exile', command: 'Command', hand: 'Hand' }

function useZoneMark(ids: number[]) {
  return useForge((s) => (ids.some((id) => s.selectable.cardIds.has(id)) ? 'choose' : !s.selectable.cardIds.size && ids.some((id) => s.playable.has(id)) ? 'playable' : null))
}

function OppZones({ player: p }: { player: PlayerDto }) {
  return (
    <div style={{ display: 'flex', gap: 10, fontSize: 13.5, color: 'var(--lk-parchment-dim)', position: 'relative' }}>
      {(['graveyard', 'exile', 'command'] as const).map((z) => (zoneIds(p, z).length ? <ZoneLink key={z} player={p} zone={z} counting /> : null))}
    </div>
  )
}

/** "Hand N". Someone else's hand the server sent face up (a replay seen by everyone) opens like a zone. */
function HandCount({ player: p, style }: { player: PlayerDto; style?: CSSProperties }) {
  const open = useForge((s) => !s.game?.localPlayerIds.includes(p.id) && p.zones.hand.length > 0 && p.zones.hand.every((id) => s.cards[id] && !s.cards[id].hidden))
  if (open) return <span style={style}><ZoneLink player={p} zone="hand" /></span>
  return <span style={style}>Hand <b className="lk-title" style={{ color: 'var(--lk-parchment)' }}>{p.handCount}</b></span>
}

function ZoneLink({ player: p, zone, zero = false, counting = false }: { player: PlayerDto; zone: Zone; zero?: boolean; counting?: boolean }) {
  const ids = useMemo(() => zoneIds(p, zone), [p, zone])
  const mark = useZoneMark(ids)
  const view = useBoardUi((s) => s.zoneView)
  const setZoneView = useBoardUi((s) => s.setZoneView)
  const open = view?.playerId === p.id && view.zone === zone
  if (!zero && !ids.length) return null
  return (
    <span style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setZoneView(open ? null : { playerId: p.id, zone })
        }}
        style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', color: mark === 'choose' ? 'var(--lk-gold)' : mark === 'playable' ? 'var(--lk-frost)' : 'inherit', font: 'inherit' }}
      >
        {zone === 'graveyard' ? 'GY' : ZONE_TITLE[zone]} <b className="lk-title" style={{ color: 'var(--lk-parchment)' }}>{ids.length}</b>
      </button>
      {counting && zone === 'exile' && <CountingMark player={p} prefer="down" />}
      {open && <ZoneViewer player={p} zone={zone} prefer="down" />}
    </span>
  )
}

/** The lowest time count among a player's exiled cards. */
const useSoonest = (p: PlayerDto) => useForge((s) => {
  const first = countingDown(p, s.cards)[0]
  return first ? timeOn(first) : null
})

/** Beside a player's exile: the lowest time count in it. Click lists the cards that are counting down. */
function CountingMark({ player: p, prefer, pile = false }: { player: PlayerDto; prefer: 'up' | 'down'; pile?: boolean }) {
  const cards = useForge(useShallow((s) => countingDown(p, s.cards)))
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  if (!cards.length) return null
  const facts = cards.map((c): Fact => ({ key: `${c.id}`, label: c.name, n: timeOn(c)! }))
  return (
    <div ref={root} style={pile ? { position: 'absolute', right: -5, top: -6, zIndex: 1 } : { display: 'inline-block', marginLeft: 3 }}>
      <button
        type="button"
        data-counting
        title={`Time counters\n${facts.map((f) => `${f.label}: ${f.n}`).join('\n')}`}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(!open)
        }}
        className="lk-title"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 1, border: 0, padding: pile ? '0 5px' : 0, borderRadius: 999, background: pile ? 'var(--lk-chip)' : 'none', boxShadow: pile ? '0 0 0 1px var(--lk-metal)' : undefined, color: 'var(--lk-parchment)', cursor: 'pointer', fontSize: pile ? 12 : 'inherit', lineHeight: pile ? '18px' : 'inherit', fontWeight: 700 }}
      >
        <Icon g={MARK_GLYPH.time} size={10} color="var(--lk-frost)" />
        {facts[0].n}
      </button>
      {open && <FactList title="Time counters in exile" facts={facts} prefer={prefer} anchor={root} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** Your library, graveyard, exile and command zone as piles; the piles open a viewer. */
export function Piles({ player: p }: { player: PlayerDto }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
      <LibraryPile player={p} />
      <Pile n={p.zones.graveyard.length} label="Graveyard" player={p} zone="graveyard" />
      {p.zones.exile.length > 0 && <Pile n={p.zones.exile.length} label="Exile" player={p} zone="exile" />}
      {zoneIds(p, 'command').length > 0 && <Pile n={zoneIds(p, 'command').length} label="Command" player={p} zone="command" />}
    </div>
  )
}

const NO_IDS: number[] = []

/** Library, graveyard and exile inside the seat. Yours are piles when the band is tall; everyone else gets counts. */
function SeatZones({ player: p, isMe, piles, below = false, counting }: { player: PlayerDto; isMe: boolean; piles: boolean; below?: boolean; counting: boolean }) {
  if (piles) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 'none' }}>
        <HandCount player={p} style={{ fontSize: 12, color: 'var(--lk-parchment-dim)' }} />
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
          <LibraryPile player={p} mini />
          <Pile n={p.zones.graveyard.length} label="Graveyard" player={p} zone="graveyard" mini />
          <Pile n={p.zones.exile.length} label="Exile" player={p} zone="exile" mini />
        </div>
      </div>
    )
  }
  return (
    <div style={{ display: 'flex', flexWrap: below ? 'nowrap' : 'wrap', gap: below ? (counting ? COUNTING_GAP : isMe ? 7 : 6) : isMe ? '2px 8px' : '2px 6px', flex: 'none', fontSize: isMe && !below ? 12 : below ? 11 : 10.5, lineHeight: below ? `${COUNTS_H}px` : undefined, color: 'var(--lk-parchment-dim)', whiteSpace: 'nowrap' }}>
      <HandCount player={p} />
      <span>Lib <b className="lk-title" style={{ color: 'var(--lk-parchment)' }}>{p.libraryCount}</b></span>
      {!below && <LibraryTopChip player={p} />}
      <ZoneLink player={p} zone="graveyard" zero />
      <ZoneLink player={p} zone="exile" zero counting={counting} />
    </div>
  )
}

/** The library pile; face up while its top card is revealed to you. Hover peeks it, click plays it (Future Sight). */
function LibraryPile({ player: p, mini = false }: { player: PlayerDto; mini?: boolean }) {
  const top = useForge((s) => (p.libraryTop != null ? s.cards[p.libraryTop] : undefined))
  if (!top) return <Pile n={p.libraryCount} label="Library" back mini={mini} />
  return <RevealedTop card={top} n={p.libraryCount} mini={mini} />
}

function RevealedTop({ card, n, mini }: { card: CardDto; n: number; mini: boolean }) {
  const mark = useZoneMark([card.id])
  const peek = usePeek({ kind: 'card', id: card.id })
  const ring = mark === 'choose' ? RING.choose : mark === 'playable' ? RING.playable : null
  const w = mini ? 46 : 70
  const h = mini ? 64 : 98
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: mini ? 2 : 6 }} title={`Library: ${n}, top card revealed: ${card.name}`}>
      <button
        type="button"
        data-zone-card={card.id}
        {...peek}
        onClick={(e) => clickCards(e, [card.id])}
        onContextMenu={(e) => clickCards(e, [card.id])}
        className="lk-title"
        style={{
          position: 'relative', width: w, height: h, borderRadius: 6, border: 0, padding: 0, overflow: 'hidden', cursor: 'pointer', color: 'var(--lk-parchment)', background: 'none',
          boxShadow: ['0 0 0 1.5px var(--lk-ink), 0 0 0 3px var(--lk-metal-dark)', ring].filter(Boolean).join(', '),
        }}
      >
        <span style={{ position: 'absolute', inset: 0 }}><CardImage card={card} width={w} bare /></span>
        <span style={{ position: 'absolute', left: 0, right: 0, bottom: mini ? 2 : 4, fontWeight: 700, fontSize: mini ? 14 : 18, textShadow: '0 2px 0 rgb(0 0 0 / .8)' }}>{n}</span>
      </button>
      <span className="lk-label" style={{ fontSize: mini ? 10 : 13, color: 'var(--lk-parchment-dim)' }}>{mini ? 'Top' : 'Library top'}</span>
    </div>
  )
}

/** Where a library is only a count: its revealed top card by name. Hover peeks it, click plays it. */
function LibraryTopChip({ player: p, short = false }: { player: PlayerDto; short?: boolean }) {
  const top = useForge((s) => (p.libraryTop != null ? s.cards[p.libraryTop] : undefined))
  return top ? <TopChip card={top} short={short} /> : null
}

function TopChip({ card, short }: { card: CardDto; short: boolean }) {
  const mark = useZoneMark([card.id])
  const peek = usePeek({ kind: 'card', id: card.id })
  return (
    <button
      type="button"
      data-zone-card={card.id}
      title={`Top of library, revealed: ${card.name}`}
      {...peek}
      onClick={(e) => clickCards(e, [card.id])}
      onContextMenu={(e) => clickCards(e, [card.id])}
      style={{
        border: 0, padding: '0 5px', borderRadius: 4, background: 'var(--lk-chip)', cursor: 'pointer', font: 'inherit', color: 'var(--lk-parchment)', maxWidth: 120, ...(short ? { flex: 'none', fontSize: 11 } : {}),
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', boxShadow: mark === 'choose' ? RING.choose : mark === 'playable' ? RING.playable : '0 0 0 1px var(--lk-metal-line)',
      }}
    >
      {short ? 'Top' : `Top: ${card.name.split(',')[0]}`}
    </button>
  )
}

function Pile({ n, label, back, player, zone, mini = false }: { n: number; label: string; back?: boolean; player?: PlayerDto; zone?: Zone; mini?: boolean }) {
  const ids = useMemo(() => (player && zone ? zoneIds(player, zone) : NO_IDS), [player, zone])
  const mark = useZoneMark(ids)
  const view = useBoardUi((s) => s.zoneView)
  const setZoneView = useBoardUi((s) => s.setZoneView)
  const open = !!player && view?.playerId === player.id && view.zone === zone
  const topId = ids[ids.length - 1]
  const top = useForge((s) => (topId != null ? s.cards[topId] : undefined))
  const ring = mark === 'choose' ? RING.choose : mark === 'playable' ? RING.playable : null
  const w = mini ? 46 : 70
  const h = mini ? 64 : 98
  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: mini ? 2 : 6 }} title={`${label}: ${n}`}>
      <button
        type="button"
        disabled={!zone || n === 0}
        onClick={(e) => {
          e.stopPropagation()
          if (player && zone) setZoneView(open ? null : { playerId: player.id, zone })
        }}
        className="lk-title"
        style={{
          position: 'relative', width: w, height: h, borderRadius: 6, border: 0, padding: 0, overflow: 'hidden', cursor: zone && n ? 'pointer' : 'default', color: 'var(--lk-parchment)',
          background: back ? 'repeating-linear-gradient(45deg,#3b2a1a 0 5px,#2e2014 5px 10px)' : 'rgb(10 8 6 / .5)',
          boxShadow: [back ? '0 0 0 1.5px var(--lk-ink), 0 0 0 3px var(--lk-metal-dark)' : 'inset 0 0 0 1.5px var(--lk-metal-line)', ring].filter(Boolean).join(', '),
        }}
      >
        {top && <span style={{ position: 'absolute', inset: 0, opacity: 0.55 }}><CardImage card={top} width={w} bare /></span>}
        <span style={{ position: 'absolute', left: 0, right: 0, bottom: mini ? 2 : 4, fontWeight: 700, fontSize: mini ? 14 : 18, textShadow: '0 2px 0 rgb(0 0 0 / .8)' }}>{n}</span>
      </button>
      {zone === 'exile' && player && <CountingMark player={player} prefer="up" pile />}
      <span className="lk-label" style={{ fontSize: mini ? 10 : 13, color: 'var(--lk-parchment-dim)' }}>{mini ? (label === 'Library' ? 'Lib' : label === 'Graveyard' ? 'GY' : 'Ex') : label}</span>
      {open && player && zone && <ZoneViewer player={player} zone={zone} prefer="up" />}
    </div>
  )
}

/** Where a popup's anchor is, measured again after every render: the seats move when the turn passes. */
function useAnchor(anchor: () => Element | null | undefined) {
  const [at, setAt] = useState<Rect | null>(null)
  useLayoutEffect(() => {
    const r = anchor()?.getBoundingClientRect()
    if (r && !(at && at.x === r.left && at.y === r.top && at.w === r.width && at.h === r.height)) setAt({ x: r.left, y: r.top, w: r.width, h: r.height })
  })
  return at
}

function ZoneViewer({ player, zone, prefer }: { player: PlayerDto; zone: Zone; prefer: 'up' | 'down' }) {
  const cards = useForge((s) => s.cards)
  const mine = useForge((s) => !!s.game?.localPlayerIds.includes(player.id))
  const setZoneView = useBoardUi((s) => s.setZoneView)
  const list = useMemo(() => [...zoneIds(player, zone)].reverse().map((id) => cards[id]).filter((c): c is CardDto => !!c), [player, zone, cards])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setZoneView(null)
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('[data-zone-viewer]')) setZoneView(null)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown)
    }
  }, [setZoneView])
  // Exile: the cards with counters on them first, apart from the rest.
  const { counting, rest } = useMemo(() => (zone === 'exile' ? splitCounting(list) : { counting: [], rest: list }), [zone, list])
  const apart = counting.length > 0 && rest.length > 0
  const cw = 120
  const cols = Math.min(5, Math.max(2, list.length))
  const width = cols * (cw + 10) + 30
  const rows = Math.max(1, Math.ceil(counting.length / cols) + Math.ceil(rest.length / cols))
  const root = useRef<HTMLDivElement>(null)
  const anchor = useAnchor(() => root.current?.parentElement)
  const p = anchor && placePopup(anchor, { w: width, h: Math.min(640, VIEWER_HEAD + rows * (Math.round(cw * CARD_RATIO) + 10) + 18 + (apart ? 2 * (VIEWER_GROUP + 10) : 0)) }, { w: window.innerWidth, h: window.innerHeight }, prefer)
  const place: CSSProperties = p
    ? { left: p.x - anchor.x, maxHeight: p.h, ...(p.side === 'up' ? { bottom: '100%', marginBottom: POPUP_GAP.up } : { top: '100%', marginTop: POPUP_GAP.down }) }
    : { visibility: 'hidden' }
  return (
    <div
      ref={root}
      data-zone-viewer
      className="bf-pop lk-text"
      style={{ position: 'absolute', ...place, zIndex: 60, display: 'flex', flexDirection: 'column', width, borderRadius: 14, background: 'linear-gradient(#211a13, var(--lk-ink-2))', boxShadow: '0 0 0 2px var(--lk-ink), 0 0 0 3.5px var(--lk-metal), 0 16px 34px rgb(0 0 0 / .65)', color: 'var(--lk-parchment)' }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, padding: '12px 16px 8px', borderBottom: '1px solid var(--lk-metal-line)' }}>
        <span className="lk-title" style={{ fontWeight: 700, fontSize: 18 }}>{ZONE_TITLE[zone]}</span>
        <span style={{ fontSize: 15, color: 'var(--lk-parchment-dim)', flex: 1 }}>{mine ? 'Yours' : player.name} · {list.length}</span>
        <button type="button" title="Close" onClick={() => setZoneView(null)} style={{ border: 0, background: 'none', color: 'var(--lk-parchment-dim)', fontSize: 18, cursor: 'pointer' }}>×</button>
      </div>
      <div className="bf-scroll" style={{ display: 'grid', gap: 10, overflowY: 'auto', padding: 14, gridTemplateColumns: `repeat(${cols}, ${cw}px)` }}>
        {apart && <GroupHead>With counters</GroupHead>}
        {counting.map((c) => <ZoneCard key={c.id} card={c} w={cw} />)}
        {apart && <GroupHead>The rest</GroupHead>}
        {rest.map((c) => <ZoneCard key={c.id} card={c} w={cw} />)}
      </div>
    </div>
  )
}

const GroupHead = ({ children }: { children: string }) => (
  <div data-group className="lk-label" style={{ gridColumn: '1 / -1', height: VIEWER_GROUP, lineHeight: `${VIEWER_GROUP}px`, fontSize: 13, color: 'var(--lk-parchment-dim)' }}>{children}</div>
)

function ZoneCard({ card, w }: { card: CardDto; w: number }) {
  const { highlight } = useCardLook([card.id], card)
  const counters = countersOn(card)
  const peek = usePeek({ kind: 'card', id: card.id })
  return (
    <div
      data-zone-card={card.id}
      tabIndex={0}
      style={{ position: 'relative', borderRadius: 7, cursor: 'pointer', boxShadow: highlight ? RING[highlight] : undefined }}
      {...peek}
      onClick={(e) => clickCards(e, [card.id])}
      onContextMenu={(e) => clickCards(e, [card.id])}
    >
      <CardImage card={card} width={w} />
      {counters.length > 0 && (
        // Over the foot of the art, clear of the name and the rules.
        <span style={{ position: 'absolute', left: -5, bottom: '48%', right: 0, display: 'flex', flexWrap: 'wrap', gap: 3 }}>
          {counters.map(([k, n]) => <CounterGem key={k} name={k} count={n} size={15} one />)}
        </span>
      )}
    </div>
  )
}

/** Multiplayer: an opponent not drawn full size. The plaque matches the seats on the table. Click focuses it. */
export function StripSeat({ player: p, width, onFocus }: { player: PlayerDto; width: number; onFocus: () => void }) {
  const mark = usePlayerMark(p.id)
  const choosable = useChoosable(p.id)
  return (
    <div
      role="button"
      tabIndex={0}
      title={choosable ? `Choose ${p.name}` : 'Click to show this board'}
      style={{ width, cursor: 'pointer', borderRadius: 8, filter: mark ? MARK_SHADOW[mark] : undefined }}
      onClick={(e) => {
        if (e.shiftKey || choosable) clickPlayer(e, p.id)
        else onFocus()
      }}
      onContextMenu={(e) => clickPlayer(e, p.id)}
    >
      <SeatPlate player={p} isMe={false} compact />
    </div>
  )
}
