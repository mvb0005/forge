import type { CardStatName } from '../protocol'

const STATS: { key: CardStatName; one: string; many: string }[] = [
  { key: 'damage', one: 'damage', many: 'damage' },
  { key: 'life', one: 'life', many: 'life' },
  { key: 'kills', one: 'kill', many: 'kills' },
  { key: 'casts', one: 'cast', many: 'casts' },
  { key: 'games', one: 'game', many: 'games' },
  { key: 'wins', one: 'win', many: 'wins' },
]

/** "13 damage · 1 kill · 2 casts", or null when there's nothing above zero. */
export function statLine(stats: Partial<Record<CardStatName, number>> | undefined): string | null {
  if (!stats) return null
  const parts = STATS.flatMap(({ key, one, many }) => {
    const n = stats[key]
    if (!n || n <= 0) return []
    return [`${n} ${n === 1 ? one : many}`]
  })
  return parts.length ? parts.join(' · ') : null
}
