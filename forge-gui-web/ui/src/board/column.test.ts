import { describe, expect, it } from 'vitest'
import { COLUMN_GAP, columnHeights, TIMELINE_MIN } from './column'

const PAD = 32
const at = (windowH: number) => columnHeights(windowH - PAD)

describe('the right-hand column', () => {
  it('fills its height exactly', () => {
    for (const h of [720, 768, 900, 1080, 1300]) {
      const c = at(h)
      expect(c.timeline + c.status + c.stack + 2 * COLUMN_GAP).toBe(h - PAD)
    }
  })

  it('keeps the timeline readable with a combat box under it at laptop heights, and room for a few stack rows', () => {
    for (const h of [720, 768, 900]) {
      const c = at(h)
      expect(c.short).toBe(true)
      expect(c.timeline).toBeGreaterThanOrEqual(TIMELINE_MIN + COLUMN_GAP + 100)
      expect(c.stack).toBeGreaterThanOrEqual(180)
    }
  })

  it('is as it was on a desktop: the turn box in the middle, the rest in halves', () => {
    expect(at(1080)).toEqual({ short: false, timeline: 388, status: 256, stack: 388 })
  })
})
