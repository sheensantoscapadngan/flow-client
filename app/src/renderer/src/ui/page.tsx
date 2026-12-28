// The page frame: its title and actions live in the window's 40px top bar (drawn by the shell), the body scrolls below.
import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { cn } from './cn'

export const TopBarSlot = createContext<HTMLElement | null>(null)

/**
 * The page's title and actions, rendered into the top bar; `back` puts the page it came from before the title. `crumb`:
 * the page has its own heading (a change's name), so the title here is only where you are, not a second h1.
 */
export function PageHeader({ title, back, crumb, onTitle, beside, children }: {
  title: ReactNode
  back?: { label: string; onClick: () => void }
  crumb?: boolean
  /** The page is out of sight (the browser pane covers it): a click on the title brings it back. */
  onTitle?: () => void
  /** A control right after the title: what shows or hides a part of the page (the list of chats). */
  beside?: ReactNode
  children?: ReactNode
}) {
  const Title = crumb ? 'div' : 'h1'
  const slot = useContext(TopBarSlot)
  const content = (
    <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="page-header">
      {back && (
        <>
          <button
            className="flex-none rounded-md px-1.5 py-0.5 -ml-1.5 text-[13px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [-webkit-app-region:no-drag]"
            onClick={back.onClick} data-testid="back"
          >
            {back.label}
          </button>
          <ChevronRight className="size-3.5 flex-none text-faint" aria-hidden />
        </>
      )}
      {onTitle ? (
        <button type="button" onClick={onTitle} title="Show the details" data-testid="title-show-card"
          className="-ml-1.5 min-w-0 truncate rounded-md px-1.5 py-0.5 text-left text-[13px] font-medium text-text outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 [-webkit-app-region:no-drag]">
          {title}
        </button>
      ) : <Title className="min-w-0 truncate text-[13px] font-medium text-text">{title}</Title>}
      {beside && <div className="flex flex-none items-center [-webkit-app-region:no-drag]">{beside}</div>}
      <span className="flex-1" />
      {/* The actions keep their size: the title gives way first, so a button is never cut at the window's edge. */}
      <div className="flex flex-none items-center gap-1.5 whitespace-nowrap [-webkit-app-region:no-drag]">{children}</div>
    </div>
  )
  return slot ? createPortal(content, slot) : content
}

/** A page body: padded, optionally narrow. */
export function Page({ narrow, className, children, ...rest }: { narrow?: boolean; className?: string; children: ReactNode } & Record<string, unknown>) {
  return (
    <div className={cn('px-6 pb-10 pt-4', narrow && 'mx-auto max-w-[880px]', className)} {...rest}>
      {children}
    </div>
  )
}
