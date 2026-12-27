// Notices a socket that is dead though the browser still calls it open: the laptop slept, the network changed. TCP can
// take minutes to say so, and until then clicks go nowhere. When it has been quiet for too long this asks the server
// for a pong (PROTOCOL.md "Telemetry"), and calls `dead` if nothing at all comes back.
const TICK_MS = 5000
const QUIET_MS = 25_000 // telemetry.ts pings every 20 s, and its answers count
const ANSWER_MS = 4000
const LATE_MS = 3000 // a timer this late: the machine slept, or the page was frozen
// At most one ping per this long, so with telemetry's own a seat stays under the server's 30 a minute.
const SPACING_MS = 3000
const FIRST_ID = 1_000_000 // telemetry.ts counts its own from 1

export type Heartbeat = { heard: () => void; check: () => void; stop: () => void }

/** `sentAt`: when the player last sent something (Date.now()), which should have been answered. */
export function heartbeat(ws: Pick<WebSocket, 'send'>, sentAt: () => number, dead: () => void): Heartbeat {
  // Date.now(), because performance.now() stands still while some machines sleep.
  let heardAt = Date.now()
  let tickAt = heardAt
  let asked: ReturnType<typeof setTimeout> | undefined
  let id = FIRST_ID
  const quiet = () => Math.abs(Date.now() - heardAt)

  const ask = () => {
    const at = Date.now()
    asked = setTimeout(() => {
      asked = undefined
      // The page itself was stopped meanwhile: an answer may be waiting to be read.
      if (Date.now() - at > ANSWER_MS + LATE_MS) ask()
      else dead()
    }, ANSWER_MS)
    try {
      ws.send(JSON.stringify({ t: 'ping', id: id++ }))
    } catch {
      // closing already: its close event follows
    }
  }
  const check = () => {
    if (asked === undefined && quiet() >= SPACING_MS) ask()
  }
  const ticking = setInterval(() => {
    const slept = Math.abs(Date.now() - tickAt) > TICK_MS + LATE_MS
    tickAt = Date.now()
    if (slept || quiet() >= QUIET_MS || (sentAt() > heardAt && Date.now() - sentAt() >= SPACING_MS)) check()
  }, TICK_MS)

  return {
    heard: () => {
      heardAt = Date.now()
      clearTimeout(asked)
      asked = undefined
    },
    check,
    stop: () => {
      clearInterval(ticking)
      clearTimeout(asked)
    },
  }
}
