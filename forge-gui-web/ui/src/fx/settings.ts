import { create } from 'zustand'

// How much the table moves: a choice kept in this browser, else the system's "reduce motion". Off turns off motion,
// never information: arrows and rings are still drawn, whole.

export type Motion = 'full' | 'reduced' | 'off'
export type MotionChoice = Motion | 'system'

const KEY = 'forge.motion'
const CHOICES: MotionChoice[] = ['system', 'full', 'reduced', 'off']

function stored(): MotionChoice {
  try {
    const v = localStorage.getItem(KEY) as MotionChoice
    return CHOICES.includes(v) ? v : 'system'
  } catch {
    return 'system' // an embedded page may have no storage
  }
}

export const useFxSettings = create<{ motion: MotionChoice; setMotion: (m: MotionChoice) => void }>()((set) => ({
  motion: stored(),
  setMotion: (motion) => {
    try {
      localStorage.setItem(KEY, motion)
    } catch {
      // kept for this page only
    }
    set({ motion })
  },
}))

export function motionLevel(): Motion {
  const choice = useFxSettings.getState().motion
  if (choice !== 'system') return choice
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'reduced' : 'full'
}
