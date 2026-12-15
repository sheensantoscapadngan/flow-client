// The browser pane's Mocks (design.md section 20): when the card's stack stands in for what the app talks to (an email
// provider, a third-party API, AWS ...), a quiet "Mocks" in the toolbar. The email inbox opens as a tab, in the same
// session; everything else is "What the app sent", one line per thing, each with "Add as evidence", which records an
// observation (POST /api/evidence) with a screenshot: the email itself, or the line as the pane shows it.
import { Boxes, Check, Inbox, ListChecks, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { couldnt } from '../../../shared/errors'
import { countText, isInbox, itemKey, itemLine, itemPage, mockTitle, observedText, type MockItem, type MockReport } from '../../../shared/mocks'
import type { EvidenceProposal } from '../../../shared/draft'
import { evidenceRequest, type EvidenceResult } from '../../../shared/record'
import { flow, timeAgo, useRepeat } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { usePublished } from './record/store'
import { useEscape } from '../ui/escape'
import { useMenu } from '../ui/menu'

export interface Mocks {
  list: MockReport[]
  error: string | null
  refresh: () => Promise<void>
}

/** The card's mocks while its app shows: asked when the page comes up, and again whenever `refresh` is called. A card
 * across repositories shows the chosen app's (`repo`). */
export function useMocks(task: string, on: boolean, repo?: string): Mocks {
  const [all, setAll] = useState<MockReport[]>([])
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const refresh = useCallback(async () => {
    const r = await flow().app.mocks(task)
    if (!alive.current) return
    if (r.ok) (setAll(r.value ?? []), setError(null))
    else setError(r.error ?? null)
  }, [task])
  useEffect(() => {
    alive.current = true
    if (on) void refresh()
    else setAll([])
    return () => {
      alive.current = false
    }
  }, [on, refresh])
  const list = repo ? all.filter((m) => !m.repo || m.repo === repo) : all
  return { list, error, refresh }
}

const item = 'flex h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:text-muted'

/** "Mocks" in the pane's toolbar: the inbox, and what the app sent. */
export function MocksButton({ task, mocks, wide, onInbox, onList }: { task: string; mocks: MockReport[]; wide: boolean; onInbox: (url: string) => void; onList: () => void }) {
  const { open, setOpen, toggle, closeToButton, menu } = useMenu()
  const inboxes = mocks.filter(isInbox)
  const sent = mocks.reduce((n, m) => n + m.count, 0)
  return (
    <div {...menu} className="relative flex-none">
      <Button variant="ghost" size="sm" onClick={toggle} aria-haspopup="menu" aria-expanded={open} title="Mocks" aria-label="Mocks" data-testid="mocks-button"
        className={cn('text-muted', !wide && 'w-7 px-0')}>
        <Boxes strokeWidth={1.75} />{wide && 'Mocks'}
      </Button>
      {open && (
        <div role="menu" className="absolute top-8 right-0 z-30 w-56 rounded-xl border border-border-strong bg-surface p-1 shadow-lg" data-testid="mocks-menu">
          {inboxes.map((m) => (
            <button key={`${m.repo}-${m.name}`} type="button" role="menuitem" className={item} data-testid="mocks-inbox"
              onClick={async () => {
                setOpen(false)
                // On another machine, the inbox's port joins the card's proxy first.
                const r = await flow().app.mockOpen(task, m.inbox!, m.repo)
                if (r.ok && r.value) onInbox(r.value.url)
              }}>
              <Inbox /><span className="flex-1">{inboxes.length > 1 ? `Inbox (${m.name})` : 'Email inbox'}</span>
              {m.count > 0 && <span className="text-[12px] text-muted">{m.count}</span>}
            </button>
          ))}
          <button type="button" role="menuitem" className={item} data-testid="mocks-sent" onClick={() => (closeToButton(), onList())}>
            <ListChecks /><span className="flex-1">What it sent</span>
            {sent > 0 && <span className="text-[12px] text-muted">{sent}</span>}
          </button>
        </div>
      )}
    </div>
  )
}

/** What the app sent, by mock, over the page's foot; asked again every few seconds while open. */
export function MocksDrawer({ task, mocks, onClose }: { task: string; mocks: Mocks; onClose: () => void }) {
  const { refresh } = mocks
  useRepeat(refresh, 4000, [refresh])
  const repos = new Set(mocks.list.map((m) => m.repo)).size > 1
  // Opened, the drawer takes focus so Tab goes through its lines; Esc closes it and focus goes back where it was.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null
    root.current?.focus({ preventScroll: true })
    return () => void (was?.isConnected && was.focus({ preventScroll: true }))
  }, [])
  useEscape(onClose)
  return (
    <div ref={root} tabIndex={-1} role="region" aria-label="What the app sent"
      className="absolute inset-x-0 bottom-0 z-20 flex h-[45%] flex-col border-t border-border-strong bg-surface shadow-lg outline-none" data-testid="mocks-drawer">
      <div className="flex h-8 flex-none items-center gap-1 border-b border-border pr-1 pl-3">
        <span className="flex-1 text-xs font-medium text-text">What it sent</span>
        <Button variant="ghost" size="icon" aria-label="Close" title="Close" onClick={onClose} className="size-7 text-muted" data-testid="mocks-close"><X /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {mocks.error && <p className="m-0 px-3 py-2 text-xs text-failed">{couldnt('read the mocks', mocks.error)}</p>}
        {mocks.list.map((m) => (
          <section key={`${m.repo}-${m.name}`} data-testid="mock-group" data-mock={m.name}>
            <h3 className="sticky top-0 z-10 m-0 flex h-7 items-center gap-2 border-b border-border bg-surface-2 px-3 text-xs font-medium text-muted">
              <span className="text-text">{mockTitle(m)}</span>
              {repos && m.repo && <span>· {m.repo}</span>}
              <span className="flex-1" />
              <span>{m.running ? countText(m) : 'Not running'}</span>
            </h3>
            {m.running && !m.received.length && <p className="m-0 px-3 py-2 text-xs text-muted">Nothing yet.</p>}
            {m.error && <p className="m-0 px-3 py-2 text-xs text-failed">{m.error}</p>}
            {m.received.slice(-50).reverse().map((it, i) => (
              <SentItem key={itemKey(it, m.received.length - 1 - i)} task={task} mock={m} it={it} />
            ))}
          </section>
        ))}
      </div>
    </div>
  )
}

function SentItem({ task, mock, it }: { task: string; mock: MockReport; it: MockItem }) {
  const { title, detail, code } = itemLine(mock, it)
  const [adding, setAdding] = useState(false)
  const [recorded, setRecorded] = useState(false)
  const at = typeof it.at === 'string' ? it.at : null
  return (
    <div className="group/item border-b border-border last:border-b-0" data-testid="mock-item">
      <div className="flex min-h-10 items-center gap-3 bg-surface px-3 py-1.5">
        {/* What happened leads; the request as sent is the mono line under it. */}
        <div className="min-w-0 flex-1">
          <div className={cn('truncate text-text', code === 'title' ? 'font-mono text-[12px]' : 'text-[13px]')} data-testid="mock-item-title">{title}</div>
          {detail && <div className={cn('truncate text-[12px] text-muted', code === 'detail' && 'font-mono')} data-testid="mock-item-detail">{detail}</div>}
        </div>
        {at && <span className="flex-none text-[11px] text-muted" title={new Date(at).toLocaleString()}>{timeAgo(at)}</span>}
        {recorded ? (
          <span className="inline-flex flex-none items-center gap-1 text-[12px] text-muted" data-testid="mock-recorded">Added<Check className="size-3.5 text-ready" /></span>
        ) : !adding && (
          // Always there, quiet until the row is hovered (nothing is hover-only: design.md §10).
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)} data-testid="mock-evidence"
            className="flex-none text-[12px] text-muted group-hover/item:text-text focus-visible:text-text">Add as evidence</Button>
        )}
      </div>
      {adding && (
        <AddAsEvidence task={task} repo={mock.repo} text={observedText(mock, it)} page={itemPage(it)}
          line={{ mock: mockTitle(mock), title, detail, code }}
          onClose={() => setAdding(false)} onRecorded={() => (setAdding(false), setRecorded(true))} />
      )}
    </div>
  )
}

const field = 'w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/**
 * Flow works out which behaviour the line shows and whether it holds (POST …/record/draft, skills/draft-record), and
 * Record keeps it with a screenshot in one click. Edit fields picks it by hand; a flow that cannot draft opens them.
 */
function AddAsEvidence({ task, repo, text, page, line, onClose, onRecorded }: {
  task: string
  repo: string | null
  text: string
  /** The email's own page, screenshotted off screen; otherwise a card of the line. */
  page: string | null
  line: { mock: string; title: string; detail?: string | null; code?: 'title' | 'detail' }
  onClose: () => void
  onRecorded: () => void
}) {
  const behaviours = usePublished(task)?.record.behaviours ?? []
  const [proves, setProves] = useState(behaviours[0]?.id ?? '')
  const [observed, setObserved] = useState(text)
  const [result, setResult] = useState<EvidenceResult>('holds')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [proposal, setProposal] = useState<EvidenceProposal | null>(null)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!proves && behaviours[0]) setProves(behaviours[0].id)
  }, [behaviours, proves])
  useEffect(() => {
    let live = true
    void flow().draftRecord(task, { session: 'discuss', item: { observed: text, source: `mock:${line.mock}` } }).then((r) => {
      if (!live) return
      const p = r.ok && r.value ? r.value.proposals.find((x): x is EvidenceProposal => x.kind === 'evidence') : null
      if (!p) return setEditing(true)
      setProposal(p)
      setProves(p.about[0])
      setResult(p.result)
      setObserved(p.shows)
    })
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const drafting = !proposal && !editing
  const shows = behaviours.find((b) => b.id === proves)
  // Opened near the drawer's foot, the form comes into view whole.
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => void form.current?.scrollIntoView({ block: 'nearest' }), [])

  const save = async () => {
    setError(null)
    const pre = evidenceRequest({ task, proves: proves ? [proves] : [], result, observed })
    if ('error' in pre) return setError(pre.error)
    setBusy(true)
    const fail = (what: string, e: unknown) => (setBusy(false), setError(couldnt(what, e)))
    const taken = page ? await flow().app.mockPageShot(task, page, repo) : await flow().app.mockLineShot(line)
    if (!taken.ok) return fail('take the screenshot', taken.error)
    const shot = taken.value
    let screenshot: string | null = null
    if (shot) {
      const name = `${observed.slice(0, 60).replace(/[^\w ]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Mock'}.png`
      const bytes = shot.slice().buffer as ArrayBuffer
      const up = await flow().upload(task, { name, type: 'image/png', bytes })
      if (!up.ok || !up.value) return fail('keep the screenshot', up.error)
      screenshot = up.value.id
    }
    const r = await flow().addEvidence({ ...pre, screenshot })
    setBusy(false)
    if (!r.ok) return setError(couldnt('record it', r.error))
    if (r.value?.recorded === false) return setError("This version of flow can't record evidence yet.")
    onRecorded()
  }

  return (
    <form ref={form} className="flex flex-col gap-2 border-t border-border bg-surface-2 px-3 py-2.5" data-testid="mock-evidence-form"
      onSubmit={(e) => (e.preventDefault(), void save())}
      // Esc in the form cancels it, and leaves the drawer open.
      onKeyDown={(e) => e.key === 'Escape' && !busy && (e.preventDefault(), onClose())}>
      {drafting && (
        <div className="flex items-center gap-1.5 text-[12px] text-muted" role="status" data-testid="mock-evidence-drafting">
          <Sparkles className="size-3.5 animate-pulse" aria-hidden />Working out what it shows…
        </div>
      )}
      {proposal && !editing && (
        <div className="min-w-0 text-[13px] leading-5" data-testid="mock-evidence-proposal">
          <span className="text-muted">Shows that </span>
          <em className="font-medium text-text">{(shows?.statement ?? proves).replace(/\.$/, '')}</em>
          <span className="text-muted"> {result === 'holds' ? 'holds' : result === 'fails' ? 'does not hold' : 'may not hold'}</span>
          <div className="truncate text-[12px] text-faint" title={observed}>{observed}</div>
        </div>
      )}
      {editing && (behaviours.length ? (
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          Shows that
          <select className={cn(field, 'h-8')} value={proves} onChange={(e) => setProves(e.target.value)} data-testid="mock-evidence-behaviour">
            {behaviours.map((b) => <option key={b.id} value={b.id}>{b.statement}</option>)}
          </select>
        </label>
      ) : (
        <p className="m-0 text-[12px] text-muted">This change has no behaviours to prove yet.</p>
      ))}
      {editing && (
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          What you saw
          <textarea className={cn(field, 'min-h-[52px] py-1.5')} value={observed} onChange={(e) => setObserved(e.target.value)} data-testid="mock-evidence-text" />
        </label>
      )}
      <div className="flex items-center gap-2">
        {error && <span className="min-w-0 flex-1 text-[12px] text-failed" role="alert">{error}</span>}
        <span className="flex-1" />
        {proposal && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="cursor-pointer text-[12px] text-faint hover:text-text" data-testid="mock-evidence-edit">Edit fields</button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="outline" size="sm" loading={busy} disabled={!behaviours.length || drafting} data-testid="mock-evidence-save">Record</Button>
      </div>
    </form>
  )
}
