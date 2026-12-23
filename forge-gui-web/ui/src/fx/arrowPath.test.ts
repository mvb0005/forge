import { describe, expect, it } from 'vitest'
import { curve, edgePoint } from './arrowPath'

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
