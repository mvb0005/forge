import { useLayoutEffect, useState, type RefObject } from 'react'
import { curve, type Box } from '../fx/arrowPath'
import type { EntityRef } from '../protocol'
import { useForge } from '../store'
import { useBoardUi } from './uiStore'

type Arrow = { key: string; d: string; kind: 'target' | 'attack' | 'block'; dim: boolean; emph: boolean }

const COLORS = { target: 'var(--lk-ember-text)', attack: 'var(--lk-ember)', block: 'var(--lk-steel)' }

/** The live table object, never a command-zone ghost, a log mention, or a faded copy. */
export function findEntity(root: HTMLElement, ref: EntityRef | string): Element | null {
  if (typeof ref === 'string') return root.querySelector(`[data-entity="${ref}"]:not([data-ghost])`)
  if (ref.kind === 'player') return root.querySelector(`[data-entity="player:${ref.id}"]:not([data-ghost])`)
  const live = `[data-entity="card:${ref.id}"]:not([data-ghost])`
  const onTable = root.querySelectorAll(`[data-card-layer] ${live}`)
  for (const el of onTable) {
    if ((el as HTMLElement).style.opacity === '0') continue
    return el
  }
  return root.querySelector(live) ?? root.querySelector(`[data-ids~="${ref.id}"]:not([data-ghost])`)
}

/**
 * SVG layer over the whole table: stack targets and combat. Elements are found by data attributes.
 * It measures only once cards have landed (uiStore.settled), never while the card layer animates.
 */
export function Arrows({ rootRef }: { rootRef: RefObject<HTMLDivElement | null> }) {
  const hs = useBoardUi((s) => s.hoverStackId)
  const settled = useBoardUi((s) => s.settled)
  const [arrows, setArrows] = useState<Arrow[]>([])

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const { stack, combat, game } = useForge.getState()
    const me = game?.localPlayerIds[0]
    const base = root.getBoundingClientRect()
    const rect = (el: Element): Box => {
      const r = el.getBoundingClientRect()
      return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }
    }
    const out: Arrow[] = []
    const seen = new Set<string>()
    const add = (from: Element | null, to: Element | null, kind: Arrow['kind'], dim: boolean, emph: boolean, bend: number) => {
      if (!from || !to || from === to) return
      const key = `${kind}:${(from as HTMLElement).dataset.ids ?? (from as HTMLElement).dataset.entity}>${(to as HTMLElement).dataset.ids ?? (to as HTMLElement).dataset.entity}`
      if (seen.has(key)) return
      seen.add(key)
      out.push({ key, d: curve(rect(from), rect(to), bend), kind, dim, emph })
    }
    for (const item of stack) {
      const from = findEntity(root, `stack:${item.id}`)
      for (const t of item.targets) add(from, findEntity(root, t), 'target', hs != null && hs !== item.id, hs === item.id, 0.22)
    }
    for (const band of combat?.bands ?? []) {
      const attackers = band.attackerIds.map((id) => findEntity(root, { kind: 'card', id }))
      // An attack on you is told by its lane and block slot; arrows only for attacks elsewhere.
      if (band.defender && !(band.defender.kind === 'player' && band.defender.id === me)) {
        const def = findEntity(root, band.defender)
        for (const a of attackers) add(a, def, 'attack', hs != null, false, 0.12)
      }
      for (const b of new Set([...band.blockerIds, ...band.plannedBlockerIds])) {
        for (const a of attackers) add(findEntity(root, { kind: 'card', id: b }), a, 'block', hs != null, false, 0)
      }
    }
    setArrows((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out))
  }, [rootRef, hs, settled])

  if (!arrows.length) return null
  return (
    <svg className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible">
      <defs>
        {(['target', 'attack', 'block'] as const).map((k) => (
          <marker key={k} id={`ah-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={COLORS[k]} />
          </marker>
        ))}
      </defs>
      {arrows.map((a) => (
        <g key={a.key} style={{ opacity: a.dim ? 0.18 : 1, transition: 'opacity 150ms' }}>
          <path d={a.d} fill="none" stroke="rgb(0 0 0 / 0.55)" strokeWidth={a.emph ? 7 : 5.5} strokeLinecap="round" />
          <path
            d={a.d}
            fill="none"
            stroke={COLORS[a.kind]}
            strokeWidth={a.emph ? 4 : a.kind === 'block' ? 2.5 : 3}
            strokeLinecap="round"
            strokeDasharray={a.kind === 'block' ? '1 6' : undefined}
            markerEnd={`url(#ah-${a.kind})`}
          />
        </g>
      ))}
    </svg>
  )
}
