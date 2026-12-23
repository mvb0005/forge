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
