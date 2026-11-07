import { describe, expect, it } from 'vitest'
import { statLine } from './stats'

describe('statLine', () => {
  it('names each total and skips zeros', () => {
    expect(statLine({ damage: 13, kills: 1, casts: 2, games: 0 })).toBe('13 damage · 1 kill · 2 casts')
  })

  it('is quiet when there is nothing', () => {
    expect(statLine(undefined)).toBeNull()
    expect(statLine({})).toBeNull()
  })
})
