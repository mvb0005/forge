// Where an arrow starts, bends and ends. Pure geometry in the table's pixels: no DOM, no store.

export type Box = { x: number; y: number; w: number; h: number }
export type Point = { x: number; y: number }

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
const px = (n: number) => n.toFixed(1)

/** Where the line from the centre of `r` towards `to` leaves it, `margin` outside its edge. */
export function edgePoint(r: Box, to: Point, margin: number): Point {
  const c = centre(r)
  const dx = to.x - c.x
  const dy = to.y - c.y
  if (!dx && !dy) return c
  const sx = dx ? (r.w / 2 + margin) / Math.abs(dx) : Infinity
  const sy = dy ? (r.h / 2 + margin) / Math.abs(dy) : Infinity
  const s = Math.min(sx, sy, 1)
  return { x: c.x + dx * s, y: c.y + dy * s }
}

/** From edge to edge between two things on the table, bending to one side by `bend` of its length (80px at most). */
export function curve(a: Box, b: Box, bend: number): string {
  const p0 = edgePoint(a, centre(b), 2)
  const p1 = edgePoint(b, centre(a), 6)
  const mx = (p0.x + p1.x) / 2
  const my = (p0.y + p1.y) / 2
  const len = Math.hypot(p1.x - p0.x, p1.y - p0.y)
  const nx = -(p1.y - p0.y) / (len || 1)
  const ny = (p1.x - p0.x) / (len || 1)
  const k = Math.min(80, len * bend)
  return `M${px(p0.x)},${px(p0.y)} Q${px(mx + nx * k)},${px(my + ny * k)} ${px(p1.x)},${px(p1.y)}`
}

const cubic = (p: [Point, Point, Point, Point]) => `M${px(p[0].x)},${px(p[0].y)} C${p.slice(1).map((q) => `${px(q.x)},${px(q.y)}`).join(' ')}`
/** The line itself, where it starts, and its four control points: it never leaves the shape they span. */
export type Path = { d: string; from: Point; hull: Point[] }
const path = (p: [Point, Point, Point, Point]): Path => ({ d: cubic(p), from: p[0], hull: p })

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

/**
 * From a row of the right-hand column (the stack) to something on the table. It leaves by the row's left edge and stays
 * left of it, so it never crosses the instruction above the stack. A seat is met at its near edge, not over its numbers.
 */
export function outOfColumn(row: Box, to: Box, seat = false): Path {
  const p0 = { x: row.x - 2, y: row.y + row.h / 2 }
  if (seat) {
    // Up or down the gutter beside the column, then in over the seat's edge.
    const p1 = { x: Math.min(to.x + to.w - 24, p0.x), y: clamp(p0.y, to.y + 20, to.y + to.h - 20) }
    const gutter = Math.min(16, (p0.x - p1.x) / 3)
    return path([p0, { x: p0.x - gutter, y: p0.y }, { x: p0.x - gutter / 4, y: p1.y }, p1])
  }
  const p1 = edgePoint(to, p0, 6)
  p1.x = Math.min(p1.x, p0.x)
  const dx = p0.x - p1.x
  const dy = p0.y - p1.y
  return path([p0, { x: p0.x - Math.min(90, dx * 0.4), y: p0.y }, { x: p1.x + dx * 0.35, y: p1.y + dy * 0.12 }, p1])
}

/** From one row of the stack to another (a counterspell): out into the gutter beside the column and back in. */
export function betweenRows(from: Box, to: Box): Path {
  const p0 = { x: from.x - 1, y: from.y + from.h / 2 }
  const p1 = { x: to.x - 5, y: to.y + to.h / 2 }
  const out = Math.min(p0.x, p1.x) - Math.min(34, 20 + Math.abs(p1.y - p0.y) * 0.08)
  return path([p0, { x: out, y: p0.y }, { x: out, y: p1.y }, p1])
}
