import { describe, expect, it } from 'vitest'
import type { PhaseName } from '../protocol'
import { plateWords } from './plate'

type S = Parameters<typeof plateWords>[0]
const PRIORITY = 'Priority: You\nTurn: 8\nPhase: Main\nStack: Empty'
const band = (attackerIds: number[], blockerIds: number[] = [], plannedBlockerIds: number[] = []) => ({ attackerIds, blockerIds, plannedBlockerIds, defender: null })

/** The engine's two labels and prompt, on your turn with an empty stack unless told otherwise. */
const words = (ok: string, cancel: string, message: string | null, more: { stack?: number; active?: number; phase?: PhaseName; next?: PhaseName; bands?: ReturnType<typeof band>[]; okOn?: boolean } = {}) =>
  plateWords({
    buttons: { ok: { label: ok, enabled: more.okOn ?? true }, cancel: { label: cancel, enabled: true }, focusOk: true, next: more.next },
    prompt: message == null ? null : { playerId: 1, message, cardId: null },
    game: { activePlayerId: more.active ?? 1, phase: more.phase ?? 'MAIN1', localPlayerIds: [1] },
    stack: Array.from({ length: more.stack ?? 0 }, (_, id) => ({ id })),
    combat: more.bands ? { bands: more.bands } : null,
    cards: { 20: { controllerId: 1 }, 21: { controllerId: 1 }, 30: { controllerId: 3 } },
  } as unknown as S)

describe('what the buttons say', () => {
  it('priority: pass it, or let the top of the stack resolve', () => {
    expect(words('OK', 'End Turn', PRIORITY)).toEqual({ ok: 'Pass priority', cancel: 'End Turn', esc: true })
    expect(words('OK', 'End Turn', PRIORITY, { stack: 2 })).toEqual({ ok: 'Let it resolve', cancel: 'End Turn', esc: true })
    expect(words('OK', 'Undo (2)', PRIORITY)).toEqual({ ok: 'Pass priority', cancel: 'Undo (2)', esc: true })
  })

  it('on someone else’s turn End Turn passes until it is over', () => {
    expect(words('OK', 'End Turn', PRIORITY, { active: 2 })).toEqual({ ok: 'Pass priority', cancel: 'Pass this turn', esc: true })
  })

  const PHASES: PhaseName[] = ['UNTAP', 'UPKEEP', 'DRAW', 'MAIN1', 'COMBAT_BEGIN', 'COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS',
    'COMBAT_FIRST_STRIKE_DAMAGE', 'COMBAT_DAMAGE', 'COMBAT_END', 'MAIN2', 'END_OF_TURN', 'CLEANUP']

  it.each(PHASES)('priority in %s, when the server doesn’t say where a pass leads: the same words whoever’s turn it is, and with a stack it resolves', (phase) => {
    for (const [active, cancel] of [[1, 'End Turn'], [2, 'Pass this turn']] as const) {
      expect(words('OK', 'End Turn', PRIORITY, { phase, active })).toEqual({ ok: 'Pass priority', cancel, esc: true })
      expect(words('OK', 'End Turn', PRIORITY, { phase, active, stack: 1 })).toEqual({ ok: 'Let it resolve', cancel, esc: true })
    }
  })

  // [the step you're in, the one the server says comes next, on your turn, on theirs]
  it.each<[PhaseName, PhaseName, string, string]>([
    ['UPKEEP', 'DRAW', 'Go to draw', 'Go to draw'],
    ['DRAW', 'MAIN1', 'Go to main 1', 'Go to main 1'],
    ['MAIN1', 'COMBAT_BEGIN', 'Go to combat', 'Go to combat'],
    ['COMBAT_BEGIN', 'COMBAT_DECLARE_ATTACKERS', 'Go to attacks', 'Go to attacks'],
    ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_DECLARE_BLOCKERS', 'Go to blocks', 'Go to blocks'],
    ['COMBAT_DECLARE_ATTACKERS', 'COMBAT_END', 'End combat', 'End combat'], // nobody attacked
    ['COMBAT_DECLARE_BLOCKERS', 'COMBAT_FIRST_STRIKE_DAMAGE', 'Go to damage', 'Go to damage'],
    ['COMBAT_FIRST_STRIKE_DAMAGE', 'COMBAT_DAMAGE', 'Go to damage', 'Go to damage'],
    ['COMBAT_DAMAGE', 'COMBAT_END', 'End combat', 'End combat'],
    ['COMBAT_END', 'MAIN2', 'Go to main 2', 'Go to main 2'],
    ['COMBAT_END', 'COMBAT_BEGIN', 'Go to combat', 'Go to combat'], // an extra combat
    ['MAIN2', 'END_OF_TURN', 'End turn', 'Go to end step'],
    ['MAIN2', 'COMBAT_BEGIN', 'Go to combat', 'Go to combat'], // an extra combat
    ['END_OF_TURN', 'CLEANUP', 'Go to next turn', 'Go to next turn'],
  ])('priority in %s, going to %s: OK says so, and still resolves a stack', (phase, next, yours, theirs) => {
    // where OK says "End turn", Cancel says what it does otherwise: it passes until the turn is over
    const cancel = yours === 'End turn' ? 'Pass this turn' : 'End Turn'
    expect(words('OK', 'End Turn', PRIORITY, { phase, next })).toEqual({ ok: yours, cancel, esc: true })
    expect(words('OK', 'End Turn', PRIORITY, { phase, next, active: 2 })).toEqual({ ok: theirs, cancel: 'Pass this turn', esc: true })
    expect(words('OK', 'Undo (2)', PRIORITY, { phase, next })).toEqual({ ok: yours, cancel: 'Undo (2)', esc: true })
    expect(words('OK', 'End Turn', PRIORITY, { phase, next, stack: 1 })).toEqual({ ok: 'Let it resolve', cancel: 'End Turn', esc: true })
    expect(words('OK', 'End Turn', PRIORITY, { phase, next, stack: 1, active: 2 })).toEqual({ ok: 'Let it resolve', cancel: 'Pass this turn', esc: true })
  })

  it('attackers: none, or how many, a band’s members each', () => {
    const m = 'Select creatures to attack AI 1 or select player/card you wish to attack.'
    expect(words('OK', 'Alpha Strike', m)).toEqual({ ok: 'No attack', cancel: 'Attack with all', esc: false })
    expect(words('OK', 'Call Back', m, { bands: [band([10, 11]), band([12])] })).toEqual({ ok: 'Attack with 3', cancel: 'Call Back', esc: true })
    expect(words('OK', 'Call Back', m)).toMatchObject({ ok: 'Attack' })
  })

  it('attackers: the buttons come before the prompt, so the last prompt doesn’t name them', () => {
    expect(words('OK', 'Alpha Strike', PRIORITY).ok).toBe('No attack')
  })

  it('attackers: keeps its words while the engine takes a click, when both buttons are "Disabled"', () => {
    expect(words('Disabled', 'Disabled', PRIORITY, { okOn: false })).toEqual({ ok: 'No attack', cancel: 'Attack with all', esc: false })
    expect(words('Disabled', 'Disabled', PRIORITY, { okOn: false, bands: [band([10])] })).toEqual({ ok: 'Attack with 1', cancel: 'Call Back', esc: false })
  })

  it('blocks: none, or how many creatures of yours, each once', () => {
    const first = 'Select creatures to block Bear (4) or select another attacker to declare blockers for.'
    expect(words('OK', 'Cancel', first, { bands: [band([10])] }).ok).toBe('No blocks')
    expect(words('OK', 'Cancel', first, { bands: [band([10], [], [20, 21]), band([11], [20])] }).ok).toBe('Block with 2')
    expect(words('OK', 'Cancel', 'Select another attacker to declare blockers for.', { bands: [band([10], [21])] }).ok).toBe('Block with 1')
  })

  it('blocks: another defender’s blockers aren’t yours', () => {
    expect(words('OK', 'Cancel', 'Select another attacker to declare blockers for.', { bands: [band([10], [30], [30])] }).ok).toBe('No blocks')
  })

  it('opening hands', () => {
    expect(words('Keep', 'Mulligan', 'Do you want to keep your hand?')).toEqual({ ok: 'Keep hand', cancel: 'Mulligan', esc: false })
    expect(words('OK', 'Auto', 'Return 2 card(s) to the bottom of your library')).toEqual({ ok: 'Done', cancel: 'Choose for me', esc: false })
  })

  it.each(['Looking at cards in AI 1\'s hand', 'Ann reveals the drawn card in their hand'])('cards shown to you: "%s" is seen, and Esc doesn’t end the turn', (message) => {
    expect(words('OK', 'End Turn', message)).toEqual({ ok: 'Got it', cancel: 'End Turn', esc: false })
  })

  it('paying, and stopping a yield', () => {
    expect(words('Auto', 'Cancel', 'Shock (3)\nPay Mana Cost: {R}')).toEqual({ ok: 'Auto-pay', cancel: 'Cancel', esc: true })
    expect(words('OK', 'Cancel', 'Yielding until end of turn.\nYou may cancel this yield to take an action.', { okOn: false }).cancel).toBe('Stop passing')
  })

  it('keeps the engine’s labels where they already say it, or where nothing does', () => {
    expect(words('Yes', 'No', 'Pay 2 life?')).toEqual({ ok: 'Yes', cancel: 'No', esc: true })
    expect(words('OK', 'Cancel', 'Shock (3) - Select any target')).toEqual({ ok: 'OK', cancel: 'Cancel', esc: true })
    expect(words('OK', 'Cancel', 'Waiting for Ann...', { okOn: false })).toEqual({ ok: 'OK', cancel: 'Cancel', esc: true })
    expect(words('OK', 'End Turn', PRIORITY, { okOn: false }).ok).toBe('OK')
    expect(words('', '', null)).toEqual({ ok: 'OK', cancel: 'Cancel', esc: true })
  })
})
