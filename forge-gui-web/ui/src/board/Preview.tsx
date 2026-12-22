import { useRef } from 'react'
import { COLUMN_GAP, columnHeights, TIMELINE_MIN } from './column'
import { CombatStrip, Dock, Status } from './Dock'
import { Timeline } from './Timeline'
import { useSize } from './useSize'

/** The right-hand column: the timeline (the last combat under it), the turn and your move in the middle, and the stack (the dock) at the foot. */
export function SidePanel() {
  const ref = useRef<HTMLDivElement>(null)
  const { H } = useSize(ref)
  const { short, status, stack } = columnHeights(H)
  return (
    <div ref={ref} className="lk-text flex h-full min-h-0 flex-col px-4 py-4" style={{ gap: COLUMN_GAP, background: 'linear-gradient(90deg, #120e0a, #0d0a07)', boxShadow: 'inset 1px 0 0 var(--lk-metal-line)', color: 'var(--lk-parchment)' }}>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden" style={{ margin: -2, padding: 2 }}>
        <div data-timeline="" className="flex flex-1 flex-col" style={{ minHeight: TIMELINE_MIN }}>
          <Timeline short={short} />
        </div>
        <CombatStrip short={short} />
      </div>
      <Status height={status} short={short} />
      <Dock height={stack} />
    </div>
  )
}
