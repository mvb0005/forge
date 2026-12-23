import { describe, expect, it } from 'vitest'
import { betweenRows, curve, edgePoint, outOfColumn, type Path } from './arrowPath'

const box = (x: number, y: number, w = 60, h = 84) => ({ x, y, w, h })

describe('an arrow between two things on the table', () => {
  // As Arrows.tsx drew them before the maths had a file of its own.
  it.each([
    ['across', box(900, 100), box(100, 100), 0.22, 'M898.0,142.0 Q532.0,62.0 166.0,142.0'],
    ['up and across', box(100, 400), box(700, 250), 0.12, 'M162.0,434.0 Q444.0,431.3 694.0,301.0'],
    ['straight down', box(0, 0), box(0, 300), 0, 'M30.0,86.0 Q30.0,190.0 30.0,294.0'],
    ['nowhere, on top of itself', box(10, 10), box(10, 10), 0.22, 'M40.0,52.0 Q40.0,52.0 40.0,52.0'],
    ['from a wide, low row', box(1162, 568, 186, 90), box(975, 340, 42, 30), 0.22, 'M1207.8,566.0 Q1154.2,429.0 1017.1,376.0'],
  ])('%s', (_, a, b, bend, d) => expect(curve(a, b, bend)).toBe(d))

  it('leaves a box by the side that faces the other end', () => {
    expect(edgePoint(box(0, 0, 100, 100), { x: 500, y: 50 }, 6)).toEqual({ x: 106, y: 50 })
    expect(edgePoint(box(0, 0, 100, 100), { x: 50, y: -500 }, 6)).toEqual({ x: 50, y: -6 })
  })
})

/** Points along the drawn line, read back from its `d`. */
function along({ d }: Path) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = d.match(/-?[\d.]+/g)!.map(Number)
  return Array.from({ length: 101 }, (_, i) => {
    const t = i / 100
    const u = 1 - t
    const at = (a: number, b: number, c: number, e: number) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * e
    return { x: at(x0, x1, x2, x3), y: at(y0, y1, y2, y3) }
  })
}

// The table at 1366x768: the column's boxes start at x 1162, the seats end at 1134.
const row = box(1162, 569, 186, 90)
const status = box(1162, 298, 188, 212)

describe('an arrow from the stack', () => {
  it.each([
    ['a card on the far side', box(357, 30, 86, 120), false],
    ['a card right beside the column', box(1060, 100, 60, 84), false],
    ['a card below the row', box(420, 640, 98, 137), false],
    ['their seat', box(922, 22, 212, 140), true],
    ['your seat', box(922, 334, 212, 430), true],
  ])('to %s never enters the column', (_, to, seat) => {
    const p = outOfColumn(row, to, seat)
    expect(Math.max(...along(p).map((q) => q.x))).toBeLessThan(status.x)
    expect(Math.max(...p.hull.map((q) => q.x))).toBeLessThan(status.x)
  })
  it('ends just inside the edge of a seat, level with the row when it can be', () => {
    const end = (p: Path) => p.hull[3]
    expect(end(outOfColumn(row, box(922, 22, 212, 140), true))).toEqual({ x: 1110, y: 142 })
    expect(end(outOfColumn(row, box(922, 334, 212, 430), true))).toEqual({ x: 1110, y: 614 })
  })
  it('to another row goes round by the gutter and points into it', () => {
    const p = betweenRows(row, box(1162, 664, 186, 60))
    const pts = along(p)
    expect(Math.max(...pts.map((q) => q.x))).toBeLessThan(1162)
    expect(Math.min(...pts.map((q) => q.x))).toBeLessThan(1150)
    expect(p.hull[3]).toEqual({ x: 1157, y: 694 })
    expect(p.hull[2].x).toBeLessThan(p.hull[3].x)
  })
})
