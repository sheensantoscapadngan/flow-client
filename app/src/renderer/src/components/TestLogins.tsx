// The browser pane's Test logins (design.md section 16): the test accounts the person saved for the card's repository,
// to fill into the page in one click and for Flow's tests to sign in with (flow#6, `flow logins`), and the throwaway
// accounts and values Flow's tests used on this change's own app, read from the card's test record (test-record.json)
// (shared/test-logins.ts).
import { Check, Copy, Eye, EyeOff, KeyRound, LogIn, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { couldnt } from '../../../shared/errors'
import { hasTestAccess, madeByWords, testAccess, usedInWords, type SavedLogin, type SavedLogins, type TestAccess, type TestLogin, type TestValue } from '../../../shared/test-logins'
import type { Scenario, TaskStatus } from '../../../shared/types'
import { fileUrl, flow, READ_EACH_TIME } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { useFloat } from '../ui/float'

/** The card's test logins and values, read again whenever a test pass ends or reruns a scenario. */
export function useTestAccess(task: string, status: TaskStatus | null): TestAccess | null {
  const test = status?.test
  const pass = test ? [test.status, ...(test.scenarios ?? []).map((s) => `${s.id}:${s.ran_at ?? ''}`)].join('|') : ''
  const [access, setAccess] = useState<TestAccess | null>(null)
  useEffect(() => {
    if (!pass) return setAccess(null)
    let alive = true
    // The card's record of proof holds what every pass used; a card from before it has only its last report.
    const read = (name: string) => fetch(fileUrl(task, name, READ_EACH_TIME)).then((r) => (r.ok ? r.text() : null), () => null)
    read('test-record.json')
      .then((t) => t ?? read('test-report.md'))
      .then((t) => alive && setAccess(testAccess(t)), () => alive && setAccess(null))
    return () => {
      alive = false
    }
  }, [task, pass])
  return access
}

/** The logins saved for the card's repository; null until read (or when this Flow cannot keep them). */
function useSavedLogins(task: string) {
  const [saved, setSaved] = useState<SavedLogins | null>(null)
  useEffect(() => {
    let alive = true
    void flow().logins(task).then((r) => alive && setSaved(r.ok && r.value ? r.value : null))
    return () => {
      alive = false
    }
  }, [task])
  return [saved, setSaved] as const
}

/**
 * The toolbar's button and its panel: always there, so a person can save a login before any test ran. `onFill` fills
 * the page's sign-in form with a saved login (only while the pane shows the card's app); it answers what it filled.
 */
export function TestLogins({ task, access, scenarios, wide, onFill }: {
  task: string
  access: TestAccess | null
  scenarios: Pick<Scenario, 'id' | 'name'>[] | null | undefined
  wide: boolean
  onFill?: (login: SavedLogin) => Promise<string>
}) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useSavedLogins(task)
  // The form: a new login (-1) or the saved one at that index.
  const [editing, setEditing] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  // Under its button: the panel, or the line that says what Fill did.
  const { field, list } = useFloat(open ? 'panel' : said ? 'said' : false, open ? { want: 560, width: 360, from: 'end' } : { width: 'content', from: 'end' })
  const box = field.ref
  useEffect(() => {
    if (!open) return
    list.ref.current?.focus()
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  useEffect(() => {
    if (!said) return
    const t = setTimeout(() => setSaid(null), 2500)
    return () => clearTimeout(t)
  }, [said])
  useEscape(() => {
    if (editing !== null) return setEditing(null)
    setOpen(false)
    box.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
  }, open)
  const used = hasTestAccess(access)
  if (!saved && !used) return null
  const logins = saved?.logins ?? []
  const save = async (next: SavedLogin[]) => {
    const r = await flow().saveLogins(task, next)
    if (!r.ok || !r.value) return setError(couldnt('save the logins', r.error)), false
    setSaved(r.value)
    setError(null)
    return true
  }
  const fill = async (l: SavedLogin) => {
    if (!onFill) return
    const what = await onFill(l).catch(() => 'none')
    setSaid(what === 'none' ? 'No sign-in form on this page.' : what === 'user' ? 'Filled the user. The password comes on the next page.' : 'Filled in.')
    if (what !== 'none') setOpen(false)
  }
  const label = 'Test logins'
  return (
    <div {...field} className="flex-none">
      <Button variant="ghost" size="sm" onClick={() => setOpen(!open)} data-testid="test-logins" aria-haspopup="dialog" aria-expanded={open}
        aria-label={label} title="Test logins: the ones you saved for this repository, and the ones Flow’s tests used"
        className={cn(!wide && 'w-7 px-0', open && 'bg-hover text-text')}>
        <KeyRound strokeWidth={1.75} />{wide && label}
      </Button>
      {said && !open && (
        <div {...list} className="whitespace-nowrap rounded-md border border-border bg-surface-raised px-2 py-1 text-xs text-muted shadow-[var(--shadow-raised)]" data-testid="test-logins-said">{said}</div>
      )}
      {open && (
        <div {...list} role="dialog" aria-label={label} tabIndex={-1} data-testid="test-logins-panel"
          className="flex flex-col rounded-xl border border-border-strong bg-surface-raised p-3 shadow-[var(--shadow-raised)] outline-none">
          <div className="text-[13px] font-medium text-text">{label}</div>
          <div className="mt-3 flex flex-col gap-3">
            {saved && (
              <Group label={`Saved for ${saved.repo || 'this repository'}`}>
                <p className="-mt-1 mb-0 text-xs text-muted">
                  {logins.length ? 'Flow’s tests sign in with these first.' : 'Save a test account once: fill it into this page in one click, and Flow’s tests sign in with it.'}
                </p>
                {logins.map((l, i) => editing === i ? (
                  <LoginForm key={i} start={l} onCancel={() => setEditing(null)}
                    onSave={async (v) => (await save(logins.map((x, j) => (j === i ? v : x)))) && setEditing(null)} />
                ) : (
                  <SavedRow key={i} login={l} onFill={onFill ? () => void fill(l) : null} onEdit={() => setEditing(i)}
                    onRemove={() => void save(logins.filter((_, j) => j !== i))} />
                ))}
                {editing === -1 ? (
                  <LoginForm start={null} onCancel={() => setEditing(null)} onSave={async (v) => (await save([...logins, v])) && setEditing(null)} />
                ) : (
                  <Button variant="outline" size="sm" className="self-start" onClick={() => setEditing(-1)} data-testid="saved-login-add"><Plus />Add a login</Button>
                )}
                {error && <p className="m-0 text-xs text-failed" data-testid="saved-login-error">{error}</p>}
              </Group>
            )}
            {used && access.logins.length > 0 && (
              <Group label="What Flow’s tests signed in with">
                {access.logins.map((l, i) => <LoginRow key={i} login={l} made={madeByWords(l.madeBy, scenarios)} />)}
              </Group>
            )}
            {used && access.values.length > 0 && (
              <Group label="Other values Flow’s tests used">
                {access.values.map((v, i) => <ValueRow key={i} value={v} used={usedInWords(v.usedIn, scenarios)} />)}
              </Group>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** A saved login: its user and password to copy, Fill into the page, and Edit or Remove. */
function SavedRow({ login, onFill, onEdit, onRemove }: { login: SavedLogin; onFill: (() => void) | null; onEdit: () => void; onRemove: () => void }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="rounded-lg border border-border bg-surface px-2.5 py-2" data-testid="saved-login">
      <div className="mb-1 flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 text-xs font-medium text-text [overflow-wrap:anywhere]">{login.where || login.note || 'Test account'}</span>
        {onFill && <Button variant="outline" size="sm" className="h-6 px-2" onClick={onFill} data-testid="saved-login-fill"><LogIn />Fill</Button>}
        <Small label="Edit this login" onClick={onEdit} testid="saved-login-edit"><Pencil /></Small>
        <Small label="Remove this login" onClick={onRemove} testid="saved-login-remove"><Trash2 /></Small>
      </div>
      <Field label="User" text={login.user} copy={login.user} copyLabel="Copy the user" testid="saved-login-user" />
      {login.password && (
        <Field label="Password" text={shown ? login.password : '••••••••'} copy={login.password} copyLabel="Copy the password" testid="saved-login-password" masked={!shown}>
          <Small label={shown ? 'Hide the password' : 'Show the password'} pressed={shown} onClick={() => setShown(!shown)} testid="saved-login-reveal">
            {shown ? <EyeOff /> : <Eye />}
          </Small>
        </Field>
      )}
      {login.where && login.note && <div className="mt-1 text-[11px] text-muted">{login.note}</div>}
    </div>
  )
}

/** Adding or changing a saved login: the user is the one thing it needs. */
function LoginForm({ start, onSave, onCancel }: { start: SavedLogin | null; onSave: (l: SavedLogin) => Promise<unknown>; onCancel: () => void }) {
  const [v, setV] = useState<SavedLogin>(start ?? { where: '', user: '', password: '', note: '' })
  const [busy, setBusy] = useState(false)
  const field = (key: keyof SavedLogin, label: string, extra: { type?: string; placeholder?: string; autoFocus?: boolean } = {}) => (
    <label className="flex min-w-0 items-center gap-2">
      <span className="w-16 flex-none text-xs text-muted">{label}</span>
      <input value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} data-testid={`saved-login-input-${key}`}
        className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-xs text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        spellCheck={false} autoComplete="off" {...extra} />
    </label>
  )
  const submit = async () => {
    if (!v.user.trim() || busy) return
    setBusy(true)
    await onSave(v)
    setBusy(false)
  }
  return (
    <form className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-2" data-testid="saved-login-form"
      onSubmit={(e) => (e.preventDefault(), void submit())}>
      {field('user', 'User', { placeholder: 'Email or username', autoFocus: true })}
      {field('password', 'Password', { type: 'password' })}
      {field('where', 'Where', { placeholder: 'Optional: the sign-in page, or which app' })}
      {field('note', 'Note', { placeholder: 'Optional: its role, its org' })}
      <div className="mt-1 flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!v.user.trim() || busy} data-testid="saved-login-save">{busy ? 'Saving…' : 'Save'}</Button>
      </div>
    </form>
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
      {/* Where it signs in, then who it is as a line of its own that wraps: a role is often a sentence ("Viewer in
          two workspaces, without export rights"), so it is never cut to fit. */}
      {login.where && <div className="text-xs font-medium text-text [overflow-wrap:anywhere]" data-testid="test-login-where">{login.where}</div>}
      {login.role && <p className="m-0 mb-1 text-xs text-muted [overflow-wrap:anywhere]" data-testid="test-login-role">{login.role}</p>}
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

/** A label, its value in mono (selectable), and its buttons. Both wrap rather than cut: a long email or value is read
 * in full. */
function Field({ label, text, copy, copyLabel, masked, quiet, wideLabel, testid, children }: {
  label: string; text: string; copy?: string; copyLabel?: string; masked?: boolean; quiet?: boolean; wideLabel?: boolean; testid: string; children?: ReactNode
}) {
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2 py-0.5">
      <span className={cn('flex-none text-xs text-muted [overflow-wrap:anywhere]', wideLabel ? 'max-w-[45%]' : 'w-16')}>{label}</span>
      <span className={cn('min-w-0 flex-1 text-xs [overflow-wrap:anywhere]', quiet ? 'text-muted' : 'font-mono text-text select-text', masked && 'tracking-wider')}
        title={masked || quiet ? undefined : text} data-testid={testid} data-masked={masked || undefined}>{text}</span>
      {children}
      {copy && <CopyValue text={copy} label={copyLabel ?? 'Copy'} testid={`${testid}-copy`} />}
    </div>
  )
}

/** A small copy button: the value to the clipboard, Copied for a moment (also the step card's start path, YourStep.tsx). */
export function CopyValue({ text, label, testid }: { text: string; label: string; testid: string }) {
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
