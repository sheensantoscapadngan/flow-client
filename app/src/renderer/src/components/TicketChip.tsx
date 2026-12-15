// A card's ticket as a quiet chip: the source's icon and the ticket key, opening the ticket in the browser (only on
// that source's own https host; the main process checks). The icons are the only per-source thing in the app.
import { Ticket as TicketIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { ticketTone, type TicketRef } from '../../../shared/tickets'
import { Dot } from '../ui/badge'
import { flow } from '../api'

const ICONS: Record<string, ReactNode> = {
  linear: (
    <svg viewBox="0 0 16 16" aria-hidden className="size-3 shrink-0">
      <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3.2 9.6 6.4 12.8M3.6 6.6l5.8 5.8M5.4 4.2l6.4 6.4M8.4 3.4l4.2 4.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}

/** A source's icon, or a plain ticket for a source the app has no icon for. */
export function SourceIcon({ source }: { source: string }) {
  return <>{ICONS[source] ?? <TicketIcon className="size-3 shrink-0" aria-hidden />}</>
}

/** `inert` in a board tile: the tile opens the card, so the chip only shows. */
export function TicketChip({ ticket, inert }: { ticket: TicketRef | null | undefined; inert?: boolean }) {
  if (!ticket) return null
  const link = Boolean(ticket.url) && !inert
  const open = (e: { stopPropagation: () => void; preventDefault: () => void }) => {
    e.preventDefault()
    e.stopPropagation()
    if (ticket.url) void flow().openSourceUrl(ticket.url)
  }
  const tip = [ticket.title, ticket.state].filter(Boolean).join(' · ')
  return (
    <span
      role={link ? 'link' : undefined}
      tabIndex={link ? 0 : undefined}
      className={`ticket-chip inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-medium text-text outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/60 ${link ? 'cursor-pointer hover:bg-hover' : ''}`}
      title={tip || undefined}
      aria-label={`Ticket ${ticket.key}${tip ? `: ${tip}` : ''}`}
      data-testid="ticket-chip"
      onClick={link ? open : undefined}
      onKeyDown={link ? (e) => (e.key === 'Enter' || e.key === ' ') && open(e) : undefined}
    >
      <SourceIcon source={ticket.source} />
      {ticket.key}
      {ticketTone(ticket.state) !== 'neutral' && <Dot tone={ticketTone(ticket.state)} />}

    </span>
  )
}
