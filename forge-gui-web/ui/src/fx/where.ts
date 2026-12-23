import type { EntityRef } from '../protocol'
import { DESIGN_H, DESIGN_W } from '../look/CardFrame'
import type { LayoutResult, Placement } from '../table/contract'
import type { Box } from './arrowPath'
import type { At } from './events'

// Where things are on the table. Cards and seats come from the layout, so a card in flight is already where it will
// land and nothing is measured while the table moves. Only the stack's rows are read from the page.

/** The live table object, never a command-zone ghost, a log mention, or a faded copy. */
export function findEntity(root: HTMLElement, ref: EntityRef | string): Element | null {
  if (typeof ref === 'string') return root.querySelector(`[data-entity="${ref}"]:not([data-ghost])`)
  if (ref.kind === 'player') return root.querySelector(`[data-entity="player:${ref.id}"]:not([data-ghost])`)
  const live = `[data-entity="card:${ref.id}"]:not([data-ghost])`
  const onTable = root.querySelectorAll(`[data-card-layer] ${live}`)
  for (const el of onTable) {
    if ((el as HTMLElement).style.opacity === '0') continue
    return el
  }
  return root.querySelector(live) ?? root.querySelector(`[data-ids~="${ref.id}"]:not([data-ghost])`)
}

export type Where = (at: At | `casting:${number}`) => Box | null

const members = new WeakMap<LayoutResult['placements'], Map<number, Placement>>()
/** Every card's placement: a member of a group is where its group is. */
function placementsOf(layout: LayoutResult) {
  let all = members.get(layout.placements)
  if (!all) {
    all = new Map()
    for (const p of layout.placements.values()) for (const id of p.memberIds ?? []) all.set(id, p)
    for (const [id, p] of layout.placements) all.set(id, p)
    members.set(layout.placements, all)
  }
  return all
}

/** Boxes by name, in the root's pixels; null when it isn't on the table (or its stack row is scrolled out of sight). */
export function locator(root: HTMLElement, layout?: LayoutResult): Where {
  let origin: DOMRect | null = null
  const read = (el: Element | null): Box | null => {
    if (!el) return null
    origin ??= root.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height }
  }
  return (at) => {
    const cut = at.indexOf(':')
    const kind = at.slice(0, cut)
    const id = Number(at.slice(cut + 1))
    if (kind === 'card') {
      if (!layout) {
        const el = findEntity(root, { kind: 'card', id })
        // The card layer keeps where a card will land in its style, whatever its flight shows now.
        const t = /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)$/.exec((el as HTMLElement | null)?.style.transform ?? '')
        return t ? { x: +t[1], y: +t[2], w: DESIGN_W * +t[3], h: DESIGN_H * +t[3] } : read(el)
      }
      const p = placementsOf(layout).get(id)
      if (!p || p.opacity === 0) return null
      const h = (p.w * DESIGN_H) / DESIGN_W
      if (p.rot !== 90) return { x: p.x, y: p.y, w: p.w, h }
      const low = (p.w * DESIGN_W) / DESIGN_H // tapped: the face lies on its side, centred in its footprint
      return { x: p.x, y: p.y + (h - low) / 2, w: p.w, h: low }
    }
    if (kind === 'player') return layout?.regions[`seat:${id}`] ?? read(findEntity(root, { kind: 'player', id }))
    return read(findEntity(root, at))
  }
}
