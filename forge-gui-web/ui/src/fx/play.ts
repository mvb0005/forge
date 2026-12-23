import type { Box } from './arrowPath'
import type { Shot } from './schedule'
import './fx.css'

// Draws shots over the table with the browser's own animations: no React, transform and opacity only, and a fixed
// pool of elements.

/** Decorations on screen at once; more than this and the newest are left out. */
export const POOL = 40
const OUT = 'cubic-bezier(.2,.7,.2,1)'

const RISE = 18

const frames: Partial<Record<Shot['look'], Keyframe[]>> = {
  ring: [{ transform: 'scale(1.15)', opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 0 }],
  flash: [{ opacity: 0 }, { opacity: 0.7, offset: 0.3 }, { opacity: 0 }],
  number: [{ transform: `translateY(${RISE / 2}px)`, opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.2 }, { transform: `translateY(-${RISE}px)`, opacity: 0 }],
  label: [{ transform: 'scale(.8)', opacity: 0 }, { transform: 'none', opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }],
}
const POP: Keyframe[] = [{ transform: 'scale(.92)' }, { transform: 'none' }]

export type Stage = {
  play: (shots: Shot[], where: (at: Shot['at'][number]) => Box | null, element?: (at: Shot['at'][number]) => Element | null) => void
  /** Everything jumps to its end at once. */
  clear: () => void
}

/** `host` covers the table (the boxes' origin is its corner). `rate` slows everything down on /?fx. */
export function stage(host: HTMLElement, rate = 1): Stage {
  const pool: HTMLElement[] = []
  const running = new Set<Animation>()
  const free = () => {
    const el = pool.find((x) => x.hidden)
    if (el) return el
    if (pool.length >= POOL) return null
    const made = document.createElement('div')
    made.hidden = true
    host.appendChild(made)
    pool.push(made)
    return made
  }
  const run = (el: Element, kf: Keyframe[], s: Shot, done?: () => void) => {
    const a = el.animate(s.still ? [{ opacity: 1 }, { opacity: 1 }] : kf, { duration: s.ms / rate, delay: s.start / rate, easing: OUT, fill: 'backwards' })
    running.add(a)
    a.onfinish = a.oncancel = () => {
      running.delete(a)
      done?.()
    }
  }
  const put = (s: Shot, look: 'ring' | 'flash' | 'number' | 'label', b: Box) => {
    const el = free()
    if (!el) return
    el.className = `fx-shot fx-${look} fx-${s.tone ?? 'gold'}`
    el.textContent = s.text ?? ''
    Object.assign(el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` })
    el.hidden = false
    run(el, frames[look]!, s, () => (el.hidden = true))
  }
  return {
    play(shots, where, element) {
      if (!host.animate) return
      for (const s of shots) {
        if (!s.ms || s.look === 'none' || s.look === 'arrow') continue
        const boxes = s.at.map(where)
        if (s.look === 'label') {
          const all = boxes.filter((b): b is Box => !!b)
          if (all.length) put(s, 'label', around(all))
          continue
        }
        s.at.forEach((at, i) => {
          const b = boxes[i]
          if (!b) return
          if (s.look !== 'pop') return put(s, s.look as 'ring', b)
          const el = at.startsWith('stack:') ? element?.(at) : null
          if (el && !s.still) run(el, POP, s)
          put(s, 'flash', b)
        })
      }
    },
    clear() {
      for (const a of [...running]) a.cancel()
    },
  }
}

function around(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
}
