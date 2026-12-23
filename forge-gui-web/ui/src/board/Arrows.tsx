import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { aiming, aimsOf, castingFrom, fightLines, type Aim, type FightLine } from '../fx/aims'
import { betweenRows, curve, outOfColumn, type Box, type Path } from '../fx/arrowPath'
import { CUES } from '../fx/cues'
import { asked, stackEvents } from '../fx/derive'
import { stage, type Stage } from '../fx/play'
import { DECORATED, freshClock, schedule } from '../fx/schedule'
import { motionLevel, useFxSettings } from '../fx/settings'
import { findEntity, locator } from '../fx/where'
import type { EntityRef } from '../protocol'
import { useForge, type ForgeState } from '../store'
import type { LayoutResult } from '../table/contract'
import { useBoardUi } from './uiStore'

export { findEntity }

type Kind = 'target' | 'attack' | 'block'
type Line = { key: string; d: string; from: string; kind: Kind; stackId?: number; pointed?: boolean }
type Ring = { key: string; box: Box; stackId?: number; threat: boolean; pointed?: boolean }
type Targets = { lines: Line[]; rings: Ring[] }
/** What a resolved item aimed at, for the rest of its MIN_SHOWN_MS. */
type Leaving = Targets & { key: string; until: number; ms: number }

const COLORS = { target: 'var(--lk-ember-text)', attack: 'var(--lk-ember)', block: 'var(--lk-steel)' }

/** Long enough to be read: an item that resolves sooner leaves its arrows behind, fading, until then. Your next click or key ends it. */
export const MIN_SHOWN_MS = 650

const same = <T,>(next: T) => (prev: T) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
const point = (p: { x: number; y: number }) => `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`

/**
 * What aims at what, over the whole table: what you're casting at what you pick or point at, the stack at its targets
 * with a ring around each, and the combat. Which arrows there are comes from the store at once (fx/aims.ts), so none
 * waits for the cards to land and none outlives what it is about. Combat arrows alone are placed when cards have landed
 * (uiStore.settled). It sits over the cards and under the buttons, their menu, zone viewers and dialogs.
 */
export function Arrows({ rootRef, layout }: { rootRef: RefObject<HTMLDivElement | null>; layout?: LayoutResult }) {
  const hs = useBoardUi((s) => s.hoverStackId)
  const settled = useBoardUi((s) => s.settled)
  const replaying = useBoardUi((s) => s.replaying)
  const stack = useForge((s) => s.stack)
  const combat = useForge((s) => s.combat)
  const prompt = useForge((s) => s.prompt)
  const highlighted = useForge((s) => s.highlighted)
  const selectable = useForge((s) => s.selectable)
  const casting = useForge(castingFrom)
  useFxSettings((s) => s.motion)
  const motion = replaying ? 'off' : motionLevel() // a replay's seeks would play as if they had just happened
  const pointed = usePointed(rootRef, layout, selectable, aiming(prompt?.message))

  const aims = useMemo(() => {
    const { game, cards } = useForge.getState() // read, not followed: every card change would come through here
    return aimsOf({ game, cards, stack, prompt, highlighted, selectable }, pointed, casting)
  }, [stack, prompt, highlighted, selectable, pointed, casting])
  const fights = useMemo(() => {
    const s = useForge.getState()
    return fightLines(combat, s.game?.localPlayerIds[0], (p, attacker) => stands(layout, attacker, `engage:${p}`), (id) => s.cards[id]?.controllerId)
  }, [combat, layout])

  const [targets, setTargets] = useState<Targets>({ lines: [], rings: [] })
  const [fighting, setFighting] = useState<Line[]>([])
  const [leaving, setLeaving] = useState<Leaving[]>([])
  const shown = useRef(new Map<string, { since: number; aim: Aim; line?: Line; ring?: Ring }>())

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const next: Targets = { lines: [], rings: [] }
    const before = shown.current
    const now = performance.now()
    if (aims.length || before.size) {
      const where = locator(root, layout)
      const kept = new Map<string, { since: number; aim: Aim; line?: Line; ring?: Ring }>()
      for (const aim of aims) {
        const { key, stackId, threat, pointed: maybe } = aim
        const from = where(aim.from)
        const to = where(aim.to)
        const ring = to ? { key, box: to, stackId, threat, pointed: maybe } : undefined
        const p = from && to && pathOf(aim, from, to)
        const line = p ? { key, d: p.d, from: point(p.from), kind: 'target' as const, stackId, pointed: maybe } : undefined
        if (ring) next.rings.push(ring)
        if (line) next.lines.push(line)
        kept.set(key, { since: before.get(key)?.since ?? now, aim, line, ring })
      }
      const gone: Leaving[] = []
      for (const [key, x] of before) {
        const ms = MIN_SHOWN_MS - (now - x.since)
        if (kept.has(key) || x.aim.stackId == null || ms <= 0 || motion === 'off' || !x.line) continue
        const to = where(x.aim.to)
        if (to && JSON.stringify(to) !== JSON.stringify(x.ring?.box)) continue // what it aimed at moved
        gone.push({ key, until: now + ms, ms, lines: [x.line], rings: x.ring ? [x.ring] : [] })
      }
      if (gone.length) setLeaving((l) => [...l.filter((g) => !gone.some((x) => x.key === g.key)), ...gone])
      shown.current = kept
    }
    setTargets(same(next))
  }, [rootRef, aims, layout, settled, motion])

  // Never while the cards fly: the first arrow and any new place for one wait until they've landed.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const out = new Map<string, Line>()
    const where = fights.length ? locator(root, layout) : null
    for (const f of fights) {
      const from = where!(`card:${f.from}`)
      const to = where!(`${f.to.kind}:${f.to.id}`)
      const key = fightKey(f)
      if (!from || !to || (from.x === to.x && from.y === to.y)) continue
      // Cards of one group stand in one place: one arrow for all of them.
      const place = `${f.kind}:${from.x},${from.y}>${to.x},${to.y}`
      if (!out.has(place)) out.set(place, { key, d: curve(from, to, f.kind === 'attack' ? 0.12 : 0), from: '', kind: f.kind })
    }
    setFighting(same([...out.values()]))
  }, [rootRef, settled])

  useEffect(() => {
    if (!leaving.length) return
    const timers = leaving.map((g) => setTimeout(() => setLeaving((l) => l.filter((x) => x !== g)), Math.max(0, g.until - performance.now())))
    return () => timers.forEach(clearTimeout)
  }, [leaving])

  const host = useRef<HTMLDivElement>(null)
  const cues = useRef<Stage | null>(null)
  useEffect(() => {
    // You act: whatever is still playing jumps to its end.
    const skip = () => {
      cues.current?.clear()
      setLeaving((l) => (l.length ? [] : l))
    }
    window.addEventListener('pointerdown', skip, true)
    window.addEventListener('keydown', skip, true)
    return () => {
      window.removeEventListener('pointerdown', skip, true)
      window.removeEventListener('keydown', skip, true)
    }
  }, [])

  // Something new on the stack: its row comes in, and a trigger's source flashes. After the arrows have measured the row.
  const had = useRef(stack)
  const clock = useRef(freshClock())
  useLayoutEffect(() => {
    const before = had.current
    had.current = stack
    const root = rootRef.current
    if (before === stack || !root || !host.current) return
    const s = useForge.getState()
    const news = stackEvents(before, stack, s).filter((e) => CUES[e.e].live && e.e !== 'targeted')
    if (!news.length) return
    const plan = schedule(news, { now: performance.now(), motion, hidden: document.hidden, acting: asked(s), yielding: !!s.autopass.yield }, clock.current)
    clock.current = plan.clock
    cues.current ??= stage(host.current)
    cues.current.play(plan.shots, locator(root, layout), (at) => findEntity(root, at))
  }, [rootRef, stack])

  const wanted = new Set(fights.map(fightKey))
  const live = [...targets.lines.filter((l) => aims.some((a) => a.key === l.key)), ...fighting.filter((l) => wanted.has(l.key))]
  const rings = targets.rings.filter((r) => aims.some((a) => a.key === r.key))
  const fading = leaving.filter((g) => !aims.some((a) => a.key === g.key))
  const dim = (stackId?: number) => hs != null && hs !== stackId
  return (
    <div ref={host} data-arrows="" data-motion={motion} className="pointer-events-none absolute inset-0 overflow-hidden" style={{ zIndex: 21 }}>
      {(live.length > 0 || rings.length > 0 || fading.length > 0) && (
        <svg className="absolute inset-0 h-full w-full overflow-visible">
          <defs>
            {(['target', 'attack', 'block'] as const).map((k) => (
              <marker key={k} id={`ah-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill={COLORS[k]} />
              </marker>
            ))}
          </defs>
          {uniqueRings(rings).map((r) => <TargetRing key={r.key} r={r} dim={dim(r.stackId)} />)}
          {live.map((l, i) => <ArrowLine key={l.key} l={l} dim={dim(l.stackId)} emph={hs != null && hs === l.stackId} draws={l.kind === 'target' && !l.pointed && i < DECORATED} />)}
          {fading.map((g) => (
            <g key={`gone ${g.key}`} data-leaving="" className="fx-leaving" style={{ animationDuration: `${Math.round(g.ms)}ms` }}>
              {g.rings.map((r) => <TargetRing key={r.key} r={r} dim={false} />)}
              {g.lines.map((l) => <Strokes key={l.key} l={l} emph={false} />)}
            </g>
          ))}
        </svg>
      )}
    </div>
  )
}

function stands(layout: LayoutResult | undefined, card: number, region: string): boolean {
  const r = layout?.regions[region]
  const p = layout?.placements.get(card)
  return !!r && !!p && p.x + p.w / 2 > r.x && p.x + p.w / 2 < r.x + r.w && p.y >= r.y - p.w && p.y < r.y + r.h
}

const fightKey = (f: FightLine) => `${f.kind} ${f.from}>${f.to.kind}:${f.to.id}`

function pathOf(aim: Aim, from: Box, to: Box): Path {
  if (aim.from.startsWith('card:')) {
    const d = curve(from, to, 0.22)
    const [x, y] = d.slice(1).split(/[, ]/).map(Number)
    return { d, from: { x, y }, hull: [] }
  }
  return aim.to.startsWith('stack:') ? betweenRows(from, to) : outOfColumn(from, to, aim.to.startsWith('player:'))
}

/** One ring for each thing aimed at, however many aim at it; a threat's colour wins. */
function uniqueRings(rings: Ring[]): Ring[] {
  const at = new Map<string, Ring>()
  for (const r of rings) {
    const k = `${r.box.x},${r.box.y},${r.box.w}`
    const was = at.get(k)
    if (!was || (r.threat && !was.threat) || (was.pointed && !r.pointed)) at.set(k, r)
  }
  return [...at.values()]
}

function TargetRing({ r, dim }: { r: Ring; dim: boolean }) {
  const { x, y, w, h } = r.box
  const color = r.threat ? COLORS.attack : COLORS.target
  const rect = { x: x - 4, y: y - 4, width: w + 8, height: h + 8, rx: 9, fill: 'none' }
  return (
    <g data-ring={r.threat ? 'threat' : r.pointed ? 'pointed' : 'target'} className="fx-close" style={{ opacity: dim ? 0.18 : r.pointed ? 0.75 : 1 }}>
      <rect {...rect} stroke="rgb(0 0 0 / 0.55)" strokeWidth={5.5} />
      <rect {...rect} stroke={color} strokeWidth={2.5} strokeDasharray={r.pointed ? '7 5' : undefined} />
    </g>
  )
}

function ArrowLine({ l, dim, emph, draws }: { l: Line; dim: boolean; emph: boolean; draws: boolean }) {
  return (
    <g className={draws ? 'fx-draw' : undefined} style={{ opacity: dim ? 0.18 : l.pointed ? 0.75 : 1, transition: 'opacity 150ms', transformOrigin: l.from || undefined }}>
      <Strokes l={l} emph={emph} />
    </g>
  )
}

function Strokes({ l, emph }: { l: Line; emph: boolean }) {
  return (
    <>
      <path d={l.d} fill="none" stroke="rgb(0 0 0 / 0.55)" strokeWidth={emph ? 7 : 5.5} strokeLinecap="round" />
      <path
        d={l.d}
        fill="none"
        stroke={COLORS[l.kind]}
        strokeWidth={emph ? 4 : l.kind === 'block' ? 2.5 : 3}
        strokeLinecap="round"
        strokeDasharray={l.kind === 'block' ? '1 6' : l.pointed ? '7 6' : undefined}
        markerEnd={`url(#ah-${l.kind})`}
      />
    </>
  )
}

/** While you choose targets: the legal card or seat under the pointer. */
function usePointed(rootRef: RefObject<HTMLDivElement | null>, layout: LayoutResult | undefined, selectable: ForgeState['selectable'], on: boolean): EntityRef | null {
  const [at, setAt] = useState<EntityRef | null>(null)
  const active = on && selectable.cardIds.size + (selectable.playerIds?.size ?? 0) > 0
  useEffect(() => {
    const root = rootRef.current
    if (!active || !root) return
    const find = (e: PointerEvent): EntityRef | null => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-entity^="card:"], [data-entity^="player:"]')
      if (el?.dataset.entity?.startsWith('player:')) return legal('player', [Number(el.dataset.entity.slice(7))])
      if (el) return legal('card', (el.dataset.ids ?? el.dataset.entity!.slice(5)).split(' ').map(Number))
      if (!layout) return null
      const o = root.getBoundingClientRect()
      const inside = [...(selectable.playerIds ?? [])].filter((id) => {
        const r = layout.regions[`seat:${id}`]
        const [x, y] = [e.clientX - o.left, e.clientY - o.top]
        return r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
      })
      return legal('player', inside)
    }
    const legal = (kind: EntityRef['kind'], ids: number[]): EntityRef | null => {
      const id = ids.find((x) => (kind === 'card' ? selectable.cardIds : selectable.playerIds)?.has(x))
      return id == null ? null : { kind, id }
    }
    const over = (e: PointerEvent) => {
      const next = find(e)
      setAt((was) => (was?.kind === next?.kind && was?.id === next?.id ? was : next))
    }
    const out = () => setAt(null)
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerleave', out)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerleave', out)
    }
  }, [rootRef, layout, selectable, active])
  if (!active || !at) return null
  return (at.kind === 'card' ? selectable.cardIds : selectable.playerIds)?.has(at.id) ? at : null
}
