import { describe, expect, it } from 'vitest'
import { chipWidth, fitChips, placePopup } from './seatPlace'

const VIEWS = [[1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const

describe('a popup of a seat', () => {
  const size = { w: 680, h: 424 } // ten cards

  for (const [w, h] of VIEWS) {
    it(`is inside a ${w}x${h} window from any seat, whatever its size`, () => {
      for (const prefer of ['up', 'down'] as const) {
        for (const x of [12, 400, w - 340]) {
          for (let y = 24; y < h - 40; y += 20) {
            for (const want of [size, { w: 290, h: 230 }, { w: 680, h: 640 }]) {
              const p = placePopup({ x, y, w: 40, h: 16 }, want, { w, h }, prefer)
              expect(p.x, `x at ${x},${y}`).toBeGreaterThanOrEqual(8)
              expect(p.x + want.w).toBeLessThanOrEqual(w - 8)
              expect(p.y, `y at ${x},${y}`).toBeGreaterThanOrEqual(8)
              expect(p.y + p.h).toBeLessThanOrEqual(h - 8)
              expect(p.h, 'room for a row of cards and the title').toBeGreaterThanOrEqual(Math.min(want.h, 230))
              expect(p.y + p.h <= y || p.y >= y + 16, 'clear of its anchor').toBe(true)
            }
          }
        }
      }
    })
  }

  it('opens the way it was asked to where it fits, right edges in line', () => {
    expect(placePopup({ x: 919, y: 100, w: 40, h: 16 }, size, { w: 1280, h: 720 }, 'down')).toEqual({ side: 'down', x: 279, y: 124, h: 424 })
    expect(placePopup({ x: 919, y: 600, w: 40, h: 16 }, size, { w: 1280, h: 720 }, 'up')).toEqual({ side: 'up', x: 279, y: 164, h: 424 })
  })
  it('opens up from your seat at the bottom of a laptop window', () => {
    expect(placePopup({ x: 930, y: 537, w: 40, h: 16 }, size, { w: 1280, h: 720 }, 'down')).toEqual({ side: 'up', x: 290, y: 101, h: 424 })
  })
  it('takes the side with more room and scrolls where it fits on neither', () => {
    expect(placePopup({ x: 919, y: 320, w: 40, h: 16 }, size, { w: 1280, h: 720 }, 'down')).toEqual({ side: 'down', x: 279, y: 344, h: 368 })
    expect(placePopup({ x: 919, y: 380, w: 40, h: 16 }, size, { w: 1280, h: 720 }, 'down')).toEqual({ side: 'up', x: 279, y: 8, h: 360 })
  })
})

describe('how many chips a seat shows', () => {
  const w = (...t: string[]) => t.map(chipWidth)
  it('all of them when they fit', () => {
    expect(fitChips(w('Krenko 4', 'Mana 1'), 190, 1)).toBe(2)
    expect(fitChips(w('Talrand 14', 'Omnath 9', 'Kenrith 6'), 120, 3)).toBe(3)
    expect(fitChips([], 120, 1)).toBe(0)
  })
  it('leaves room for "+n" after the ones it shows', () => {
    expect(fitChips(w('Talrand 14', 'Omnath 9', 'Kenrith 6', 'Experience 2'), 119, 1)).toBe(1)
    expect(fitChips([50, 50, 50], 103, 1)).toBe(1)
    expect(fitChips([50, 50, 50], 138, 1)).toBe(2)
  })
  it('one at least, however long its name or little the room', () => {
    expect(fitChips(w('Asmoranomardicadaistinaculdacar 14', 'Mana 1'), 119, 1)).toBe(1)
    expect(fitChips(w('Talrand 14', 'Mana 1'), 119, 0)).toBe(1)
  })
})
