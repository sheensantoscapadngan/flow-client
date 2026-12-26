// Set up another machine (design.md section 13): This Mac's setup checklist for a machine Flow reaches over the
// network, from the same definition (shared/setup.ts), its commands run there (src/main/setup-remote.ts). Add a machine
// is the same dialog with the address asked first; Set up on a machine's row opens it on that machine, where it checks
// again and installs only what is missing. A machine that doesn't know this Mac yet asks for its password once: Flow
// signs in with it and puts its own key there, so nothing asks again. The password is never saved, and is forgotten
// when this closes. What ssh said stays under Details.
//
// With remote access on (design.md section 53), Add a machine starts with a line to paste on the machine instead of
// its address: the machine that ran it is shown with the words both sides show, and once it is added the dialog goes
// on into the same checklist, by the same way as an address (`connect`). "Use its address instead" is the address box.
//
// The dialog is as wide as what it shows needs: the address, the password and the key are one narrow column, the line
// is as wide as Set up remote access, and only the checklist takes the full width. Its top stays where it is through
// every step (it grows and shrinks at its foot), so the title never jumps.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NEXT_SETUP } from '../../../shared/link'
import { ADD_ABOUT, ADD_HELP, ADD_NEEDS, ADD_NEXT, addError, otherUser } from '../../../shared/machines'
import type { RemoteLogin, SetupApi, SetupState } from '../../../shared/setup'
import { flow } from '../api'
import { addMachine, cancelJoin } from '../link'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { Banner } from '../ui/feedback'
import { WaitLine } from './Progress'
import { beyond, JoinAnswer, JoinLine, JoinStep, liveJoin, StepNumber, useEnter, useJoin } from './RemoteAccess'
import { SetupChecklist, SetupProgress } from '../views/Setup'
import { cn } from '../ui/cn'
import { mod } from '../os'

/** Another machine's setup calls, as the checklist takes them. */
function remoteApi(host: string): SetupApi {
  const s = flow().machines.setup
  return {
    run: (step, input, onLine) => s.run(host, step, input, onLine),
    input: (step, text) => s.input(host, step, text),
    stop: (step) => s.stop(host, step),
    identity: () => s.identity(host)
  }
}

type Problem = { line: string; details: string | null }

export function MachineSetup({ host: given, onClose }: {
  /** The machine to set up; none for Add a machine, which asks for it first. */
  host?: string
  onClose: (changed: boolean) => void
}) {
  const [host, setHost] = useState(given ?? '')
  const [on, setOn] = useState<string | null>(null)
  const [state, setState] = useState<SetupState | null>(null)
  const [checking, setChecking] = useState(Boolean(given))
  const [error, setError] = useState<Problem | null>(null)
  const [login, setLogin] = useState<{ host: string; how: RemoteLogin } | null>(null)
  const [failed, setFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const api = useMemo(() => (on ? remoteApi(on) : undefined), [on])
  const changed = useRef(false)
  // Remote access: the line first, unless the person chose the address or began to type one.
  const j = useJoin('machine')
  const [byAddress, setByAddress] = useState(false)
  const [joined, setJoined] = useState<string | null>(null)
  const lineFirst = !given && j.view.available && j.view.setUp && !byAddress
  const byLine = lineFirst && !joined
  /** The machine this dialog is on from the start: the one it was opened for, or the one that joined by its line. */
  const fixed = given ?? joined ?? undefined
  const dialog = useRef<HTMLDivElement>(null)

  type Answer = Awaited<ReturnType<ReturnType<typeof flow>['machines']['setup']['state']>>
  // What the machine answered: its checklist, a sign-in first, or why it couldn't be reached.
  const take = useCallback((h: string, r: Answer, again = false) => {
    if (r.ok && r.value) {
      setError(null)
      setLogin(null)
      setOn(h)
      setState(r.value)
      return true
    }
    if (r.login) {
      setLogin({ host: h, how: r.login })
      // A wrong password says so, and a key checked again that still isn't there; the first ask needs no error.
      setError(r.login.kind === 'password' ? (/didn't work/.test(r.error ?? '') ? { line: r.error!, details: null } : null)
        : again ? { line: `${h} doesn't take Flow's key yet.`, details: null } : null)
      return false
    }
    setLogin(null)
    setError(addError(r.error ?? `Couldn't reach ${h} over SSH`))
    return false
  }, [])

  // Only the newest question's answer counts: the address may be changed while the one before is still out.
  const question = useRef(0)
  const connect = useCallback(async (h: string, again = false) => {
    if (!h) return
    const mine = ++question.current
    setChecking(true)
    setError(null)
    const r = await flow().machines.setup.state(h)
    if (mine !== question.current) return
    const ok = take(h, r, again)
    setChecking(false)
    // The address comes back, selected, to fix or try again.
    if (!ok && !given) setTimeout(() => input.current?.select())
  }, [take, given])

  const signIn = async (password: string) => {
    if (!login) return
    const mine = ++question.current
    setChecking(true)
    setError(null)
    const r = await flow().machines.setup.login(login.host, password)
    if (mine !== question.current) return
    take(login.host, r)
    setChecking(false)
  }

  // The checklist asks again after each step; a dropped connection keeps the last answer and says so.
  const refresh = useCallback(async () => {
    changed.current = true
    const r = await flow().machines.setup.state(on!)
    if (r.ok && r.value) {
      setError(null)
      setState(r.value)
      return r.value
    }
    setError(addError(r.error ?? `Couldn't reach ${on} over SSH`))
    return state!
  }, [on, state])

  useEffect(() => {
    if (given) void connect(given)
    else input.current?.focus()
  }, [given, connect])

  // A line of its own from the moment it opens, unless one is already open (the dialog was closed while a machine
  // was being added, which goes on by itself).
  const { join, begin } = j
  const newLine = () => void begin(addMachine)
  const begun = useRef(false)
  useEffect(() => {
    if (!byLine || begun.current) return
    begun.current = true
    dialog.current?.focus()
    if (!liveJoin(join)) newLine()
  })
  // The machine is added: on into its checklist, exactly as after an address.
  const added = byLine && join?.state === 'joined' ? join.host : null
  useEffect(() => {
    if (!added) return
    changed.current = true
    setJoined(added)
    setHost(added)
    void cancelJoin()
    void connect(added)
  }, [added, connect])
  const byItsAddress = () => {
    setByAddress(true)
    j.leave()
    setTimeout(() => input.current?.focus())
  }

  // Back from the password or the key to the address, to put another user in it: what Flow held for this one goes.
  const changeAddress = () => {
    if (login) void flow().machines.setup.close(login.host)
    question.current++
    setChecking(false)
    setLogin(null)
    setError(null)
    setTimeout(() => input.current?.select())
  }

  const close = () => {
    const h = on ?? login?.host
    if (h) void flow().machines.setup.close(h)
    if (byLine) j.leave()
    // A machine on remote access that Flow reached here is on its list now: the page reads the list again.
    onClose(changed.current || Boolean(on && (!given || j.view.hosts.some((h) => h.host === on))))
  }
  const keys = useRef({ close, connect, host })
  keys.current = { close, connect, host }
  useEscape(() => keys.current.close())
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && mod(e) && !on && !login) (e.preventDefault(), void keys.current.connect(keys.current.host.trim()))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [on, login])

  const name = on ?? host.trim()
  const system = state?.probe.remote?.system
  const asking = !on && !fixed && !login && !byLine
  // What to type, what it needs and what comes next, until Connect: then the clock shows, or why it didn't work.
  const guide = asking && !checking && !error
  // A line that came to nothing: Try again makes a new one.
  const ended = byLine && !liveJoin(join)
  const retry = ended && Boolean(join || j.said || j.declined)
  useEnter(newLine, Boolean(retry))
  // The checklist, and connecting to a machine it is about to show the checklist of, take the full width.
  const width = byLine ? 'line' : on || (fixed && !login) ? 'checklist' : 'step'
  return (
    <div className="overlay">
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={on ? `Set up ${on}` : 'Add a machine'} data-testid="machine-setup" data-width={width}
        className={cn('mt-[10vh] flex max-h-[calc(90vh-24px)] max-w-[calc(100vw-32px)] flex-col gap-4 self-start overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)] outline-none transition-[width] duration-150 ease-out motion-reduce:transition-none', WIDTH[width])}>
        <div>
          <h1 className="m-0 text-[15px] font-semibold">{on ? `Set up ${on}` : fixed ? `Set up ${fixed}` : login ? `Add ${login.host}` : 'Add a machine'}</h1>
          {system && <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="machine-system">{system}</p>}
          {(asking || byLine) && <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="machine-about">{ADD_ABOUT}</p>}
        </div>
        {byLine && (
          <div className="flex flex-col gap-3.5" data-testid="machine-line">
            <JoinStep n={1} label="Paste this on it" done={liveJoin(join) && !join.line && join.state !== 'waiting'}>
              {liveJoin(join) && <JoinLine join={join} />}
            </JoinStep>
            <JoinStep n={2} label="Check that it's yours">
              <div className="mt-1.5 empty:hidden">
                <JoinAnswer mode="machine" join={join} said={j.said} declined={j.declined} onYes={j.yes} onNo={() => void j.no()} />
              </div>
            </JoinStep>
            <p className="m-0 text-xs text-muted" data-testid="machine-line-next">{NEXT_SETUP}</p>
          </div>
        )}
        {asking && (
          <div>
            <label htmlFor="machine-host" className="mb-1.5 block text-[12px] font-medium">Address</label>
            <input id="machine-host" ref={input} type="text" className="h-8 w-full px-2.5 text-[13px]" value={host} onChange={(e) => (setHost(e.target.value), setByAddress(true))}
              placeholder="10.0.0.5" spellCheck={false} autoCapitalize="off" autoComplete="off" aria-describedby={guide ? 'machine-host-help' : undefined} data-testid="machine-host"
              onKeyDown={(e) => e.key === 'Enter' && !mod(e) && void connect(host.trim())} />
            {guide && <p id="machine-host-help" className="mt-1.5 mb-0 text-[12px] leading-[18px] text-muted" data-testid="machine-host-help">{ADD_HELP}</p>}
          </div>
        )}
        {guide && <Guide />}
        {login && !on && (
          <SignInThere login={login} busy={checking} error={error} onSignIn={(p) => void signIn(p)} onCheck={() => void connect(login.host, true)}
            onClose={close} onAddress={fixed ? undefined : changeAddress} />
        )}
        {error && !login && <Problem problem={error} />}
        {/* Reaching it over SSH can take a while (up to its timeout): say what is going on, with a clock. */}
        {checking && !state && !login && <WaitLine text={`Connecting to ${name || given || 'the machine'} and checking what it has…`} testid="machine-connecting" />}
        {on && state && (
          <div data-testid="machine-setup-steps">
            {!state.done && !state.problem && <SetupProgress state={state} failed={failed} />}
            <SetupChecklist state={state} refresh={refresh} onDone={close} onFailed={setFailed} api={api} where={on} />
          </div>
        )}
        {!(on && state?.done) && !(login && !on) && (
          <div className="flex items-center justify-end gap-2">
            {byLine ? (
              <>
                {/* Once the machine is being added there is no going back to its address: it goes on by itself. */}
                {!beyond(join) && <Button variant="link" onClick={byItsAddress} data-testid="machine-by-address">Use its address instead</Button>}
                <span className="flex-1" />
                <Button variant="ghost" onClick={close} data-testid="machine-setup-close">{beyond(join) ? 'Close' : 'Cancel'}</Button>
                {retry && <Button variant="default" onClick={newLine} data-testid="machine-line-retry">Try again</Button>}
              </>
            ) : on || fixed ? (
              <>
                {error && fixed && !on && <Button onClick={() => void connect(fixed)} data-testid="machine-setup-retry">Try again</Button>}
                <Button variant="ghost" onClick={close} data-testid="machine-setup-close">{on ? 'Close' : 'Cancel'}</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={close}>Cancel</Button>
                <Button variant="default" disabled={!name} loading={checking} onClick={() => void connect(name)} kbd="⌘↵" data-testid="machine-connect">
                  {error ? 'Try again' : 'Connect'}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const WIDTH = { step: 'w-[460px]', line: 'w-[560px]', checklist: 'w-[640px]' } as const

/** Under the address: what the machine needs, and what happens after Connect. */
function Guide() {
  return (
    <div className="flex flex-col gap-4 border-t border-border pt-4" data-testid="machine-guide">
      <section data-testid="machine-needs">
        <h2 className="m-0 mb-1.5 text-[12px] font-medium">What it needs</h2>
        <dl className="m-0 grid grid-cols-[64px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-[12px] leading-[18px]">
          {ADD_NEEDS.map((n) => (
            <Fragment key={n.what}><dt>{n.what}</dt><dd className="m-0 text-pretty text-muted">{n.more}</dd></Fragment>
          ))}
        </dl>
      </section>
      <section data-testid="machine-next">
        <h2 className="m-0 mb-1.5 text-[12px] font-medium">What happens next</h2>
        <ol className="m-0 flex list-none flex-col gap-2 p-0 text-[12px] leading-5 text-muted">
          {ADD_NEXT.map((words, i) => (
            <li key={words} className="flex min-w-0 gap-2.5"><StepNumber n={i + 1} /><span className="min-w-0 flex-1">{words}</span></li>
          ))}
        </ol>
      </section>
    </div>
  )
}

/** The plain line, and what ssh said under Details. */
function Problem({ problem, more }: { problem: Problem; more?: string | null }) {
  const [open, setOpen] = useState(false)
  return (
    <Banner testid="machine-setup-error"
      action={problem.details ? (
        <button type="button" className="text-[12px] text-muted underline-offset-2 hover:underline" aria-expanded={open}
          onClick={() => setOpen((o) => !o)} data-testid="machine-setup-details">Details</button>
      ) : undefined}>
      <span data-testid="machine-setup-error-line">{problem.line}</span>
      {more && <span className="mt-0.5 block text-[12px] text-muted" data-testid="machine-other-user">{more}</span>}
      {open && problem.details && (
        <code className="mt-1 block w-full rounded bg-surface-2 px-2 py-1 font-mono text-[11px] break-words select-text" data-testid="machine-setup-details-text">
          {problem.details}
        </code>
      )}
    </Banner>
  )
}

/** Signing in to a machine the first time: its password once (Flow then adds its own key there), or, for one that
 * takes only keys, Flow's key to add there. Signed in as the wrong user, either looks the same as a machine that
 * doesn't know this one, so both say how to name another user, with Change address (none for a machine opened to set
 * up, whose address is what it is). */
function SignInThere({ login, busy, error, onSignIn, onCheck, onClose, onAddress }: {
  login: { host: string; how: RemoteLogin }
  busy: boolean
  error: Problem | null
  onSignIn: (password: string) => void
  onCheck: () => void
  onClose: () => void
  onAddress?: () => void
}) {
  const [password, setPassword] = useState('')
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  // The first ask, and again after a password that didn't work, which is selected to type over.
  useEffect(() => field.current?.select(), [login])
  const byKey = login.how.kind === 'key'
  const other = onAddress ? otherUser(login.host) : null
  // Neither of the first two is the form's own button: Enter in the password is Sign in.
  const foot = (go: ReactNode) => (
    <div className="flex items-center gap-2">
      {onAddress && <Button type="button" variant="link" onClick={onAddress} data-testid="machine-change-address">Change address</Button>}
      <span className="flex-1" />
      <Button type="button" variant="ghost" onClick={onClose} data-testid="machine-setup-close">Cancel</Button>
      {go}
    </div>
  )
  const waiting = busy && <WaitLine text={`Signing in to ${login.host} and checking what it has…`} testid="machine-signing-in" />
  if (byKey) {
    const key = login.how.key
    return (
      <div className="flex flex-col gap-4" data-testid="machine-key">
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[13px] leading-5">{login.host} lets people in by key only, and doesn't have Flow's yet. Add this line to ~/.ssh/authorized_keys there, or send it to whoever runs the machine, then check again.</p>
          {key && (
            <>
              <code className="block rounded-md bg-surface-2 px-2.5 py-2 font-mono text-[11px] leading-4 break-all select-all" data-testid="machine-key-text">{key}</code>
              <div>
                <Button size="sm" onClick={() => void flow().copy(key).then(() => setCopied(true), () => {})} data-testid="machine-key-copy">{copied ? 'Copied' : 'Copy'}</Button>
              </div>
            </>
          )}
          {other && <p className="m-0 text-[12px] leading-[18px] text-muted" data-testid="machine-other-user">{other}</p>}
        </div>
        {error && <Problem problem={error} />}
        {waiting}
        {foot(<Button variant="default" loading={busy} onClick={onCheck} data-testid="machine-key-check">Check again</Button>)}
      </div>
    )
  }
  return (
    <form className="flex flex-col gap-4" data-testid="machine-login" onSubmit={(e) => (e.preventDefault(), password && onSignIn(password))}>
      <div>
        <label htmlFor="machine-password" className="mb-1.5 block text-[12px] font-medium">Password for {login.host}</label>
        <input id="machine-password" ref={field} type="password" className="h-8 w-full px-2.5 text-[13px]" value={password}
          onChange={(e) => setPassword(e.target.value)} autoComplete="off" aria-describedby="machine-password-help" data-testid="machine-password" />
        <p id="machine-password-help" className="mt-1.5 mb-0 text-[12px] leading-[18px] text-muted">Flow signs in with it once and adds its own key there, so it won't ask again. It isn't saved.</p>
      </div>
      {error && <Problem problem={error} more={other} />}
      {waiting}
      {foot(<Button type="submit" variant="default" disabled={!password} loading={busy} data-testid="machine-login-go">Sign in</Button>)}
    </form>
  )
}
