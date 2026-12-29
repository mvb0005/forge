import type { PeekProvider, PeekSection } from '../../table/peek'
import { countersOn } from '../../board/exile'
import { AlwaysLine } from '../../shell/PassMenu'
import { countLabel, countedLines } from '../counts'
import { keywordsByTier } from '../keywords'
import { statLine } from '../stats'

/** A number the engine counted for the ability beside it, as it stands now. */
const Chip = ({ children }: { children: string }) => (
  <span className="whitespace-nowrap rounded bg-accent/15 px-1.5 font-semibold text-accent">= {children}</span>
)

const tierTone = { 1: 'text-danger', 2: 'text-accent', 3: 'text-ink', 4: 'text-ink-dim' } as const

export const cardPeek: PeekProvider = {
  id: 'card',
  order: 10,
  matches: (e, ctx) => e.kind === 'card' && !!ctx.state.cards[e.id],
  sections: (e, ctx) => {
    if (e.kind !== 'card') return []
    const c = ctx.state.cards[e.id]
    if (c.hidden) return [{ key: 'card', body: <div className="text-ink-dim">{c.faceDown ? 'Face-down card' : 'Hidden card'}</div> }]
    const pt = c.power != null && c.toughness != null ? `${c.power}/${c.toughness}` : c.loyalty != null ? `Loyalty ${c.loyalty}` : c.defense != null ? `Defense ${c.defense}` : null
    const kws = keywordsByTier(c.keywords)
    const out: PeekSection[] = [
      {
        key: 'card',
        body: (
          <div className="space-y-1">
            {c.img && ctx.depth === 'inspect' && <img src={c.img} alt="" className="mb-2 w-full rounded-lg" />}
            <div className="flex items-baseline gap-2">
              <span className="flex-1 font-semibold">{c.name}</span>
              {c.manaCost && <span className="font-mono text-xs text-ink-dim">{c.manaCost}</span>}
            </div>
            <div className="flex items-baseline gap-2 text-xs text-ink-dim">
              <span className="flex-1">{c.typeLine}</span>
              {pt && <span className="font-semibold text-ink">{pt}</span>}
            </div>
          </div>
        ),
      },
    ]
    const line = statLine(c.stats)
    if (line) out.push({ key: 'stats', body: <div className="text-xs text-ink-dim">{line}</div> })
    if (kws.length)
      out.push({
        key: 'keywords',
        body: (
          <ul className="space-y-0.5 text-xs">
            {kws.map(({ key, info }) => (
              <li key={key}>
                <span className={`font-semibold ${tierTone[info.tier]}`}>{info.label}</span>
                {info.rule && <span className="text-ink-dim"> · {info.rule}</span>}
              </li>
            ))}
          </ul>
        ),
      })
    const { lines, rest } = countedLines(c.text, c.counts)
    if (c.text)
      out.push({
        key: 'text',
        body: (
          <div className="text-xs leading-relaxed">
            {lines.map(({ line, counts }, i) => (
              <p key={i} className="min-h-[1em]">
                {line}
                {counts.length > 0 && <> <Chip>{countLabel(counts)}</Chip></>}
              </p>
            ))}
          </div>
        ),
      })
    if (rest.length)
      out.push({
        key: 'counts',
        title: 'Counts now',
        body: (
          <ul className="space-y-0.5 text-xs">
            {rest.map((n, i) => (
              <li key={i}>
                <Chip>{countLabel([n])}</Chip> <span className="text-ink-dim">{n.text}</span>
              </li>
            ))}
          </ul>
        ),
      })
    const always = ctx.state.always.filter((a) => a.cardIds.includes(c.id))
    if (always.length) // the peek can't be clicked; pinned, it can
      out.push({
        key: 'always',
        body: ctx.depth === 'inspect'
          ? <div className="space-y-1">{always.map((a) => <AlwaysLine key={a.id} a={a} />)}</div>
          : <div className="text-xs text-ink-dim">{always.map((a) => <p key={a.id}>Trigger: <b className="text-ink">always {a.yes ? 'yes' : 'no'}</b></p>)}</div>,
      })
    const onIt = countersOn(c).map(([k, n]) => `${n} × ${k} counter`)
    if (ctx.depth !== 'inspect' && c.zone === 'exile' && onIt.length) out.push({ key: 'counters', title: 'Now', body: <div className="text-xs text-ink-dim">{onIt.join(' · ')}</div> })
    if (ctx.depth === 'inspect') {
      const facts = [
        c.tapped && 'Tapped',
        c.sick && 'Summoning sick',
        c.damage > 0 && `${c.damage} damage marked`,
        c.token && 'Token',
        c.commander && 'Commander',
        ...onIt,
        c.controllerId !== c.ownerId && `Owned by ${ctx.state.players[c.ownerId]?.name ?? c.ownerId}`,
      ].filter(Boolean)
      if (facts.length) out.push({ key: 'facts', title: 'Now', body: <div className="text-xs text-ink-dim">{facts.join(' · ')}</div> })
    }
    return out
  },
}
