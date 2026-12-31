// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/conversation.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: Flow's tokens; the scroll button is
// a "Jump to latest" pill; the download button and the AI SDK message types are left out; the footer is marked.
import { ArrowDown } from 'lucide-react'
import { useEffect, useRef, type ComponentProps } from 'react'
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom'
import { cn } from '../ui/cn'

/** The scrolling transcript: follows new content unless the person scrolled up. */
export const Conversation = ({ className, ...props }: ComponentProps<typeof StickToBottom>) => (
  <StickToBottom className={cn('relative min-h-0 flex-1 overflow-y-hidden', className)} initial="instant" resize="smooth" role="log" {...props} />
)

export const ConversationContent = ({ className, ...props }: ComponentProps<typeof StickToBottom.Content>) => (
  <StickToBottom.Content className={cn('flex flex-col gap-4 px-5 py-5', className)} {...props} />
)

export const ConversationEmptyState = ({ className, title, description, children, ...props }: ComponentProps<'div'> & { title?: string; description?: string }) => (
  <div className={cn('flex flex-1 flex-col items-center justify-center gap-1 p-8 text-center', className)} {...props}>
    {children ?? (
      <>
        {title && <p className="m-0 text-[13px] font-medium text-text">{title}</p>}
        {description && <p className="m-0 max-w-[420px] text-[12px] text-muted">{description}</p>}
      </>
    )}
  </div>
)

/**
 * Below the transcript, inside the Conversation: when it grows (attachments, queued messages, a longer message) the
 * transcript's end stays in view, as long as the person was at the end. The transcript fades out just above it.
 */
export const ConversationFooter = ({ className, ...props }: ComponentProps<'div'>) => {
  const { scrollRef } = useStickToBottomContext()
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const footer = el.current
    if (!footer) return
    let last = footer.offsetHeight
    const ro = new ResizeObserver(() => {
      const grew = footer.offsetHeight - last
      last = footer.offsetHeight
      const view = scrollRef.current
      // The viewport just lost `grew` pixels at its bottom; if the end was in view before, keep it there.
      if (view && grew > 0 && view.scrollHeight - view.scrollTop - view.clientHeight <= grew + 80) view.scrollTop = view.scrollHeight
    })
    ro.observe(footer)
    return () => ro.disconnect()
  }, [scrollRef])
  return (
    // Marked, so what sits above a conversation knows how much of it shows (ui/room.tsx conversationRoom).
    <div ref={el} data-conversation-footer="" className={cn('relative shrink-0 bg-[var(--chat-bg,var(--surface))] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-gradient-to-t before:from-[var(--chat-bg,var(--surface))] before:to-transparent', className)} {...props} />
  )
}

/** Shown only when the person has scrolled away from the end; it floats just above the footer it is placed in. */
export const ConversationScrollButton = ({ className, ...props }: ComponentProps<'button'>) => {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext()
  return (
    !isAtBottom && (
      <button
        type="button"
        className={cn(
          'absolute bottom-full left-1/2 z-10 mb-2 inline-flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3 text-[12px] text-text shadow-sm transition-colors duration-150 hover:bg-surface-2 [&_svg]:size-3.5',
          className
        )}
        onClick={() => void scrollToBottom()}
        data-testid="jump-latest"
        {...props}
      >
        <ArrowDown /> Jump to latest
      </button>
    )
  )
}
