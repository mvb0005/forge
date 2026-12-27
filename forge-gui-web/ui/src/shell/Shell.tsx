import { useEffect, useState, type ReactNode } from 'react'
import { goBack, inLobby, listenForVoice } from '../discord'
import { heartbeat, type Heartbeat } from '../heartbeat'
import { sentAt, setSocket } from '../net'
import type { PongMessage, ServerMessage } from '../protocol'
import { useForge } from '../store'
import { applied, errorSeen, helloReceived, pongReceived, socketClosed, socketDropped, socketOpened } from '../telemetry'
import { GameOverModal, MilestoneBanner, Toasts } from './Global'
import '@fontsource/spectral/latin-700.css'
import './landing.css'

type Link = 'connecting' | 'open' | 'retrying' | 'noSeat' | 'replaced' | 'over'

const FIRST_RETRY_MS = 500
const LAST_RETRY_MS = 8000
const OPEN_WITHIN_MS = 10_000
const SLOW_OPEN_MS = 1500 // an attempt older than this when the network comes back was lost with the old one
const OPEN_AFTER_WAKE_MS = 3000 // and a younger one gets this long
const SEAT_REPLACED = 4001
const NO_SEAT = 4004

/**
 * The seat ticket the tracker put on the link (?ticket=). Kept for this tab and this table's path
 * (/play/table/<match id>/) so a refresh keeps the seat, and taken off the address bar so it isn't shared by accident.
 */
function ticketKey() {
  return `forge.ticket:${location.pathname.replace(/[^/]*$/, '')}`
}

function saveTicket(ticket: string) {
  try {
    sessionStorage.setItem(ticketKey(), ticket)
  } catch {
    // sessionStorage unavailable
  }
}

function seatTicket() {
  const url = new URL(location.href)
  const fromUrl = url.searchParams.get('ticket')
  const key = ticketKey()
  try {
    if (fromUrl) {
      sessionStorage.setItem(key, fromUrl)
      url.searchParams.delete('ticket')
      history.replaceState(null, '', url.pathname + url.search + url.hash)
      return fromUrl
    }
    return sessionStorage.getItem(key)
  } catch {
    return fromUrl
  }
}

/** The router answers a table that has closed (or a sign-in that ran out) with a redirect; a blip answers nothing. */
async function pageRedirects(): Promise<boolean> {
  try {
    return (await fetch(location.pathname, { method: 'HEAD', redirect: 'manual', cache: 'no-store' })).type === 'opaqueredirect'
  } catch {
    return false
  }
}

// Owns the WebSocket: connect, feed the store, reconnect with backoff.
function useConnection() {
  const [link, setLink] = useState<Link>('connecting')
  const [retryIn, setRetryIn] = useState(0)
  const [note, setNote] = useState('')
  const [gone, setGone] = useState(false)
  useEffect(() => {
    let disposed = false
    let ws: WebSocket | null = null // the current one: events from any other are too late to matter
    let beat: Heartbeat | undefined
    let timer: ReturnType<typeof setTimeout> | undefined // to the next attempt, or to giving up on this one
    let waiting = false // for the next attempt
    let trying = 0 // since when this attempt is on its way (Date.now()), 0 when none is
    let failed = 0 // attempts in a row
    let delay = FIRST_RETRY_MS
    // Once the match is over, a closed socket is the table closing (a table pod exits after its game), not a blip.
    let over = false
    const { apply, setConnected, clearAsk } = useForge.getState()
    let ticket = seatTicket()

    const connect = () => {
      if (disposed) return
      waiting = false
      if (!ticket) {
        setLink('noSeat')
        return
      }
      setLink('connecting')
      // The socket sits beside the page, wherever the table is mounted (/play/table/<id>/ws, or /ws in development).
      const dir = location.pathname.replace(/[^/]*$/, '')
      const mine = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${dir}ws?ticket=${encodeURIComponent(ticket)}`)
      ws = mine
      trying = Date.now()
      timer = setTimeout(lost, OPEN_WITHIN_MS)
      mine.onopen = () => {
        if (disposed || ws !== mine) return
        clearTimeout(timer)
        trying = 0
        failed = 0
        delay = FIRST_RETRY_MS
        setGone(false)
        setSocket(mine)
        socketOpened(mine)
        setConnected(true)
        setLink('open')
      }
      mine.onmessage = (e) => {
        if (disposed || ws !== mine) return
        beat?.heard()
        let m: ServerMessage | PongMessage
        try {
          m = JSON.parse(e.data)
        } catch {
          console.warn('bad frame', e.data)
          return
        }
        if (m.t === 'pong') {
          pongReceived(m.id)
          return
        }
        if (m.t === 'hello' && m.ticket) {
          ticket = m.ticket
          saveTicket(m.ticket)
        }
        if (m.t === 'gameOver' || m.t === 'ended') over = true
        try {
          apply(m)
        } catch (err) {
          console.error('failed to apply', m, err)
          errorSeen(err)
        }
        // Not for spectators: they share one allowance of pings, so an unanswered one says nothing.
        if (m.t === 'hello' && !beat && m.seat !== -1 && m.caps?.includes('telemetry')) beat = heartbeat(mine, () => sentAt, lost)
        if (m.t === 'hello') helloReceived(m.caps)
        else applied(m, useForge.getState().game?.turn)
      }
      mine.onclose = (ev) => {
        if (!disposed && ws === mine) closed(ev.code, ev.reason)
      }
    }

    const closed = (code: number, reason: string) => {
      ws = null
      trying = 0
      clearTimeout(timer)
      beat?.stop()
      beat = undefined
      setSocket(null)
      setConnected(false)
      socketClosed(code)
      clearAsk() // the server re-sends the open ask after reconnecting
      setNote(reason)
      if (code === NO_SEAT) {
        setLink('noSeat')
        return
      }
      if (code === SEAT_REPLACED) {
        setLink('replaced')
        return
      }
      if (over) {
        setLink('over')
        return
      }
      setLink('retrying')
      setRetryIn(delay)
      waiting = true
      timer = setTimeout(connect, delay)
      delay = Math.min(delay * 2, LAST_RETRY_MS)
      if (++failed > 3) void pageRedirects().then((yes) => { if (yes && !disposed && failed) setGone(true) })
    }

    // This socket is no use, whatever the browser thinks. Its own close event may take long, and is ignored.
    const lost = () => {
      const dead = ws
      closed(1006, '')
      dead?.close()
    }

    // The network or the player is back: don't sit out the wait, and don't trust a socket that says it is open.
    const wake = () => {
      if (document.visibilityState === 'hidden') return
      if (trying && Date.now() - trying > SLOW_OPEN_MS) lost()
      if (waiting) {
        clearTimeout(timer)
        delay = FIRST_RETRY_MS
        connect()
      } else if (trying) {
        clearTimeout(timer)
        delay = FIRST_RETRY_MS
        timer = setTimeout(lost, OPEN_AFTER_WAKE_MS)
      } else {
        beat?.check()
      }
    }
    // Every page load ends with a pageshow too; only one out of the back/forward cache is a return.
    const shown = (e: PageTransitionEvent) => { if (e.persisted) wake() }
    window.addEventListener('online', wake)
    window.addEventListener('pageshow', shown)
    document.addEventListener('visibilitychange', wake)
    // A tick later, so React's development double mount (StrictMode) cancels the first attempt before it opens a
    // socket: two sockets for one seat raced, and the later one took the seat ("Opened in another window").
    timer = setTimeout(connect, 0)
    return () => {
      disposed = true
      clearTimeout(timer)
      beat?.stop()
      window.removeEventListener('online', wake)
      window.removeEventListener('pageshow', shown)
      document.removeEventListener('visibilitychange', wake)
      setSocket(null)
      socketDropped()
      ws?.close()
    }
  }, [])
  return { link, retryIn, note, gone }
}

export function Shell({ match }: { match: ReactNode }) {
  const { link, retryIn, note, gone } = useConnection()
  useEffect(() => {
    void listenForVoice()
  }, [])
  const inMatch = useForge((s) => s.inMatch)
  const ended = useForge((s) => s.ended)
  const closed = link === 'noSeat' || link === 'replaced'
  return (
    <>
      {closed ? <SeatClosed link={link} note={note} />
        : inMatch ? <div className="fixed inset-0">{match}</div>
        : ended || link === 'over' ? <Ended summary={ended?.summary ?? null} />
        : <Splash link={link} />}
      {link !== 'open' && link !== 'over' && !closed && inMatch && <LinkBadge link={link} retryIn={retryIn} gone={gone} />}
      <MilestoneBanner />
      <Toasts />
      <GameOverModal />
    </>
  )
}

/** Back to wherever the game was started from: the tracker's play page, or this server's root in development. */
function BackLink() {
  const back = useForge((s) => s.returnUrl)
  return back || inLobby
    ? <p style={{ marginTop: 16 }}><a href={back ?? undefined} onClick={(e) => { if (inLobby) { e.preventDefault(); goBack(back) } }}>{inLobby ? 'Back to the lobby' : 'Back to the tracker'}</a></p>
    : null
}

function SeatClosed({ link, note }: { link: 'noSeat' | 'replaced'; note: string }) {
  const title = link === 'replaced' ? 'Opened in another window' : 'No seat here'
  const fallback = link === 'replaced'
    ? 'This window was closed because your seat connected from another window. One window plays at a time.'
    : 'This link has no seat at the game running here. Start or join a game from the tracker.'
  return (
    <div className="tk">
      <div className="tk-center">
        <div>
          <h1>{title}</h1>
          <p>{note || fallback}</p>
          <BackLink />
        </div>
      </div>
    </div>
  )
}

function Ended({ summary }: { summary: string | null }) {
  return (
    <div className="tk">
      <div className="tk-center">
        <div>
          <h1>Game over</h1>
          <p>{summary || 'This game has ended.'}</p>
          <BackLink />
        </div>
      </div>
    </div>
  )
}

function LinkBadge({ link, retryIn, gone }: { link: Link; retryIn: number; gone: boolean }) {
  return (
    <div className="shell-in fixed left-1/2 top-3 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-danger/50 bg-panel px-4 py-1.5 text-xs shadow-lg">
      <span className={`h-2 w-2 rounded-full ${link === 'connecting' ? 'animate-pulse bg-target' : 'bg-danger'}`} />
      {gone ? <>This table may have closed. <button type="button" className="underline" onClick={() => location.reload()}>Reload the page</button></>
        : link === 'connecting' ? 'Reconnecting…' : `Disconnected · retrying in ${Math.round(retryIn / 100) / 10}s`}
    </div>
  )
}

function Splash({ link }: { link: Link }) {
  return (
    <div className="tk">
      <div className="tk-center">
        <div>
          <h1>Play</h1>
          <p><span className={`tk-dot${link === 'retrying' ? ' bad' : ''}`} />{link === 'retrying' ? 'The game server is unreachable. Retrying…' : 'Connecting to the game server…'}</p>
        </div>
      </div>
    </div>
  )
}
