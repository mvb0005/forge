import type { LogEntry } from '../protocol'
import type { Reveal } from '../store'

// The Timeline's log work, apart from the drawing: grouping by turn and tidying the engine's lines.

type Kind = { mark: string; tone: string; quiet?: boolean }

export const KINDS: Record<string, Kind> = {
  STACK_ADD: { mark: '✦', tone: 'var(--lk-frost)' },
  STACK_RESOLVE: { mark: '↧', tone: 'var(--lk-parchment-dim)' },
  COMBAT: { mark: '⚔', tone: 'var(--lk-ember-text)' },
  DAMAGE: { mark: '✸', tone: 'var(--lk-ember-light)' },
  LIFE: { mark: '♥', tone: 'var(--lk-ember-light)' },
  ZONE_CHANGE: { mark: '⇢', tone: 'var(--lk-parchment-dim)' },
  LAND: { mark: '▲', tone: 'var(--lk-parchment-dim)' },
  DISCARD: { mark: '⇣', tone: 'var(--lk-parchment-dim)' },
  EFFECT_REPLACED: { mark: '↺', tone: 'var(--lk-steel-text)' },
  PLAYER_CONTROL: { mark: '⇄', tone: 'var(--lk-steel-text)' },
  MULLIGAN: { mark: '↻', tone: 'var(--lk-parchment-dim)' },
  GAME_OUTCOME: { mark: '♛', tone: 'var(--lk-gold)' },
  MATCH_RESULTS: { mark: '♛', tone: 'var(--lk-gold)' },
  INFORMATION: { mark: '·', tone: 'var(--lk-parchment-mute)' },
  MANA: { mark: '◆', tone: 'var(--lk-parchment-mute)', quiet: true },
  PHASE: { mark: '›', tone: 'var(--lk-parchment-mute)', quiet: true },
}
export const OTHER: Kind = { mark: '·', tone: 'var(--lk-parchment-mute)' }
// The server sends the type's enum name; older fixtures carry its caption ("Add To Stack").
const CAPTIONS: Record<string, string> = { 'ADD TO STACK': 'STACK_ADD', 'RESOLVE STACK': 'STACK_RESOLVE', 'REPLACEMENT EFFECT': 'EFFECT_REPLACED', 'MATCH RESULT': 'MATCH_RESULTS' }
export const kindOf = (type: string) => {
  const t = type.toUpperCase()
  return CAPTIONS[t] ?? t.replace(/ /g, '_')
}

type Turn = { key: number; title: string; who: string | null; events: ({ i: number; e: LogEntry } | { i: string; r: Reveal })[] }

const LOG_KEPT = 200 // the store and the server keep the last 200 entries

/** The log split at its TURN entries ("Turn 9 (Krenko AI)"); events before the first turn are the opening, or a turn
 * whose heading has scrolled off a full log. */
export function byTurn(log: LogEntry[], all: boolean, reveals: Reveal[] = []): Turn[] {
  const trimmed = log.length >= LOG_KEPT && !/^Turn 1\b/.test(log.find((e) => kindOf(e.type) === 'TURN')?.message ?? '')
  const turns: Turn[] = [{ key: -1, title: trimmed ? 'Earlier' : 'Opening', who: null, events: [] }]
  // Each reveal goes after the log entry that was newest when it came (dropped once that entry scrolls off the log).
  const after = new Map<LogEntry | null, Reveal[]>()
  for (const r of reveals) after.set(r.after, [...(after.get(r.after) ?? []), r])
  if (!trimmed) for (const r of after.get(null) ?? []) turns[0].events.push({ i: `r${r.key}`, r })
  log.forEach((e, i) => {
    const kind = kindOf(e.type)
    if (kind === 'TURN') {
      const m = /^Turn (\d+)(?: \((.+)\))?/.exec(e.message)
      turns.push({ key: i, title: m ? `Turn ${m[1]}` : e.message, who: m?.[2] ?? null, events: [] })
    } else if (all || !(KINDS[kind] ?? OTHER).quiet) {
      turns[turns.length - 1].events.push({ i, e })
    }
    for (const r of after.get(e) ?? []) turns[turns.length - 1].events.push({ i: `r${r.key}`, r })
  })
  return turns.filter((t) => t.key >= 0 || t.events.length)
}

// The engine's sentences are written for a name: "You gains 3 life."
const YOU_VERBS = /\bYou (has|is|chooses|controls|creates|discards|draws|exiles|gains|gets|loses|looks|mills|puts|receives|removes|reveals|sacrifices|scries|searches|shuffles|surveils|takes)\b/g
const youVerb = (v: string) => ({ has: 'have', is: 'are', scries: 'scry', searches: 'search' })[v] ?? v.slice(0, -1)

/** What the log says, minus engine bookkeeping: "[Zone Changer: ...]" tails (not a spell's targets, also in
 * brackets), hidden cards' ids, a creature spell's "- Creature 4 / 4", "Life: " and "39 > 35". */
export function tidy(text: string) {
  const targets = / targeting \[(.*)\]\s*$/s.exec(text)
  const said = targets
    ? `${text.slice(0, targets.index)} targeting ${targets[1].replaceAll('] [', ', ')}`
    : text.replace(/\s*\[[^\]]*\]\s*$/g, '').replace(/\(Targeting: \[\[([^\]]*)\]\]\)/g, '(Targeting: $1)').replace(/ - Creature \S+ \/ \S+$/, '')
  return said.replace(/ \(H\d+\)/g, '').replace(/^Life: /, '').replace(/(\d+) > (-?\d+)/g, '$1 → $2').replace(YOU_VERBS, (_, v: string) => `You ${youVerb(v)}`)
}
