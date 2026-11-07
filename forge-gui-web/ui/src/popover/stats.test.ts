import { describe, expect, it } from 'vitest'
import { milestoneLine, statLine } from './stats'

describe('statLine', () => {
  it('names each total and skips zeros', () => {
    expect(statLine({ damage: 13, kills: 1, casts: 2, games: 0 })).toBe('13 damage · 1 kill · 2 casts')
  })

  it('names the tier a milestone crossed', () => {
    expect(milestoneLine('damage', 25)).toBe('25 damage')
    expect(milestoneLine('life', 10)).toBe('10 life gained')
  })

  it('is quiet when there is nothing', () => {
    expect(statLine(undefined)).toBeNull()
    expect(statLine({})).toBeNull()
  })
})
