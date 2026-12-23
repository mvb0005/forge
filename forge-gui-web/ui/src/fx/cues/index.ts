import type { FxEvent, FxName } from '../events'
import { combatCues } from './combat'
import type { Cue } from './cue'
import { numberCues } from './numbers'
import { stackCues } from './stack'
import { turnCues } from './turn'
import { zoneCues } from './zones'

// The cue registry: one row per event, one file per family (docs/PLAN.md "Add a cue").
export const CUES: { [K in FxName]: Cue<K> } = { ...turnCues, ...stackCues, ...zoneCues, ...combatCues, ...numberCues }

export const cueFor = (e: FxEvent) => CUES[e.e] as Cue
