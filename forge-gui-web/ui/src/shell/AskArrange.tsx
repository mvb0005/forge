import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import type { Ask } from '../protocol'
import { useForge } from '../store'
import { EnterHint, Frame, useMinimized } from './Frame'
import { answer, Btn, CardTile, IconBtn, useDialogKeys } from './ui'

type AskOf<K extends Ask['kind']> = Extract<Ask, { kind: K }>
type Zone = 'top' | 'bottom'

// manipulateCardList: the movable cards of a pile (first = top), each put on its top or its bottom. The rest of the
// pile stays between them; the server sends only how many that is. A replay from before that has the whole pile in
// cardIds, so only the movable ones are drawn.
export function ArrangeAsk({ ask }: { ask: AskOf<'arrange'> }) {
  const minimized = useMinimized()
  const cards = useForge((s) => s.cards)
  const movable = ask.cardIds.filter((id) => ask.manipulableIds.includes(id))
  const rest = ask.rest ?? ask.cardIds.length - movable.length

  const [zones, setZones] = useState<Record<Zone, number[]>>(() =>
    ask.toBottom && !ask.toTop ? { top: [], bottom: movable } : { top: movable, bottom: [] })

  const drag = useRef<number | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const place = (id: number, zone: Zone, before: number | null) =>
    setZones((z) => {
      const next = { top: z.top.filter((x) => x !== id), bottom: z.bottom.filter((x) => x !== id) }
      const list = next[zone]
      const at = before == null ? list.length : list.indexOf(before)
      list.splice(at < 0 ? list.length : at, 0, id)
      return next
    })
  const shift = (zone: Zone, id: number, d: number) =>
    setZones((z) => {
      const list = z[zone].slice()
      const i = list.indexOf(id)
      const j = i + d
      if (j < 0 || j >= list.length) return z
      ;[list[i], list[j]] = [list[j], list[i]]
      return { ...z, [zone]: list }
    })

  const submit = () => answer(ask.id, zones)
  useDialogKeys(!minimized, submit)

  const dropProps = (zone: Zone, before: number | null) => ({
    onDragOver: (e: DragEvent) => {
      if (drag.current == null) return
      e.preventDefault()
      e.stopPropagation()
      setOver(`${zone}:${before}`)
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (drag.current != null && drag.current !== before) place(drag.current, zone, before)
      drag.current = null
      setOver(null)
    },
  })

  const tile = (zone: Zone, id: number, n: number, len: number) => {
    const card = cards[id]
    return (
      <div
        key={id}
        draggable
        onDragStart={(e) => {
          drag.current = id
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(id))
        }}
        onDragEnd={() => { drag.current = null; setOver(null) }}
        {...dropProps(zone, id)}
        className={`relative flex shrink-0 flex-col items-center gap-1 rounded-lg p-1 transition
          ${over === `${zone}:${id}` ? 'bg-accent/15 ring-2 ring-accent' : ''} cursor-grab`}
      >
        {card ? <CardTile card={card} width={112} state="idle" /> : <div className="h-[156px] w-[112px] rounded-lg bg-panel-2" />}
        <div className="flex gap-0.5">
          <IconBtn title="Earlier" disabled={n === 0} onClick={() => shift(zone, id, -1)}>←</IconBtn>
          {ask.toTop && zone !== 'top' && <IconBtn title="To top" onClick={() => place(id, 'top', null)}>⤒</IconBtn>}
          {ask.toBottom && zone !== 'bottom' && <IconBtn title="To bottom" onClick={() => place(id, 'bottom', zones.bottom[0] ?? null)}>⤓</IconBtn>}
          <IconBtn title="Later" disabled={n === len - 1} onClick={() => shift(zone, id, 1)}>→</IconBtn>
        </div>
      </div>
    )
  }

  const zone = (z: Zone, label: string, sub: ReactNode) => (
    <section
      {...dropProps(z, null)}
      className={`rounded-xl border p-3 transition ${over === `${z}:null` ? 'border-accent bg-accent/5' : 'border-line bg-panel-2/30'}`}
    >
      <div className="mb-2 flex items-baseline gap-2 px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink">{label}</span>
        <span className="text-xs text-ink-dim">{sub}</span>
      </div>
      <div className="shell-scroll flex min-h-[120px] gap-1 overflow-x-auto pb-1">
        {zones[z].map((id, n) => tile(z, id, n, zones[z].length))}
        {zones[z].length === 0 && <div className="grid flex-1 place-items-center text-sm text-ink-dim">Drop cards here</div>}
      </div>
    </section>
  )

  return (
    <Frame
      title={ask.title || 'Arrange cards'}
      size="xl"
      hint={<span className="inline-flex gap-3"><span>Drag cards or use the arrows · leftmost is first</span><EnterHint /></span>}
      footer={<Btn variant="primary" onClick={submit}>Done</Btn>}
    >
      <div className="flex flex-col gap-3">
        {(ask.toTop || !ask.toBottom) && zone('top', 'Top', 'first card ends on top')}
        {rest > 0 && <p className="px-3 text-sm text-ink-dim">{rest === 1 ? 'The other card of the pile stays' : `The other ${rest} cards of the pile stay`} in between</p>}
        {ask.toBottom && zone('bottom', 'Bottom', 'last card ends on the bottom')}
      </div>
    </Frame>
  )
}
