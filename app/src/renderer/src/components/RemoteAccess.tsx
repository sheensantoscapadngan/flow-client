// Remote access (design.md section 53): reaching machines from anywhere through one small server of the person's own.
// On the Machines page: a quiet offer until it is set up, then a small part that says it is on, with Check again and
// Remove, and what needs a look. Set up remote access is a dialog in the manner of Add a machine: the server's
// address, one line to paste there, "Is this your relay server?" with the words both sides show, then progress until it is on.
// The pieces of a pasted line (the line with Copy, the question, the progress, what went wrong) are shared with Add a
// machine (MachineSetup.tsx), which starts with a line once remote access is on. A machine's row and page say in one
// quiet line how it stands with remote access.
//
// Every sentence is the state's own (`words`, `error`, `problem`) or one from shared/link.ts. What a program said is
// only under Details. The state and the clicks are renderer/src/link.ts.
import { Check, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  FORGET_WARNING, forgetTitle, JOIN_ENDED, joinWords, LINE_LIFE, lineLeft, lineWait, LINK_OFFER, LINKED, RELAY_ABOUT, RELAY_STEPS, linkLine, moveTitle, moveWarning, noCandidateWords, notMineWords, notSetUp, notSetUpWords,
  pendingWords, phraseCheck, relayAddress, relayAt, REMOVE_TITLE, REMOVE_WARNING, STARTS_AGAIN, systemLine, unheard, WANTS_TO_JOIN,
  type JoinMode, type LinkJoinView, type LinkLine
} from '../../../shared/link'
import { flow } from '../api'
import { cancelJoin, cancelMove, checkAgain, confirmJoin, dismissRemoval, dismissWork, forgetMachine, moveMachine, removeRelay, setUpRelay, useLink, type Said } from '../link'
import { Dot } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { useEscape } from '../ui/escape'
import { Banner } from '../ui/feedback'
import { PANEL, ProblemRow, Section } from './MachinePage'
import { useNow, WaitLine } from './Progress'

// ---------------------------------------------------------------------------------------------- a pasted line

/** Enter confirms a step's main action wherever the focus is, but on a control of the dialog, whose own Enter it is. */
export function useEnter(fn: () => void, on = true) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!on) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('[role="dialog"]') && /^(BUTTON|A|INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return
      e.preventDefault()
      ref.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [on])
}

/** The plain line, and what a program said under Details. */
function Details({ text, testid = 'link-details' }: { text: string | null; testid?: string }) {
  const [open, setOpen] = useState(false)
  if (!text) return null
  return (
    <>
      {' '}
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid={testid}
        className="cursor-pointer rounded text-muted underline decoration-border-strong underline-offset-2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        Details
      </button>
      {open && <code className="mt-1 block rounded bg-surface-2 px-2 py-1 font-mono text-[11px] break-words select-text" data-testid={`${testid}-text`}>{text}</code>}
    </>
  )
}

/** A step's number in its circle, a check once it is behind. */
export function StepNumber({ n, done }: { n: number; done?: boolean }) {
  return (
    <span className="flex size-5 flex-none items-center justify-center rounded-full border border-border-strong text-[11px] text-muted tabular-nums" aria-hidden>
      {done ? <Check className="size-3" /> : n}
    </span>
  )
}

/** One numbered step of a dialog: its number, what it is, and its body. */
export function JoinStep({ n, label, done, children }: { n: number; label: ReactNode; done?: boolean; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2.5" data-testid="join-step" data-step={n} data-done={Boolean(done)}>
      <StepNumber n={n} done={done} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] leading-5" data-testid="join-step-label">{label}</div>
        {children}
      </div>
    </div>
  )
}

/**
 * The line to paste: one line, cut short where the box ends, never wrapped and never a field. A click selects all of
 * it, and Copy copies all of it. Under it, that it works once and for how long still. While it is being made, that.
 */
export function JoinLine({ join }: { join: LinkJoinView }) {
  const [copied, setCopied] = useState(false)
  const now = useNow(Boolean(join.line), 5000)
  useEffect(() => setCopied(false), [join.line])
  if (!join.line) return join.state === 'waiting' ? <WaitLine text={lineWait(join.mode)} className="mt-1.5" testid="join-line-wait" /> : null
  const left = lineLeft(Math.round((join.expiresAt - now) / 1000))
  const line = join.line
  return (
    <div className="mt-1.5 flex min-w-0 flex-col gap-2">
      <code className="block truncate rounded-md bg-surface-2 px-2.5 py-2 font-mono text-[11px] select-all" data-testid="join-line">{line}</code>
      <div className="flex min-w-0 items-center gap-2.5">
        <Button size="sm" onClick={() => void flow().copy(line).then(() => setCopied(true), () => {})} data-testid="join-copy">{copied ? 'Copied' : 'Copy'}</Button>
        <span className="min-w-0 truncate text-[12px] text-muted" data-testid="join-life">{LINE_LIFE}{left && ` · ${left}`}</span>
      </div>
    </div>
  )
}

/** The machine that ran the line: what it says it is, the words both sides show, and the answer. */
function Candidate({ join, onYes, onNo }: { join: LinkJoinView; onYes: () => void; onNo: () => void }) {
  const c = join.candidate!
  const relay = join.mode === 'relay'
  useEnter(onYes)
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border bg-surface-2 px-3.5 py-3" data-testid="join-candidate">
      <div className="min-w-0 text-[13px]">
        <div className="flex min-w-0 items-center gap-2">
          <Dot tone="needs" />
          {relay ? <span className="font-medium" data-testid="join-question">{join.words}</span>
            : <span className="min-w-0 truncate" data-testid="join-question"><strong className="font-semibold">{c.name}</strong> {WANTS_TO_JOIN}</span>}
        </div>
        <div className="mt-0.5 min-w-0 truncate text-[12px] text-muted" data-testid="join-system">
          {relay && <span className="text-text">{c.hostname || c.name}</span>}
          {relay && systemLine(c) && <span className="text-faint" aria-hidden> · </span>}
          {systemLine(c)}
        </div>
      </div>
      <div className="min-w-0">
        <strong className="block font-mono text-lg leading-6 font-semibold select-text" data-testid="join-phrase">{c.phrase}</strong>
        <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="join-phrase-check">{phraseCheck(join.mode)}</p>
      </div>
      <div className="flex items-center gap-2">
        {/* The answer has the focus as the question appears, as in every question the app asks: Enter is yes. */}
        <Button variant="default" size="sm" autoFocus onClick={onYes} data-testid="join-yes">{relay ? 'Use it' : 'Add it'}</Button>
        <Button variant="ghost" size="sm" onClick={onNo} data-testid="join-no">Not mine</Button>
      </div>
    </div>
  )
}

/** Why a line came to nothing: a failure in red, a line that ran out in amber, the person's own no as a plain note;
 * what a program said under Details. The way forward (Try again) is in the dialog's foot. */
function JoinNote({ kind, words, details }: { kind: 'failed' | 'expired' | 'own'; words: string; details?: string | null }) {
  const body = (
    <>
      <span data-testid="join-note-words">{words}</span>
      <Details text={details ?? null} testid="join-details" />
    </>
  )
  if (kind === 'own') {
    return (
      <div role="status" className="flex min-h-10 items-center rounded-[10px] bg-surface-2 px-3 py-2 text-[13px]" data-testid="join-note" data-kind={kind}>
        <span className="min-w-0 flex-1">{body}</span>
      </div>
    )
  }
  return (
    <div data-testid="join-note" data-kind={kind}>
      <Banner tone={kind === 'failed' ? 'failed' : 'needs'}>{body}</Banner>
    </div>
  )
}

/** A pasted line's clicks and what became of them, for the dialog that shows it. */
export function useJoin(mode: JoinMode) {
  const v = useLink()
  const join = v.join?.mode === mode ? v.join : null
  const [said, setSaid] = useState<Said | null>(null)
  const [declined, setDeclined] = useState(false)
  const run = async (call: () => Promise<Said | null>) => {
    setSaid(null)
    setDeclined(false)
    const no = await call()
    if (no) setSaid(no)
    return !no
  }
  return {
    view: v,
    join,
    /** A click that did not go through, or "Not mine": what the note says, when the join itself says nothing. */
    said, declined,
    /** A new line. One that is still open, or that came to nothing, is closed first: there is one at a time. */
    begin: (call: () => Promise<Said | null>) => run(async () => {
      if (join && !BEYOND.includes(join.state)) await cancelJoin()
      return call()
    }),
    yes: () => void run(() => confirmJoin(join?.candidate?.phrase)),
    no: async () => {
      setSaid(null)
      setDeclined(true)
      const no = await cancelJoin()
      if (no) (setDeclined(false), setSaid(no))
    },
    /** Closing the dialog: a line still open stops working, a join that ended leaves the state, and one being approved
     * or set up goes on by itself. */
    leave: () => {
      if (join && !BEYOND.includes(join.state)) void cancelJoin()
    }
  }
}

/** Past the point a line can be taken back: the approval, then the setup. Both go on by themselves. */
const BEYOND: readonly LinkJoinView['state'][] = ['signing', 'installing']

/** Whether the join is past its answer: it can no longer be taken back, and closing its dialog leaves it running. */
export const beyond = (join: LinkJoinView | null): boolean => Boolean(join) && BEYOND.includes(join!.state)

/** Whether a line is open or being seen through: not one that ended, nor one whose machine Flow can't add. */
export const liveJoin = (join: LinkJoinView | null): join is LinkJoinView =>
  Boolean(join) && !JOIN_ENDED.includes(join!.state) && !(join!.state === 'candidate' && !join!.candidate)

/** What the note says once a line came to nothing, or null while there is nothing to say. */
function noteOf(mode: JoinMode, join: LinkJoinView | null, said: Said | null, declined: boolean): { kind: 'failed' | 'expired' | 'own'; words: string; details: string | null } | null {
  // Saying no to the approval is the person's own choice, as is Cancel: said plainly, not as a failure.
  if (said) return said.code === 'sign-cancelled' ? { kind: 'own', words: said.error, details: null } : { kind: 'failed', words: said.error, details: said.details }
  if (declined) return { kind: 'own', words: notMineWords(mode), details: null }
  if (!join) return null
  if (join.state === 'candidate' && !join.candidate) return { kind: 'failed', words: noCandidateWords(mode), details: null }
  if (join.state === 'failed') return { kind: 'failed', words: join.words, details: join.detail }
  if (join.state === 'expired') return { kind: 'expired', words: join.words, details: null }
  if (join.state === 'cancelled') return { kind: 'own', words: join.words, details: null }
  return null
}

/**
 * What became of the line, under it: waiting for the machine to run it, the question once one did, the approval and
 * the setup as progress with a clock, and when it came to nothing, why.
 */
export function JoinAnswer({ mode, join, said, declined, onYes, onNo }: {
  mode: JoinMode
  join: LinkJoinView | null
  said: Said | null
  declined: boolean
  onYes: () => void
  onNo: () => void
}) {
  if (!liveJoin(join)) {
    const note = noteOf(mode, join, said, declined)
    return note && <JoinNote {...note} />
  }
  return (
    <>
      {join.state === 'candidate' ? <Candidate join={join} onYes={onYes} onNo={onNo} />
        : join.state === 'waiting' ? join.line && <WaitLine key="waiting" text={join.words} testid="join-wait" />
          : <WaitLine key={join.state} text={join.words} testid="join-progress" />}
      {/* A click the line did not take (too late to cancel): said under where it stands, which goes on. */}
      {said && (
        <p className="m-0 mt-1.5 text-[12px] text-failed" data-testid="join-said">
          {said.error}<Details text={said.details} testid="join-said-details" />
        </p>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------------------------- set up remote access

/** The address last typed, kept while the app runs: the dialog opened again has it. */
let lastAddress = ''

/**
 * Set up remote access: the relay server's address, the line to paste there, "Is this your relay server?" once a server ran it, then
 * the approval and the relay starting as progress, then that it is on. Closed while a line is open, the line stops
 * working; closed while the relay starts, it goes on, and the dialog opened again shows where it stands.
 */
export function RemoteAccessSetup({ onClose }: { onClose: () => void }) {
  const j = useJoin('relay')
  const { join, view } = j
  const [address, setAddress] = useState(lastAddress)
  const input = useRef<HTMLInputElement>(null)
  const on = join?.state === 'joined' || (!join && view.setUp)
  // The address is asked for until a line is open, and again once a line came to nothing.
  const asking = !on && !liveJoin(join)
  const note = asking ? noteOf('relay', join, j.said, j.declined) : null

  useEffect(() => {
    if (asking) input.current?.focus()
  }, [asking])

  const start = async () => {
    // Only what is not an address is said here; which addresses a server can have is the main process's to say.
    const a = relayAddress(address, true)
    if (!a.ok) return void j.begin(async () => ({ error: a.reason, details: null, code: null })).then(() => input.current?.select())
    lastAddress = a.address
    setAddress(a.address)
    if (!(await j.begin(() => setUpRelay(a.address)))) input.current?.select()
  }
  const close = () => {
    j.leave()
    onClose()
  }
  useEscape(close)
  useEnter(on ? close : () => void start(), on || asking)

  return (
    <div className="overlay">
      <div role="dialog" aria-modal="true" aria-label="Set up remote access" data-testid="remote-access-dialog" data-state={on ? 'on' : join?.state ?? 'address'}
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div>
          <h1 className="m-0 text-[15px] font-semibold">Set up remote access</h1>
          <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="remote-access-about">{RELAY_ABOUT}</p>
        </div>
        <JoinStep n={1} label={asking ? <label htmlFor="relay-address">{RELAY_STEPS[0]}</label> : RELAY_STEPS[0]} done={!asking}>
          {asking ? (
            <input id="relay-address" ref={input} type="text" className="mt-1.5 h-8 w-full px-2.5 font-mono text-[12px]" value={address}
              onChange={(e) => setAddress(e.target.value)} placeholder="203.0.113.5" spellCheck={false} autoCapitalize="off" autoComplete="off"
              data-testid="relay-address" onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void start())} />
          ) : address && <div className="mt-0.5 truncate font-mono text-[12px] text-muted select-text" data-testid="relay-address-shown">{address}</div>}
        </JoinStep>
        <JoinStep n={2} label={RELAY_STEPS[1]} done={on || (liveJoin(join) && !join.line && join.state !== 'waiting')}>
          {join && !asking && <JoinLine join={join} />}
        </JoinStep>
        {/* Under the steps' own text, as the line is. */}
        {!asking && !on && (
          <div className="pl-[30px] empty:hidden">
            <JoinAnswer mode="relay" join={join} said={j.said} declined={j.declined} onYes={j.yes} onNo={() => void j.no()} />
          </div>
        )}
        {on && (
          <div className="flex min-h-10 items-center gap-2.5 rounded-lg border border-border bg-surface-2 px-3.5 py-2 text-[13px]" role="status" data-testid="remote-access-on">
            <Dot tone="ready" />
            <span className="min-w-0"><strong className="font-semibold">{join?.words ?? joinWords('joined', 'relay')}</strong> <span className="text-muted">{STARTS_AGAIN}</span></span>
          </div>
        )}
        {note && <JoinNote {...note} />}
        <div className="flex items-center justify-end gap-2">
          {on ? (
            <Button variant="default" autoFocus onClick={close} data-testid="remote-access-done">Done</Button>
          ) : asking ? (
            <>
              <Button variant="ghost" onClick={close} data-testid="remote-access-cancel">Cancel</Button>
              <Button variant="default" onClick={() => void start()} data-testid="remote-access-continue">{note ? 'Try again' : 'Continue'}</Button>
            </>
          ) : (
            <Button variant="ghost" onClick={close} data-testid="remote-access-cancel">
              {beyond(join) ? 'Close' : 'Cancel'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------- the Machines page

const SEP = <span className="text-faint" aria-hidden> · </span>

/**
 * Remote access on the Machines page. Nothing at all in a copy of the app without it. Not set up: one quiet line that
 * says what it is, with Set up remote access. Set up: that it is on, the relay server's address and how it stands,
 * Check again and Remove, and under it only what needs a look: a machine that joined and was never set up, one that
 * was removed while it could not be reached, a removal that could not be done.
 */
export function RemoteAccess({ listed, adding, after, onSetUp, onChecked }: {
  /** The ids of the machines Flow lists; undefined until it said. */
  listed: string[] | undefined
  /** Add a machine or a machine's Set up is open: a line it holds is its own to show. */
  adding: boolean
  /** What is over the offer: the list itself, or the line under it. */
  after: 'list' | 'line'
  onSetUp: (host: string) => void
  /** Check again was answered: the machines are asked again too. */
  onChecked?: () => void
}) {
  const v = useLink()
  const [setting, setSetting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [forgetting, setForgetting] = useState<string | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const [refused, setRefused] = useState<Record<string, Said>>({})
  const relayJoin = v.join?.mode === 'relay' ? v.join : null
  const machineJoin = v.join?.mode === 'machine' && !adding ? v.join : null
  // A join that ended well and that no dialog shows has nothing more to say: the page shows what it made.
  const over = (relayJoin?.state === 'joined' && !setting) || machineJoin?.state === 'joined'
  useEffect(() => {
    if (over) void cancelJoin()
  }, [over])
  if (!v.available) return null

  const dialog = setting && <RemoteAccessSetup onClose={() => setSetting(false)} />
  if (!v.setUp) {
    const going = relayJoin && !setting ? relayJoin : null
    return (
      <>
        <p className={cn('mb-6 flex min-w-0 flex-wrap items-center gap-x-1.5 px-1 text-xs text-muted', after === 'line' ? '-mt-5' : '-mt-3')} data-testid="remote-access-offer">
          {going && !JOIN_ENDED.includes(going.state) && <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />}
          <span data-testid="remote-access-offer-words">{going ? going.words : LINK_OFFER}</span>
          <button type="button" onClick={() => setSetting(true)} data-testid="remote-access-setup"
            className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            Set up remote access
          </button>
        </p>
        {dialog}
      </>
    )
  }

  const relay = v.relay
  const removal = v.work?.kind === 'remove-relay' ? v.work : null
  const removing = Boolean(removal && !removal.done)
  const tone = v.problem ? 'needs' : !relay || relay.state === 'connecting' ? 'neutral' : relay.state === 'connected' ? 'ready' : 'failed'
  const words = removing ? removal!.words : checking ? 'Checking…' : v.problem ?? relay?.words ?? ''
  const steady = !removing && !v.problem && (checking || relay?.state === 'connected' || relay?.state === 'connecting')
  const detail = removing || checking ? null : v.problem ? v.problemDetail : relay && relay.state !== 'connected' ? relay.detail : null
  // Why Remove could not be done: the state's own word on it, else the call's.
  const notRemoved: Said | null = removal?.done && removal.error ? { error: removal.error, details: removal.detail, code: null } : said
  const waiting = notSetUp(v, listed ?? v.hosts.map((h) => h.host)).filter(() => !adding)
  // The relay server is a machine of remote access too: what Flow does on it, or what it has not heard yet.
  const relayHost = v.hosts.find((h) => h.kind === 'relay')
  const about = relayHost && !removing ? linkLine(v, relayHost.host) : null
  const relayLine = about && about.words !== LINKED && about.words !== words ? about : null

  const check = async () => {
    setChecking(true)
    await checkAgain().finally(() => setChecking(false))
    onChecked?.()
  }
  const remove = async () => {
    setConfirming(false)
    setSaid(null)
    const no = await removeRelay()
    if (no) setSaid(no)
  }
  const forget = async (host: string) => {
    setForgetting(null)
    setRefused(({ [host]: _, ...rest }) => rest)
    const no = await forgetMachine(host)
    if (no) setRefused((r) => ({ ...r, [host]: no }))
    dismissRemoval(host)
  }

  return (
    <>
    <Section title="Remote access" testid="remote-access">
      <ul className={PANEL}>
        <ProblemRow tone={tone} id="relay" testid="remote-access-state"
          action={(
            <>
              <Button size="sm" onClick={() => void check()} data-testid="remote-access-check">Check again</Button>
              {/* With machines still on it the answer says what to do first; there is nothing to confirm then. */}
              <Button size="sm" variant="ghost" onClick={() => (v.hosts.some((h) => h.kind === 'machine') ? void remove() : setConfirming(true))}
                data-testid="remote-access-remove">Remove</Button>
            </>
          )}>
          <span className="min-w-0 flex-1">
            <span className="font-medium">On</span>
            {relay && <span className="text-muted">{SEP}<span data-testid="remote-access-relay">{relayAt(relay.url)}</span></span>}
            {steady ? <span className="text-muted">{SEP}<span data-testid="remote-access-words">{words}</span></span> : (
              <span className="block text-[12px] text-muted">
                <span data-testid="remote-access-words">{words}</span>
                <Details text={detail} testid="remote-access-details" />
              </span>
            )}
            {relayLine && (
              <span className="block text-[12px] text-muted" data-testid="remote-access-relay-line">
                {relayLine.words}<Details text={relayLine.detail} testid="remote-access-relay-details" />
              </span>
            )}
          </span>
        </ProblemRow>
        {notRemoved && (
          <ProblemRow tone="needs" id="remove" testid="remote-access-refused"
            action={<Button size="sm" variant="ghost" onClick={() => (setSaid(null), void dismissWork())} data-testid="remote-access-dismiss">Dismiss</Button>}>
            <span className="min-w-0 flex-1">
              <span data-testid="remote-access-refused-words">{notRemoved.error}</span>
              <Details text={notRemoved.details} testid="remote-access-refused-details" />
            </span>
          </ProblemRow>
        )}
        {machineJoin && !JOIN_ENDED.includes(machineJoin.state) && (
          <li className="flex min-h-11 min-w-0 items-center gap-3 px-4 py-2 text-[13px]" data-testid="remote-access-joining">
            <LoaderCircle className="size-3.5 flex-none animate-spin text-faint" aria-hidden />
            <span className="min-w-0 flex-1">{machineJoin.words}</span>
            {['waiting', 'candidate'].includes(machineJoin.state) && <Button size="sm" variant="ghost" onClick={() => void cancelJoin()}>Cancel</Button>}
          </li>
        )}
        {machineJoin && machineJoin.state !== 'joined' && JOIN_ENDED.includes(machineJoin.state) && (
          <ProblemRow tone="needs" id="join" testid="remote-access-join-ended"
            action={<Button size="sm" variant="ghost" onClick={() => void cancelJoin()}>Dismiss</Button>}>
            <span className="min-w-0 flex-1">{machineJoin.words}<Details text={machineJoin.detail} /></span>
          </ProblemRow>
        )}
        {waiting.map((host) => {
          const work = v.work?.kind === 'remove' && v.work.host === host && !v.work.done ? v.work : null
          return (
            <ProblemRow key={host} tone={work ? 'neutral' : 'needs'} id={host} testid="remote-access-machine"
              action={!work && (
                <>
                  <Button size="sm" onClick={() => onSetUp(host)} data-testid="remote-access-machine-setup">Set up</Button>
                  <Button size="sm" variant="ghost" onClick={() => setForgetting(host)} data-testid="remote-access-machine-forget">Forget</Button>
                </>
              )}>
              <span className="min-w-0 flex-1">
                <span data-testid="remote-access-machine-words">{work ? work.words : notSetUpWords(host)}</span>
                {refused[host] && !work && (
                  <span className="block text-[12px] text-failed" data-testid="remote-access-machine-error">
                    {refused[host].error}<Details text={refused[host].details} />
                  </span>
                )}
              </span>
            </ProblemRow>
          )
        })}
        {unheard(v).map((host) => (
          <ProblemRow key={host} tone="needs" id={host} testid="remote-access-unheard">
            <span className="min-w-0 flex-1">{pendingWords(host, false)}</span>
          </ProblemRow>
        ))}
      </ul>
      {confirming && (
        <Confirm title={REMOVE_TITLE} action="Remove" testid="remote-access-remove-confirm" onCancel={() => setConfirming(false)} onConfirm={() => void remove()}>
          {REMOVE_WARNING}
        </Confirm>
      )}
      {forgetting && (
        <Confirm title={forgetTitle(forgetting)} action="Forget" testid="remote-access-forget-confirm" onCancel={() => setForgetting(null)}
          onConfirm={() => void forget(forgetting)}>
          {FORGET_WARNING}
        </Confirm>
      )}
    </Section>
    {dialog}
    </>
  )
}

// ---------------------------------------------------------------------------------------------- on a machine

/** A machine's line about remote access, or null when it has nothing to do with it. */
export function useLinkLine(host: string | null): LinkLine | null {
  const v = useLink()
  return host ? linkLine(v, host) : null
}

/** A machine row's line about remote access on the Machines page: one quiet line, the whole of it in its tooltip. */
export function LinkLineRow({ host }: { host: string }) {
  const line = useLinkLine(host)
  if (!line) return null
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5 text-xs', line.tone === 'quiet' ? 'text-faint' : 'text-muted')}
      data-testid="machine-link-line" data-tone={line.tone} title={line.words}>
      {line.tone === 'working' && <LoaderCircle className="size-3 flex-none animate-spin text-faint" aria-hidden />}
      <span className="truncate">{line.words}</span>
    </div>
  )
}

/** Use remote access on `host`, from the click: the machine's page shows it; `after` once it ended either way. */
function move(host: string, after?: () => void) {
  void moveMachine(host).finally(() => after?.())
}

/**
 * A machine's own page, in its checks: how it stands with remote access, in the state's words. A move under way has
 * Cancel; one that did not go through says why, with Try again and Dismiss. `reachSaid`: the page already says why
 * the machine can't be reached, which is not said twice.
 */
export function LinkCheckRow({ host, reachSaid, onMoved }: { host: string; reachSaid: boolean; onMoved?: () => void }) {
  const v = useLink()
  const found = linkLine(v, host)
  const [stopping, setStopping] = useState(false)
  const [said, setSaid] = useState<Said | null>(null)
  if (!found) return null
  const same = reachSaid && found.tone === 'problem' && found.words === v.hosts.find((h) => h.host === host && h.state === 'unreachable')?.words
  const line: LinkLine = same ? { ...found, tone: 'quiet', words: LINKED, detail: null } : found
  const moved = v.work?.kind === 'move' && v.work.host === host && v.work.done && !v.work.error
  const cancel = async () => {
    setStopping(true)
    setSaid(null)
    const no = await cancelMove().finally(() => setStopping(false))
    if (no) setSaid(no)
  }
  const action = line.working === 'move' ? <Button size="sm" variant="ghost" loading={stopping} onClick={() => void cancel()} data-testid="machine-link-cancel">Cancel</Button>
    : line.failed ? (
      <>
        <Button size="sm" onClick={() => move(host, onMoved)} data-testid="machine-link-retry">Try again</Button>
        <Button size="sm" variant="ghost" onClick={() => void dismissWork()} data-testid="machine-link-dismiss">Dismiss</Button>
      </>
    ) : null
  return (
    <ProblemRow tone={line.failed ? 'failed' : line.tone === 'problem' ? 'needs' : line.tone === 'working' ? 'neutral' : 'ready'} id="remote-access"
      action={action} testid={line.tone === 'problem' ? 'problem' : 'fine'}>
      <span className="min-w-0 flex-1" data-testid="machine-link" data-tone={line.tone} data-moved={moved || undefined}>
        <span data-testid="machine-link-words">{line.words}</span>
        <Details text={line.detail} testid="machine-link-details" />
        {said && line.working === 'move' && <span className="block text-[12px] text-failed" data-testid="machine-link-said">{said.error}</span>}
      </span>
    </ProblemRow>
  )
}

/** Use remote access, for a machine added by its address: one question that says what closes, then the move, shown
 * on the machine's page from the click. */
export function MoveConfirm({ host, name, onClose, onMoved }: { host: string; name: string; onClose: () => void; onMoved?: () => void }) {
  return (
    <Confirm title={moveTitle(name)} action="Use remote access" testid="move-confirm" onCancel={onClose}
      onConfirm={() => {
        onClose()
        move(host, onMoved)
      }}>
      {moveWarning(name)}
    </Confirm>
  )
}
