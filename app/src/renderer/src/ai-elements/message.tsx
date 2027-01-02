// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/message.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: Flow's tokens; links open through
// the app (web pages in the browser, `#flow/<panel>/<id>` in the card; in a chat, web pages and the chat's own files
// beside it, and its images inline: components/ChatFiles.tsx); only the code plugin; branches, tooltips and the AI SDK
// message types are left out.
import { code } from '@streamdown/code'
import { memo, useContext, type AnchorHTMLAttributes, type ComponentProps, type HTMLAttributes, type ImgHTMLAttributes } from 'react'
import { Streamdown } from 'streamdown'
import { chatMarkdown } from '../../../shared/chat-files'
import { flow } from '../api'
import { ChatFilesContext, ChatImage, chatLinkTitle, useChatLink } from '../components/ChatFiles'
import { cn } from '../ui/cn'

export const Message = ({ className, from, ...props }: HTMLAttributes<HTMLDivElement> & { from: 'user' | 'assistant' }) => (
  <div
    className={cn('group/message flex w-full min-w-0 flex-col gap-1.5', from === 'user' ? 'is-user items-end' : 'is-assistant', className)}
    data-from={from}
    {...props}
  />
)

export const MessageContent = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      'flex min-w-0 max-w-full flex-col gap-2 text-[13px] leading-[1.6] text-text',
      'group-[.is-assistant]/message:max-w-[720px] group-[.is-user]/message:max-w-[80%] group-[.is-user]/message:rounded-xl group-[.is-user]/message:bg-surface-2 group-[.is-user]/message:px-3.5 group-[.is-user]/message:py-2',
      className
    )}
    {...props}
  />
)

/** Copy and the time: always there, quiet until the message is hovered (nothing is hover-only: design.md §10). */
export const MessageActions = ({ className, ...props }: ComponentProps<'div'>) => (
  <div
    className={cn('flex h-6 items-center gap-1 text-[11px] text-muted opacity-55 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100', className)}
    {...props}
  />
)

export const MessageAction = ({ className, label, ...props }: ComponentProps<'button'> & { label: string }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    className={cn('inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-hover hover:text-text [&_svg]:size-3.5', className)}
    {...props}
  />
)

const plugins = { code }

export type LinkHandler = (panel: string, id: string) => void

function link(onLink?: LinkHandler) {
  return function A({ href = '', children, className: _c, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }) {
    delete (rest as { node?: unknown }).node
    const chatLink = useChatLink()
    const files = useContext(ChatFilesContext)
    // Sanitising prefixes in-page anchors with "user-content-".
    const m = /^#(?:user-content-)?flow\/([\w-]+)\/(.+)$/.exec(href)
    // An id the card has a name for shows the name, its whole words in the tooltip (shared/chat.ts linkIds).
    if (m)
      return (
        <a href={href} className={cn('flow-ref', rest.title && 'flow-ref-name')} title={rest.title} data-testid="chat-ref" data-ref={decodeURIComponent(m[2])}
          onClick={(e) => (e.preventDefault(), onLink?.(m[1], decodeURIComponent(m[2])))}>
          {children}
        </a>
      )
    if (chatLink)
      return (
        <a href={href} {...rest} title={chatLinkTitle(files, href) ?? rest.title} data-testid="chat-link" onClick={(e) => (e.preventDefault(), chatLink(href, e))}>
          {children}
        </a>
      )
    return (
      <a href={href} {...rest} onClick={(e) => (e.preventDefault(), /^https?:/.test(href) && void flow().openExternal(href))}>
        {children}
      </a>
    )
  }
}

function Img({ src, alt }: ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }) {
  return <ChatImage src={typeof src === 'string' ? src : ''} alt={alt} />
}

/** Markdown that streams without flicker: an unfinished block is completed while it arrives. */
export const MessageResponse = memo(
  ({ className, children, streaming = false, onLink }: { className?: string; children: string; streaming?: boolean; onLink?: LinkHandler }) => {
    const chat = useContext(ChatFilesContext)?.chat ?? null
    return (
    <Streamdown
      className={cn('md-stream min-w-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      caret={streaming ? 'block' : undefined}
      plugins={plugins}
      shikiTheme={['github-light', 'github-dark']}
      lineNumbers={false}
      controls={{ code: { copy: true, download: false }, table: { copy: true, download: false, fullscreen: false }, image: false }}
      linkSafety={{ enabled: false }}
      components={{ a: link(onLink), img: Img }}
    >
      {chatMarkdown(children, chat)}
    </Streamdown>
    )
  },
  (a, b) => a.children === b.children && a.streaming === b.streaming && a.onLink === b.onLink
)
MessageResponse.displayName = 'MessageResponse'
