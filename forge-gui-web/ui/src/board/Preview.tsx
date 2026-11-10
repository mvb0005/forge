import { CombatStrip, Dock, Status } from './Dock'
import { Timeline } from './Timeline'

/** The right-hand column: the timeline (the last combat under it), the turn and your move in the middle, and the stack (the dock) the bottom half. */
export function SidePanel() {
  return (
    <div className="lk-text flex h-full min-h-0 flex-col gap-2 px-4 py-4" style={{ background: 'linear-gradient(90deg, #120e0a, #0d0a07)', boxShadow: 'inset 1px 0 0 var(--lk-metal-line)', color: 'var(--lk-parchment)' }}>
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <Timeline />
        <CombatStrip />
      </div>
      <Status />
      <Dock />
    </div>
  )
}
