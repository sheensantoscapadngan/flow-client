// The Review board's inbox (design.md section 6): every PR on GitHub waiting on you shows up by itself in "Waiting for
// you", the board's first column, with nothing cloned or checked out. A tile opens a light preview read from GitHub;
// Start review makes the card (cloning the repository first when it is not here) and the card takes the tile's place.
import { Check, ChevronRight, CircleCheck, Copy, FolderTree } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { checksSummary, checkWord, newCommitsLabel, reviewerRows, sizeLabel, ssoBannerWords, ssoOrgs, UNDERNEATH, UNDERNEATH_CHIP, UNDERNEATH_LABEL, type Glance, type Inbox, type InboxPr, type InboxPreview } from '../../../shared/inbox'
import { flow, timeAgo, useRepeat } from '../api'
import { INBOX, inbox as inboxStore } from '../resources'
import { Markdown } from './Markdown'
import { ExternalMark, openGithub, PrChip } from './PrChip'
import { RunsOn } from './RunsOn'
import { useHasOtherMachines } from './Machines'
import { Badge, Dot, type Tone } from '../ui/badge'
import { Button } from '../ui/button'
import { Banner, Skeleton } from '../ui/feedback'
import { Page, PageHeader } from '../ui/page'
import { cn } from '../ui/cn'
import { couldnt, plainError, sentence } from '../../../shared/errors'
import type { IntentAnswer, IntentKind } from '../../../shared/intent'
import { reasonLine } from '../../../shared/reasons'
import { active, progressLine } from '../../../shared/progress'
import { GLANCE_ASIDE } from '../../../shared/verified'
import { updateWaitLine, updateWaitThen } from '../../../shared/waiting'
import { ButtonProgress, LiveLine, ProgressBar, TileProgress, useNow } from './Progress'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
type Answer = { ok: boolean; error?: string; value?: Inbox }

/**
 * One of the inbox's requests (Not for me, Start review): the machine's own, not a card's, so it is sent to Flow as an
 * intent on the PR's key (main/intents.ts carries it out, kept while Flow can't be reached). Resolves with its result,
 * or why it failed in words.
 */
async function inboxIntent<T>(key: string, kind: IntentKind, args: Record<string, unknown> = {}): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const a: IntentAnswer = await flow().intent(key, { id: `c-${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`, kind, args })
    .catch((e: unknown) => ({ id: '', state: 'failed' as const, error: String((e as Error)?.message ?? e) }))
  if (a.state !== 'failed') return { ok: true, value: a.result as T }
  return { ok: false, error: a.reason ? reasonLine(a.reason) : a.error ? plainError(a.error) : reasonLine('failed.engine') }
}

// Not for me and Cancel: the PR leaves the inbox, or its start is taken back, at once, before Flow's answer. A failure
// brings it back and the board says why.
const hiding = new Set<string>()
const cancelling = new Set<string>()
let markFailed: string | null = null
const markWatchers = new Set<() => void>()
let marksSnap = { hidden: new Set<string>(), cancelled: new Set<string>(), failed: null as string | null }
function useMarks() {
  return useSyncExternalStore((cb) => (markWatchers.add(cb), () => void markWatchers.delete(cb)), () => marksSnap)
}
function setMarks(change: () => void) {
  change()
  marksSnap = { hidden: new Set(hiding), cancelled: new Set(cancelling), failed: markFailed }
  markWatchers.forEach((w) => w())
}

/** Hides a PR from the inbox now and tells Flow. */
function hidePr(pr: Pick<InboxPr, 'key' | 'title'>) {
  setMarks(() => {
    hiding.add(pr.key)
    markFailed = null
  })
  void inboxIntent(pr.key, 'inbox.hide').then((r) => {
    if (r.ok) return
    setMarks(() => {
      hiding.delete(pr.key)
      markFailed = couldnt(`hide “${pr.title}”`, r.error)
    })
  })
}

/** Cancel on a start that waits for its machine's Flow update (on its tile, its preview, or New review): the PR waits
 * for you again now, and Flow is told. */
export function cancelStart(pr: Pick<InboxPr, 'key' | 'title'>) {
  setMarks(() => {
    cancelling.add(pr.key)
    markFailed = null
  })
  void inboxIntent(pr.key, 'inbox.cancel').then((r) => {
    if (r.ok) return
    setMarks(() => {
      cancelling.delete(pr.key)
      markFailed = couldnt(`cancel starting “${pr.title}”`, r.error)
    })
  })
}

/**
 * Runs on for a review's start (the inbox's preview, New review). Before the start it is only the choice. Changed once
 * the start is on its way (`starting`), the start moves there (Start review asked again, naming that machine:
 * lib/flowapi.py inbox_start): it goes at once if that machine has room, else it waits there, and the picker shows the
 * new machine at once. A start already handed over can't move: the picker goes back and `onRefused` says why.
 */
export function useStartMachine(key: string | null, starting: boolean, initial: string, onRefused: (why: string) => void): [string, (m: string) => void] {
  const [machine, setMachine] = useState(initial)
  const pick = (m: string) => {
    const was = machine
    setMachine(m)
    if (!key || !starting || m === was) return
    void inboxIntent(key, 'inbox.start', { machine: m }).then((r) => {
      if (r.ok) return
      setMachine((now) => (now === m ? was : now))
      onRefused(couldnt('move it', r.error))
    })
  }
  return [machine, pick]
}

/** A PR as shown while a Cancel on its start is on its way: waiting for you again. */
const takenBack = (p: InboxPr): InboxPr => ({ ...p, starting: false, startWaits: null, working: null })

export interface InboxState {
  inbox: Inbox | null
  /** Flow could not answer (an older Flow, or Flow not running). */
  error: string | null
  /** A Not for me or a Cancel Flow didn't carry out, said on the column. */
  failed: string | null
  refresh: () => void
  /** Asks GitHub again now, not Flow's last answer (back from allowing an organization's single sign-on). */
  recheck: () => void
}

/**
 * The inbox, kept current: asked once, then a request that flow home answers as soon as a PR arrives (or after 50 s,
 * when it is asked again), so a new PR shows without the board polling GitHub. While a review is starting it is asked
 * every 1.5 s until its card exists.
 */
export function useInbox(on: boolean): InboxState {
  // One inbox, whichever request brought it (resources.ts): each answer is the inbox as it was when Flow put it
  // together, and the newest of them is shown, never an earlier one that a slower request brought last.
  const inbox = useSyncExternalStore(useCallback((l: () => void) => inboxStore.listen(INBOX, l), []), () => inboxStore.get(INBOX).value) ?? null
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const show = useCallback((r: Answer) => {
    if (r.ok && r.value) {
      inboxStore.seed(INBOX, r.value)
      setError(null)
    } else setError(r.error ?? 'Flow did not answer.')
  }, [])
  useEffect(() => {
    if (!on) return
    let live = true
    void (async () => {
      let seq: number | null = null
      while (live) {
        const r: Answer = await flow().inbox(seq === null ? {} : { after: seq, wait: 50 }).catch((e) => ({ ok: false, error: String(e) }))
        if (!live) return
        show(r)
        if (r.ok && r.value) seq = r.value.seq
        else await sleep(15_000)
      }
    })()
    return () => {
      live = false
      void flow().inboxStop()
    }
  }, [on, tick, show])
  const starting = inbox?.prs.some((p) => p.starting) ?? false
  useRepeat(() => flow().inbox({}).then(show), 1500, [show], { on: on && starting, immediate: false })
  const refresh = useCallback(() => void flow().inbox({}).then(show, () => {}), [show])
  const recheck = useCallback(() => void flow().inbox({ fresh: true }).then(show, () => {}), [show])
  // A reconnect (Flow started again) starts the waiting request over.
  useEffect(() => flow().onCaughtUp(() => setTick((t) => t + 1)), [])
  // A PR the person hid shows gone at once, and one whose start they cancelled waits for them again; Flow's next answer
  // says the same by itself.
  const marks = useMarks()
  // Once Flow's inbox leaves a hidden PR out, or no longer lists a cancelled one starting, it is Flow's to say.
  useEffect(() => {
    if (!inbox || (!hiding.size && !cancelling.size)) return
    const listed = new Set(inbox.prs.map((p) => p.key))
    const starting = new Set(inbox.prs.filter((p) => p.starting).map((p) => p.key))
    if ([...hiding].some((k) => !listed.has(k)) || [...cancelling].some((k) => !starting.has(k)))
      setMarks(() => {
        ;[...hiding].forEach((k) => !listed.has(k) && hiding.delete(k))
        ;[...cancelling].forEach((k) => !starting.has(k) && cancelling.delete(k))
      })
  }, [inbox])
  const shown = inbox && (marks.hidden.size || marks.cancelled.size)
    ? { ...inbox, prs: inbox.prs.filter((p) => !marks.hidden.has(p.key)).map((p) => (marks.cancelled.has(p.key) ? takenBack(p) : p)) }
    : inbox
  return { inbox: shown, error, failed: marks.failed, refresh, recheck }
}

const CHECKS: Record<string, { tone: Tone; label: string } | null> = {
  passing: { tone: 'ready', label: 'Checks pass' },
  failing: { tone: 'failed', label: 'Checks failing' },
  pending: { tone: 'running', label: 'Checks running' },
  none: null
}

/** A PR waiting on you: where, what, who asked and why, its size and checks, and how long it has waited. */
export function InboxTile({ pr, onOpen }: { pr: InboxPr; onOpen: () => void }) {
  const checks = CHECKS[pr.checks]
  return (
    <div role="button" tabIndex={0}
      className="tile relative flex w-full min-w-0 cursor-pointer flex-col gap-1.5 overflow-hidden rounded-[10px] border border-border bg-surface p-3 text-left transition-colors duration-150 ease-out outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-bg"
      onClick={onOpen} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      data-testid="inbox-tile" data-key={pr.key} data-starting={pr.starting || undefined}>
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
        <span className="min-w-0 truncate">{pr.repo}</span>
        <span className="flex-none font-mono">#{pr.number}</span>
        <span className="flex-1" />
        <span className="flex-none tabular-nums" title={pr.requestedAt ?? undefined}>{timeAgo(pr.requestedAt)}</span>
      </div>
      <div className="line-clamp-2 text-[13px] font-medium leading-snug [overflow-wrap:anywhere]" title={pr.title}>{pr.title}</div>
      <div className="truncate text-[11px] text-muted" data-testid="inbox-why">{[pr.author, pr.why].filter(Boolean).join(' · ')}</div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {pr.starting && <Badge tone="running" pulse>Starting review</Badge>}
        {/* While it starts: how far along, along the bottom edge, the time left on hover; nothing while it waits. */}
        {pr.starting && !pr.startWaits && active(pr.working) && <TileProgress w={pr.working} />}
        {/* Reviewed before: what came since, else that you are asked again. */}
        {!pr.starting && pr.newCommits > 0 && <Badge tone="needs" data-testid="new-commits">{newCommitsLabel(pr.newCommits)}</Badge>}
        {!pr.starting && !pr.newCommits && pr.reRequested && <Badge tone="needs" data-testid="re-requested">Re-requested</Badge>}
        {pr.draft && <Badge>Draft</Badge>}
        {checks && (pr.checks === 'failing' ? <Badge tone="failed">{checks.label}</Badge>
          : <span className="inline-flex items-center gap-1 text-[11px] text-muted"><Dot tone={checks.tone} />{checks.label}</span>)}
        {!pr.sso && <span className="text-[11px] tabular-nums text-muted" data-testid="inbox-size">{sizeLabel(pr)}</span>}
        {/* What is risky to ship, from the PR's glance: the database and the API. */}
        {UNDERNEATH.filter((a) => pr.underneath?.[a] && UNDERNEATH_CHIP[a]).map((a) => (
          <span key={a} title={UNDERNEATH_CHIP[a]!.title} data-testid="inbox-chip" data-area={a}
            className="inline-flex h-[18px] items-center rounded border border-border-strong px-1.5 font-mono text-[10px] font-medium text-text">
            {UNDERNEATH_CHIP[a]!.label}
          </span>
        ))}
      </div>
      {/* Single sign-on, said plainly inside the tile it holds up, with where to sign in. */}
      {pr.sso && (
        <div className="text-[11px] leading-snug text-muted" data-testid="inbox-sso">
          {ssoWords(pr.sso.org)} this pull request.
          {pr.sso.url && <> · <SsoSignIn org={pr.sso.org} url={pr.sso.url} /></>}
        </div>
      )}
      {pr.starting && pr.startWaits && <StartWaits pr={pr} />}
      {pr.startError && <StartFailed error={pr.startError} />}
    </div>
  )
}

/** A start waiting for its machine's Flow update, on its tile: why it waits, and Cancel (never a silent wait, design.md
 * section 43). Its click stays on its line, not the tile. */
function StartWaits({ pr }: { pr: InboxPr }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-snug text-muted" data-testid="inbox-start-waits">
      <span className="min-w-0 flex-1">{updateWaitLine(pr.startWaits ?? '')}</span>
      <Button variant="ghost" size="sm" data-intent="inbox.cancel" data-testid="inbox-start-cancel"
        onClick={(e) => (e.stopPropagation(), cancelStart(pr))} onKeyDown={(e) => e.stopPropagation()}>Cancel</Button>
    </div>
  )
}

/** "Acme requires single sign-on before Flow can read", for any organization. */
const ssoWords = (org: string | null) => `${org ?? 'This organization'} requires single sign-on before Flow can read`

/** The column's own lines: signed out (with the command to copy), organizations GitHub kept out (with where to sign
 * in, for single sign-on), Flow not answering. */
export function InboxNotes({ state }: { state: InboxState }) {
  const { inbox, error, failed } = state
  if (!inbox && error) return <div className="px-1 text-[12px] leading-snug text-muted" data-testid="inbox-error">Couldn't read the PRs waiting for you. {plainError(error)}</div>
  if (!inbox) return <Skeleton className="h-20" />
  if (!inbox.signedIn)
    return (
      <div className="flex flex-col items-start gap-1.5 px-1 text-[12px] leading-snug text-muted" data-testid="inbox-signed-out">
        <span>{inbox.fix === 'gh auth login' || !sentence(inbox.error) ? 'Sign in to GitHub to see the PRs waiting for you' : sentence(inbox.error)}</span>
        {inbox.fix && <CopyCommand command={inbox.fix} />}
      </div>
    )
  return (
    <>
      {/* An organization behind single sign-on has the board's banner (SsoBanner); a line here for the rest. */}
      {inbox.orgs.filter((o) => !(o.sso && o.org && o.url)).map((o) => (
        <div key={o.org ?? o.error} className="flex flex-col items-start gap-1.5 px-1 text-[12px] leading-snug text-muted" data-testid="inbox-org">
          <span>{o.url ? `${ssoWords(o.org)} its pull requests.` : sentence(o.error) || 'Flow couldn’t read some of your pull requests.'}</span>
          {o.url && <SsoSignIn org={o.org} url={o.url} />}
          {o.fix && <CopyCommand command={o.fix} />}
        </div>
      ))}
      {failed && <div className="px-1 text-[12px] leading-snug text-failed" data-testid="inbox-failed">{failed}</div>}
      {/* A problem asking GitHub keeps the PRs last read: said quietly, with how old they are. */}
      {inbox.error && (inbox.stale
        ? <div className="px-1 text-[11px] leading-snug text-muted" data-testid="freshness">Couldn't check GitHub just now{inbox.checked ? ` · as of ${timeAgo(inbox.checked)}` : ''}</div>
        : <div className="px-1 text-[12px] leading-snug text-muted" data-testid="inbox-error">{plainError(inbox.error)}</div>)}
    </>
  )
}

/** GitHub's single sign-on page for an organization: the person signs in there themselves; no gh command can. */
/**
 * A start that failed, on its tile: what went wrong in plain words, and the raw error behind a visible Details (the QA
 * lens: no hover-only detail, raw errors only behind Details). Its clicks stay on the tile's line, not the tile.
 */
function StartFailed({ error }: { error: string }) {
  const [open, setOpen] = useState(false)
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const raw = words(error) !== words(plainError(error))
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[11px] leading-snug" data-testid="inbox-start-failed">
      <div className="min-w-0 text-failed">
        Couldn't start: {plainError(error)}
        {raw && (
          <> · <button type="button" aria-expanded={open} data-testid="inbox-start-details"
            onClick={(e) => (e.stopPropagation(), setOpen(!open))} onKeyDown={(e) => e.stopPropagation()}
            className="cursor-pointer rounded-sm text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            {open ? 'Hide details' : 'Details'}
          </button></>
        )}
      </div>
      {open && <pre className="m-0 max-h-32 overflow-auto rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] whitespace-pre-wrap text-muted [overflow-wrap:anywhere]" data-testid="inbox-start-error">{error}</pre>}
    </div>
  )
}

/**
 * One banner over the Review board for every organization whose single sign-on keeps its pull requests from Flow:
 * GitHub's search leaves them out without a word, so the board alone cannot show they are missing. Authorize opens
 * GitHub's own page for it (Flow never signs in), and coming back to Flow asks GitHub again.
 */
export function SsoBanner({ inbox, onBack }: { inbox: Inbox | null; onBack: () => void }) {
  const orgs = ssoOrgs(inbox)
  if (!orgs.length) return null
  const allow = (url: string) => {
    openGithub(url)
    window.addEventListener('focus', onBack, { once: true })
  }
  return (
    <Banner tone="needs" className="mb-3" testid="inbox-sso-banner"
      action={<div className="flex flex-none flex-wrap items-center gap-1.5">
        {orgs.map((o) => (
          <Button key={o.org} size="sm" onClick={() => allow(o.url)} data-testid="sso-authorize">
            {orgs.length === 1 ? 'Authorize' : `Authorize ${o.org}`}<ExternalMark />
          </Button>
        ))}
      </div>}>
      {ssoBannerWords(orgs.map((o) => o.org))}
    </Banner>
  )
}

function SsoSignIn({ org, url }: { org: string | null; url: string }) {
  return (
    <Button variant="link" className="h-auto p-0 text-[length:inherit]" onClick={(e) => (e.stopPropagation(), openGithub(url))} data-testid="sso-sign-in">
      Sign in to {org ?? 'the organization'}<ExternalMark />
    </Button>
  )
}

/** A command in mono with a copy button: the person runs it themselves (Flow never signs in for them). */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button type="button" onClick={() => { void navigator.clipboard?.writeText(command).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500) }}
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 font-mono text-[11px] text-text outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60"
      title="Copy the command" data-testid="copy-command">
      <span className="truncate">{command}</span>
      {copied ? <Check className="size-3 flex-none text-ready" aria-label="Copied" /> : <Copy className="size-3 flex-none text-muted" aria-hidden />}
    </button>
  )
}

const CHECK_TONE: Record<ReturnType<typeof checkWord>, Tone> = { passed: 'ready', failed: 'failed', running: 'running', skipped: 'neutral' }

/**
 * A PR from the inbox before any review: read from GitHub only, with no worktree or clone. One clear Start review
 * (Enter starts it too) and Not for me.
 */
export function InboxPreviewPage({ pr, onBack, onStarted, onOpenCard, onHidden }: {
  pr: InboxPr
  onBack: () => void
  /** The card is being made; the board shows the tile starting until the card takes its place. */
  onStarted: () => void
  onOpenCard: (card: string) => void
  onHidden: () => void
}) {
  const [preview, setPreview] = useState<InboxPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'start' | null>(null)
  // Opened on a start that waits for its machine's Flow update: that machine, which Runs on can still change.
  const [machine, pickMachine] = useStartMachine(pr.key, busy === 'start' || pr.starting, pr.startWaits ?? 'auto', setError)
  const [allFiles, setAllFiles] = useState(false)
  const [showFiles, setShowFiles] = useState(false)
  const others = useHasOtherMachines()
  useEffect(() => {
    // Single sign-on keeps the details from gh: there is nothing more to read until the person signs in.
    if (pr.sso) return
    let live = true
    void flow().inboxPreview(pr.key).then((r) => {
      if (!live) return
      if (r.ok && r.value) setPreview(r.value)
      else setError(r.error ?? 'GitHub did not answer.')
    })
    return () => {
      live = false
    }
  }, [pr.key, pr.sso])
  const card = preview?.card ?? pr.card
  const start = useCallback(async () => {
    if (busy || pr.sso) return
    if (card) return onOpenCard(card)
    setBusy('start')
    const r = await inboxIntent<{ card?: string } | null>(pr.key, 'inbox.start', others ? { machine } : {})
    setBusy(null)
    if (!r.ok) return setError(r.error)
    if (r.value?.card) onOpenCard(r.value.card)
    else onStarted()
  }, [busy, card, pr.key, pr.sso, others, machine, onOpenCard, onStarted])
  // Gone from the inbox at once, and back to the board.
  const hide = () => {
    hidePr(pr)
    onHidden()
  }
  // Enter starts the review, unless a field, a button or a link has the key.
  const startRef = useRef(start)
  startRef.current = start
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t && t.closest('input, textarea, select, button, a, [role=button], [role=link], [role=menu], [contenteditable=true]')) return
      e.preventDefault()
      void startRef.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const p = preview
  // Starting: how far along, inside the button (getting the code, then making the card), never a bare spinner.
  const startWorking = pr.starting && !pr.startWaits && active(pr.working) ? pr.working : null
  const maxArea = Math.max(1, ...(p?.areas ?? []).map((a) => a.changed))
  const files = p ? (allFiles ? p.files : p.files.slice(0, 8)) : []
  return (
    <Page narrow className="inbox-preview">
      <PageHeader title={pr.title} back={{ label: 'Review', onClick: onBack }}>
        {!card && <Button variant="ghost" size="sm" onClick={hide} data-testid="not-for-me" data-intent="inbox.hide">Not for me</Button>}
        {!pr.sso && (
          <Button variant="default" size="sm" loading={(busy === 'start' || pr.starting) && !startWorking} onClick={() => void start()} kbd="↵" data-intent={card ? undefined : 'inbox.start'}
            className={startWorking ? 'relative overflow-hidden' : undefined} data-testid="start-review">
            {card ? 'Open review' : 'Start review'}
            {startWorking && <ButtonProgress w={startWorking} />}
          </Button>
        )}
      </PageHeader>
      <div className="card-head mb-4 flex min-w-0 flex-col gap-2">
        <div className="flex h-6 min-w-0 items-center gap-2" data-testid="head-row">
          <Badge tone={pr.reRequested ? 'needs' : 'neutral'}>{pr.reRequested ? 'Re-requested' : 'Waiting for you'}</Badge>
          <PrChip pr={{ url: pr.url, number: pr.number, title: pr.title, state: pr.draft ? 'draft' : 'open' }} />
          <span className="flex-none text-[12px] text-muted">{pr.repo}</span>
          <span className="min-w-0 truncate text-[12px] text-muted">{[pr.author, pr.why, timeAgo(pr.requestedAt)].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted" data-testid="preview-facts">
          <span className="tabular-nums">{sizeLabel({ files: p?.filesTotal ?? pr.files, additions: p?.additions ?? pr.additions, deletions: p?.deletions ?? pr.deletions })}</span>
          {p && <span>{p.conversation ? `${p.conversation} comment${p.conversation === 1 ? '' : 's'} so far` : 'No comments yet'}</span>}
          {!pr.sso && <span>Nothing is checked out until you start the review.</span>}
        </div>
        {/* Where it runs is asked before it starts, and can change while the start waits (it moves there); once
            handed over, the start's own progress says how it goes. */}
        {others && !card && !pr.sso && (!pr.starting || pr.startWaits) && <RunsOn repos={[pr.repo]} value={machine} onChange={pickMachine} />}
      </div>
      {pr.sso && (
        <Banner tone="needs" className="mb-3" testid="preview-sso"
          action={pr.sso.url ? <Button size="sm" onClick={() => openGithub(pr.sso!.url!)} data-testid="sso-sign-in">Sign in to {pr.sso.org}<ExternalMark /></Button> : undefined}>
          {ssoWords(pr.sso.org)} this pull request: its description, files and checks. Sign in once, then start the
          review here.
        </Banner>
      )}
      {error && <Banner className="mb-3" testid="preview-error">{plainError(error)}</Banner>}
      {pr.startError && !error && <Banner className="mb-3">Couldn't start the review: {plainError(pr.startError)}</Banner>}
      {pr.starting && pr.startWaits && (
        <Banner tone="needs" busy className="mb-3" testid="preview-start-waits"
          action={<Button size="sm" onClick={() => cancelStart(pr)} data-intent="inbox.cancel" data-testid="preview-start-cancel">Cancel</Button>}>
          {updateWaitThen(pr.startWaits)}
        </Banner>
      )}

      {!pr.sso && <div className="flex flex-col gap-4">
        <WhatItChanges prKey={pr.key} head={p?.head ?? null} ready={Boolean(p)} />

        <Section title="Description" testid="preview-description">
          {!p ? <Skeleton className="h-16" /> : p.body.trim()
            ? <div className="text-[13px] leading-relaxed"><Markdown text={p.body} /></div>
            : <div className="text-[13px] text-muted">No description.</div>}
        </Section>

        <Section title="What it touches" testid="preview-areas">
          {!p ? <Skeleton className="h-24" /> : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                {p.areas.map((a) => (
                  <div key={a.area} className="grid grid-cols-[minmax(0,1fr)_120px_64px] items-center gap-3 text-[12px]" data-testid="preview-area">
                    <span className="flex min-w-0 items-center gap-1.5"><FolderTree className="size-3.5 flex-none text-faint" aria-hidden /><span className="truncate font-mono">{a.area}</span></span>
                    <span className="h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden>
                      <span className="block h-full rounded-full bg-border-strong" style={{ width: `${Math.max(6, (a.changed / maxArea) * 100)}%` }} />
                    </span>
                    <span className="text-right tabular-nums text-muted">{a.files} file{a.files === 1 ? '' : 's'}</span>
                  </div>
                ))}
              </div>
              <button type="button" aria-expanded={showFiles} onClick={() => setShowFiles((v) => !v)} data-testid="preview-files-toggle"
                className="-ml-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                <ChevronRight className={cn('size-3.5 transition-transform duration-150', showFiles && 'rotate-90')} aria-hidden />
                Files ({p.filesTotal})
              </button>
              {showFiles && <div className="flex flex-col divide-y divide-border rounded-lg border border-border" data-testid="preview-files">
                {files.map((f) => (
                  <div key={f.path} className="flex min-w-0 items-center gap-3 px-3 py-1.5 text-[12px]">
                    <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>{f.path}</span>
                    <span className={cn('flex-none tabular-nums', f.additions ? 'text-ready' : 'text-faint')}>+{f.additions}</span>
                    <span className={cn('flex-none tabular-nums', f.deletions ? 'text-failed' : 'text-faint')}>−{f.deletions}</span>
                  </div>
                ))}
                {(p.files.length > 8 || p.filesTotal > p.files.length) && (
                  <button type="button" className="cursor-pointer px-3 py-1.5 text-left text-[12px] text-muted hover:text-text"
                    onClick={() => setAllFiles((v) => !v)} disabled={p.files.length <= 8}>
                    {p.files.length > 8 && !allFiles ? `Show all ${p.files.length} files` : p.filesTotal > p.files.length ? `${p.filesTotal - p.files.length} more on GitHub` : 'Show fewer'}
                  </button>
                )}
              </div>}
            </div>
          )}
        </Section>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Section title="Checks" testid="preview-checks" aside={p ? checksSummary(p.checks) : undefined}>
            {!p ? <Skeleton className="h-10" /> : !p.checks.length ? <div className="text-[12px] text-muted">This PR has no checks.</div> : (
              <div className="flex flex-col gap-1">
                {p.checks.map((c) => (
                  <div key={c.name} className="flex min-w-0 items-center gap-2 text-[12px]">
                    <Dot tone={CHECK_TONE[checkWord(c.state)]} label={checkWord(c.state)} />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="flex-none text-muted">{checkWord(c.state)}</span>
                  </div>
                ))}
              </div>
            )}
          </Section>
          <Section title="Reviewers" testid="preview-reviewers">
            {!p ? <Skeleton className="h-10" /> : !p.reviewers.length ? <div className="text-[12px] text-muted">No one else is asked.</div> : (
              <div className="flex flex-col gap-1">
                {reviewerRows(p.reviewers).map((r) => (
                  <div key={`${r.team}-${r.login}`} className="flex min-w-0 items-center gap-2 text-[12px]" data-testid="preview-reviewer">
                    <span className="min-w-0 flex-1 truncate">{r.login}{r.team ? ' (team)' : ''}</span>
                    <span className={cn('flex-none', r.review === 'approved' ? 'text-ready' : r.review === 'changes_requested' ? 'text-needs' : 'text-muted')}>{r.words}</span>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </div>
      </div>}
    </Page>
  )
}

/** The glance while it reads: a thin bar and its line ("Reading the PR · 2 of 2: say what it changes · less than a minute left"). */
function GlanceProgress({ w }: { w: NonNullable<Glance['working']> }) {
  const now = useNow(active(w))
  return (
    <div className="flex flex-col gap-1" data-testid="glance-progress">
      <ProgressBar w={w} now={now} />
      <span className="text-[12px] text-muted">{progressLine(w, now)}</span>
      <LiveLine w={w} now={now} />
    </div>
  )
}

/**
 * "What it changes": the PR's glance (skills/glance-pr), from its description and diff, before any review: a few
 * plain sentences, then what it changes underneath, each area said even when untouched. Only read when the person
 * asks (Read what it changes): a PR that is not for them costs nothing. Flow reads the diff through gh and keeps the
 * answer per head commit, so one read before shows at once.
 */
function WhatItChanges({ prKey, head, ready }: { prKey: string; head: string | null; ready: boolean }) {
  const [glance, setGlance] = useState<Glance | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 0: only look for one already read; each click on Read what it changes (or Try again) asks Flow to read it.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!ready) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = () => void flow().inboxGlance(prKey, head, tick > 0).then((r) => {
      if (!live) return
      if (!r.ok || !r.value) return setError(r.error ?? 'Flow did not answer.')
      setError(null)
      setGlance(r.value)
      if (r.value.state === 'running') timer = setTimeout(ask, 1500)
    })
    ask()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [prKey, head, ready, tick])
  const failed = error ?? (glance?.state === 'failed' ? glance.error ?? 'It did not answer.' : null)
  const done = glance?.state === 'ready' ? glance : null
  // Not read, and not asked: one quiet button, nothing running.
  if (!failed && tick === 0 && (!glance || glance.state === 'none'))
    return glance ? (
      <div className="flex" data-testid="preview-glance-ask">
        <Button size="sm" variant="outline" onClick={() => (setGlance(null), setTick((t) => t + 1))} data-testid="glance-read"
          title="Flow reads the description and the diff and says what it changes, in a few sentences. Nothing is checked out.">
          Read what it changes
        </Button>
      </div>
    ) : null
  return (
    // A model's reading before any review: said once, beside it, that nothing checked it against the code.
    <Section title="What it changes" aside={GLANCE_ASIDE} testid="preview-glance">
      {failed ? (
        <div className="flex items-center gap-2 text-[12px] text-muted" data-testid="glance-failed">
          <span className="min-w-0 flex-1">Couldn't read the diff: {plainError(failed)}</span>
          <Button size="sm" variant="ghost" onClick={() => (setGlance(null), setError(null), setTick((t) => t + 1))}>Try again</Button>
        </div>
      ) : !done ? (
        <div className="flex flex-col gap-2" data-testid="glance-running" aria-busy>
          <Skeleton className="h-4 w-[92%]" />
          <Skeleton className="h-4 w-[70%]" />
          {glance?.working ? <GlanceProgress w={glance.working} /> : <span className="text-[12px] text-muted">Reading the diff…</span>}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5 text-[14px] leading-relaxed" data-testid="glance-summary">
            {done.summary.map((line, i) => <p key={i} className="m-0">{line}</p>)}
          </div>
          {done.underneath && (
            <div className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-border pt-3 text-[12px]" data-testid="glance-underneath">
              {UNDERNEATH.map((a) => {
                const u = done.underneath![a]
                return (
                  <div key={a} className="contents" data-testid="glance-area" data-area={a} data-changed={u.changed}>
                    <span className={cn('py-0.5', u.changed ? 'font-medium text-text' : 'text-muted')}>{UNDERNEATH_LABEL[a]}</span>
                    {u.changed
                      ? <span className="py-0.5 text-text">{u.what.length ? u.what.join(' · ') : 'Changed'}</span>
                      : <span className="inline-flex items-center gap-1 py-0.5 text-muted"><CircleCheck className="size-3 flex-none" aria-hidden />None</span>}
                  </div>
                )
              })}
            </div>
          )}
          {(done.truncated || done.diffError) && (
            <div className="text-[12px] text-muted">
              {done.truncated ? 'The diff is long; this reads its first 200 KB.' : "GitHub didn't give the diff; this reads the description and the file names."}
            </div>
          )}
        </div>
      )}
    </Section>
  )
}

function Section({ title, aside, testid, children }: { title: string; aside?: string; testid: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface p-4" data-testid={testid}>
      <div className="flex items-center gap-2 text-[12px] font-medium text-muted">
        <span>{title}</span>
        <span className="flex-1" />
        {aside && <span className="font-normal">{aside}</span>}
      </div>
      {children}
    </section>
  )
}
