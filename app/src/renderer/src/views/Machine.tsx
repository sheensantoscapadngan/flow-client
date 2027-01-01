// Machines: the list of every machine (components/Machines.tsx), and a machine's own page. This Mac's: until setup is
// done its body is the setup checklist; after, the same page as another machine's (components/MachinePage.tsx): a head
// that says what this Mac is and how it is, its checks from `flow doctor --json --offline` in the app's own words
// (checks.ts) and one status vocabulary (health.ts), what needs the person as rows of their own and the rest one line
// that opens to the areas, then what runs here now. Repair with Claude is in the top bar while a check fails
// (Repair.tsx, in the Ask overlay), Check again in its ⋯.
import { ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { describe } from '../../../shared/checks'
import { endOf } from '../../../shared/signins'
import { ACCOUNTS, areaName, health, machineFacts, summary, toneOf, type Area, type HealthTone } from '../../../shared/health'
import { CheckWords } from '../components/CheckWords'
import type { SetupState } from '../../../shared/setup'
import type { DoctorItem, MachineInfo, TaskSummary } from '../../../shared/types'
import { flow } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Page, PageHeader } from '../ui/page'
import { MoreMenu } from '../ui/menu'
import { Connections } from '../components/Connections'
import { ConnectionsGroup, MachineList, NoOtherMachines, RemoteMachine, THIS_MAC, useMachines } from '../components/Machines'
import { FineRow, MachineHead, PANEL, ProblemRow, RunningHere, Section, StatusMark } from '../components/MachinePage'
import { LOCAL, localStatus, workOn } from '../../../shared/fleet'
import { machineName, type MachineEntry } from '../../../shared/machines'
import { MachineSetup } from '../components/MachineSetup'
import { RemoteAccess } from '../components/RemoteAccess'
import { checkAgain, linkOn } from '../link'
import { InlineAsk } from '../components/InlineAsk'
import { RepairButton } from '../components/Repair'
import { ModelsSection } from '../components/Models'
import { StorageSection } from '../components/Storage'
import { LineSection } from '../components/Line'
import { openSettings } from './settings-open'
import { runStep, SetupChecklist, SetupProgress, SignIn, signInStep } from './Setup'
import { THIS_MACHINE, thisMachine } from '../os'
import { sentence } from '../../../shared/errors'

/** Which Flow the app runs: the one it came with (by its commit), or a developer's checkout. */
function engineLine(info: MachineInfo): string {
  const e = info.engine
  if (!e) return 'Not in this copy of the app'
  if (e.origin === 'dev') return `${tilde(e.root)}${e.dirty ? ' with changes' : ''}, from FLOW_APP_ENGINE`
  return info.appVersion ? `Flow ${info.appVersion}` : `Flow ${e.commit?.slice(0, 7) ?? ''}, came with the app`
}

/** A path with the home folder shown as ~, as a person would write it. */
export const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~')

/** This Mac's checks as its page shows them: on the Flow the app came with, its update checks say nothing to a person,
 * and the connections have their own group. */
export function shownChecks(info: MachineInfo): DoctorItem[] {
  return (info.engine?.origin === 'bundled' ? info.doctor.filter((d) => !d.id?.startsWith('update.')) : info.doctor)
    .filter((d) => !d.id?.startsWith('connection.'))
}

/**
 * The Machines page (`id` unset): every machine, this Mac first, what each runs and how loaded it is. A machine's own
 * page (`id`): This Mac's checks (or its setup checklist until it is set up), or another machine's status, work and
 * actions (components/Machines.tsx RemoteMachine).
 */
export function Machine({ id, info, setup, setupDone, tasks, onChange, onSetupDone, onOpenMachine, onOpenCard }: {
  /** The machine whose page this is: "local" for this Mac, else its id; unset for the list. */
  id?: string
  info: MachineInfo | undefined
  /** Whether this Mac is set up from the app (not demo data, not FLOW_APP_SETUP=0). */
  setup: boolean
  setupDone: boolean
  tasks: TaskSummary[] | undefined
  onChange: (m: MachineInfo) => void
  onSetupDone: () => void
  /** A machine's page, or the list (null). */
  onOpenMachine: (id: string | null) => void
  onOpenCard: (t: TaskSummary) => void
}) {
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<SetupState>()
  // `fresh` (Check again): the Mac checked now, not the last half minute's answer.
  const refresh = useCallback(async (fresh = false) => {
    const s = await flow().setup.state(fresh)
    setState(s)
    return s
  }, [])
  useEffect(() => {
    if (setup) void refresh()
  }, [setup, refresh])
  const [machines, reloadMachines, listError] = useMachines()
  const others = (machines ?? []).some((m) => !m.this)

  const check = async () => {
    setBusy(true)
    try {
      if (setup) await refresh(true)
      onChange(await flow().reconnect())
      // Remote access, when it is set up: whether its relay and its machines answer.
      if (linkOn()) void checkAgain()
      // The other machines too, asked again rather than the last answer.
      await reloadMachines(true)
    } finally {
      setBusy(false)
    }
  }
  const local = id === LOCAL
  const checklist = local && setup && state && (!state.done || !setupDone)
  const [failed, setFailed] = useState(false)
  const loading = !info || (local && setup && !state)
  // Set up another machine: a host, or null for Add a machine (which asks for one); undefined while closed.
  const [settingUp, setSettingUp] = useState<string | null | undefined>(undefined)
  const remote = id && !local ? machines?.find((m) => m.id === id) : undefined
  const localEntry = machines?.find((m) => m.this)
  const localFails = info ? shownChecks(info).filter((d) => d.level === 'fail') : []
  const toList = () => onOpenMachine(null)

  return (
    <Page narrow data-testid="machine" data-page={id ?? 'list'}>
      {/* Repair with Claude opens here, over the page (InlineAsk). */}
      <InlineAsk task={null} kind="build" session="discuss" at={{ view: 'machine', name: id ?? null }} place={remote ? machineName(remote) : local ? THIS_MACHINE : 'Machines'}>
      {!id ? (
        <>
          <PageHeader title="Machines">
            {/* A Flow without the machine routes lists none: nothing to add to. */}
            {(machines?.length ?? 0) > 0 && <Button variant="outline" size="sm" onClick={() => setSettingUp(null)} data-testid="machine-add">Add a machine</Button>}
            <MoreMenu label="More for the machines" items={[{ label: busy ? 'Checking…' : 'Check again', onSelect: () => void (!busy && check()), testid: 'machines-check' }]} />
          </PageHeader>
          <MachineList list={machines} error={listError} tasks={tasks} onOpen={onOpenMachine} onOpenCard={onOpenCard} onSetUp={setSettingUp}
            local={info ? localStatus(shownChecks(info), setupDone, localEntry) : { words: 'Checking…', tone: 'neutral', attention: false }}
            localAction={!setupDone && setup ? (
              <Button variant="outline" size="sm" onClick={() => onOpenMachine(LOCAL)} data-testid="machine-setup-local">Set up</Button>
            ) : localFails.length > 0 && (
              <RepairButton machine={null} where={THIS_MACHINE} onEnded={() => void flow().machine(true).then(onChange)}
                problems={`To fix: ${localFails.map((d) => describe(d).title).join(', ')}`} />
            )} />
          {!others && (machines?.length ?? 0) > 0 && <NoOtherMachines onAdd={() => setSettingUp(null)} />}
          {/* Remote access (section 53): an offer until it is set up, then how it stands. Nothing in a copy without it. */}
          {(machines?.length ?? 0) > 0 && (
            <RemoteAccess listed={machines?.map((m) => m.id)} adding={settingUp !== undefined} after={others ? 'list' : 'line'} onSetUp={setSettingUp} onChecked={() => void reloadMachines(true)} />
          )}
          {others && <ConnectionsGroup list={machines ?? []} onSetUp={setSettingUp} signInHere={setup} />}
        </>
      ) : remote ? (
        <RemoteMachine key={remote.id} m={remote} list={machines ?? []} tasks={tasks} onBack={toList} onSetUp={setSettingUp} onOpenCard={onOpenCard} />
      ) : !local ? (
        // A machine the list no longer has (forgotten, or not answered yet).
        <>
          <PageHeader title={id} back={{ label: 'Machines', onClick: toList }} />
          {machines ? <p className="text-[13px] text-muted" data-testid="machine-gone">Flow doesn’t list {id} now.</p> : <Skeleton />}
        </>
      ) : (
        <>
          {/* The page has its own heading (the head below), so the top bar's title is only where you are. */}
          <PageHeader title={checklist && !state.done ? `Set up ${thisMachine}` : THIS_MACHINE} crumb={!checklist && !loading} back={{ label: 'Machines', onClick: toList }}>
            {!checklist && localFails.length > 0 && (
              <RepairButton machine={null} where={THIS_MACHINE} onEnded={() => void flow().machine(true).then(onChange)}
                problems={`To fix: ${localFails.map((d) => describe(d).title).join(', ')}`} />
            )}
            <MoreMenu label={`More for ${THIS_MACHINE}`}
              items={[{ label: busy ? 'Checking…' : 'Check again', onSelect: () => void (!busy && check()), testid: 'machine-retry' }]} />
          </PageHeader>
          {loading ? (
            <Skeleton />
          ) : checklist ? (
            <>
              {!state.done && <SetupProgress state={state} failed={failed} />}
              <SetupChecklist state={state} refresh={() => refresh(true)} onDone={onSetupDone} onFailed={setFailed} />
              <Connections />
              {(info.engine || info.source !== 'fixtures') && <p className="mt-6 mb-0 text-[12px] text-muted"><Engine info={info} /></p>}
            </>
          ) : (
            <>
              <ThisMacHead info={info} entry={localEntry} busy={busy} />
              <Checks info={info} onChange={onChange} signIn={setup} />
              {/* A tool chosen for a role but not here yet: This Mac's setup (its checklist) asks for it. */}
              <ModelsSection machine={null} where={THIS_MACHINE} toolsOnly onSettings={openSettings} onSetUp={setup ? () => void refresh(true) : undefined} />
              <StorageSection machine={null} capacity={localEntry?.capacity} />
              <LineSection machine={null} capacity={localEntry?.capacity} />
              <RunningHere work={workOn(localEntry ?? THIS_MAC, tasks)} capacity={localEntry?.capacity} onOpenCard={onOpenCard} />
            </>
          )}
        </>
      )}
      {settingUp !== undefined && (
        <MachineSetup host={settingUp ?? undefined} onClose={(changed) => {
          setSettingUp(undefined)
          if (changed) void reloadMachines(true)
        }} />
      )}
      </InlineAsk>
    </Page>
  )
}

/** The Flow the app runs, its commit in the tooltip. */
function Engine({ info }: { info: MachineInfo }) {
  return <span title={info.engine?.commit ? `Engine ${info.engine.commit}` : undefined} data-testid="engine">{engineLine(info)}</span>
}

/** This Mac's head: its name, how it is, and what it is (its own name, processors, memory, and the Flow it runs). */
function ThisMacHead({ info, entry, busy }: { info: MachineInfo; entry: MachineEntry | undefined; busy: boolean }) {
  const doctor = shownChecks(info)
  const status: { words: string; tone: HealthTone | 'neutral' } = busy ? { words: 'Checking…', tone: 'neutral' }
    : doctor.length ? summary(doctor)
    : { words: info.source === 'fixtures' ? 'Demo data. Nothing here is checked.' : (info.source === 'none' && sentence(info.note)) || `Flow could not check ${thisMachine}.`, tone: 'neutral' }
  const engine = (info.engine || info.source !== 'fixtures') ? <Engine info={info} /> : null
  return <MachineHead local name={THIS_MACHINE} tone={status.tone} status={status.words} statusTestid="machine-summary" facts={[...machineFacts(entry), engine]} />
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label={`Looking at ${thisMachine}`}>
      <div className="mb-3 flex items-center gap-3.5">
        <div className="size-11 animate-pulse rounded-[10px] bg-surface-2" />
        <div className="flex flex-col gap-2">
          <div className="h-4 w-40 animate-pulse rounded bg-surface-2" />
          <div className="h-3 w-56 animate-pulse rounded bg-surface-2" />
        </div>
      </div>
      {[0, 1].map((i) => <div key={i} className="h-11 animate-pulse rounded-lg bg-surface-2" />)}
    </div>
  )
}

type Fixing = { fixing: string | null; fixError: { id: string; text: string } | null; signIn?: boolean
  onFix: (id: string) => Promise<void>; onChange: (m: MachineInfo) => void }

/**
 * This Mac's checks (shared/health.ts): each that needs the person a row of its own, with the one thing that fixes it;
 * the rest one quiet line that opens to every area, and each area to its checks. Accounts holds the connections.
 */
function Checks({ info, onChange, signIn }: {
  info: MachineInfo; onChange: (m: MachineInfo) => void
  /** A signed-out account gets Sign in on its row (not with demo data, whose Mac is not this one). */
  signIn?: boolean
}) {
  const [all, setAll] = useState(false)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [fixing, setFixing] = useState<string | null>(null)
  const [fixError, setFixError] = useState<{ id: string; text: string } | null>(null)
  const onFix = async (id: string) => {
    setFixing(id)
    setFixError(null)
    try {
      const res = await runStep('rest', { item: id }, () => {})
      if (!res.ok) setFixError({ id, text: res.error ?? 'That did not finish.' })
      onChange(await flow().reconnect())
    } finally {
      setFixing(null)
    }
  }
  // On the Flow the app came with, updates come with the app: the engine's update checks say nothing to a person.
  const doctor = shownChecks(info)
  // Demo data, or no answer: nothing is checked, and the connections are all there is.
  if (!doctor.length) return <Connections />
  const h = health(doctor)
  const fx: Fixing = { fixing, fixError, signIn, onFix, onChange }
  const toggle = (name: string) => setOpened((cur) => {
    const next = new Set(cur)
    if (!next.delete(name)) next.add(name)
    return next
  })
  return (
    <Section title="Checks" testid="checks">
      <ul className={PANEL}>
        {h.problems.map((d) => (
          <ProblemRow key={d.id ?? d.message} tone={toneOf(d) === 'failed' ? 'failed' : 'needs'} id={d.id} action={<CheckAction d={d} {...fx} />}>
            <CheckWords words={describe(d)}><FixError d={d} fx={fx} /></CheckWords>
          </ProblemRow>
        ))}
        <FineRow others={h.problems.length > 0} names={h.fine} open={all} onToggle={() => setAll((v) => !v)} />
        {all && h.areas.map((a) => <AreaRow key={a.name} area={a} open={opened.has(a.name)} onToggle={() => toggle(a.name)} fx={fx} />)}
      </ul>
    </Section>
  )
}

function FixError({ d, fx }: { d: DoctorItem; fx: Fixing }) {
  const e = fx.fixError
  return e && e.id === d.id ? <span className="block text-[12px] text-failed">{e.text}</span> : null
}

const RANK: Record<HealthTone, number> = { failed: 0, needs: 1, ready: 2 }

/** An area: its name, its status in the page's one vocabulary, and its checks under it once opened. */
function AreaRow({ area, open, onToggle, fx }: { area: Area; open: boolean; onToggle: () => void; fx: Fixing }) {
  return (
    <li className="check-group" data-testid="check-group" data-group={area.name} data-open={open}>
      <button type="button" aria-expanded={open} onClick={onToggle}
        className="check-group-head flex min-h-10 w-full cursor-pointer items-center gap-3 py-2 pr-4 pl-[42px] text-left outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <h3 className="m-0 min-w-0 flex-1 truncate text-[13px] font-normal text-text">{areaName(area.name)}</h3>
        <span className="flex w-32 flex-none items-center gap-2">
          <StatusMark tone={area.status.tone} />
          <span className="min-w-0 truncate text-[12px] text-muted" data-testid="check-group-summary">{area.status.words}</span>
        </span>
        <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150 ease-out', open && 'rotate-90')} aria-hidden />
      </button>
      {open && (
        <div className="checks divide-y divide-border border-t border-border">
          {[...area.checks].sort((a, b) => RANK[toneOf(a)] - RANK[toneOf(b)]).map((d, i) => (
            <div className="check flex min-h-9 flex-wrap items-center gap-3 py-2 pr-4 pl-[58px] text-[13px]" key={d.id ?? i} data-testid="check" data-id={d.id}>
              <StatusMark tone={toneOf(d)} />
              <CheckWords words={describe(d)}><FixError d={d} fx={fx} /></CheckWords>
              <CheckAction d={d} {...fx} />
            </div>
          ))}
          {area.name === ACCOUNTS && <div className="pl-9"><Connections rows /></div>}
        </div>
      )}
    </li>
  )
}

/** The one thing that fixes a check, on its row: Sign in (again), Fix, or doctor's own fix when the app has no words. */
function CheckAction({ d, fixing, signIn, onFix, onChange }: Fixing & { d: DoctorItem }) {
  // A sign-in that ends soon (still ok) or ended (shared/signins.ts) offers Sign in again on its row too.
  const end = endOf(d)
  const account = signIn && (d.level !== 'ok' && d.action?.kind === 'signin' ? signInStep(d.action.step)
    : end && d.id?.startsWith('signin.') ? signInStep(d.id.slice(7)) : null)
  // An account left signed out (an optional one, after setup): its sign-in, here (QA L10).
  if (account) return <SignIn step={account} label={end ? 'Sign in again' : 'Sign in'} onDone={() => void flow().reconnect().then(onChange)} />
  if (d.level !== 'ok' && d.action && d.action.kind !== 'signin')
    return (
      <Button size="sm" disabled={fixing !== null} onClick={() => void onFix(d.id!)} data-testid="check-fix">
        {fixing === d.id ? 'Fixing…' : d.id === 'settings.folder' ? 'Start with defaults' : 'Fix'}
      </Button>
    )
  if (!describe(d).own && d.fix && d.level !== 'ok') return <code className="fix rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted select-all">{d.fix}</code>
  return null
}
