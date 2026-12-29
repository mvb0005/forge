import { useLayoutEffect, useRef } from 'react'

// What is open over the table, and its keys: Esc closes the topmost thing and does nothing else, and only with nothing
// open does it reach the prompt (No, Cancel, End Turn). Space and Enter stay out of the prompt while a menu or a dialog
// is open. A key held down past that is still the old one, not an answer to the prompt that follows.

type Open = { z: number; close: () => void; keys: boolean }

let open: Open[] = [] // in the order they opened
let held: string | null = null
let listening = false

const top = () => open.reduce<Open | undefined>((t, o) => (t && t.z > o.z ? t : o), undefined)

const typing = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement

function onKey(e: KeyboardEvent) {
  const stop = () => {
    e.preventDefault()
    e.stopPropagation()
  }
  if (e.repeat && e.key === held) return stop()
  held = null
  if (e.key === 'Escape') {
    const t = top()
    if (!t) return
    held = e.key
    stop()
    t.close()
  } else if ((e.key === 'Enter' || (e.key === ' ' && !typing(e.target))) && open.some((o) => o.keys)) held = e.key
}

/**
 * Esc calls `close` while this is open and nothing is over it. z: as it's drawn, over the others. keys: a menu or a
 * dialog, which has Space and Enter too.
 */
export function useOverlay(isOpen: boolean, z: number, close: (() => void) | undefined, keys = false) {
  const ref = useRef(close)
  useLayoutEffect(() => {
    ref.current = close
  })
  useLayoutEffect(() => {
    if (!isOpen) return
    if (!listening) {
      listening = true
      window.addEventListener('keydown', onKey, true) // capture: before the table's own keys
    }
    const o = { z, close: () => ref.current?.(), keys }
    open.push(o)
    return () => {
      open = open.filter((x) => x !== o)
    }
  }, [isOpen, z, keys])
}

/** Space or Enter here isn't for the prompt: a menu or dialog is open, or the focus is on a button of something open. */
export const overlayTakes = (e: KeyboardEvent) =>
  open.some((o) => o.keys)
  || (e.target instanceof Element && !!e.target.closest('button')?.closest('[role=dialog], [data-zone-viewer], [data-facts], [data-reveal]'))
