// Machines (design.md section 13): every machine Flow runs on, this Mac first, each with its status, what it runs now
// (its changes and reviews, each a link to the card) and how loaded it is; a row opens the machine's own page. Another
// machine's page has Set up (This Mac's checklist for that machine, MachineSetup.tsx), Repair with Claude where its
// checks fail (Repair.tsx, run by that machine's own Flow), where its Flow stands (flow home keeps it on this Mac's)
// with Update now, and Forget in ⋯. Also the machine a card runs on, as a small chip on its tile and its head once
// there is more than this Mac.
import { Check, ChevronDown, ChevronRight, Laptop, Server } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  addError, flowLine, flowProblem, machineAction, machineName, machineState, names, problems, reachProblem,
  signInLines, SIGN_INS, updateFailureStands, updatingWords, type FlowLine, type MachineEntry, type SignInLine
} from '../../../shared/machines'
import {
  cardEngine, cardShort, LOCAL, machineIdOf, remoteStatus, workOn, type CardEngine, type MachineOption, type MachineStatus, type MachineWork,
  type StatusTone
} from '../../../shared/fleet'
import { describe } from '../../../shared/checks'
import { health, machineFacts, remoteChecks, toneOf } from '../../../shared/health'
import { reachKey } from '../../../shared/link'
import { endOf } from '../../../shared/signins'
import type { Connection } from '../../../shared/tickets'
import type { TaskSummary } from '../../../shared/types'
import { flow, useRepeat } from '../api'
import { Dot, type Tone } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { Banner, Skeleton } from '../ui/feedback'
import { MoreMenu, useMenu } from '../ui/menu'
import { PageHeader } from '../ui/page'
import { ModelsSection } from './Models'
import { StorageSection } from './Storage'
import { LineSection } from './Line'
import { openSettings } from '../views/settings-open'
import { SignIn, signInStep } from '../views/Setup'
import { ConnectKey } from './Connections'
import { ButtonProgress } from './Progress'
import { toWorking, type Working } from '../../../shared/progress'
import { RepairButton } from './Repair'
import { LinkCheckRow, LinkLineRow, MoveConfirm } from './RemoteAccess'
import { checkAgain, dismissRemoval, useLink } from '../link'
import { CheckWords } from './CheckWords'
import { FineRow, LoadLine, MachineHead, PANEL, ProblemRow, RunningHere, Section } from './MachinePage'
import { THIS_MACHINE, thisMachine } from '../os'
import { couldnt } from '../../../shared/errors'

// ---------------------------------------------------------------------------------------------- the list

let known: MachineEntry[] | undefined
const listeners = new Set<(m: MachineEntry[]) => void>()

/** While an update runs on a machine, the list is asked for this often, so its end shows soon after it ends. */
const UPDATE_LOOK_MS = 5000

/** Every machine, this Mac first: asked once a minute while something shows them (every few seconds while a machine's
 * Flow is being updated), and at once after a change. Each look is also when flow home updates a machine that is
 * behind (design.md section 13): the app only shows it. */
export function useMachines(): [MachineEntry[] | undefined, (fresh?: boolean) => Promise<void>, string | null] {
  const [list, setList] = useState(known)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async (fresh = false) => {
    const r = await reloadMachines(fresh)
    setError(r)
  }, [])
  useEffect(() => {
    listeners.add(setList)
    return () => void listeners.delete(setList)
  }, [])
  // Never two at once, however slow the machines are to answer (shared/poll.ts).
  const updating = Boolean(list?.some((m) => m.update?.state === 'checking' || m.update?.state === 'updating'))
  useRepeat(load, updating ? UPDATE_LOOK_MS : 60_000, [load])
  return [list, load, error]
}

/** A machine on remote access can be reached when remote access can: once that starts, loses or finds its relay, or
 * a machine drops, the machines are asked again at once (shared/link.ts reachKey). Not while remote access is
 * stopped: it starts again by itself, or the app is quitting, and asking then only records that nothing answers.
 * Mounted once, by the app. */
export function useMachinesFollowLink(): void {
  const link = useLink()
  const key = reachKey(link)
  const running = link.running
  const last = useRef(key)
  useEffect(() => {
    if (last.current === key) return
    last.current = key
    if (running) void reloadMachines(true)
  }, [key, running])
}

let asked = 0
let shown = 0

/** Asks for the machines again and tells everything showing them; the error in words, or null. Two looks can be under
 * way at once (the minute's, and one after a change): an answer to an earlier look never replaces a later one's. */
export async function reloadMachines(fresh = false): Promise<string | null> {
  const turn = ++asked
  const r = await flow().machines.list(fresh)
  if (!r.ok || !r.value) return r.error ?? "Couldn't list the machines."
  if (turn < shown) return null
  shown = turn
  known = r.value
  settleRuns(r.value, turn)
  for (const l of listeners) l(r.value)
  return null
}

// Putting this Mac's Flow on a machine (`flow machine update`) from its Update now, Try now or Put Flow there. flow home
// does it by itself too (its `update`): one update of a machine at a time, which a click while one runs follows. The
// page shows the click's progress wherever it was started.
interface FlowRun { busy: boolean; progress: Working | null; error: string | null; running: string[] | null }
const IDLE: FlowRun = { busy: false, progress: null, error: null, running: null }
const flowRuns = new Map<string, FlowRun>()
const runListeners = new Set<() => void>()
/** The last look at the machines asked for before each run's error: only a later look says how the machine stands since. */
const failedAt = new Map<string, number>()

function setRun(host: string, run: FlowRun) {
  if (run.error && !flowRuns.get(host)?.error) failedAt.set(host, asked)
  flowRuns.set(host, run)
  for (const l of runListeners) l()
}

/** What a click's update ended on is said while the machine is as that left it. Once a later look says its Flow is on
 * this Mac's, however it got there (flow home's own update, another computer's, someone there), or that another update
 * of it runs, or the machine is gone, it is over for good: the line says how the machine's Flow stands now
 * (shared/machines.ts updateFailureStands). */
function settleRuns(list: MachineEntry[], turn: number) {
  for (const [host, run] of flowRuns) {
    if (!run.error || turn <= (failedAt.get(host) ?? 0)) continue
    const m = list.find((x) => x.id === host)
    if (!m || !updateFailureStands(flowLine(m, list))) setRun(host, { ...run, error: null })
  }
}

/** Puts this Mac's Flow on `host`. Update now (no `force`) stops while cards run there and asks first (`running`);
 * Update anyway goes ahead (`force`); Try now (`auto`) is flow home's own update, again at once: it never goes back to
 * an older Flow, and while cards run there it waits for them as before, without asking. */
export async function updateFlow(host: string, force: boolean, auto = false): Promise<void> {
  if (flowRuns.get(host)?.busy) return
  setRun(host, { ...IDLE, busy: true })
  const r = await flow().machines.update(host, force, (l) => {
    if (l.event === 'progress') setRun(host, { ...(flowRuns.get(host) ?? IDLE), progress: toWorking(l) })
  }, auto)
  const running = r.ok && r.running?.length ? r.running : null
  setRun(host, { ...IDLE, error: r.ok ? null : addError(r.error ?? 'It did not finish.').line, running: auto ? null : running })
  await reloadMachines(true)
}

/** Each machine's run, kept current. */
function useFlowRuns(): (host: string) => FlowRun {
  const [, render] = useState(0)
  useEffect(() => {
    const l = () => render((n) => n + 1)
    runListeners.add(l)
    return () => void runListeners.delete(l)
  }, [])
  return (host) => flowRuns.get(host) ?? IDLE
}

function useFlowRun(host: string): [FlowRun, () => void] {
  const runOf = useFlowRuns()
  return [runOf(host), () => setRun(host, { ...runOf(host), running: null })]
}

/** Whether other machines are known: the page is then "Machines", and New card offers where to run. */
export function useHasOtherMachines(): boolean {
  const [list] = useMachines()
  return (list ?? []).some((m) => !m.this)
}

const STATE_TONE: Record<StatusTone, Tone> = { ready: 'ready', needs: 'needs', failed: 'failed', neutral: 'neutral' }

/** This Mac when the registry lists nothing (a Flow without the machine routes, or only this Mac). */
export const THIS_MAC: MachineEntry = {
  id: LOCAL, host: null, name: THIS_MACHINE, this: true, source: 'this', reachable: true, latency_ms: 0, error: null, doctor: null, capacity: null
}

/**
 * The Machines page's list: every machine, this Mac first. A row says its status, what it runs now (each card a link
 * to it) and how loaded it is; it opens the machine's own page. `local` is this Mac's status, from its own checks.
 */
export function MachineList({ list, error, local, localAction, tasks, onOpen, onOpenCard, onSetUp }: {
  list: MachineEntry[] | undefined
  error: string | null
  local: MachineStatus
  /** This Mac's one thing to do on its row (Repair with Claude while its checks fail). */
  localAction?: ReactNode
  tasks: TaskSummary[] | undefined
  onOpen: (id: string) => void
  onOpenCard: (t: TaskSummary) => void
  onSetUp: (host: string) => void
}) {
  const [, reload] = useMachines()
  if (!list && !error) return <Skeleton className="mb-4 h-24" />
  const shown = list?.length ? list : [THIS_MAC]
  return (
    <section className="mb-6" data-testid="machines">
      {error && <Banner className="mb-2">{error}</Banner>}
      <div className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-surface">
        {shown.map((m) => {
          const status = m.this ? local : remoteStatus(m)
          const flowNow = flowLine(m, shown)
          const work = workOn(m, tasks)
          const action = machineAction(m)
          const wrong = m.this ? [] : problems(m)
          return (
            // The whole row opens the machine; its name is the button the keyboard reaches, and the links and the one
            // thing to do on it are their own.
            <div key={m.id} onClick={() => onOpen(m.id)} data-testid="machine-row" data-machine={m.id}
              data-state={m.this ? (status.tone === 'ready' ? 'ready' : 'problem') : machineState(m)}
              className="group flex min-w-0 cursor-pointer flex-col gap-1 px-4 py-2.5 transition-colors duration-150 ease-out hover:bg-hover">
              <div className="flex min-h-7 min-w-0 items-center gap-2.5">
                <MachineIcon local={m.this} className="size-4 flex-none text-muted" />
                <button type="button" onClick={(e) => (e.stopPropagation(), onOpen(m.id))} data-testid="machine-name"
                  className="min-w-0 cursor-pointer truncate rounded-sm text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                  {machineName(m)}
                </button>
                <span className="flex flex-none items-center gap-1.5 text-xs text-muted" data-testid="machine-status" title={wrong.join('\n') || undefined}>
                  <Dot tone={STATE_TONE[status.tone]} />{status.words}
                </span>
                <span className="flex-1" />
                {/* One thing to do, or none (shared/machines.ts machineAction), right on the row. */}
                <span className="flex flex-none items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  {m.this ? localAction : action === 'setup' ? (
                    <Button variant="outline" size="sm" onClick={() => onSetUp(m.id)} data-testid="machine-setup-open">Set up</Button>
                  ) : action === 'repair' ? (
                    <RepairButton machine={m.id} where={machineName(m)} problems={`To fix on ${machineName(m)}: ${wrong.join('; ')}`}
                      onEnded={() => void reload(true)} />
                  ) : null}
                </span>
                <ChevronRight className="size-3.5 flex-none text-faint transition-colors group-hover:text-muted" aria-hidden />
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 pl-[26px]">
                {/* One that can't be reached says nothing of what it runs: Flow can't tell. */}
                {(m.reachable || work.builds.length + work.reviews.length > 0) && <WorkLinks work={work} onOpenCard={onOpenCard} />}
                {m.reachable && <LoadLine capacity={m.capacity} work={work} />}
                {flowNow && <FlowLineRow host={m.id} name={machineName(m)} line={flowNow} to={m.update?.to} />}
                {/* How it stands with remote access, for one reached through it or being moved onto it (section 53). */}
                {!m.this && <LinkLineRow host={m.id} />}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/**
 * A machine row's Flow line (shared/machines.ts flowLine): where its Flow stands against this Mac's, quiet while it is
 * up to date, with Update now or Try now on it. A click there never opens the machine.
 */
function FlowLineRow({ host, name, line, to }: { host: string; name: string; line: FlowLine; to?: string | null }) {
  const [run, clearRunning] = useFlowRun(host)
  const busy = run.busy && !line.busy
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5 text-xs', line.tone === 'ready' && !busy ? 'text-faint' : 'text-muted')}
      data-testid="machine-flow-line" data-state={busy ? 'updating' : line.state}>
      <span className="truncate">Flow · {busy ? updatingWords(to) : line.words}</span>
      <span className="flex flex-none items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        {line.action && !run.busy && (
          <button type="button" onClick={() => void updateFlow(host, false, line.action === 'try')} data-testid="machine-flow-action"
            className="cursor-pointer rounded-sm text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            {line.action === 'try' ? 'Try now' : 'Update now'}
          </button>
        )}
        {run.error && <span className="truncate text-failed" data-testid="machine-update-error">{run.error}</span>}
        <UpdateConfirm host={host} name={name} running={run.running} onClose={clearRunning} />
      </span>
    </div>
  )
}

/** Update now while cards run there: what runs, and Update anyway (it may stop them partway) or Cancel. */
function UpdateConfirm({ host, name, running, onClose }: { host: string; name: string; running: string[] | null; onClose: () => void }) {
  if (!running) return null
  return (
    <Confirm title={`Update Flow on ${name} now?`} action="Update anyway" testid="update-confirm"
      onCancel={onClose}
      onConfirm={() => {
        onClose()
        void updateFlow(host, true)
      }}>
      {running.length === 1
        ? `${running[0]} is running there. Updating changes Flow under it, so it may stop partway; you can run it again after. Otherwise Flow updates it once it finishes.`
        : `${running.join(', ')} are running there. Updating changes Flow under them, so they may stop partway; you can run them again after. Otherwise Flow updates it once they finish.`}
    </Confirm>
  )
}

/** "Building: Org name required, … · Reviewing: PR #123": each card a link to it, a few of each, then how many more. */
function WorkLinks({ work, onOpenCard }: { work: MachineWork; onOpenCard: (t: TaskSummary) => void }) {
  const groups = ([['Building', work.builds], ['Reviewing', work.reviews]] as const).filter(([, l]) => l.length)
  if (!groups.length) return <div className="text-xs text-faint" data-testid="machine-work" data-empty="true">Nothing running</div>
  return (
    <div className="truncate text-xs text-muted" data-testid="machine-work">
      {groups.map(([label, cards], gi) => (
        <span key={label} data-testid={`machine-work-${label === 'Building' ? 'builds' : 'reviews'}`}>
          {gi > 0 && <span className="text-faint"> · </span>}
          {label}:{' '}
          {cards.slice(0, 2).map((t, i) => (
            <span key={t.name}>
              {i > 0 && ', '}
              <button type="button" onClick={(e) => (e.stopPropagation(), onOpenCard(t))} data-testid="machine-card" data-card={t.name}
                title={t.title || t.name}
                className="cursor-pointer rounded-sm text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                {cardShort(t)}
              </button>
            </span>
          ))}
          {cards.length > 2 && <span>{` and ${cards.length - 2} more`}</span>}
        </span>
      ))}
    </div>
  )
}

/**
 * Another machine's page: its status and why, what it runs, how loaded it is, where its Flow stands with Update now
 * or Try now, and its one thing to do (Set up, the same checklist as This Mac's, or Repair with Claude), with Try
 * again and Forget in ⋯.
 */
export function RemoteMachine({ m, list, tasks, onBack, onSetUp, onOpenCard }: {
  m: MachineEntry
  list: MachineEntry[]
  tasks: TaskSummary[] | undefined
  onBack: () => void
  onSetUp: (host: string) => void
  onOpenCard: (t: TaskSummary) => void
}) {
  const [, reload] = useMachines()
  const [forgetting, setForgetting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forgetError, setForgetError] = useState<string | null>(null)
  const [details, setDetails] = useState(false)
  const [trying, setTrying] = useState(false)
  // Remote access (section 53): Use remote access for a machine added by its address, once remote access is on.
  const link = useLink()
  const [moving, setMoving] = useState(false)
  const canMove = link.available && link.setUp && !link.hosts.some((h) => h.host === m.id)
  const removing = link.work?.kind === 'remove' && link.work.host === m.id && !link.work.done ? link.work.words : null
  // Update now, Try now (or Put Flow there): onto this Mac's Flow, its progress lines inside its button. With cards
  // running there Update now asks first (`running`), and goes ahead only when confirmed.
  const [run, clearRunning] = useFlowRun(m.id)
  const { busy: updating, progress: updateProgress, error: updateError } = run
  const flowNow = flowLine(m, list)
  const name = machineName(m)
  const state = machineState(m)
  const status = remoteStatus(m)
  const away = !m.reachable ? reachProblem(m) : null
  // It answers without a report: Flow isn't there (its row puts it there), or isn't answering (Set up checks it).
  const noFlow = !away && !m.capacity ? flowProblem(m) : null
  const wrong = away ? [] : problems(m)
  const work = workOn(m, tasks)
  const checks = health(remoteChecks(m))
  // Its progress inside the button while a click's update runs; a click then follows the same update (one at a time).
  const updateButton = (label: string, auto = false) => (
    <Button size="sm" onClick={() => void updateFlow(m.id, false, auto)} aria-busy={updating || undefined}
      className={updating && updateProgress ? 'relative overflow-hidden' : undefined} data-testid="machine-update">
      {updating ? 'Updating' : label}
      {updating && updateProgress && <ButtonProgress w={updateProgress} />}
    </Button>
  )
  // flow home's own update runs there: its line says so, and there is nothing to press until it ends.
  const flowAction = updating ? updateButton('') : flowNow?.action === 'try' ? updateButton('Try now', true)
    : flowNow?.action === 'update' ? updateButton('Update now') : null
  const tryAgain = async () => {
    setTrying(true)
    // A machine reached through remote access is asked that way too.
    if (link.setUp) void checkAgain()
    await reload(true).finally(() => setTrying(false))
  }
  // Flow missing there has its own button, on its row: the top bar's Set up moves to ⋯.
  const action = noFlow?.kind === 'missing' ? null : machineAction(m)
  const more = [
    { label: trying ? 'Checking…' : state === 'away' ? 'Try again' : 'Check again', onSelect: () => void (!trying && tryAgain()), testid: 'machine-retry' },
    ...(action !== 'setup' ? [{ label: noFlow ? 'Set up' : 'Set up again', onSelect: () => onSetUp(m.id), testid: 'machine-setup-again' }] : []),
    ...(canMove ? [{ label: 'Use remote access', onSelect: () => setMoving(true), testid: 'machine-move' }] : []),
    // One listed in machine.json's "machines" is taken out there, not here.
    ...(m.source !== 'settings' ? [{ label: 'Forget machine', onSelect: () => setForgetting(true), testid: 'machine-forget' }] : [])
  ]
  return (
    <div data-testid="machine-detail" data-machine={m.id} data-state={state}>
      <PageHeader title={name} crumb back={{ label: 'Machines', onClick: onBack }}>
        {/* One thing to do, or none (shared/machines.ts machineAction): the same checklist as This Mac's while something
            is missing there, or Repair where its checks fail that setting up doesn't cover. */}
        {action === 'setup' && <Button size="sm" onClick={() => onSetUp(m.id)} data-testid="machine-setup-open">Set up</Button>}
        {action === 'repair' && (
          <RepairButton machine={m.id} where={name} problems={`To fix on ${name}: ${wrong.join('; ')}`} onEnded={() => void reload(true)} />
        )}
        <MoreMenu label={`More for ${name}`} items={more} />
      </PageHeader>
      {forgetError && <Banner className="mb-3">{forgetError}</Banner>}
      <MachineHead local={false} name={name} tone={trying ? 'neutral' : status.tone}
        status={trying ? 'Checking…' : status.words}
        facts={machineFacts(m)} />
      {/* The same checks panel as This Mac's: what needs the person, each a row with what fixes it, then the rest. The
          one thing to do for the whole machine (Set up, Repair) is in the top bar. */}
      <Section title="Checks" testid="checks">
        <ul className={PANEL} data-testid="machine-problems">
          {away && (
            <ProblemRow tone="failed" id="reach">
              <span className="min-w-0 flex-1">
                <span data-testid="machine-reach">{away.line}</span>
                {away.details && (
                  <button type="button" aria-expanded={details} onClick={() => setDetails((d) => !d)}
                    className="ml-1.5 cursor-pointer rounded px-0.5 text-muted underline decoration-border-strong underline-offset-2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60"
                    data-testid="machine-details">Details</button>
                )}
                {details && away.details && (
                  <code className="mt-1 block rounded bg-surface-2 px-2 py-1 font-mono text-[11px] break-words select-text" data-testid="machine-details-text">{away.details}</code>
                )}
              </span>
            </ProblemRow>
          )}
          {noFlow && (
            <ProblemRow tone={noFlow.kind === 'missing' ? 'needs' : 'failed'} id="flow"
              action={noFlow.kind === 'missing' && !flowNow?.busy && updateButton('Put Flow there')}>
              <span className="min-w-0 flex-1" data-testid="machine-flow" data-problem={noFlow.kind}>
                <span>{noFlow.kind === 'missing' && (updating || flowNow?.busy) ? `Putting Flow on ${name}…` : noFlow.line}</span>
                {noFlow.details && (
                  <button type="button" aria-expanded={details} onClick={() => setDetails((d) => !d)}
                    className="ml-1.5 cursor-pointer rounded px-0.5 text-muted underline decoration-border-strong underline-offset-2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60"
                    data-testid="machine-details">Details</button>
                )}
                {details && noFlow.details && (
                  <code className="mt-1 block rounded bg-surface-2 px-2 py-1 font-mono text-[11px] break-words select-text" data-testid="machine-details-text">{noFlow.details}</code>
                )}
                {updateError && <span className="block text-[12px] text-failed" data-testid="machine-update-error">{updateError}</span>}
              </span>
            </ProblemRow>
          )}
          {checks.problems.map((d) => {
            const end = endOf(d)
            return (
              <ProblemRow key={d.id} tone={toneOf(d) === 'failed' ? 'failed' : 'needs'} id={d.id}
                action={d.id?.startsWith('signin.') && (
                  // A sign-in there is done from its Set up, at that sign-in, as the Connections rows do.
                  <Button variant="outline" size="sm" onClick={() => onSetUp(m.id)} data-testid="machine-sign-in">{end ? 'Sign in again' : 'Sign in'}</Button>
                )}>
                <CheckWords words={describe(d)} />
              </ProblemRow>
            )
          })}
          {/* Where its Flow stands (shared/machines.ts flowLine): flow home keeps it on this Mac's by itself. */}
          {flowNow && !noFlow && (
            <ProblemRow tone={updating ? 'neutral' : flowNow.tone} id="flow.version" action={flowAction}
              testid={flowNow.action ? 'problem' : 'fine'}>
              <span className="min-w-0 flex-1" data-testid="machine-flow-update" data-state={updating && !flowNow.busy ? 'updating' : flowNow.state}>
                <span className="font-medium">Flow</span>
                <span className="text-muted"><span aria-hidden className="text-faint"> · </span>{updating && !flowNow.busy ? updatingWords(m.update?.to) : flowNow.words}</span>
                {updateError && <span className="block text-[12px] text-failed" data-testid="machine-update-error">{updateError}</span>}
              </span>
            </ProblemRow>
          )}
          <LinkCheckRow host={m.id} reachSaid={Boolean(away)} onMoved={() => void reload(true)} />
          {m.reachable && m.capacity && m.doctor && <FineRow others={checks.problems.length > 0 || Boolean(flowNow)} names={[]} />}
        </ul>
      </Section>
      {m.reachable && m.capacity && <ModelsSection machine={m.id} where={name} toolsOnly onSettings={openSettings} onSetUp={() => onSetUp(m.id)} />}
      {m.reachable && <StorageSection machine={m.id} capacity={m.capacity} />}
      {/* How many changes it works on at a time, over the cards there (design.md section 55). */}
      {m.reachable && <LineSection machine={m.id} capacity={m.capacity} />}
      {/* One that can't be reached says nothing of what it runs: Flow can't tell. */}
      {(m.reachable || work.builds.length + work.reviews.length > 0) && <RunningHere work={work} capacity={m.reachable ? m.capacity : null} onOpenCard={onOpenCard} />}
      <UpdateConfirm host={m.id} name={name} running={run.running} onClose={clearRunning} />
      {forgetting && (
        <Confirm title={`Forget ${name}?`} action="Forget" busy={busy} testid="forget-confirm"
          onCancel={() => setForgetting(false)}
          onConfirm={async () => {
            setBusy(true)
            const r = await flow().machines.forget(m.id)
            setBusy(false)
            setForgetting(false)
            setForgetError(r.ok ? null : couldnt(`forget ${name}`, r.error))
            // What became of taking it off remote access is said here (or by the Machines page, for one that has
            // not heard yet): the state need not keep it.
            dismissRemoval(m.id)
            await reload(true)
            if (r.ok) onBack()
          }}>
          Its changes and reviews keep running there but leave your boards, and Flow stops sending it your settings.
          {removing && <span className="mt-2 block text-muted" role="status" data-testid="forget-progress">{removing}</span>}
        </Confirm>
      )}
      {moving && <MoveConfirm host={m.id} name={name} onClose={() => setMoving(false)} onMoved={() => void reload(true)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------- connections

const SIGN_IN_TONE: Record<SignInLine['state'], Tone> = { in: 'ready', ending: 'needs', out: 'needs', missing: 'needs', unknown: 'neutral' }

/**
 * The Machines page's last group: GitHub, Claude and Codex on every machine, from each one's doctor,
 * and the ticket sources (Linear) on this Mac. What the engine doesn't report says so. A machine signed out has Sign
 * in: on This Mac the sign-in runs in place, on another machine it opens that machine's Set up at its sign-in. The
 * person signs in themselves, in their browser.
 */
export function ConnectionsGroup({ list, onSetUp, signInHere = false }: {
  list: MachineEntry[]
  onSetUp?: (host: string) => void
  /** This Mac's sign-ins can run from here (not with demo data). */
  signInHere?: boolean
}) {
  const [sources, setSources] = useState<Connection[] | null>(null)
  const [connecting, setConnecting] = useState<string | null>(null)
  const refresh = useCallback(() => flow().connections().then(setSources, () => setSources([])), [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const others = list.filter((m) => !m.this).map(machineName)
  const all = list.map(machineName)
  // Linear always has a row; any other source the engine lists gets one too.
  const shown: (Connection | { source: string; title: string; missing: true })[] = sources === null ? [] : [
    ...(sources.some((c) => c.source === 'linear') ? [] : [{ source: 'linear', title: 'Linear', missing: true as const }]),
    ...sources
  ]
  return (
    <section className="mb-6" data-testid="connections-group">
      <h2 className="mb-2 px-1 text-[12px] font-medium text-muted">Connections</h2>
      <div className="divide-y divide-border rounded-[10px] border border-border bg-surface">
        {SIGN_INS.map((s) => (
          <ConnectionRow key={s.tool} title={s.title} id={s.tool}>
            {signInLines(list, s.tool).map((l) => (
              <Line key={l.state + (l.why ?? '')} tone={SIGN_IN_TONE[l.state]} state={l.state}>
                {l.state === 'in' && `Signed in on ${names(l.machines)}`}
                {l.state === 'missing' && (
                  <>
                    <span>Not installed on {names(l.machines)}</span>
                    {/* Set up there installs it, as This Mac's setup does. */}
                    {onSetUp && l.hosts.map((h) => (
                      <Button key={h} variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => onSetUp(h)} data-testid="connection-set-up">
                        {l.machines.length > 1 ? `Set up ${h}` : 'Set up'}
                      </Button>
                    ))}
                  </>
                )}
                {l.state === 'unknown' && `Can’t tell on ${names(l.machines)}: ${l.why}`}
                {(l.state === 'out' || l.state === 'ending') && (
                  <>
                    {/* A sign-in that ends soon or ended (shared/signins.ts) says so, with the same Sign in. */}
                    <span>{l.state === 'ending' ? `Signed in on ${names(l.machines)}, ${l.why}` : l.why === 'expired' ? `Sign-in expired on ${names(l.machines)}` : `Not signed in on ${names(l.machines)}`}</span>
                    {l.thisMac && signInHere && signInStep(s.tool) && (
                      <SignIn step={signInStep(s.tool)!} label={l.machines.length > 1 ? `Sign in on ${THIS_MACHINE}` : 'Sign in'}
                        onDone={() => void reloadMachines(true)} />
                    )}
                    {onSetUp && l.hosts.map((h) => (
                      <Button key={h} variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => onSetUp(h)} data-testid="connection-sign-in">
                        {l.machines.length > 1 ? `Sign in on ${h}` : 'Sign in'}
                      </Button>
                    ))}
                  </>
                )}
              </Line>
            ))}
          </ConnectionRow>
        ))}
        {shown.map((c) => (
          <ConnectionRow key={c.source} title={c.title} id={c.source}>
            {'missing' in c ? (
              <Line tone="neutral" state="unknown">Can’t tell on {names(all)}: update Flow there to see {c.title}</Line>
            ) : (
              <>
                {connecting === c.source && !c.connected ? (
                  <ConnectKey c={c} buttons className="py-1" onCancel={() => setConnecting(null)}
                    onConnected={async () => { setConnecting(null); await refresh() }} />
                ) : (
                  <Line tone={c.connected ? 'ready' : 'neutral'} state={c.connected ? 'in' : 'out'}>
                    <span>{c.connected ? `Connected on ${THIS_MACHINE}${c.account ? ` as ${c.account}` : ''}` : `Not connected on ${THIS_MACHINE}`}</span>
                    {!c.connected && (
                      <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={() => setConnecting(c.source)} data-testid="connection-connect">Connect</Button>
                    )}
                  </Line>
                )}
                {others.length > 0 && <Line tone="neutral" state="unknown">Can’t tell on {names(others)}: update Flow there to see {c.title}</Line>}
              </>
            )}
          </ConnectionRow>
        ))}
      </div>
    </section>
  )
}

function ConnectionRow({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 px-4 py-2" data-testid="connection-row" data-source={id}>
      <span className="text-[13px] leading-6">{title}</span>
      <div className="flex min-w-0 flex-col">{children}</div>
    </div>
  )
}

function Line({ tone, state, children }: { tone: Tone; state: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" data-testid="connection-line" data-state={state}>
      <Dot tone={tone} />
      {children}
    </div>
  )
}

/** Before any other machine: one plain line, with the way to add one. */
export function NoOtherMachines({ onAdd }: { onAdd: () => void }) {
  return (
    <p className="-mt-3 mb-6 px-1 text-xs text-muted" data-testid="machines-none">
      Only {thisMachine} so far.{' '}
      <button type="button" onClick={onAdd} data-testid="machines-none-add"
        className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
        Add a machine
      </button>{' '}
      to run changes on your servers too.
    </p>
  )
}

// ---------------------------------------------------------------------------------------------- labels

/** A machine's icon, the same everywhere it is named: a laptop for this Mac, a server for the others. */
export function MachineIcon({ local, className }: { local: boolean; className?: string }) {
  return local ? <Laptop className={className} aria-hidden /> : <Server className={className} aria-hidden />
}

/** Where each card runs, from the boards' latest list (App keeps it), for the label on a card's head. */
let where = new Map<string, string | null>()
let several = false
/** Opens a machine's page from a card's head (App sets it). */
let openMachine: ((id: string) => void) | null = null

export function rememberMachines(tasks: TaskSummary[] | undefined) {
  if (!tasks) return
  where = new Map(tasks.map((t) => [t.name, t.machine ?? null]))
  several = tasks.some((t) => Boolean(t.machine))
}

export function setMachineOpener(open: ((id: string) => void) | null) {
  openMachine = open
}

/** Opens a machine's page, from anything that names one (a chat on it). */
export function goToMachine(id: string) {
  openMachine?.(id)
}

/**
 * Whether cards say where they run: always, once the board has its cards, "This Mac" included, so a glance at a tile
 * says where it is working (2026-12-15; it used to wait for a second machine). The boards' filter still waits for one.
 */
export function useShowsMachines(tasks: TaskSummary[] | undefined): boolean {
  return Boolean(tasks)
}

/** The machine a card runs on, as a small chip: on a tile (inert), or on a card's head, where it opens the machine. */
export function MachineChip({ machine, onOpen, testid = 'machine-label' }: { machine: string | null; onOpen?: () => void; testid?: string }) {
  const body = (
    <>
      <MachineIcon local={!machine} />
      <span className="truncate">{machine ?? THIS_MACHINE}</span>
    </>
  )
  const look = 'inline-flex min-w-0 flex-none items-center gap-1 text-muted [&_svg]:flex-none'
  if (!onOpen) return <span className={cn(look, 'max-w-[60%] [&_svg]:size-3')} data-testid={testid}>{body}</span>
  return (
    <button type="button" onClick={onOpen} title={`Open ${machine ?? THIS_MACHINE}`} data-testid={testid}
      className={cn(look, 'cursor-pointer rounded px-1 py-0.5 text-[12px] outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5')}>
      {body}
    </button>
  )
}

/** The machine a card runs on, when the boards know it is not this Mac; null otherwise. */
export const runsOn = (name: string): string | null => (several ? where.get(name) ?? null : null)

/** What the Flow a card runs on can do (shared/fleet.ts cardEngine): the boards' machine for it, or its key's
 * `<machine>:` before the boards have it. */
export function useCardEngine(card: string): CardEngine {
  const [list] = useMachines()
  const i = card.lastIndexOf(':')
  return cardEngine(where.get(card) ?? (i > 0 ? card.slice(0, i) : null), list)
}

/** Opens a machine's page by the name a card gives it (runsOn), when the app can; null before App sets it. */
export function useOpenMachine(): ((machine: string) => void) | null {
  const [list] = useMachines()
  return openMachine ? (machine: string) => openMachine?.(machineIdOf({ machine }, list ?? [])) : null
}

/** A card's head: where it runs (This Mac too), once the boards say so; a click opens that machine's page. */
export function MachineLabel({ name }: { name: string }) {
  const [list] = useMachines()
  if (!where.has(name)) return null
  const machine = where.get(name) ?? null
  return <MachineChip machine={machine} onOpen={openMachine ? () => openMachine?.(machineIdOf({ machine }, list ?? [])) : undefined} />
}

// ---------------------------------------------------------------------------------------------- the boards' filter

/**
 * A board narrowed to one machine (design.md section 13): "All machines", then this Mac and each machine with how many
 * of the board's cards run there. Shown only once there is more than this Mac.
 */
export function MachineFilter({ options, value, onChange }: { options: MachineOption[]; value: string | null; onChange: (id: string | null) => void }) {
  const { open, setOpen, toggle, menu, list } = useMenu({ width: 240, from: 'end' })
  if (options.length < 2) return null
  const on = options.find((o) => o.id === value)
  const pick = (id: string | null) => {
    onChange(id)
    setOpen(false)
  }
  const item = (id: string | null, label: string, count: number | null, local?: boolean) => (
    <button key={id ?? 'all'} type="button" role="menuitemradio" aria-checked={value === id} onClick={() => pick(id)}
      data-testid="machine-filter-option" data-machine={id ?? 'all'}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:flex-none">
      <Check className={cn(value === id ? 'text-text' : 'invisible')} aria-hidden />
      {local !== undefined && <MachineIcon local={local} className="text-muted" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== null && <span className="text-xs text-muted tabular-nums">{count}</span>}
    </button>
  )
  return (
    <div {...menu} data-testid="machine-filter">
      <Button variant="ghost" size="sm" className={cn(!on && 'text-muted')} aria-haspopup="menu" aria-expanded={open} onClick={toggle}
        title="Show the cards on one machine" data-testid="machine-filter-button">
        {on ? <MachineIcon local={on.this} /> : <Server aria-hidden />}
        <span className="max-w-[160px] truncate">{on ? on.name : 'All machines'}</span>
        <ChevronDown className="size-3" aria-hidden />
      </Button>
      {open && (
        <div {...list} role="menu" className="rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]">
          {item(null, 'All machines', null)}
          {options.map((o) => item(o.id, o.name, o.count, o.this))}
        </div>
      )}
    </div>
  )
}
