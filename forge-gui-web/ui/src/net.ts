import type { ClientMessage } from './protocol'
import { useForge } from './store'
import { clicked } from './telemetry'

// The WebSocket connection. Owned by the shell; components only call send().
let socket: WebSocket | null = null
/** Date.now() when the player last sent something. */
export let sentAt = 0
let tap: ((m: ClientMessage) => void) | null = null

// What still goes out while an undo rewinds the game. Anything else would be about the game as it was: the server
// drops it, and so does send() (PROTOCOL.md `undo`).
const WHILE_REWINDING = new Set<ClientMessage['t']>(['concede', 'holdPriority', 'undoPoints', 'undoAnswer', 'undoWithdraw'])

// Returns false when the message was not sent (not connected, or the game is being rewound).
export function send(m: ClientMessage): boolean {
  if (useForge.getState().undoRequest?.running && !WHILE_REWINDING.has(m.t)) return false
  if (tap) {
    tap(m)
    return true
  }
  if (socket?.readyState === WebSocket.OPEN) {
    clicked(m.t)
    sentAt = Date.now()
    socket.send(JSON.stringify(m))
    return true
  }
  console.warn('not connected, dropped', m)
  return false
}

export function setSocket(ws: WebSocket | null) {
  socket = ws
}

// Dev fixtures only: route every outgoing message to fn instead of the socket.
export function setSendTap(fn: ((m: ClientMessage) => void) | null) {
  tap = fn
}
