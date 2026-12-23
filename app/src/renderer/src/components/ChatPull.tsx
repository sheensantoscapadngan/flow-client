// A repository chat about a pull request (design.md section 37, "A pull request"): what a pasted link becomes in New
// chat, Add a repository and the "What to read" dialog. The field shows the pull request from its link alone, at
// once; its title, branches and state fill in when GitHub answers, and why not in plain words when it does not.
// Nothing waits for that: the chat starts, and messages go, meanwhile.
import { ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { chatLink, prLine, type ChatLink, type ChatPr, type PullLookup } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import { flow } from '../api'
import { Shimmer } from '../ai-elements/shimmer'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { openGithub } from './PrChip'

/** A pull request a link names: its repository on GitHub, its number and its page. */
export interface PullRef {
  repo: string
  number: number
  url: string
}

export const pullRef = (l: ChatLink): PullRef | null => (l.pr ? { repo: l.repo, number: l.pr, url: l.url } : null)

const NO_PRS = "This Flow can't read a pull request in a chat yet. Update Flow."

// What GitHub said lately, so the header, the sheet and Build this show it at once; asked again each time one opens.
const said = new Map<string, PullLookup>()

/** What GitHub says of a pull request: undefined until it answers, null where this Flow cannot read one in a chat. */
export function usePull(url: string | null): { found: PullLookup | null | undefined; retry: () => void } {
  const [found, setFound] = useState<PullLookup | null | undefined>(url ? said.get(url) : undefined)
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    if (!url) return setFound(undefined)
    let live = true
    setFound(said.get(url))
    void flow().repoChats.pull(url).then((r) => {
      const value = r.ok ? r.value ?? null : { pr: null, error: couldnt('look it up on GitHub', r.error) }
      if (value?.pr) said.set(url, value)
      // What was known stays when this look failed.
      if (live) setFound(value?.error && said.has(url) ? said.get(url) : value)
    })
    return () => {
      live = false
    }
  }, [url, asked])
  return { found, retry: () => (setFound(undefined), setAsked((n) => n + 1)) }
}

const ICON = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed }

export function PullIcon({ state, className }: { state: ChatPr['state']; className?: string }) {
  const Icon = ICON[state ?? 'open']
  return <Icon className={cn('flex-none', state === 'merged' ? 'text-ready' : state === 'closed' ? 'text-failed' : 'text-muted', className)} aria-hidden />
}

/** The pull request a chat reads, in place of its repository and branch pickers; × takes it back. It has the room for
 * whatever GitHub answers from the start (its name, then two lines), so nothing around it moves; `compact` is one line
 * less, where it grows away from what is typed in (the message box). */
export function PullField({ pull, onRemove, onFailed, testid, className, compact = false }: { pull: PullRef; onRemove?: () => void; onFailed?: (failed: boolean) => void; testid: string; className?: string; compact?: boolean }) {
  const { found, retry } = usePull(pull.url)
  const pr = found?.pr ?? null
  const error = found === null ? NO_PRS : found?.error ?? null
  const failed = useRef(onFailed)
  failed.current = onFailed
  useEffect(() => void failed.current?.(Boolean(error)), [error])
  const title = pr?.title && <span className="min-w-0 truncate text-text" title={pr.title} data-testid={`${testid}-title`}>{pr.title}</span>
  return (
    <div className={cn('flex min-w-0 items-start gap-2 rounded-md border border-border-strong bg-surface py-2 pr-1.5 pl-2.5 text-[13px]', className)}
      data-testid={testid} data-pr={pull.number} data-state={error ? 'failed' : pr ? 'found' : 'looking'}>
      <PullIcon state={pr?.state ?? null} className="mt-0.5 size-3.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="flex-none font-medium text-text" data-testid={`${testid}-name`}>{pull.repo} #{pull.number}</span>
          {compact && title}
        </span>
        <div className={cn('flex min-w-0 flex-col text-[12px] leading-4', !compact && 'min-h-8')}>
          {!compact && title}
          {error ? (
            <span className="text-failed" role="alert" data-testid={`${testid}-error`}>
              {error}{found !== null && <>{' '}<button type="button" className="cursor-pointer text-text underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/60" onClick={retry} data-testid={`${testid}-retry`}>Try again</button></>}
            </span>
          ) : pr ? (
            <span className="truncate text-muted" title={prLine(pr)} data-testid={`${testid}-line`}>{prLine(pr)}</span>
          ) : (
            <span className="text-muted"><Shimmer>Looking it up on GitHub…</Shimmer></span>
          )}
        </div>
      </div>
      <Button variant="ghost" size="sm" className="size-6 flex-none p-0 text-muted hover:text-text" aria-label={`Open ${pull.repo} #${pull.number} on GitHub`} title="Open on GitHub"
        onClick={() => openGithub(pull.url)}><ArrowUpRight className="size-3.5" aria-hidden /></Button>
      {onRemove && (
        <Button variant="ghost" size="sm" className="size-6 flex-none p-0 text-muted hover:text-text" aria-label={`Remove ${pull.repo} #${pull.number}`} title="Remove"
          onClick={onRemove} data-testid={`${testid}-remove`}><X className="size-3.5" aria-hidden /></Button>
      )}
    </div>
  )
}

/** A link pasted above the message box: what the next message adds to the chat. */
export function LinkChip({ link, onRemove }: { link: ChatLink; onRemove: () => void }) {
  const pull = pullRef(link)
  if (pull) return <PullField pull={pull} onRemove={onRemove} testid="chat-link" compact />
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border-strong bg-surface py-1.5 pr-1.5 pl-2.5 text-[13px]" data-testid="chat-link">
      <span className="min-w-0 flex-1 truncate" data-testid="chat-link-name"><span className="font-medium">{link.repo}</span> · {link.branch}</span>
      <Button variant="ghost" size="sm" className="size-6 flex-none p-0 text-muted hover:text-text" aria-label={`Remove ${link.repo} ${link.branch}`} title="Remove"
        onClick={onRemove} data-testid="chat-link-remove"><X className="size-3.5" aria-hidden /></Button>
    </div>
  )
}

/** A pull request's or a branch's link pasted anywhere in the dialog that is open, taken at once: whether the search
 * box is open or nothing has the cursor. `at` is the element it was pasted in. */
export function usePastedLink(onLink: (link: ChatLink, at: Element | null) => void) {
  const run = useRef(onLink)
  run.current = onLink
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const link = chatLink(e.clipboardData?.getData('text/plain') ?? '')
      if (!link) return
      e.preventDefault()
      e.stopPropagation()
      run.current(link, e.target instanceof Element ? e.target : null)
    }
    window.addEventListener('paste', paste, true)
    return () => window.removeEventListener('paste', paste, true)
  }, [])
}
