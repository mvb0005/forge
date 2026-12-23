// The sound side of a cue, as an interface only: nothing implements it yet (backlog 2.6, synthesised with WebAudio).
// A cue names its sound; whoever plays cues hands each one that starts to an FxAudio, if there is one.

export type SoundName =
  | 'turn' | 'yourMove' | 'choice' | 'threat' | 'playerOut' | 'gameOver' | 'milestone' | 'reveal'
  | 'pick' | 'cast' | 'activate' | 'trigger' | 'target' | 'resolve'
  | 'draw' | 'land' | 'enter' | 'token' | 'leave' | 'slide'
  | 'attack' | 'block' | 'hit'
  | 'life' | 'poison' | 'commander' | 'counter' | 'attach' | 'tap' | 'untap' | 'turnOver'

export interface FxAudio {
  /** `delay` ms from now; `count` like events at once (a swarm), which is one sound, not many. */
  play(sound: SoundName, opts: { delay: number; count: number }): void
  /** You acted, or the tab was hidden: stop what is playing and what is waiting. */
  stop(): void
}
