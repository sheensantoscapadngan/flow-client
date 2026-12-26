// Set up another machine (design.md section 13): This Mac's setup checklist for a machine Flow reaches over the
// network, from the same definition (shared/setup.ts), its commands run there (src/main/setup-remote.ts). Add a machine
// is the same dialog with the address asked first; Set up on a machine's row opens it on that machine, where it checks
// again and installs only what is missing. A machine that doesn't know this Mac yet asks for its password once: Flow
// signs in with it and puts its own key there, so nothing asks again. The password is never saved, and is forgotten
// when this closes. What ssh said stays under Details.
//
// With remote access on (design.md section 53), Add a machine starts with a line to paste on the machine instead of
// its address: the machine that ran it is shown with the words both sides show, and once it is added the dialog goes
// on into the same checklist, by the same way as an address (`connect`). "Use its address instead" is the address box
// as it always was.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NEXT_SETUP } from '../../../shared/link'
import { addError } from '../../../shared/machines'
import type { RemoteLogin, SetupApi, SetupState } from '../../../shared/setup'
import { flow } from '../api'
import { addMachine, cancelJoin } from '../link'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { Banner } from '../ui/feedback'
import { WaitLine } from './Progress'
import { beyond, JoinAnswer, JoinLine, JoinStep, liveJoin, useEnter, useJoin } from './RemoteAccess'
import { SetupChecklist, SetupProgress } from '../views/Setup'
import { mod, thisMachine } from '../os'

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
  const take = useCallback((h: string, r: Answer) => {
    if (r.ok && r.value) {
      setError(null)
      setLogin(null)
      setOn(h)
      setState(r.value)
      return true
    }
    if (r.login) {
      setLogin({ host: h, how: r.login })
      // A wrong password says so; the first ask needs no error.
      setError(r.login.kind === 'password' && /didn't work/.test(r.error ?? '') ? { line: r.error!, details: null } : null)
      return false
    }
    setLogin(null)
    setError(addError(r.error ?? `Couldn't reach ${h} over SSH`))
    return false
  }, [])

  const connect = useCallback(async (h: string) => {
    if (!h) return
    setChecking(true)
    setError(null)
    const ok = take(h, await flow().machines.setup.state(h))
    setChecking(false)
    // The address comes back, selected, to fix or try again.
    if (!ok && !given) setTimeout(() => input.current?.select())
  }, [take, given])

  const signIn = async (password: string) => {
    if (!login) return
    setChecking(true)
    take(login.host, await flow().machines.setup.login(login.host, password))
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
  // A line that came to nothing: Try again makes a new one.
  const ended = byLine && !liveJoin(join)
  const retry = ended && Boolean(join || j.said || j.declined)
  useEnter(newLine, Boolean(retry))
  return (
    <div className="overlay">
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={on ? `Set up ${on}` : 'Add a machine'} data-testid="machine-setup"
        className="outline-none flex max-h-[calc(100vh-48px)] w-[640px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div>
          <h1 className="m-0 text-[15px] font-semibold">{on ? `Set up ${on}` : fixed ? `Set up ${fixed}` : login ? `Add ${login.host}` : 'Add a machine'}</h1>
          {system && <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="machine-system">{system}</p>}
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
              placeholder="inference-2, 10.0.0.5 or root@10.0.0.5" spellCheck={false} autoCapitalize="off" data-testid="machine-host"
              onKeyDown={(e) => e.key === 'Enter' && !mod(e) && void connect(host.trim())} />
            <p className="mt-1.5 mb-0 text-xs text-muted">Its name or IP address. Flow checks what it has, then sets up what's missing, step by step.</p>
          </div>
        )}
        {login && !on && <SignInThere login={login} busy={checking} onSignIn={(p) => void signIn(p)} onCheck={() => void connect(login.host)} />}
        {error && <Problem problem={error} />}
        {/* Reaching it over SSH can take a while (up to its timeout): say what is going on, with a clock. */}
        {checking && !state && !login && <WaitLine text={`Connecting to ${name || given || 'the machine'} and checking what it has…`} testid="machine-connecting" />}
        {on && state && (
          <div data-testid="machine-setup-steps">
            {!state.done && !state.problem && <SetupProgress state={state} failed={failed} />}
            <SetupChecklist state={state} refresh={refresh} onDone={close} onFailed={setFailed} api={api} where={on} />
          </div>
        )}
        {!(on && state?.done) && (
          <div className="flex items-center justify-end gap-2">
            {byLine ? (
              <>
                {/* Once the machine is being added there is no going back to its address: it goes on by itself. */}
                {!beyond(join) && <Button variant="link" onClick={byItsAddress} data-testid="machine-by-address">Use its address instead</Button>}
                <span className="flex-1" />
                <Button variant="ghost" onClick={close} data-testid="machine-setup-close">{beyond(join) ? 'Close' : 'Cancel'}</Button>
                {retry && <Button variant="default" onClick={newLine} data-testid="machine-line-retry">Try again</Button>}
              </>
            ) : on || fixed || login ? (
              <>
                {error && fixed && !on && !login && <Button onClick={() => void connect(fixed)} data-testid="machine-setup-retry">Try again</Button>}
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

/** The plain line, and what ssh said under Details. */
function Problem({ problem }: { problem: Problem }) {
  const [open, setOpen] = useState(false)
  return (
    <Banner testid="machine-setup-error"
      action={problem.details ? (
        <button type="button" className="text-[12px] text-muted underline-offset-2 hover:underline" aria-expanded={open}
          onClick={() => setOpen((o) => !o)} data-testid="machine-setup-details">Details</button>
      ) : undefined}>
      <span data-testid="machine-setup-error-line">{problem.line}</span>
      {open && problem.details && (
        <code className="mt-1 block w-full rounded bg-surface-2 px-2 py-1 font-mono text-[11px] break-words select-text" data-testid="machine-setup-details-text">
          {problem.details}
        </code>
      )}
    </Banner>
  )
}

/** Signing in to a machine the first time: its password once (Flow then adds its own key there), or, for one that
 * takes only keys, Flow's key to add where it was made. */
function SignInThere({ login, busy, onSignIn, onCheck }: {
  login: { host: string; how: RemoteLogin }
  busy: boolean
  onSignIn: (password: string) => void
  onCheck: () => void
}) {
  const [password, setPassword] = useState('')
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.focus(), [login])
  if (login.how.kind === 'key') {
    return (
      <div className="flex flex-col gap-2" data-testid="machine-key">
        <p className="m-0 text-[13px]">{login.host} takes only keys, and doesn't have {thisMachine}'s yet. Add Flow's key where the machine was made (its provider's SSH keys, or whoever runs it), then check again.</p>
        {login.how.key && <code className="block rounded bg-surface-2 px-2 py-1.5 font-mono text-[11px] break-all select-all" data-testid="machine-key-text">{login.how.key}</code>}
        <div className="flex gap-2">
          {login.how.key && (
            <Button size="sm" onClick={() => { void navigator.clipboard?.writeText(login.how.key!).catch(() => {}); setCopied(true) }} data-testid="machine-key-copy">
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
          <Button size="sm" variant="default" loading={busy} onClick={onCheck} data-testid="machine-key-check">Check again</Button>
        </div>
      </div>
    )
  }
  return (
    <form className="flex flex-col gap-2" data-testid="machine-login" onSubmit={(e) => (e.preventDefault(), password && onSignIn(password))}>
      <label htmlFor="machine-password" className="text-[12px] font-medium">Password for {login.host}</label>
      <input id="machine-password" ref={field} type="password" className="h-8 w-full px-2.5 text-[13px]" value={password}
        onChange={(e) => setPassword(e.target.value)} autoComplete="off" data-testid="machine-password" />
      <p className="m-0 text-xs text-muted">Flow signs in with it once and adds its own key there, so it won't ask again. It isn't saved.</p>
      <div className="flex justify-end">
        <Button type="submit" variant="default" size="sm" disabled={!password} loading={busy} data-testid="machine-login-go">Sign in</Button>
      </div>
    </form>
  )
}
