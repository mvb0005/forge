import type { PhaseName, YieldKind } from '../protocol'
import type { useForge } from '../store'

type State = ReturnType<typeof useForge.getState>
type Asked = Pick<State, 'buttons' | 'prompt' | 'combat' | 'cards' | 'game'>

// A click or key aimed at the buttons a moment ago must not answer the question that just replaced them: after
// the buttons or the prompt change, they wait this long before they take input (a bar fills meanwhile).
export const SETTLE_MS = 450
let settledAt = 0
export const settled = () => Date.now() >= settledAt
export const unsettle = () => {
  settledAt = Date.now() + SETTLE_MS
}

/** What the control plate's two buttons say, and whether Esc presses the second. */
export type PlateWords = { ok: string; cancel: string; esc: boolean }

// The engine puts other actions in Cancel's slot too (Alpha Strike, Mulligan, Auto, a choice's second option).
// Esc presses it only when it takes back or declines, or is End Turn, its shortcut at your own priority.
const escCancels = (label: string) => /^(|Cancel|Call Back|Undo( \(\d+\))?|No|Decline|End Turn)$/.test(label)

const isPriority = (message: string) => message.startsWith('Priority:')

/** You have priority, with OK to pass it. */
export const atPriority = (s: Asked) => !!s.buttons?.ok.enabled && isPriority(s.prompt?.message ?? '')

/** Cards shown to you, waiting for an OK: the engine offers End Turn in only two places, there and at priority. */
const shownToYou = (message: string, cancel: string) => cancel === 'End Turn' && message !== '' && !isPriority(message)

/** The yields with a key of their own (docs/AUTOPASS.md Q-A4); PromptBar listens for them. */
export const YIELD_KEYS: Partial<Record<string, YieldKind>> = { F2: 'turn', F3: 'nextTurn' }

/** You play here and the server can pass for you. */
export const canYield = (s: State) => s.caps.includes('autopass') && !!s.game && s.game.localPlayerIds.length > 0 && !s.game.gameOver

/** Passing with an empty stack, by the step the server says it leads to (`buttons.next`). */
const PASS: Partial<Record<PhaseName, string>> = {
  DRAW: 'Go to draw',
  MAIN1: 'Go to main 1',
  COMBAT_BEGIN: 'Go to combat',
  COMBAT_DECLARE_ATTACKERS: 'Go to attacks',
  COMBAT_DECLARE_BLOCKERS: 'Go to blocks',
  COMBAT_FIRST_STRIKE_DAMAGE: 'Go to damage',
  COMBAT_DAMAGE: 'Go to damage',
  COMBAT_END: 'End combat',
  MAIN2: 'Go to main 2',
  END_OF_TURN: 'Go to end step',
  CLEANUP: 'Go to next turn',
}

/**
 * The buttons in words for this situation, read off what the engine sent: its labels, its prompt, the combat and the
 * stack. They still press the same `ok` and `cancel`. Where that doesn't say what a button does, the engine's own label stays.
 */
export function plateWords(s: Asked & Pick<State, 'stack'>): PlateWords {
  const ok = s.buttons?.ok.label || 'OK'
  const raw = s.buttons?.cancel.label ?? ''
  const message = s.prompt?.message ?? ''
  const local = s.game?.localPlayerIds ?? []
  const plain: PlateWords = { ok, cancel: raw || 'Cancel', esc: escCancels(raw) }
  const bands = s.combat?.bands ?? []

  // Only declaring attackers has these: Alpha Strike with nothing attacking, else Call Back, and both buttons off and
  // called "Disabled" between a click and the engine's answer. They come before the prompt does, so it can't tell.
  if (raw === 'Alpha Strike' || raw === 'Call Back' || raw === 'Disabled') {
    const n = new Set(bands.flatMap((b) => b.attackerIds)).size
    if (raw === 'Alpha Strike' || (raw === 'Disabled' && !n)) return { ok: 'No attack', cancel: 'Attack with all', esc: false }
    return { ok: n ? `Attack with ${n}` : 'Attack', cancel: 'Call Back', esc: raw === 'Call Back' }
  }
  if (ok === 'Keep' && raw === 'Mulligan') return { ...plain, ok: 'Keep hand' }
  if (ok === 'Auto') return { ...plain, ok: 'Auto-pay' }
  if (ok !== 'OK') return plain

  if (/^Select (creatures to block |another attacker to declare blockers for)/.test(message)) {
    // another defender's blocks can be in the same combat
    const mine = bands.flatMap((b) => [...b.blockerIds, ...b.plannedBlockerIds]).filter((id) => local.includes(s.cards[id]?.controllerId))
    const n = new Set(mine).size
    return { ...plain, ok: n ? `Block with ${n}` : 'No blocks' }
  }
  if (raw === 'Auto' && /^Return \d+ card\(s\) to the bottom of your library/.test(message)) return { ...plain, ok: 'Done', cancel: 'Choose for me' }
  if (shownToYou(message, raw)) return { ...plain, ok: 'Got it', esc: false }
  if (atPriority(s)) {
    // End Turn passes until this turn ends, whoever's it is.
    const theirs = s.game?.activePlayerId != null && !local.includes(s.game.activePlayerId)
    const next = s.stack.length ? undefined : s.buttons?.next
    const ending = !theirs && next === 'END_OF_TURN' // OK says "End turn" itself, so Cancel can't
    const pass = ending ? 'End turn' : (next && PASS[next]) ?? 'Pass priority'
    return { ...plain, ok: s.stack.length ? 'Let it resolve' : pass, cancel: raw === 'End Turn' && (theirs || ending) ? 'Pass this turn' : plain.cancel }
  }
  if (message.startsWith('Yielding until')) return { ...plain, cancel: 'Stop passing' }
  return plain
}
