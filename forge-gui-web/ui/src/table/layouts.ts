import { orderedHand } from '../board/handOrder'
import { CARD_RATIO, buildGroups, combatRoles, type Group } from '../board/layout'
import { layoutTable, PAD, type SideLayout } from '../board/fieldLayout'
import { isShelfCard, shelfWidth, trayGroups } from '../board/lands'
import { COUNTS_H, TAX_OVER, countsBelow } from '../board/seatPlace'
import type { CardDto, PhaseName, PlayerDto } from '../protocol'
import type { LayoutFn, LayoutInput, LayoutResult, Placement, Region, TableMode } from './contract'
import { STACK, tableFrame, type Frame } from './frame'

// Layout functions per table mode. 'main' and 'combat' share one pass; combat lines attackers up
// against their blockers and folds the back lanes. With any opponent every player, you included,
// keeps a full-width band on every turn, and in a pod the active player's band is the tall one.
// Lands fold into the land shelf at the right end of their battlefield (invisible anchors there, so
// they fly in and out) unless one of them can be chosen right now or the player opened them.

const COL_GAP = 8

/** Any opponent: every player's battlefield stays up, whoever's turn it is. A duel uses the same
 *  seat card as a pod. */
export function showEveryOpponent(opponents: number) {
  return opponents >= 1
}

/** Opponents in turn order, or by id when the game has no turn order. */
export function opponentIds(players: Record<number, PlayerDto>, meId: number, turnOrder?: number[]): number[] {
  const ids = Object.keys(players).map(Number).filter((id) => id !== meId)
  if (turnOrder?.length) {
    const rank = new Map(turnOrder.map((id, i) => [id, i]))
    ids.sort((a, b) => (rank.get(a) ?? 1e9) - (rank.get(b) ?? 1e9) || a - b)
  } else ids.sort((a, b) => a - b)
  return ids
}

const ZONE_W = 40
const FAN_MAX = 10 // a bigger hand lies flat: a deep fan pushes its ends off the table
const HAND_TITLE = 0.34 // the least of each hand card left in view (the start of its name), as a share of its width
export const HAND_ARROW = 44 // room at each end of a scrolling hand for its count
export const PILE_X = [0, 78, 156] // library, graveyard, exile/command inside the piles region

/**
 * Every player's commanders sit at the left of their own battlefield, one slot each, whether the card is
 * there or not. The battlefield lays out in what's left, so the slots line up down the table.
 */
export const COMMAND = { gap: 6, pad: 8, chipH: 34, maxW: 132 }
const ENGAGE_MIN_H = 72 // shortest card in a fight row before the attackers wrap into another column
const ENGAGE_MAX_W = 220 // as large as the rest of the board: the fight is what matters now
const ENGAGE_MIN_W = 44 // smallest card in a fight: past this its cards overlap instead
const ENGAGE_STRIP = 16 // the least of an overlapped card left in view
export const MAX_SPOTS = 3 // free block slots drawn beside one attacker at most
const ENGAGE_PAD = 6
const ENGAGE_GAP = 6
const HOME_W = 64 // width kept per card for the defender's creatures that aren't in the fight
const HOME_MAX = 0.4 // but no more than this share of the field
/** Card width for a slot in a field this tall. */
const commandCardW = (fieldH: number) => Math.max(36, Math.min(COMMAND.maxW, (fieldH - 2 * COMMAND.pad - COMMAND.chipH) / CARD_RATIO))
/** How much of the field's left edge the slots take: the widest player's, so every field starts at the same x. */
function commandCarve(players: (PlayerDto | undefined)[], fieldH: number) {
  const n = Math.max(0, ...players.map((p) => p?.commanders?.length ?? 0))
  if (!n) return 0
  const w = commandCardW(fieldH)
  return 2 * COMMAND.pad + n * w + (n - 1) * COMMAND.gap
}
export function commandSlots(field: Region, n: number, fieldH = field.h): Region[] {
  const w = commandCardW(fieldH)
  const h = w * CARD_RATIO
  const y = field.y + Math.max(COMMAND.pad, (field.h - h - COMMAND.chipH) / 2)
  return Array.from({ length: n }, (_, i) => ({ x: field.x + COMMAND.pad + i * (w + COMMAND.gap), y, w, h }))
}
const shrink = (r: Region, by: number): Region => (by ? { x: r.x + by, y: r.y, w: r.w - by, h: r.h } : r)
const trim = (r: Region, by: number): Region => (by ? { ...r, w: r.w - by } : r)

/** About this share of a battlefield's width goes to its land shelf at most. */
export const SHELF_MAX = 0.25
/**
 * How much of the right edge of each field the land shelves take: the widest player's shelf at the
 * height of their own field, so every field ends at the same x. Over the cap the shelves drop their
 * names; if that still doesn't fit, the cap gives way rather than hide a stack.
 */
export function landCarve(seats: { player: PlayerDto | undefined; h: number }[], cards: Record<number, CardDto>, fieldW: number) {
  const groups = seats.map(({ player, h }) => ({ h, g: player ? trayGroups(player.zones.battlefield.map((id) => cards[id]).filter((c): c is CardDto => !!c && isShelfCard(c))) : [] }))
  const need = (tight: boolean) => Math.max(0, ...groups.map(({ g, h }) => shelfWidth(g, h, tight)))
  return Math.round(Math.min(need(false), Math.max(fieldW * SHELF_MAX, need(true))))
}
/** The shelf: the right `carve` px of a field. */
export const shelfOf = (field: Region, carve: number): Region => ({ x: field.x + field.w - carve, y: field.y, w: carve, h: field.h })

const isFoldedLand = (c: CardDto) => c.types.includes('Land') && !c.types.includes('Creature') && c.attachedToId == null

/** A player's lands fold into their shelf unless they opened it or one of the lands can be chosen now. */
export function foldsLands(cards: CardDto[], selectable?: Set<number>, open = false) {
  return !open && (!selectable?.size || !cards.some((c) => isFoldedLand(c) && selectable.has(c.id)))
}
const PILE_SHOWN = 3 // newest cards of a graveyard/exile kept as anchors, so arrivals and departures fly

const ATTACH_SHOWN = 2 // attachments drawn behind their host; the last one says how many more there are
const ATTACH_STEP = 0.13 // how much of each sticks out above it, as a share of the card's height
const attached = (host: CardDto, cards: Record<number, CardDto>) => host.attachmentIds.filter((a) => cards[a]?.zone === 'battlefield')

/** Puts a card's auras and equipment behind it, their tops showing above it. */
function tuck(host: CardDto, at: { x: number; y: number; w: number; z: number; edge: 'top' | 'bottom' }, cards: Record<number, CardDto>, put: (id: number, p: Placement) => void) {
  const atts = attached(host, cards)
  atts.forEach((a, i) => {
    const k = Math.min(i, ATTACH_SHOWN - 1)
    put(a, {
      kind: 'attach',
      x: at.x,
      y: at.y - (k + 1) * at.w * CARD_RATIO * ATTACH_STEP,
      w: at.w,
      rot: 0,
      z: at.z - 1 - k,
      edge: at.edge,
      opacity: i < ATTACH_SHOWN ? undefined : 0,
      more: i === Math.min(atts.length, ATTACH_SHOWN) - 1 && atts.length > ATTACH_SHOWN ? atts.length - ATTACH_SHOWN : undefined,
    })
  })
}

function paintSide(
  s: SideLayout,
  felt: Region,
  edge: 'top' | 'bottom',
  size: { W: number; H: number },
  regions: Record<string, Region>,
  cards: Record<number, CardDto>,
  put: (id: number, p: Placement) => void,
  backKey: string | null,
  lane: { y: number; h: number } | null,
) {
  const ox = felt.x + 1
  const oy = felt.y + 1
  const opponent = edge === 'bottom'
  if (s.backH > 0 && backKey) {
    const lp = PAD - 4
    regions[backKey] = { x: ox + lp, y: opponent ? oy + lp : oy + size.H - lp - s.backH - 8, w: size.W - 2 * lp, h: s.backH + 8 }
  }
  if (lane) for (const c of s.columns) regions[`lane:${c.key}`] = { x: ox + c.x, y: lane.y, w: c.w, h: lane.h }
  for (const t of s.tiles) {
    const id = t.ids[0]
    const x = ox + t.x
    const y = oy + t.y + t.attachTop + t.shift
    const z = 100 + 3 * Math.round(x) // overlapping tiles stack left to right; independent of other tiles, so they don't re-render
    put(id, {
      kind: 'field',
      x,
      y,
      w: t.w,
      rot: t.top.tapped && t.role !== 'attacker' ? 90 : 0, // attackers stand upright in their lanes
      z,
      edge,
      count: t.ids.length > 1 ? t.ids.length : undefined,
      memberIds: t.ids.length > 1 ? t.ids.slice(1) : undefined,
      faceId: t.top.id !== id ? t.top.id : undefined,
      label: t.pile?.tapped ? `${t.pile.tapped} tapped` : undefined,
      pile: t.pile ? true : undefined,
    })
    tuck(t.top, { x, y, w: t.w, z, edge }, cards, put)
  }
}

/**
 * The largest cards that fit these fights in W x H. `units` is how many cards wide each fight is (attacker,
 * blockers and free spots); `tall` is a row's height in card heights (attachments stick out above). Fights stack
 * in rows and wrap into another column when the rows get too short; when the cards would be too narrow, fewer
 * columns are tried, and at the smallest size the cards of a row overlap. A fight too big even for that gets
 * smaller cards still, so that a strip of every card stays in view.
 */
function fitFights(units: number[], tall: number, W: number, H: number) {
  const n = units.length
  let most = 1
  while (most < n && H / Math.ceil(n / most) / tall < ENGAGE_MIN_H) most++
  let best = { score: -1, cols: 1, perCol: n, w: 0, step: 0, sep: 0 }
  for (let cols = most; cols >= 1; cols--) {
    const perCol = Math.ceil(n / cols)
    const widest = Array.from({ length: Math.ceil(n / perCol) }, (_, c) => Math.max(...units.slice(c * perCol, (c + 1) * perCol)))
    const cells = widest.reduce((a, b) => a + b, 0)
    const steps = cells - widest.length
    const seps = widest.length - 1
    const high = Math.min((H / perCol - (perCol > 1 ? ENGAGE_GAP : 0)) / CARD_RATIO / tall, ENGAGE_MAX_W)
    const wide = (W - seps * 3 * ENGAGE_GAP - steps * ENGAGE_GAP) / cells
    let w = Math.min(high, Math.max(wide, ENGAGE_MIN_W))
    if (wide < w) w = Math.max(8, Math.min(w, (W - seps * ENGAGE_GAP - steps * ENGAGE_STRIP) / widest.length))
    const overlaps = wide < w
    const sep = overlaps ? ENGAGE_GAP : 3 * ENGAGE_GAP
    const step = overlaps ? Math.min(w + ENGAGE_GAP, (W - seps * sep - widest.length * w) / Math.max(1, steps)) : w + ENGAGE_GAP
    const score = w + step + (w > ENGAGE_MIN_W - 0.01 ? 1000 : 0)
    if (score > best.score + 0.01) best = { score, cols: widest.length, perCol, w, step, sep }
  }
  return best
}

/** The width the defender's other creatures keep beside a fight, so they can still be seen and chosen as blockers. */
function homeWidth(rest: CardDto[], field: Region, highlighted: Set<string>) {
  const ids = new Set(rest.map((c) => c.id))
  const n = buildGroups(rest.filter((c) => c.attachedToId == null || !ids.has(c.attachedToId)), new Map(), highlighted).length
  if (!n) return 0
  const rows = Math.max(1, Math.floor((field.h - 2 * PAD) / (HOME_W * CARD_RATIO * 1.2)))
  return Math.min(field.w * HOME_MAX, Math.ceil(n / rows) * HOME_W * 1.16 + 2 * PAD + COL_GAP)
}

/** The part of a placement that says it stands for a group of identical cards. */
const stackOf = (g: Group) => ({ count: g.ids.length > 1 ? g.ids.length : undefined, memberIds: g.ids.length > 1 ? g.ids.slice(1) : undefined })

/**
 * A fight in the attacked player's band: one row per attacker (identical unblocked ones as one tile), the attacker
 * facing the player's border with its blockers (identical ones as one tile) standing between them, so an unblocked
 * attacker has nothing in its way. The rows end at the border, each as wide as its own blockers, and the cards are
 * sized so that every row fits the band beside the defender's other creatures (fitFights). Publishes
 * `engage:<player>` (the fight, for its ring), `lane:col:<attacker>` and `slot:<attacker>` (the free spots where
 * blockers would stand, for the block slots; none once it has enough).
 * An attacker going for a planeswalker is tagged with its name. The row faces the seat, which is the right edge of the band.
 * Returns the defender's cards it placed as blockers.
 */
function engage(
  defender: number,
  field: Region,
  attackers: CardDto[],
  row: CardDto[],
  input: LayoutInput,
  regions: Record<string, Region>,
  put: (id: number, p: Placement) => void,
): Set<number> {
  const combat = input.combat!
  const roles = combatRoles(combat)
  const mine = new Map(row.map((c) => [c.id, c]))
  const used = new Set<number>()
  const fights = buildGroups(attackers, roles, input.highlighted).map((g) => {
    const ids = [...new Set(combat.bands.filter((b) => b.attackerIds.some((a) => g.ids.includes(a))).flatMap((b) => [...b.blockerIds, ...b.plannedBlockerIds]))].filter((id) => mine.has(id))
    // Identical blockers share a tile, in the order they were assigned. One that blocks several attackers stands with the first.
    const blockers = buildGroups(ids.filter((id) => !used.has(id)).map((id) => mine.get(id)!), roles, input.highlighted)
    const order = (b: Group) => Math.min(...b.ids.map((id) => ids.indexOf(id)))
    blockers.sort((a, b) => order(a) - order(b))
    for (const id of ids) used.add(id)
    return { g, blockers, members: ids.length }
  })
  // How many blockers an attacker needs is the engine's word; its keyword stands in until that arrives.
  const needs = (g: Group) => input.minBlockers?.[g.ids[0]] ?? (g.top.keywords.includes('menace') ? 2 : 1)
  const free = (f: (typeof fights)[number]) => Math.min(MAX_SPOTS, Math.max(0, needs(f.g) - f.members))
  const units = fights.map((f) => 1 + f.blockers.length + free(f))
  const pad = ENGAGE_PAD
  const gap = ENGAGE_GAP
  const n = fights.length
  const lift = ATTACH_STEP * Math.min(ATTACH_SHOWN, Math.max(...fights.flatMap((f) => [f.g, ...f.blockers]).map((g) => attached(g.top, input.cards).length)))
  const { cols, perCol, w, step, sep } = fitFights(units, 1 + lift, field.w - 2 * pad - homeWidth(row.filter((c) => !used.has(c.id)), field, input.highlighted), field.h - 2 * pad)
  const cardH = w * CARD_RATIO
  const rowH = cardH * (1 + lift) + gap
  // The band and the seat's banner already say which player is attacked.
  const tagOf = (g: Group) => {
    const d = combat.bands.find((b) => b.attackerIds.includes(g.ids[0]))?.defender
    return d?.kind === 'card' ? `Attacking ${input.cards[d.id]?.name ?? 'a planeswalker'}` : undefined
  }
  let right = field.x + field.w - pad
  let left = right
  let z = 2000
  for (let c = 0; c < cols; c++) {
    fights.slice(c * perCol, (c + 1) * perCol).forEach((f, r) => {
      const { g, blockers } = f
      const y = field.y + pad + r * rowH + cardH * lift
      const laneW = w + (units[c * perCol + r] - 1) * step
      const ax = right - laneW
      const head = g.ids[0]
      const stand = (b: Group, x: number, edge: 'top' | 'bottom', tag?: string) => {
        put(b.ids[0], { kind: 'field', x, y, w, rot: 0, z, edge, ...stackOf(b), tag })
        tuck(b.top, { x, y, w, z, edge }, input.cards, put)
        z += 1 + ATTACH_SHOWN
      }
      stand(g, ax, 'bottom', tagOf(g))
      blockers.forEach((b, k) => stand(b, ax + (k + 1) * step, 'top'))
      regions[`lane:col:${head}`] = { x: ax, y, w: laneW, h: cardH }
      const spots = free(f)
      if (spots) regions[`slot:${head}`] = { x: ax + (blockers.length + 1) * step, y, w: w + (spots - 1) * step, h: cardH }
      left = Math.min(left, ax)
    })
    right = left - sep
  }
  const rows = Math.min(n, perCol)
  const x = left - pad
  regions[`engage:${defender}`] = { x, y: field.y, w: field.x + field.w - x, h: 2 * pad + rows * rowH - gap }
  return used
}

/**
 * Commander cards inside a seat: at its outer edge, partners side by side. `bandH` is the shortest seat, so every card
 * is the same size and lines up. They leave the seat the width of its life total, and a short one its row of counts.
 */
export function seatCommandSlots(seat: Region, n: number, bandH = seat.h): Region[] {
  if (!n) return []
  const pad = 6
  const gap = 6
  const innerH = Math.max(32, bandH - 2 * pad - (countsBelow(seat.w, bandH) ? COUNTS_H + TAX_OVER + 3 : 0))
  const each = (Math.min(n * 96, seat.w - (n > 1 ? 130 : 150)) - (n - 1) * gap) / n
  const w = Math.max(26, Math.min(each, innerH / CARD_RATIO))
  const h = w * CARD_RATIO
  const x = seat.x + seat.w - pad - n * w - (n - 1) * gap
  // A tall seat keeps the cards up top, clear of the zone piles along the bottom; so does one with its counts there.
  const y = seat.y + (seat.h > h + 72 || countsBelow(seat.w, seat.h) ? pad : Math.max(pad, (seat.h - h) / 2))
  return Array.from({ length: n }, (_, i) => ({ x: x + i * (w + gap), y, w, h }))
}

function placeBands(
  input: LayoutInput,
  combat: boolean,
  frame: Frame,
  ids: number[],
  regions: Record<string, Region>,
  put: (id: number, p: Placement) => void,
  unfolded: (p: PlayerDto | undefined, ribbon: Region) => CardDto[],
) {
  const { players, cards, meId } = input
  const order = [...ids, meId]
  const gap = COL_GAP
  const active = input.game.activePlayerId
  // In combat the attackers go to the player they attack (or whose planeswalker they attack): they line up
  // over that player's own creatures in the defender's band, which takes the extra height.
  const incoming = new Map<number, CardDto[]>()
  const moved = new Set<number>()
  const worn = new Set<number>() // auras and equipment on the cards in a fight: they go with them, whoever controls them
  if (combat && input.combat) {
    for (const b of input.combat.bands) {
      const d = b.defender
      const owner = !d ? null : d.kind === 'player' ? d.id : cards[d.id]?.controllerId ?? null
      if (owner == null || owner === active || !players[owner]) continue
      for (const a of b.attackerIds) {
        const c = cards[a]
        if (!c || moved.has(a)) continue
        moved.add(a)
        incoming.set(owner, [...(incoming.get(owner) ?? []), c])
        for (const id of c.attachmentIds) worn.add(id)
      }
      for (const id of [...b.blockerIds, ...b.plannedBlockerIds]) if (cards[id]?.controllerId === owner) for (const a of cards[id].attachmentIds) worn.add(a)
    }
  }
  const duel = order.length <= 2
  const weight = (id: number) => (incoming.size ? (incoming.has(id) ? 2 : 1) : duel ? 1 : active != null && id === active ? 2 : 1)
  const inner = frame.top.h - gap * (order.length - 1)
  const sum = order.reduce((n, id) => n + weight(id), 0)
  const rail = frame.act
  const shortest = inner / sum
  // The lands' shelf at the right end of every band. Each seat is the right end of its band, and that
  // player's commanders sit inside the seat.
  const shelf = landCarve(order.map((id) => ({ player: players[id], h: inner * weight(id) / sum })), cards, frame.top.w)
  let y = frame.top.y
  const bands = order.map((id) => {
    const h = inner * weight(id) / sum
    const field: Region = { x: frame.top.x, y, w: frame.top.w, h }
    // Your seat continues through the hand row to the bottom edge, so the buttons sit inside it.
    const seat: Region = { x: rail.x, y, w: rail.w, h: id === meId ? frame.side.h - y : h }
    const ribbon = shelfOf(field, shelf)
    regions[`half:${id}`] = { x: field.x, y, w: seat.x + seat.w - field.x, h }
    regions[`seat:${id}`] = seat
    regions[`border:${id}`] = seat
    regions[`ribbon:${id}`] = ribbon
    regions[`field:${id}`] = field
    const cmdIds = players[id]?.commanders?.map((c) => c.cardId) ?? []
    seatCommandSlots(seat, cmdIds.length, shortest).forEach((r, i) => {
      const cid = cmdIds[i]
      regions[`command:${cid}`] = r
      if (cards[cid] && players[id]?.zones.command.includes(cid)) put(cid, { kind: 'command', x: r.x, y: r.y, w: r.w, rot: 0, z: 5900 + i })
    })
    y += h + gap
    return { id, field, cardsField: trim(field, shelf), ribbon, seat }
  })

  for (const band of bands) {
    const mine = band.id === meId
    const row = unfolded(players[band.id], band.ribbon).filter((c) => !moved.has(c.id) && !worn.has(c.id))
    const attackers = incoming.get(band.id)
    const lane = combat ? { y: band.field.y, h: band.field.h } : null
    if (attackers?.length && input.combat) {
      const used = engage(band.id, band.cardsField, attackers, row, input, regions, put)
      // The rest of the defender's board keeps to the right of the fight, past room for their callout when
      // the rest of the board can spare it.
      const zone = regions[`engage:${band.id}`]
      const rest = row.filter((c) => !used.has(c.id))
      const restRight = zone.x - COL_GAP
      const restF: Region = { x: band.cardsField.x, y: band.cardsField.y, w: Math.max(40, restRight - band.cardsField.x), h: band.cardsField.h }
      const size = { W: restF.w - 2, H: restF.h - 2 }
      const maxW = Math.min(220, Math.max(56, Math.min(size.W / 6, size.H / CARD_RATIO)))
      const shown = new Set(rest.map((c) => c.id))
      const lay = layoutTable(mine ? [] : rest, mine ? rest : [], null, input.highlighted, (id) => shown.has(id), size, maxW, false)
      paintSide(mine ? lay.bottom : lay.top, restF, mine ? 'top' : 'bottom', size, regions, cards, put, mine ? 'bottom:back' : null, null)
      continue
    }
    const size = { W: band.cardsField.w - 2, H: band.cardsField.h - 2 }
    const maxW = Math.min(220, Math.max(64, Math.min(size.W / 8, size.H / CARD_RATIO)))
    const shown = new Set(row.map((c) => c.id))
    const lay = layoutTable(mine ? [] : row, mine ? row : [], combat ? input.combat : null, input.highlighted, (id) => shown.has(id), size, maxW, combat)
    paintSide(mine ? lay.bottom : lay.top, band.cardsField, mine ? 'top' : 'bottom', size, regions, cards, put, mine ? 'bottom:back' : null, lane)
  }

  const opp = ids.map((id) => regions[`field:${id}`]).filter((r): r is Region => !!r)
  if (opp.length) {
    const y0 = Math.min(...opp.map((f) => f.y))
    const y1 = Math.max(...opp.map((f) => f.y + f.h))
    regions.top = { x: frame.top.x, y: y0, w: frame.top.w, h: y1 - y0 }
  }
  const mineField = regions[`field:${meId}`]
  if (mineField) {
    regions.bottom = mineField
    regions.split = { x: 0, y: mineField.y, w: frame.split.w, h: 0 }
  }
  return bands
}

function table(input: LayoutInput, combat: boolean): LayoutResult {
  const { viewport, players, cards, meId, focusId, stack } = input
  const me = players[meId] as PlayerDto | undefined
  const ids = opponentIds(players, meId, input.game.turnOrder)
  const fanout = showEveryOpponent(ids.length)
  const opp = !fanout && focusId != null ? players[focusId] : undefined
  const frame = tableFrame(viewport, !fanout && ids.length > 1, stack.length, combat, fanout)
  const placements = new Map<number, Placement>()
  const regions: Record<string, Region> = {}
  for (const [k, r] of Object.entries(frame)) if (r) regions[k] = r
  const put = (id: number, p: Placement) => {
    if (!placements.has(id)) placements.set(id, p)
  }

  const list = (p?: PlayerDto) => (p ? p.zones.battlefield.map((id) => cards[id]).filter((c): c is CardDto => !!c) : [])
  const folded = new Map<number, Region>()
  const unfolded = (p: PlayerDto | undefined, ribbon: Region) => {
    const all = list(p)
    if (!foldsLands(all, input.selectable, !!p && !!input.openLands?.includes(p.id))) return all
    const rest: CardDto[] = []
    for (const c of all) {
      if (isFoldedLand(c)) folded.set(c.id, ribbon)
      else rest.push(c)
    }
    return rest
  }

  const cols = fanout ? placeBands(input, combat, frame, ids, regions, put, unfolded) : null
  if (fanout && input.game.phase === 'COMBAT_DECLARE_ATTACKERS') {
    const sent = new Set(input.combat?.bands.filter((b) => b.defender).flatMap((b) => b.attackerIds))
    for (const [id, p] of placements) {
      if (p.kind === 'field' && !sent.has(id) && input.highlighted.has(`card:${id}`)) placements.set(id, { ...p, tag: 'Choose a player' })
    }
  }
  if (!fanout) {
    // One opponent full size on top, you at the bottom. Other opponents are strips.
    const carve = commandCarve([opp, me], Math.min(frame.top.h, frame.bottom.h))
    const shelf = landCarve([{ player: opp, h: frame.top.h }, { player: me, h: frame.bottom.h }], cards, frame.top.w - carve)
    regions.oppRibbon = shelfOf(frame.top, shelf)
    regions.meRibbon = shelfOf(frame.bottom, shelf)
    const topCards = unfolded(opp, regions.oppRibbon)
    const botCards = unfolded(me, regions.meRibbon)
    const shown = new Set([...topCards, ...botCards].map((c) => c.id))
    const top = trim(shrink(frame.top, carve), shelf)
    const bottom = trim(shrink(frame.bottom, carve), shelf)
    const size = { W: Math.min(top.w, bottom.w) - 2, H: Math.min(top.h, bottom.h) - 2 }
    const maxW = Math.min(260, Math.max(90, size.W / 7))
    const sides = layoutTable(topCards, botCards, combat ? input.combat : null, input.highlighted, (id) => shown.has(id), size, maxW, combat)
    paintSide(sides.top, top, 'bottom', size, regions, cards, put, 'top:back', null)
    paintSide(sides.bottom, bottom, 'top', size, regions, cards, put, 'bottom:back', { y: frame.top.y, h: frame.bottom.y + frame.bottom.h - frame.top.y })
  }

  // A duel keeps every commander's slot at the left of their battlefield. With bands the slot is inside
  // that player's seat. The card is face up in the slot while it is in the command zone.
  const handRow = frame.hand
  const seated: [PlayerDto | undefined, Region | undefined][] = fanout ? [] : [[opp, frame.top], [me, frame.bottom]]
  const slotH = fanout ? Math.min(...[...ids, meId].map((id) => regions[`field:${id}`]?.h ?? Infinity)) : Math.min(frame.top.h, frame.bottom.h)
  for (const [p, field] of seated) {
    const cmdIds = p?.commanders?.map((c) => c.cardId) ?? []
    if (!p || !field || !cmdIds.length) continue
    commandSlots(field, cmdIds.length, slotH).forEach((r, i) => {
      const id = cmdIds[i]
      regions[`command:${id}`] = r
      if (cards[id] && p.zones.command.includes(id)) put(id, { kind: 'command', x: r.x, y: r.y, w: r.w, rot: 0, z: 5900 + i })
    })
  }

  // Your hand, in mana-value order unless you have arranged it. Up to FAN_MAX cards it is fanned along the
  // bottom; a bigger hand lies flat. Each card keeps at least its title (name and cost) in view; when even
  // that doesn't fit, a window of the hand is shown and the rest scrolls (handStart is the first card shown).
  // Cards outside the window wait invisibly at its edges.
  const local = input.game.localPlayerIds.includes(meId)
  const hand = me && local ? orderedHand(me.zones.hand, cards, input.handOrder ?? null) : []
  let handView: LayoutResult['hand']
  if (hand.length) {
    const { w: W, h: H } = handRow
    const n = hand.length
    const cw = Math.max(60, Math.min(170, (H + 18) / CARD_RATIO))
    const title = cw * HAND_TITLE
    const fit = (room: number) => (n > 1 ? Math.min(cw * 0.9, (room - cw) / (n - 1)) : 0)
    const scrolls = n > 1 && fit(W - 16) < title
    const room = scrolls ? W - 16 - 2 * HAND_ARROW : W - 16
    const step = scrolls ? title : fit(room)
    const shown = scrolls ? Math.max(1, Math.floor((room - cw) / step) + 1) : n
    const start = Math.max(0, Math.min(n - shown, input.handStart ?? 0))
    const x0 = (W - ((shown - 1) * step + cw)) / 2
    const mid = (shown - 1) / 2
    const fan = n <= FAN_MAX
    const tilt = fan ? Math.min(3.2, 18 / Math.max(1, n)) : 0
    hand.forEach((id, i) => {
      const j = i - start
      if (j < 0 || j >= shown) {
        const x = handRow.x + x0 + (j < 0 ? 0 : (shown - 1) * step)
        put(id, { kind: 'zone', x, y: handRow.y + 6, w: cw, rot: 0, z: 5990, opacity: 0 })
        return
      }
      const d = j - mid
      put(id, { kind: 'hand', x: handRow.x + x0 + j * step, y: handRow.y + 6 + (fan ? d * d * 0.9 : 0), w: cw, rot: d * tilt, z: 6000 + j })
    })
    if (scrolls) handView = { ids: hand, start, shown }
  }

  // Spells on the stack are drawn in the dock (right-hand column): on the table they head off that way and fade.
  stack.forEach((item, i) => {
    const id = item.sourceCardId
    if (id == null || cards[id]?.zone !== 'stack') return
    put(id, { kind: 'zone', x: frame.side.x - STACK.thumbW, y: frame.side.y + frame.side.h * 0.6, w: STACK.thumbW, rot: 0, z: 7000 - i, opacity: 0 })
  })

  // Invisible anchors at the piles and on the land shelves, so cards fly into and out of them.
  const anchor = (id: number, x: number, y: number) => put(id, { kind: 'zone', x, y, w: ZONE_W, rot: 0, z: 1, opacity: 0 })
  for (const [id, r] of folded) anchor(id, r.x + Math.max(0, (r.w - ZONE_W) / 2), r.y + 4)
  const pile = (ids: number[], x: number, y: number, n = PILE_SHOWN) => ids.slice(-n).forEach((id) => anchor(id, x, y))
  if (me && !fanout) {
    const { x, y } = frame.piles
    pile(me.zones.graveyard, x + PILE_X[1], y + 8)
    pile(me.zones.exile, x + PILE_X[2], y + 8)
    pile(me.zones.command, x + PILE_X[2], y + 8)
  }
  if (cols) {
    for (const col of cols) {
      const p = players[col.id]
      if (!p) continue
      const { x, y } = col.seat
      pile(p.zones.graveyard, x + 16, y + 8)
      pile(p.zones.exile, x + 52, y + 8)
      pile(p.zones.command, x + 88, y + 8)
      pile(p.zones.hand, x + 16, y + 4, p.zones.hand.length)
    }
  } else if (opp) {
    const { x, y } = frame.oppSeat
    pile(opp.zones.graveyard, x + 20, y + 110)
    pile(opp.zones.exile, x + 60, y + 110)
    pile(opp.zones.command, x + 100, y + 110)
    pile(opp.zones.hand, x + 20, y + 90, opp.zones.hand.length)
  }

  return { placements, regions, hand: handView }
}

export const mainLayout: LayoutFn = (input) => table(input, false)
export const combatLayout: LayoutFn = (input) => table(input, true)
export const fanoutLayout: LayoutFn = mainLayout

export const LAYOUTS: Record<TableMode, LayoutFn> = { main: mainLayout, combat: combatLayout, fanout: fanoutLayout }

/** The table follows the turn: combat mode from the declare-attackers step on, while there is a combat. */
export const tableMode = (combat: LayoutInput['combat'], phase?: PhaseName | null): TableMode =>
  combat?.bands.length || phase === 'COMBAT_DECLARE_ATTACKERS' ? 'combat' : 'main'
