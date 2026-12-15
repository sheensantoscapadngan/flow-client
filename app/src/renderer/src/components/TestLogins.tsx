// The browser pane's Test logins (design.md section 16): the throwaway accounts and values Flow's tests used on this
// change's own app, so a person can sign in and go through it themselves. Read from test-report.md's JSON block
// (shared/test-logins.ts); the button is there only when the report has some.
import { Check, Copy, Eye, EyeOff, KeyRound } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { hasTestAccess, madeByWords, testAccess, usedInWords, type TestAccess, type TestLogin, type TestValue } from '../../../shared/test-logins'
import type { Scenario, TaskStatus } from '../../../shared/types'
import { fileUrl, flow } from '../api'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'

/** The card's test logins and values, read again whenever a test pass ends or reruns a scenario. */
export function useTestAccess(task: string, status: TaskStatus | null): TestAccess | null {
  const test = status?.test
  const pass = test ? [test.status, ...(test.scenarios ?? []).map((s) => `${s.id}:${s.ran_at ?? ''}`)].join('|') : ''
  const [access, setAccess] = useState<TestAccess | null>(null)
  useEffect(() => {
    if (!pass) return setAccess(null)
    let alive = true
    fetch(fileUrl(task, 'test-report.md'))
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => alive && setAccess(testAccess(t)), () => alive && setAccess(null))
    return () => {
      alive = false
    }
  }, [task, pass])
  return access
}

/** The toolbar's button and its panel; nothing when the tests used no logins or values. */
export function TestLogins({ access, scenarios, wide }: { access: TestAccess | null; scenarios: Pick<Scenario, 'id' | 'name'>[] | null | undefined; wide: boolean }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    panel.current?.focus()
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEscape(() => {
    setOpen(false)
    box.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
  }, open)
  if (!hasTestAccess(access)) return null
  const label = access.logins.length ? 'Test logins' : 'Test values'
  return (
    <div ref={box} className="relative flex-none">
      <Button variant="ghost" size="sm" onClick={() => setOpen(!open)} data-testid="test-logins" aria-haspopup="dialog" aria-expanded={open}
        aria-label={label} title={`The ${access.logins.length ? 'accounts' : 'values'} Flow’s tests used, to go through it yourself`}
        className={cn(!wide && 'w-7 px-0', open && 'bg-hover text-text')}>
        <KeyRound strokeWidth={1.75} />{wide && label}
      </Button>
      {open && (
        <div ref={panel} role="dialog" aria-label={label} tabIndex={-1} data-testid="test-logins-panel"
          className="absolute top-8 right-0 z-30 flex max-h-[min(520px,70vh)] w-[360px] max-w-[calc(100vw-24px)] flex-col overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-3 shadow-[var(--shadow-raised)] outline-none">
          <div className="text-[13px] font-medium text-text">{label}</div>
          <p className="mt-0.5 mb-3 text-xs text-muted">
            {access.logins.length ? 'What Flow’s tests signed in with. Throwaway accounts on this change’s own app.' : 'What Flow’s tests used on this change’s own app.'}
          </p>
          <div className="flex flex-col gap-3">
          {access.logins.length > 0 && (
            <Group label={access.values.length ? 'Logins' : null}>
              {access.logins.map((l, i) => <LoginRow key={i} login={l} made={madeByWords(l.madeBy, scenarios)} />)}
            </Group>
          )}
          {access.values.length > 0 && (
            <Group label={access.logins.length ? 'Other values' : null}>
              {access.values.map((v, i) => <ValueRow key={i} value={v} used={usedInWords(v.usedIn, scenarios)} />)}
            </Group>
          )}
          </div>
        </div>
      )}
    </div>
  )
}

function Group({ label, children }: { label: string | null; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {label && <h3 className="m-0 text-[11px] font-medium text-muted">{label}</h3>}
      {children}
    </section>
  )
}

function LoginRow({ login, made }: { login: TestLogin; made: string | null }) {
  const [shown, setShown] = useState(false)
  const foot = [made, login.note].filter(Boolean).join(' · ')
  return (
    <div className="rounded-lg border border-border bg-surface px-2.5 py-2" data-testid="test-login">
      {(login.where || login.role) && (
        <div className="mb-1 flex min-w-0 items-center gap-2">
          {login.where && <span className="min-w-0 truncate text-xs font-medium text-text" data-testid="test-login-where">{login.where}</span>}
          {login.role && <Badge className="flex-none" data-testid="test-login-role">{login.role}</Badge>}
        </div>
      )}
      <Field label="User" text={login.user} copy={login.user} copyLabel="Copy the user" testid="test-login-user" />
      {login.password ? (
        <Field label="Password" text={shown ? login.password : '••••••••'} copy={login.password} copyLabel="Copy the password" testid="test-login-password"
          masked={!shown}>
          <Small label={shown ? 'Hide the password' : 'Show the password'} pressed={shown} onClick={() => setShown(!shown)} testid="test-login-reveal">
            {shown ? <EyeOff /> : <Eye />}
          </Small>
        </Field>
      ) : (
        <Field label="Password" text="None, it signs in without one" quiet testid="test-login-password" />
      )}
      {foot && <div className="mt-1 text-[11px] text-muted" data-testid="test-login-made">{foot}</div>}
    </div>
  )
}

function ValueRow({ value, used }: { value: TestValue; used: string | null }) {
  const foot = [value.note, used].filter(Boolean).join(' · ')
  return (
    <div className="rounded-lg border border-border bg-surface px-2.5 py-2" data-testid="test-value">
      <Field label={value.label} text={value.value} copy={value.value} copyLabel={`Copy ${value.label}`} testid="test-value-value" wideLabel />
      {foot && <div className="mt-1 text-[11px] text-muted">{foot}</div>}
    </div>
  )
}

/** A label, its value in mono (selectable), and its buttons. */
function Field({ label, text, copy, copyLabel, masked, quiet, wideLabel, testid, children }: {
  label: string; text: string; copy?: string; copyLabel?: string; masked?: boolean; quiet?: boolean; wideLabel?: boolean; testid: string; children?: ReactNode
}) {
  return (
    <div className="flex h-7 min-w-0 items-center gap-2">
      <span className={cn('flex-none truncate text-xs text-muted', wideLabel ? 'max-w-[45%]' : 'w-16')} title={label}>{label}</span>
      <span className={cn('min-w-0 flex-1 truncate text-xs', quiet ? 'text-muted' : 'font-mono text-text select-text', masked && 'tracking-wider')}
        title={masked || quiet ? undefined : text} data-testid={testid} data-masked={masked || undefined}>{text}</span>
      {children}
      {copy && <CopyValue text={copy} label={copyLabel ?? 'Copy'} testid={`${testid}-copy`} />}
    </div>
  )
}

function CopyValue({ text, label, testid }: { text: string; label: string; testid: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(t)
  }, [done])
  return (
    <Small label={done ? 'Copied' : label} onClick={() => void flow().copy(text).then(() => setDone(true))} testid={testid} done={done}>
      {done ? <Check /> : <Copy />}
    </Small>
  )
}

function Small({ label, onClick, pressed, done, testid, children }: { label: string; onClick: () => void; pressed?: boolean; done?: boolean; testid: string; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} data-testid={testid} data-done={done || undefined}
      className={cn('inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5',
        done && 'text-ready hover:text-ready')}>
      {children}
    </button>
  )
}
