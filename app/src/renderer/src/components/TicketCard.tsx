// A ticket as a compact card (design.md sections 14, 15): the source's icon and key, the title, state, assignee,
// priority and labels, and its description (the first lines in New card, rendered in full on the card). The key and
// the title open the ticket on the source's own host; the main process checks.
import { X } from 'lucide-react'
import { useState } from 'react'
import { ticketTone, type Ticket, type TicketRef } from '../../../shared/tickets'
import { flow } from '../api'
import { Dot } from '../ui/badge'
import { cn } from '../ui/cn'
import { Markdown } from './Markdown'
import { ExternalMark } from './PrChip'
import { SourceIcon } from './TicketChip'

/** The first few lines of a Markdown description as plain text. */
export function plainLines(text: string, lines = 3): string {
  return text.split('\n').map((l) => l.replace(/^#+\s*|^[-*>]\s+|[*_`]+/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').trim())
    .filter(Boolean).slice(0, lines).join(' ')
}

/** A person's picture through the app (flow-file://avatar), or their initials when there is none or it fails. */
export function Avatar({ src, name, size = 16 }: { src: string | null | undefined; name: string; size?: number }) {
  const [failed, setFailed] = useState(false)
  // One letter at 16 px: two are clipped where avatars overlap.
  const initials = name.split(/[\s._-]+/).map((w) => w[0]).join('').slice(0, size < 20 ? 1 : 2).toUpperCase()
  return src && !failed ? (
    <img src={`flow-file://avatar/?u=${encodeURIComponent(src)}`} onError={() => setFailed(true)} alt="" width={size} height={size} className="flex-none rounded-full bg-surface-2 object-cover" style={{ width: size, height: size }} draggable={false} />
  ) : (
    <span aria-hidden className="inline-flex flex-none items-center justify-center rounded-full bg-surface-2 text-[9px] font-medium text-muted" style={{ width: size, height: size }}>{initials}</span>
  )
}

export function TicketCard({ ticket, full, onRemove, className }: {
  ticket: Ticket | (TicketRef & Partial<Ticket>)
  /** On the card: the whole description, rendered. In New card: its first lines. */
  full?: boolean
  onRemove?: () => void
  className?: string
}) {
  const open = () => ticket.url && void flow().openSourceUrl(ticket.url)
  const meta = [
    ticket.state && (
      <span key="state" className="inline-flex items-center gap-1.5" data-testid="ticket-state">
        {ticket.stateColor ? <span aria-hidden className="inline-block size-1.5 flex-none rounded-full" style={{ background: ticket.stateColor }} /> : <Dot tone={ticketTone(ticket.state)} />}
        {ticket.state}
      </span>
    ),
    ticket.assignee && (
      <span key="who" className="inline-flex items-center gap-1.5" data-testid="ticket-assignee"><Avatar src={ticket.assigneeAvatar} name={ticket.assignee} size={14} />{ticket.assignee}</span>
    ),
    ticket.priority && <span key="priority" data-testid="ticket-priority">{ticket.priority}</span>,
    ticket.team && <span key="team">{ticket.team}</span>
  ].filter(Boolean)
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-2.5', className)} data-testid="ticket-card">
      <div className="flex min-w-0 items-center gap-2">
        <SourceIcon source={ticket.source} />
        <span className="flex-none font-mono text-[11px] text-muted">{ticket.key}</span>
        {ticket.url ? (
          <button type="button" onClick={open} title={`Open ${ticket.key}`} data-testid="ticket-open"
            className="group/t inline-flex min-w-0 cursor-pointer items-center gap-1.5 truncate text-left font-medium text-text hover:underline">
            <span className="truncate">{ticket.title ?? ticket.key}</span>
            <ExternalMark />
          </button>
        ) : (
          <span className="min-w-0 truncate font-medium">{ticket.title ?? ticket.key}</span>
        )}
        <span className="flex-1" />
        {onRemove && (
          <button type="button" onClick={onRemove} aria-label="Remove the ticket" title="Remove" data-testid="ticket-remove"
            className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded text-faint hover:bg-hover hover:text-text [&_svg]:size-3.5">
            <X />
          </button>
        )}
      </div>
      {(meta.length > 0 || (ticket.labels?.length ?? 0) > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
          {meta}
          {ticket.labels?.map((l) => (
            <span key={l} className="inline-flex h-[18px] items-center gap-1 rounded-full border border-border px-1.5 text-[11px]" data-testid="ticket-label">
              {ticket.labelColors?.[l] && <span aria-hidden className="inline-block size-1.5 rounded-full" style={{ background: ticket.labelColors[l] }} />}
              {l}
            </span>
          ))}
        </div>
      )}
      {ticket.description && (full ? (
        <div className="mt-1 min-w-0 text-[13px]" data-testid="ticket-description"><Markdown text={ticket.description} /></div>
      ) : (
        <p className="m-0 line-clamp-2 text-[12px] text-muted" data-testid="ticket-description">{plainLines(ticket.description)}</p>
      ))}
    </div>
  )
}
