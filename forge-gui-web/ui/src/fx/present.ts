import type { ServerMessage } from '../protocol'
import type { ForgeState } from '../store'
import type { FxAudio } from './audio'
import { asked, derive, type FxState } from './derive'
import type { FxName } from './events'
import type { Stage } from './play'
import { freshClock, schedule, type Shot } from './schedule'
import { motionLevel, type Motion } from './settings'
import type { Where } from './where'

// The one way in for a message whose news should be seen and heard: apply it at once, then tell what changed. Whoever
// seeks, indexes a replay or loads a fixture calls the store's apply instead, and stays silent.

export type Presenter = { present: (m: ServerMessage) => void; skip: () => void }

export function presenter(o: {
  read: () => FxState & Pick<ForgeState, 'apply'>
  stage: Stage
  where: () => Where
  element?: (at: Shot['at'][number]) => Element | null
  audio?: FxAudio
  motion?: () => Motion
  /** Which cues play here; all by default. */
  plays?: (name: FxName) => boolean
  now?: () => number
  frame?: (f: () => void) => void
}): Presenter {
  const now = o.now ?? (() => performance.now())
  const frame = o.frame ?? ((f) => requestAnimationFrame(f))
  let clock = freshClock()
  let turnStage = 0 // bumped by skip(): cues still waiting for their frame are dropped
  const tell = (before: FxState, m: ServerMessage) => {
    const after = o.read()
    const events = derive(before, m, after).filter((e) => o.plays?.(e.e) ?? true)
    if (!events.length) return
    const acting = asked(after)
    const planned = schedule(events, { now: now(), motion: (o.motion ?? motionLevel)(), hidden: document.hidden, acting, yielding: !!after.autopass.yield }, clock)
    clock = planned.clock
    if (!planned.shots.length) return
    // What leaves is told where it was: the card layer hasn't drawn the new table yet.
    const old = o.where()
    const gone = new Map(planned.shots.filter((s) => s.name === 'left').flatMap((s) => s.at).map((at) => [at, old(at)]))
    const mine = turnStage
    frame(() => {
      if (mine !== turnStage) return
      const where = o.where()
      o.stage.play(planned.shots, (at) => gone.get(at) ?? where(at), o.element)
      for (const s of planned.shots) if (s.sound) o.audio?.play(s.sound, { delay: s.start, count: s.count })
    })
  }
  return {
    present(m) {
      const before = o.read()
      before.apply(m)
      try {
        tell(before, m)
      } catch (err) {
        console.error('fx', m.t, err) // the game goes on without the cue
      }
    },
    skip() {
      turnStage++
      clock = freshClock()
      o.stage.clear()
      o.audio?.stop()
    },
  }
}
