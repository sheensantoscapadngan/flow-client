// New card (design.md section 14): a small form of pickers. The repository (used last, on this Mac, or on GitHub,
// cloned when the card starts), its base branch, a ticket from a connected tracker (optional; your open tickets are
// listed), and a description in the chat composer (screenshots paste in). One line above Start says what will be
// made. What was typed survives closing the dialog; Cancel throws it away.
import { CloudDownload, FolderGit2, GitBranch, Pencil } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AttachedFile } from '../../../shared/attachments'
import { branchFor, githubName, matches, okBranch, whereRepo, worktreeFor, type Branches, type MyTickets, type Repo, type RepoSearch } from '../../../shared/repos'
import { maybeRef, type Connection, type Ticket, type TicketLookup } from '../../../shared/tickets'
import type { CardRequest, StreamLine } from '../../../shared/types'
import { flow } from '../api'
import { useAttachments, type Upload } from '../attach'
import { PromptInput, PromptInputAddFiles, PromptInputAttachments, PromptInputFooter, PromptInputTextarea } from '../ai-elements/prompt-input'
import { Button } from '../ui/button'
import { Page, PageHeader } from '../ui/page'
import { BUILD_STAGES, steps, type NextAct, type NextView } from '../../../shared/stages'
import { NextPanel, Stepper, type CancelAct } from './Next'
import { couldnt, plainError } from '../../../shared/errors'
import { Transcript } from './Chat'
import { MediaViewer, type Zoomed } from './Media'
import { Message, MessageContent } from '../ai-elements/message'
import { ConnectKey } from './Connections'
import { Picker, type PickerItem, type PickerSection } from './Picker'
import { RepoList } from './RepoList'
import { duplicateAt, multiSummary, repoFields, type RepoEntry } from '../../../shared/multi'
import { TicketCard } from './TicketCard'
import { SourceIcon } from './TicketChip'
import { ExternalMark, openGithub } from './PrChip'
import { RunsOn } from './RunsOn'
import { useHasOtherMachines } from './Machines'
import { followingLine, placementRepos, queuedLine } from '../../../shared/machines'
import { FromRecord } from './record/Earlier'
import { useEscape } from '../ui/escape'
import { cardTitle } from '../../../shared/display'
import { mod, thisMachine } from '../os'

type File_ = AttachedFile

interface Draft {
  repo: Repo | null
  base: string | null
  ticket: Ticket | null
  text: string
  files: File_[]
  branch: string | null
  /** The card's other repositories (design.md section 20). */
  others: RepoEntry[]
}

// Kept while the app runs, so a stray Esc or click outside loses nothing; Cancel and Start clear it.
let saved: Draft | null = null
// No card yet: a file waits with flow for the card's first message.
const uploadForNewCard: Upload = (file) => flow().upload('', file)

/** New change opened with words to start from (Start a new card, for a change of direction decided after a build):
 * they replace the box's text; the repository and the rest stay as last picked. */
export function prefillNewCard(text: string) {
  saved = { repo: null, base: null, ticket: null, files: [], branch: null, others: [], ...saved, text }
}

const REPO_ROWS = 8
const shortPath = (p: string, home: string) => (home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p)

export function NewCard({ onClose, onStart }: { onClose: () => void; onStart: (req: CardRequest, title: string) => void }) {
  const [repo, setRepo] = useState<Repo | null>(saved?.repo ?? null)
  const [base, setBase] = useState<string | null>(saved?.base ?? null)
  const [ticket, setTicket] = useState<Ticket | null>(saved?.ticket ?? null)
  const [text, setText] = useState(saved?.text ?? '')
  const { files, add, remove, removeLast } = useAttachments(uploadForNewCard, saved?.files ?? [])
  // A picture attached opens full size, as everywhere else.
  const [viewing, setViewing] = useState<Zoomed | null>(null)
  const [branch, setBranch] = useState<string | null>(saved?.branch ?? null)
  const [others, setOthers] = useState<RepoEntry[]>(saved?.others ?? [])
  const [home, setHome] = useState('')

  useEffect(() => {
    saved = { repo, base, ticket, text, files, branch, others }
  }, [repo, base, ticket, text, files, branch, others])

  const cancel = () => {
    saved = null
    onClose()
  }

  // ---- repositories
  const [repoQuery, setRepoQuery] = useState('')
  const [search, setSearch] = useState<RepoSearch | null>(null)
  const [searching, setSearching] = useState(true)
  const remembered = useRef<{ repo?: string; base?: string; repos?: string[] } | null>(null)
  useEffect(() => {
    let live = true
    setSearching(true)
    const t = setTimeout(async () => {
      const r = await flow().repos(repoQuery)
      if (!live) return
      setSearching(false)
      if (!r.ok || !r.value) return setSearch((s) => s ?? null)
      setHome(r.value.home)
      setSearch(r.value)
      // First open: the repository used last.
      if (!repoQuery && !saved?.repo) {
        const s: { repo?: string; base?: string; repos?: string[] } = remembered.current ?? (await flow().settings().then((x) => ({ ...x.newCard, repos: x.repos })))
        remembered.current = s
        const all = [...r.value.recent, ...r.value.local, ...r.value.remote]
        const want = s.repo ?? s.repos?.[0]
        const hit = all.find((x) => x.key === want || x.path === want) ?? r.value.recent[0] ?? r.value.local[0] ?? null
        if (live) setRepo((cur) => cur ?? hit)
      }
    }, repoQuery ? 200 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [repoQuery])

  // Each list shows 8 until asked for all.
  const [allOf, setAllOf] = useState<Set<string>>(new Set())
  const repoSections = useMemo<PickerSection[]>(() => {
    if (!search) return []
    const capped = (title: string, items: PickerItem[], note?: string): PickerSection => {
      if (items.length <= REPO_ROWS || allOf.has(title)) return { title, items, note }
      return {
        title,
        items: items.slice(0, REPO_ROWS),
        note: (
          <span className="flex flex-col gap-0.5">
            {note}
            <button type="button" className="cursor-pointer self-start text-[12px] text-muted hover:text-text" data-testid="repo-show-all"
              onMouseDown={(e) => e.preventDefault()} onClick={() => setAllOf((s) => new Set([...s, title]))}>
              Show all {items.length}
            </button>
          </span>
        )
      }
    }
    const row = (r: Repo): PickerItem => ({
      key: r.key,
      icon: r.path ? <FolderGit2 /> : <CloudDownload />,
      label: r.name,
      detail: whereRepo(r, home)
    })
    const q = repoQuery.trim()
    const named = githubName(q)
    const seen = new Set<string>()
    const fresh = (list: Repo[]) => list.filter((r) => !seen.has(r.key) && (seen.add(r.key), true))
    const sections: PickerSection[] = []
    if (named && (search.resolved || search.resolveError)) {
      sections.push({ title: 'From the link', items: search.resolved ? fresh([search.resolved]).map(row) : [], note: search.resolveError ?? undefined })
    }
    if (!q) sections.push(capped('Recent', fresh(search.recent).map(row)))
    sections.push(capped(`On ${thisMachine}`, fresh(search.local.filter((r) => named || matches(r, q))).map(row)))
    sections.push(capped('GitHub', fresh(search.remote).map(row), search.error ? `GitHub's list isn't available: ${search.error}` : undefined))
    return sections
  }, [search, repoQuery, home, allOf])

  const allRepos = useMemo(() => (search ? [search.resolved, ...search.recent, ...search.local, ...search.remote].filter((r): r is Repo => Boolean(r)) : []), [search])
  const pickRepo = (key: string) => {
    const r = allRepos.find((x) => x.key === key)
    if (r && r.key !== repo?.key) {
      setRepo(r)
      setBase(null)
    }
  }

  // ---- base branch
  const [branches, setBranches] = useState<Branches | null>(null)
  const [branchQuery, setBranchQuery] = useState('')
  const repoRef = repo?.github ?? repo?.path ?? ''
  useEffect(() => {
    if (!repoRef) return
    let live = true
    setBranches(null)
    flow().branches(repoRef).then((r) => {
      if (!live) return
      const b = r.ok && r.value ? r.value : { default: repo?.defaultBranch ?? null, branches: repo?.defaultBranch ? [repo.defaultBranch] : [] }
      setBranches(b)
      const keep = remembered.current?.repo === repo?.key ? remembered.current?.base : undefined
      setBase((cur) => cur ?? (keep && b.branches.includes(keep) ? keep : b.default ?? repo?.defaultBranch ?? null))
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoRef])
  const baseName = base ?? branches?.default ?? repo?.defaultBranch ?? null
  const branchSections = useMemo<PickerSection[]>(() => {
    const q = branchQuery.trim().toLowerCase()
    const list = (branches?.branches ?? []).filter((b) => !q || b.toLowerCase().includes(q)).slice(0, 200)
    return [{ title: 'Branches', items: list.map((b) => ({ key: b, icon: <GitBranch />, label: b, trail: b === branches?.default ? 'default' : undefined })) }]
  }, [branches, branchQuery])

  // ---- tickets
  const [mine, setMine] = useState<MyTickets | null>(null)
  const loadMine = useCallback(() => flow().myTickets().then((r) => setMine(r.ok && r.value ? r.value : { tickets: [], connections: [], error: r.error ?? null })), [])
  useEffect(() => {
    void loadMine()
  }, [loadMine])
  const [ticketQuery, setTicketQuery] = useState('')
  const [lookup, setLookup] = useState<{ ref: string; result: TicketLookup | null } | null>(null)
  const ref = maybeRef(ticketQuery) && /[-/]/.test(ticketQuery) ? ticketQuery.trim() : ''
  useEffect(() => {
    if (!ref) return setLookup(null)
    setLookup({ ref, result: null })
    let live = true
    const t = setTimeout(() => {
      flow().ticket(ref, repo?.path ?? undefined).then((result) => live && setLookup({ ref, result }), () => live && setLookup({ ref, result: { kind: 'none' } }))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [ref, repo?.path])
  const connections = mine?.connections ?? []
  const connected = connections.filter((c) => c.connected)
  const [connecting, setConnecting] = useState<Connection | null>(null)
  const found = lookup?.ref === ref ? lookup.result : null
  const ticketSections = useMemo<PickerSection[]>(() => {
    const row = (t: Ticket): PickerItem => ({ key: `${t.source}:${t.key}`, icon: <SourceIcon source={t.source} />, label: t.title ?? t.key, detail: t.state ?? undefined, trail: t.key })
    const sections: PickerSection[] = []
    if (ref) {
      const note = !found ? 'Looking it up…'
        : found.kind === 'not-connected' ? `Connect ${found.title} to use this ticket.`
        : found.kind === 'error' ? found.message
        : found.kind === 'none' ? 'No connected tracker knows this.' : undefined
      sections.push({ title: 'From the link', items: found?.kind === 'ticket' ? [row(found.ticket)] : [], note })
    }
    const q = ticketQuery.trim().toLowerCase()
    const list = (mine?.tickets ?? []).filter((t) => !q || ref || `${t.key} ${t.title ?? ''}`.toLowerCase().includes(q))
    if (!ref && connected.length) {
      sections.push({ title: 'Assigned to you', items: list.map(row),
        note: mine?.error ?? (!list.length ? (q ? 'None of your tickets match.' : 'Nothing is assigned to you.') : undefined) })
    }
    // Nothing connected: the list offers to connect, and a pasted link still works.
    if (!connected.length) {
      sections.push({ title: 'Trackers', items: connections.map((c) => ({ key: `connect:${c.source}`, icon: <SourceIcon source={c.source} />, label: `Connect ${c.title} to pick your tickets` })) })
    }
    return sections
  }, [ref, found, ticketQuery, mine, connected.length, connections])
  const pickTicket = (key: string) => {
    const source = key.startsWith('connect:') ? connections.find((c) => `connect:${c.source}` === key) : null
    if (source) return setConnecting(source)
    const all = [...(mine?.tickets ?? []), ...(found?.kind === 'ticket' ? [found.ticket] : [])]
    const t = all.find((x) => `${x.source}:${x.key}` === key)
    if (t) setTicket(t)
  }

  // ---- description and files
  const box = useRef<HTMLTextAreaElement>(null)
  const addFiles = useCallback((list: File[]) => {
    add(list)
    box.current?.focus()
  }, [add])
  const uploading = files.some((f) => f.state === 'uploading')
  const failed = files.find((f) => f.state === 'failed')

  // ---- what will be made
  const auto = ticket?.branch ?? (text.trim() ? branchFor(text) : null)
  const branchName = branch ?? auto
  const [editing, setEditing] = useState(false)
  // Three or more repositories: the summary folds to one line until asked.
  const [showRepos, setShowRepos] = useState(false)
  const extra = others.filter((e) => e.repo)
  const repoRows: RepoEntry[] = [{ repo, base: baseName }, ...others]
  const twice = duplicateAt(repoRows) >= 0
  // Where it runs (design.md section 13): Auto unless a machine is picked; only asked when there are others.
  const otherMachines = useHasOtherMachines()
  const [machine, setMachine] = useState('auto')
  const placeFor = placementRepos({ repos: repoRows.filter((e) => e.repo).map((e) => ({ repo: e.repo!.path ?? undefined, github: e.repo!.github ?? undefined })) })
  const ready = Boolean(repo && (ticket || text.trim()) && !uploading && !failed && !twice)
  const dirty = Boolean(ticket || text.trim() || files.length)
  const create = () => {
    if (!ready || !repo) return
    const notes = text.trim()
    const req: CardRequest = {
      ...repoFields(repoRows),
      ...(branch && branch !== auto ? { branch } : {}),
      ...(ticket ? { ticket: ticket.url ?? ticket.key } : {}),
      ...(notes ? { description: notes } : {}),
      ...(files.length ? { attachments: files.map((f) => f.id!).filter(Boolean) } : {}),
      ...(otherMachines ? { machine } : {})
    }
    saved = null
    onStart(req, ticket?.title ?? ticket?.key ?? cardTitle(notes))
  }

  // Esc closes (a picker's own Esc closes only its list), ⌘Enter starts, wherever the focus is.
  const keys = useRef({ onClose, create })
  keys.current = { onClose, create }
  useEscape(() => keys.current.onClose())
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && mod(e)) {
        e.preventDefault()
        keys.current.create()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  useEffect(() => box.current?.focus(), [])

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !dirty && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="New change" data-testid="new-card"
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-visible rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <h1 className="m-0 text-[15px] font-semibold">New change</h1>

        <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 gap-2">
          <Field label={others.length ? 'Repositories' : 'Repository'} className="min-w-0 flex-1">
            <Picker label="Repository" testid="repo" placeholder="Search repositories or paste a GitHub link"
              value={repo && (
                <>
                  {repo.path ? <FolderGit2 className="size-3.5 flex-none text-muted" /> : <CloudDownload className="size-3.5 flex-none text-muted" />}
                  <span className="truncate" data-testid="repo-value">{repo.name}</span>
                  {!repo.path && <span className="flex-none text-[12px] text-muted">Clones when you start</span>}
                </>
              )}
              query={repoQuery} onQuery={setRepoQuery} sections={repoSections} onPick={pickRepo} loading={searching}
              empty="No repositories match"
              footer={search?.sso.length ? (
                <div className="flex flex-col gap-0.5" data-testid="sso">
                  {search.sso.map((o) => (
                    <div key={o.org} className="flex min-w-0 items-center gap-1.5" data-testid="sso-org">
                      <span className="min-w-0 truncate">Authorize Flow's GitHub sign-in for {o.org}</span>
                      {o.url && <Button variant="link" className="flex-none text-[12px]" onClick={() => openGithub(o.url!)}>Authorize<ExternalMark /></Button>}
                    </div>
                  ))}
                </div>
              ) : undefined}
            />
          </Field>
          <Field label="Base branch" className="w-[180px] flex-none">
            <Picker label="Base branch" testid="base" placeholder="Search branches" disabled={!repo}
              value={baseName && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid="base-value">{baseName}</span></>}
              query={branchQuery} onQuery={setBranchQuery} sections={branchSections} onPick={setBase} loading={!branches && Boolean(repo)} empty="No branches match" />
          </Field>
          {/* With more rows under it, the first keeps their × slot empty so the pickers line up. */}
          {others.length > 0 && <span aria-hidden className="size-8 flex-none self-end" data-testid="remove-slot" />}
        </div>
        <RepoList entries={others} onChange={setOthers} taken={repo ? [repo.key] : []} />
        </div>

        {(connections.length > 0 || ticket) && (
          <Field label="Ticket" hint="optional">
            {ticket ? (
              <TicketCard ticket={ticket} onRemove={() => setTicket(null)} />
            ) : connecting ? (
              <ConnectKey c={connecting} onCancel={() => setConnecting(null)}
                onConnected={async () => {
                  setConnecting(null)
                  await loadMine()
                }} />
            ) : (
              <Picker label="Ticket" testid="ticket" placeholder={connected.length ? 'Search your tickets or paste a link' : 'Paste a ticket link'}
                value={null} query={ticketQuery} onQuery={setTicketQuery} sections={ticketSections} onPick={pickTicket}
                loading={!mine || Boolean(ref && !found)} empty={connected.length ? 'Nothing is assigned to you.' : 'Paste a ticket link.'} />
            )}
          </Field>
        )}

        <Field label="Description">
          <PromptInput className="rounded-md">
            <PromptInputAttachments files={files} onRemove={remove}
              onOpen={(f) => f.preview && setViewing({ src: f.preview, caption: f.name })} />
            {viewing && <MediaViewer zoom={viewing} onClose={() => setViewing(null)} />}
            <div className="[&_textarea]:min-h-[88px]">
              <PromptInputTextarea inputRef={box} value={text} onChange={setText} onSubmit={() => {}} onPasteFiles={addFiles}
                onRemoveLast={files.length ? removeLast : undefined}
                placeholder={ticket ? 'Add notes (optional)' : 'Describe the change'} />
            </div>
            <PromptInputFooter>
              <PromptInputAddFiles onFiles={addFiles} />
              {failed && <span className="min-w-0 flex-1 truncate px-1 text-[11px] text-failed">{failed.error ?? `${failed.name} was not accepted.`} Remove it to start.</span>}
            </PromptInputFooter>
          </PromptInput>
        </Field>

        {/* What the record already says about this, once there is something to go on; nothing when nothing fits. */}
        {(ticket || text.trim()) && (
          <FromRecord repos={repoRows.map((e) => (e.repo ? e.repo.github ?? e.repo.name : null)).filter((r, i, all) => r !== null || all.length === 1)}
            query={[ticket?.title, text.trim().slice(0, 300)].filter(Boolean).join(' ')} />
        )}

        {/* What will be made, in one line; nothing until there is a branch to name. */}
        <div className="-my-1 flex min-h-6 min-w-0 flex-col justify-center gap-1 text-[12px] text-muted">
          {repo && (branchName || editing) && (
            <p className="m-0 flex min-w-0 items-center gap-1 whitespace-nowrap" data-testid="summary">
              {extra.length ? multiSummary([{ repo, base: baseName }, ...extra], branchName ?? '', home).lead
                : repo.path ? 'New branch' : `Clones ${repo.github ?? repo.name}, then new branch`}{' '}
              {editing ? (
                <input autoFocus className="inline-block h-6 w-[240px] min-w-0 px-1.5 font-mono text-[12px]" defaultValue={branchName ?? ''} aria-label="Branch name" data-testid="branch-input"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      setEditing(false)
                    }
                  }}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim()
                    setBranch(v && okBranch(v) && v !== auto ? v : null)
                    setEditing(false)
                  }} />
              ) : (
                <button type="button" onClick={() => setEditing(true)} data-testid="branch"
                  title={`In ${shortPath(worktreeFor(repo, branchName!, home), home)}. Click to rename.`}
                  className="group inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-0.5 font-mono text-[12px] text-text underline decoration-border-strong decoration-dashed underline-offset-4 hover:bg-hover">
                  <span className="truncate">{branchName}</span>
                  <Pencil className="size-3 flex-none text-faint group-hover:text-muted group-focus-visible:text-muted" aria-hidden />
                </button>
              )}
              {extra.length ? <span className="flex-none">in each repository</span>
                : baseName && <>{' '}<span className="flex-none">from <span className="font-mono text-[12px] text-text">{baseName}</span></span></>}
            </p>
          )}
          {/* Each repository the card branches, in one line each: its name, the branch and where it starts; the worktree's
              path in the tooltip (design.md section 20). Three or more fold to one line. */}
          {repo && branchName && extra.length > 0 && (() => {
            const all = [{ repo, base: baseName }, ...extra].filter((e) => e.repo)
            const folded = all.length >= 3 && !showRepos
            return (
              <div className="flex min-w-0 flex-col gap-0.5" data-testid="summary-worktrees">
                {folded ? (
                  <p className="m-0 flex min-w-0 items-center gap-1 whitespace-nowrap" data-testid="summary-folded">
                    {all.length} repositories · new branch <span className="font-mono text-text">{branchName}</span>
                    <button type="button" className="cursor-pointer px-1 text-muted underline-offset-2 hover:text-text hover:underline" onClick={() => setShowRepos(true)}>Show</button>
                  </p>
                ) : all.map((e) => (
                  <p key={e.repo!.key} className="m-0 min-w-0 truncate whitespace-nowrap" title={shortPath(worktreeFor(e.repo!, branchName, home), home)} data-testid="summary-repo">
                    <span className="text-text">{e.repo!.github ?? e.repo!.name}</span>: new branch <span className="font-mono text-text">{branchName}</span>
                    {e.base && <> from <span className="font-mono text-text">{e.base}</span></>}
                  </p>
                ))}
              </div>
            )
          })()}
        </div>

        {/* Runs on's menu opens above its line, in the footer; the buttons stay on the bottom line. */}
        <div className="flex items-end justify-end gap-2">
          <div className="min-w-0 flex-1"><RunsOn repos={placeFor} value={machine} onChange={setMachine} /></div>
          <Button variant="ghost" onClick={cancel}>Cancel</Button>
          <span title={ready ? undefined : uploading ? 'Wait for the files to finish' : failed ? 'Remove the file that was not accepted' : twice ? 'A repository is listed twice' : 'Pick a ticket or describe the change'}>
            <Button variant="default" disabled={!ready} onClick={create} kbd="⌘↵" data-testid="start">Start planning</Button>
          </span>
        </div>
      </div>
    </div>
  )
}

function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <div className="mb-1.5 text-[12px] font-medium text-text">
        {label}
        {hint && <span className="ml-1.5 font-normal text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

/** Where the clone is, from its stream lines: the repository and the percent (null when nothing is cloned). */
/** The clone's thin bar, under the Next panel's sentence. */
function CloneBar({ percent }: { percent: number }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Cloning" data-testid="clone-bar">
      <div className="h-full rounded-full bg-running transition-[width] duration-500 ease-out" style={{ width: `${Math.max(percent, 2)}%` }} />
    </div>
  )
}

function cloneState(lines: StreamLine[]): { repo: string; percent: number } | null {
  const clone = lines.filter((l) => l.type === 'flow' && (l.event === 'clone' || l.event === 'clone_progress'))
  if (!clone.length || lines.some((l) => l.type === 'flow' && l.event === 'card_created')) return null
  const last = clone[clone.length - 1] as Record<string, unknown>
  const percent = last.phase === 'done' ? 100 : typeof last.percent === 'number' ? last.percent : 0
  return percent >= 100 ? null : { repo: String(last.repo ?? '').replace(/^https:\/\/github\.com\//, ''), percent }
}

/**
 * A change being made reads like the change it becomes (design.md section 24): its name, where it runs, the stages
 * at Planning, and the Next panel saying what is happening (the clone, with its bar; waiting for room or for its
 * machine's Flow update, with Cancel beside it; or why it wasn't made). Nothing is needed from the person until
 * Claude's first turn.
 */
function pendingView(error: string | null, queued: Queued | undefined, says: string, cancelError: string | null): PendingView {
  const none = { notes: [], primary: null, secondary: null, working: null }
  if (error) return { ...none, state: 'stopped', says: couldnt('create the change', error) }
  if (queued) return { ...none, state: 'running', says: queuedLine(queued.reason ?? null), notes: cancelError ? [{ text: cancelError, needs: true }] : [],
    primary: { kind: 'tab', label: 'Back to Build', tab: 'behaviour' }, secondary: { kind: 'cancel', label: 'Cancel' } }
  return { ...none, state: 'running', says }
}

/** The queue's entry for a change that waits its turn (the `queued` line). */
type Queued = { id: string; reason?: string }
type PendingView = Omit<NextView, 'primary' | 'secondary'> & { primary: NextAct | CancelAct | null; secondary: NextAct | CancelAct | null }

export function NewCardProgress({ req, title, onReady, onBack, run, onMade }: {
  req: CardRequest
  title: string
  onReady: (task: string) => void
  /** Once the card exists (or waits in a machine's queue): Start a new card's change leaves the card it came from. */
  onMade?: () => void
  onBack: () => void
  /** How the card is made, when not New change's own call: Build this from a chat (design.md section 37). */
  run?: (onLine: (l: StreamLine) => void) => Promise<{ ok: boolean; error?: string; task?: string }>
}) {
  const [lines, setLines] = useState<StreamLine[]>([])
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)
  // Placed on another machine, or waiting for room on one (design.md section 13).
  const placed = lines.find((l) => l.type === 'flow' && l.event === 'placed') as { machine?: string } | undefined
  const queued = (lines.find((l) => l.type === 'flow' && l.event === 'queued') as { queued?: Queued } | undefined)?.queued
  // Cancel on a change that waits its turn takes it out of the queue, as its Build board tile's Cancel does.
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const cancel = async () => {
    if (!queued) return
    setCancelling(true)
    setCancelError(null)
    const r = await flow().machines.cancel(queued.id)
    setCancelling(false)
    // Why, in plain words, as on the tile (Flow's reason), never the queue's id.
    if (!r.ok) return setCancelError(plainError(r.error))
    onBack()
  }
  // The person may go elsewhere while Claude takes the first turn; then the card is not opened over what they are doing.
  const here = useRef(true)
  useEffect(() => () => void (here.current = false), [])
  useEffect(() => {
    if (started.current) return
    started.current = true
    let buf: StreamLine[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const onLine = (l: StreamLine) => {
      buf = [...buf, l]
      timer ??= setTimeout(() => ((timer = undefined), setLines(buf)), 30)
    }
    ;(run ? run(onLine) : flow().createCard(req, onLine))
      .then((r) => {
        // Made (or queued for a machine with room): what waited on the card existing runs, wherever the person is now.
        if (r.ok && (r.task || buf.some((l) => l.type === 'flow' && l.event === 'queued'))) onMade?.()
        if (!here.current) return
        setLines(buf)
        if (r.ok && r.task) onReady(r.task)
        else if (!(r.ok && buf.some((l) => l.type === 'flow' && l.event === 'queued'))) setError(r.error ?? 'Flow did not make it.')
      })
  }, [req, onReady, run, onMade])
  const clone = cloneState(lines)
  const repo = clone?.repo || req.github || ''
  // What the change needs follows it to the machine it runs on: said only while it is being copied.
  const following = followingLine(lines)
  const detail = clone ? `Cloning ${repo} · ${clone.percent}%. Nothing needed from you.` : following ?? 'Making the branch. Nothing needed from you.'
  // The first message shows as sent at once, so the page is never empty while the repository arrives.
  const first = req.description?.trim() && !req.ticket ? [{ type: 'user_message', text: req.description.trim() } as StreamLine] : []
  return (
    <Page narrow>
      <PageHeader title={title} back={{ label: 'Build', onClick: onBack }} crumb />
      <header className="card-head mb-3 flex min-w-0 flex-col gap-2 pt-1">
        <h1 className="m-0 text-[20px] leading-[1.3] font-semibold tracking-[-0.01em] text-text [overflow-wrap:anywhere]" data-testid="change-title">{title}</h1>
        {placed?.machine && placed.machine !== 'local' && (
          <div className="flex min-h-6 min-w-0 items-center gap-2" data-testid="head-row">
            <span className="text-[12px] text-muted" data-testid="placed">Runs on {placed.machine}</span>
          </div>
        )}
        <Stepper steps={steps(BUILD_STAGES, 'planning', false)} className="mt-1" />
      </header>
      <div data-testid={queued ? 'queued' : 'clone-progress'} data-done={!clone}>
        <NextPanel view={pendingView(error, queued, detail, cancelError)} onAct={(a) => (a.kind === 'cancel' ? void cancel() : onBack())} onNote={() => {}}
          busy={cancelling ? 'cancel' : null}
          extra={clone && !error ? <CloneBar percent={clone.percent} /> : null} />
      </div>
      {queued || error ? null : clone ? (
        // While the repository arrives: what was asked, as sent, in the reading column; no empty box.
        <div className="mx-auto flex w-full max-w-[760px] flex-col items-end gap-1.5 pt-2" data-testid="clone-waiting">
          {first.length > 0 && (
            <Message from="user" data-testid="user-message"><MessageContent className="whitespace-pre-wrap break-words">{req.description!.trim()}</MessageContent></Message>
          )}
          <span className="text-[12px] text-muted">Planning starts when the clone finishes.</span>
        </div>
      ) : (
        <Transcript lines={[...first, ...lines]} empty="Making the branch…" />
      )}
    </Page>
  )
}
