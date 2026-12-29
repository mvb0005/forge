import { useEffect, useState } from 'react'
import { stepWords } from '../look/phase'
import type { Ask, CardDto } from '../protocol'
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

/** A prompt taken apart: what to do, then everything that only helps you do it. */
export type PromptParts = {
  instruction: string
  /** Asides that belong to the instruction: "2 more can be targeted", "Triggered by: Swamp". */
  notes?: string[]
  /** What this spell targets so far. */
  picked?: string
  card?: string
  rules?: string
}

/** Card names as the engine prints them, without their ids ("Mountain (14)"); a player's name may end the same way. */
export function bare(text: string, players: string[]) {
  return text.replace(/ \(\d+\)/g, (id, at: number) => (players.some((p) => p.endsWith(id) && text.slice(0, at + id.length).endsWith(p)) ? id : ''))
}

const DOES = /^(Select|Choose|Pay|Discard|Return|Exile|Put|Sacrifice|Tap|Untap|Reveal|Remove|Goad|You may|Who) |\?$/
const ASIDE = /\n(Triggered by: .+|Attacker: .+|Remaining mana cost .+|Crewing: .+|\(Click on your life .+\))$/
const TARGETING = / ?\(Targeting: ((?:[^()]|\([^()]*\))*)\)/g

/**
 * Forge puts the card and its rules first, then the instruction, then what's been picked. Take the instruction out.
 * Where it isn't clear which part that is, the whole message is the instruction.
 */
export function splitPrompt(message: string, players: string[] = []): PromptParts {
  const notes: string[] = []
  const picked: string[] = []
  const done = (instruction: string, rest: Partial<PromptParts> = {}): PromptParts => ({
    instruction: bare(instruction, players).trim(),
    ...(notes.length ? { notes: notes.map((n) => bare(n, players)) } : {}),
    ...(picked.length ? { picked: bare(picked.join(', '), players) } : {}),
    ...rest,
  })
  let m = message.replace(/\s+$/, '')
  const cut = (re: RegExp) => {
    const hit = m.match(re)
    if (hit) m = m.slice(0, hit.index)
    return hit?.[1]
  }

  const fight = m.match(/^(Select creatures to (?:block|attack) .+?) or select (another attacker|player\/card)[^.]*\.(.*)$/)
  if (fight) {
    notes.push(fight[2] === 'another attacker' ? 'or pick another attacker' : 'or pick another player or card to attack')
    if (fight[3].trim()) notes.push(fight[3].trim())
    return done(fight[1].replace(/ null$/, ''))
  }

  const more = cut(/\n\((\d+ more can be targeted)\)$/)
  const earlier = cut(/\nParent Targeted:\[(.*)\]$/)
  const now = cut(/\nTargeted: ?\n([^]+)$/)
  if (now) picked.push(...now.split('\n'))
  if (earlier) picked.push(earlier)
  if (more) notes.push(more)
  const aside = cut(ASIDE)
  if (aside) notes.push(aside.replace(/^\((.*)\)$/, '$1'))

  const asked = m.match(/^([^\n]+\?)\r?\n(?!\n)([^]+)$/) // "Apply replacement effect of Clone?", then its words
  if (asked) return done(asked[1], { rules: asked[2] })
  const line = m.lastIndexOf('\n')
  if (line < 0) return done(m)
  // After a blank line comes the message alone. A cost's or a choice's card text can hold blank lines of its own, so there it's the last line.
  const gap = /^.+ \(\d+\)\n - /.test(m) ? -1 : m.lastIndexOf('\n\n')
  const instruction = m.slice(gap < 0 ? line + 1 : gap + 2)
  if (!DOES.test(instruction.trim())) return done(m)

  const before = m.slice(0, gap < 0 ? line : gap)
  const named = before.match(/^(.+?) \(\d+\)(?:\s+-|\s*$)/)
  const rules = (named ? before.slice(named[0].length) : before)
    .replace(TARGETING, (_, t: string) => {
      picked.push(t.replace(/[[\]]/g, ''))
      return ''
    })
    .replace(/\s*\[(?:Zone Changer|Attacker): [^\]]*\]/g, '')
  return done(instruction, { card: named?.[1], rules: bare(rules, players).trim() || undefined })
}

/**
 * A click the engine turned down ("Bolt (12) - Cannot target this player …") takes the place of the question it was
 * an answer to, though that still stands. The refusal, if `message` is one to the question `asked`.
 */
export function refusalOf(message: string | undefined, asked: string | undefined) {
  const host = asked?.includes('\n') ? asked.match(/^.+? \(\d+\) - /)?.[0] : undefined
  return host && message?.startsWith(host) && !message.includes('\n') ? message.slice(host.length) : null
}

/** An open dialog, in the same words as its heading. */
export function askParts(ask: Ask, cards: Record<number, CardDto>, players: string[] = []): PromptParts {
  switch (ask.kind) {
    case 'ability':
      return { instruction: 'Choose what to play', card: cards[ask.cardId]?.name }
    case 'damage':
      return { instruction: `Assign ${ask.damage} combat damage`, card: cards[ask.attackerId]?.name }
    case 'amount':
      return { instruction: ask.label || `Distribute ${ask.amount}`, card: ask.sourceCardId == null ? undefined : cards[ask.sourceCardId]?.name }
    case 'confirm':
    case 'option':
      if (ask.message) return splitPrompt(ask.message, players)
  }
  const mode = ask.title.match(/ activated (.+) - (.+)$/)
  if (mode) return { instruction: mode[2], card: mode[1] }
  return { instruction: bare(ask.title, players).replace(/:?\s*$/, '') || 'Make a choice' }
}

// How the engine asks for an OK on another player's cards, whether they revealed them or you may look: what's resolving says which.
const SHOWN = /^(?:Looking at cards in|Revealing cards drawn from) +(.+?)'s? hand$/

/** "AI 3 reveals Swamp"; `names` are the cards shown, if we know them, and `yours` the text of your own spell if that's what is resolving. */
export function shownText(message: string | undefined, names: string[], yours = '') {
  const who = message?.match(SHOWN)?.[1]
  if (!who) return null
  const which = !names.length || names.length > 3 ? null : names.join(', ')
  if (/\blooks? at [^.]*\bhand\b/i.test(yours)) return `You look at ${who}’s hand${which ? `: ${which}` : ''}`
  return `${who} reveals ${which ?? (names.length ? `${names.length} cards from their hand` : 'cards from their hand')}`
}

/** What the engine is asking: an open dialog, the prompt, or who we're waiting for. `text` says it in one string, the rest takes it apart. */
export function usePrompt(): Partial<PromptParts> & { text: string; waiting: boolean; passing: string | null; stopped: string | null; head?: string; refused?: string } {
  const message = useForge((s) => s.prompt?.message)
  const stackTop = useForge((s) => (s.stack[0]?.sourceCardId != null ? s.cards[s.stack[0].sourceCardId]?.name : undefined) ?? s.stack[0]?.text)
  const waiting = useForge((s) => {
    const g = s.game
    return g?.priorityPlayerId != null && !g.localPlayerIds.includes(g.priorityPlayerId) ? (s.players[g.priorityPlayerId]?.name ?? 'opponent') : null
  })
  const ask = useForge((s) => s.ask)
  const cards = useForge((s) => (s.ask ? s.cards : null))
  const players = useForge((s) => s.players)
  const reveal = useForge((s) => s.reveal)
  const mine = useForge((s) => (s.stack[0]?.activatorId != null && s.game?.localPlayerIds.includes(s.stack[0].activatorId) ? s.stack[0].text : undefined))
  // the question a refused click was an answer to: the engine doesn't say it again
  const [question, setQuestion] = useState(message)
  const yours = useForge((s) => !!(s.buttons?.ok.enabled || s.buttons?.cancel.enabled || s.selectable.cardIds.size || s.selectable.playerIds?.size || s.ask))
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
  const rewinding = useForge((s) => !!s.undoRequest?.running)
  const over = useForge((s) => !!s.game?.gameOver)
  const refused = refusalOf(message, question)
  if (refused == null && question !== message) setQuestion(message)
  const names = Object.values(players).map((p) => p.name)
  if (over) return { text: 'The game is over', waiting: true, passing: null, stopped: null }
  if (rewinding) return { text: 'Rewinding…', waiting: true, passing: null, stopped: null }
  if (ask && cards) {
    const parts = askParts(ask, cards, names)
    return { ...parts, text: parts.instruction, waiting: false, passing: null, stopped, head: 'Your decision' }
  }
  // While a yield runs the server passes priority for you: say what you're waiting for, not the engine's yield text.
  // A real decision (targets, a discard, blocks) still shows as itself: yields never answer those.
  const passing = label != null && (!yours || !!message?.startsWith('Yielding until')) ? label : null
  if (passing) return { text: passing, waiting: true, passing, stopped: null }
  // The engine names who it waits for once, and priority moves on: go by who holds it now. A leftover priority prompt isn't a question either.
  const waitsFor = message?.match(/^Waiting for (.+?)\.\.\./)?.[1]
  const idle = !message || waitsFor != null || (!yours && waiting != null && message.startsWith('Priority:'))
  if (idle) {
    const who = waiting ?? waitsFor
    return { text: who ? `Waiting for ${who}…` : '', waiting: !yours || who != null, passing: null, stopped }
  }
  const owner = reveal?.ownerId != null ? players[reveal.ownerId]?.name : undefined
  const shown = shownText(message, reveal && message.includes(` ${owner}'`) ? reveal.cards.map((c) => c.name) : [], mine)
  if (shown) return { text: shown, waiting: !yours, passing: null, stopped, head: 'Shown to you' }
  const said = promptText(message, stackTop, { land: canKey[0] === '1', spell: canKey[1] === '1', ability: canKey[2] === '1' })
  const parts = said !== message ? { instruction: said ?? '' } : splitPrompt((refused && question) || message, names)
  // Not your move unless something is yours to press or pick; the engine can hold your priority while an AI acts.
  return { ...parts, text: refused ? `${parts.instruction} · ${refused}` : parts.instruction, refused: refused ?? undefined, waiting: !yours, passing: null, stopped }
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
