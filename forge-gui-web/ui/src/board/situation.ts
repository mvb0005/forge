import { useEffect, useState } from 'react'
import { stepWords } from '../look/phase'
import { liveThreat, useForge } from '../store'

/** How long priority has to stay with a player before it shows as theirs: passes go around faster than this. */
export const PRIORITY_SETTLE_MS = 500

/**
 * Who is holding priority now, for display: a player once priority has stayed with them PRIORITY_SETTLE_MS,
 * so a round of passes (or your own pass-until skipping steps) doesn't flicker from seat to seat. Nobody
 * while you're answering something else (a discard, a choice): the engine still names a player then.
 */
export function useHolder(): number | null {
  const prio = useForge((s) => s.game?.priorityPlayerId ?? null)
  const elsewhere = useForge((s) => {
    const id = s.game?.priorityPlayerId
    const asked = !!(s.buttons?.ok.enabled || s.buttons?.cancel.enabled || s.selectable.cardIds.size || s.selectable.playerIds?.size || s.ask)
    return asked && (id == null || !s.game?.localPlayerIds.includes(id))
  })
  const [settled, setSettled] = useState<number | null>(null)
  useEffect(() => {
    setSettled(null)
    if (prio == null) return
    const t = setTimeout(() => setSettled(prio), PRIORITY_SETTLE_MS)
    return () => clearTimeout(t)
  }, [prio])
  return elsewhere || settled !== prio ? null : prio
}

// Forge's pass-priority prompt is a status dump ("Priority: You / Turn: 8 / ... / Stack: Empty"); say what it means instead.
// The engine asks the commander question (CR 903.9a) in the rule's own words; say it as a question.
const COMMAND_ZONE = /^(.+?): If a commander is in a graveyard or in exile .* its owner may put it into the command zone\.?$/s

// What the engine says you could play now (its `playable` cards): a land, a spell, an ability on the battlefield.
export type CanPlay = { land: boolean; spell: boolean; ability: boolean }

export function promptText(message: string | undefined, stackTop: string | undefined, can: CanPlay) {
  const cmd = message?.match(COMMAND_ZONE)
  if (cmd) return `Move ${cmd[1]} to the command zone?`
  if (!message?.startsWith('Priority:')) return message
  const options = [can.land && 'play a land', can.spell && 'cast a spell', can.ability && 'use an ability'].filter((o): o is string => !!o)
  // asked anyway (it threatens your board): OK says you saw it
  if (stackTop) return options.length ? `Respond to ${stackTop}, or pass to let it resolve` : `Nothing to respond to ${stackTop} with: OK to let it resolve`
  if (!options.length) return 'Nothing to play: pass'
  const said = options.length === 1 ? `${options[0]} or pass` : `${options.join(', ')}, or pass`
  return said[0].toUpperCase() + said.slice(1)
}

/** What the engine is asking: the prompt, or who we're waiting for. */
export function usePrompt() {
  const message = useForge((s) => s.prompt?.message)
  const stackTop = useForge((s) => (s.stack[0]?.sourceCardId != null ? s.cards[s.stack[0].sourceCardId]?.name : undefined) ?? s.stack[0]?.text)
  const waiting = useForge((s) => {
    const g = s.game
    return g?.priorityPlayerId != null && !g.localPlayerIds.includes(g.priorityPlayerId) ? (s.players[g.priorityPlayerId]?.name ?? 'opponent') : null
  })
  const yours = useForge((s) => !!(s.buttons?.ok.enabled || s.buttons?.cancel.enabled || s.selectable.cardIds.size || s.selectable.playerIds?.size))
  // one string, so the selector's answer compares equal while nothing changes
  const canKey = useForge((s) => {
    let land = false, spell = false, ability = false
    for (const id of s.playable) {
      const c = s.cards[id]
      if (!c) continue
      if (c.zone === 'battlefield') ability = true
      else if (/\bLand\b/.test(c.typeLine)) land = true
      else spell = true
    }
    return `${+land}${+spell}${+ability}`
  })
  const label = useForge((s) => s.autopass.yield?.label ?? null)
  const stopped = useForge((s) => s.autopass.stopped)
  const asked = promptText(message, stackTop, { land: canKey[0] === '1', spell: canKey[1] === '1', ability: canKey[2] === '1' })
  // While a yield runs the server passes priority for you: say what you're waiting for, not the engine's yield text.
  // A real decision (targets, a discard, blocks) still shows as itself: yields never answer those.
  const passing = label != null && (!yours || !!message?.startsWith('Yielding until')) ? label : null
  if (passing) return { text: passing, waiting: true, passing, stopped: null }
  // Not your move unless something is yours to press or pick; the engine can hold your priority while an AI acts.
  return { text: asked || (waiting ? `Waiting for ${waiting}…` : ''), waiting: !yours, passing: null, stopped }
}

/** What the top of the stack does to you, in a line ("Wrath of God would take 6 of your permanents"); null if nothing. */
export function threatLine(source: string, cards: number, targeting: string | null) {
  if (cards > 0) return `${source} would take ${cards === 1 ? 'one of your permanents' : `${cards} of your permanents`}`
  return targeting ? `${source} targets ${targeting}` : null
}

export function useThreatLine() {
  return useForge((s) => {
    const t = liveThreat(s)
    if (!t) return null
    const top = s.stack[0]
    const source = (top.sourceCardId != null ? s.cards[top.sourceCardId]?.name : undefined) ?? 'It'
    return threatLine(source, t.cardIds.size, t.targeting)
  })
}

/** Whole seconds until the server passes priority for you, ticking; null when it isn't timing you. */
export function useRespondCountdown() {
  const respondBy = useForge((s) => s.respondBy)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (respondBy == null) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(id)
  }, [respondBy])
  return respondBy == null ? null : Math.max(0, Math.ceil((respondBy - now) / 1000))
}

export function usePhaseLine() {
  const turn = useForge((s) => s.game?.turn ?? 0)
  const phase = useForge((s) => s.game?.phase ?? null)
  const activeId = useForge((s) => s.game?.activePlayerId ?? null)
  const me = useForge((s) => (activeId != null && s.game?.localPlayerIds.includes(activeId) ? true : false))
  const name = useForge((s) => (activeId == null ? '' : s.players[activeId]?.name ?? ''))
  const step = stepWords(phase)
  const who = !name ? 'Opening' : me ? 'Your turn' : `${name}'s turn`
  return { who: turn > 0 ? `${who} · ${turn}` : who, step, phase }
}

/** An ability's text without its "Source - " prefix, and the "(Targeting: …)" Forge appends, split off. */
export function abilityText(full: string, sourceName?: string): { text: string; targeting: string } {
  const named = sourceName && full.startsWith(`${sourceName} - `) ? full.slice(sourceName.length + 3) : full
  const m = named.match(/\s*\(Targeting:\s*([^)]*)\)\s*$/)
  return m ? { text: named.slice(0, m.index), targeting: m[1].trim() } : { text: named, targeting: '' }
}
