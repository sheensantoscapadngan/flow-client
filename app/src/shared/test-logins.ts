// What a test pass used to get into the change's app (design.md section 16, Test logins): the throwaway accounts it
// signed in with or made, and other values a person needs to go through it themselves (a seeded workspace's name, an
// invite code). Both come from the top-level `logins` and `values` of test-report.md's final JSON block, written by
// the test skill; either may be missing. Pure functions only: unit-tested in tests/unit/test-logins.test.ts.
import type { Scenario } from './types'

export interface TestLogin {
  /** Where it signs in: the app, or one of its parts ("Acme", "the admin console"). */
  where: string
  user: string
  /** Empty when the report gave none (a magic-link account). */
  password: string
  role: string | null
  /** The scenario id that made it ("T2"), or "seeded" for an account the app's seed data has. */
  madeBy: string | null
  note: string | null
}

export interface TestValue {
  label: string
  value: string
  /** The scenario ids it was used in. */
  usedIn: string[]
  note: string | null
}

export interface TestAccess {
  logins: TestLogin[]
  values: TestValue[]
}

const NONE: TestAccess = { logins: [], values: [] }
/** More than this is not a list a person reads; a runaway report is cut, not rendered. */
const MAX = 40

/** The final ```json block of a Markdown file flow or an agent wrote (a fence that starts its line), or null. */
export function lastJsonBlock(md: string): unknown {
  const blocks = [...md.matchAll(/^```json[^\n]*\n([\s\S]*?)\n```/gm)]
  if (!blocks.length) return null
  try {
    return JSON.parse(blocks[blocks.length - 1][1])
  } catch {
    return null
  }
}

/** A plain string from a string or number; anything else is nothing. */
function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return ''
}

const opt = (v: unknown): string | null => str(v) || null
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const rows = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x)) : []

/** The logins and values of the card's test record (test-record.json, the JSON itself), or of the last report's JSON
 * block on a card from before the record; an unreadable or old one has none. */
export function testAccess(report: string | null | undefined): TestAccess {
  if (!report) return NONE
  const data = report.trimStart().startsWith('{') ? parsed(report) : lastJsonBlock(report)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return NONE
  const d = data as Record<string, unknown>
  const seen = new Set<string>()
  const logins: TestLogin[] = []
  for (const r of rows(d.logins)) {
    // A login is a user to sign in as; the password may be missing (an emailed link), the user may not.
    const user = str(r.user)
    if (!user) continue
    const login = { where: str(r.where), user, password: str(r.password), role: opt(r.role), madeBy: opt(r.made_by), note: opt(r.note) }
    const key = JSON.stringify([login.where, login.user, login.password])
    if (seen.has(key)) continue
    seen.add(key)
    logins.push(login)
  }
  const values: TestValue[] = []
  for (const r of rows(d.values)) {
    const label = str(r.label)
    const value = str(r.value)
    if (!label || !value) continue
    const usedIn = Array.isArray(r.used_in) ? r.used_in.map(str).filter(Boolean) : []
    values.push({ label, value, usedIn, note: opt(r.note) })
  }
  return { logins: logins.slice(0, MAX), values: values.slice(0, MAX) }
}

/** Whether there is anything to show: the pane's Test logins button is there only then. */
export const hasTestAccess = (a: TestAccess | null | undefined): a is TestAccess => Boolean(a && (a.logins.length || a.values.length))

/** Where an account came from, in words: the test that made it (by its name when the report has one), or the seed data. */
export function madeByWords(madeBy: string | null, scenarios: Pick<Scenario, 'id' | 'name'>[] | null | undefined): string | null {
  if (!madeBy) return null
  if (madeBy.toLowerCase() === 'seeded') return "Comes with the app's seed data"
  const name = scenarios?.find((s) => s.id === madeBy)?.name?.trim()
  return name ? `Made by the test “${name}”` : `Made by test ${madeBy}`
}

/** The tests a value was used in, in words; null when the report does not say. */
export function usedInWords(ids: string[], scenarios: Pick<Scenario, 'id' | 'name'>[] | null | undefined): string | null {
  if (!ids.length) return null
  const names = ids.map((id) => {
    const name = scenarios?.find((s) => s.id === id)?.name?.trim()
    return name ? `“${name}”` : `test ${id}`
  })
  return `Used in ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}`
}

// ------------------------------------------------------------------------------------------------ saved by the person

/** A test login the person saved for a repository (flow#6): kept in Flow's private folder (`flow logins`), used by the
 * test pass and `flow ui` to sign in, and one click from the browser pane's sign-in form. */
export interface SavedLogin {
  where: string
  user: string
  password: string
  note: string
}

export interface SavedLogins {
  /** The repository they are saved for (its folder in Flow's private folder). */
  repo: string
  logins: SavedLogin[]
}

/** The engine's answer as the app keeps it: each login with a user; anything unreadable is none. */
export function toSavedLogins(raw: unknown): SavedLogins {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const logins = rows(r.logins)
    .map((l) => ({ where: str(l.where), user: str(l.user), password: str(l.password), note: str(l.note) }))
    .filter((l) => l.user)
  return { repo: str(r.repo), logins: logins.slice(0, MAX) }
}

/**
 * The script the browser pane runs in its page to fill a sign-in form with a saved login: the first visible password
 * field, and the visible email or text field before it (or the email/username field on a form that asks for the user
 * first). Values are set as a person typing would (the native setter, then input and change events), so React and
 * other frameworks see them. Answers what it filled: "both", "user", "password" or "none".
 */
export function fillScript(user: string, password: string): string {
  return `(() => {
  const user = ${JSON.stringify(user)}, password = ${JSON.stringify(password)};
  const seen = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly; };
  const inputs = [...document.querySelectorAll('input')].filter(seen);
  const set = (el, v) => { const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'); d.set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const pw = inputs.find((el) => el.type === 'password');
  const named = (el) => /user|email|login|name|account/i.test([el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute('aria-label')].join(' '));
  const textual = (el) => ['email', 'text', 'tel', ''].includes(el.type);
  const before = pw ? inputs.slice(0, inputs.indexOf(pw)).filter(textual) : [];
  const u = before.reverse().find(named) || before[0] || (!pw ? inputs.filter(textual).find((el) => el.type === 'email' || named(el)) : null);
  if (u && user) set(u, user);
  if (pw && password) set(pw, password);
  (pw || u)?.focus();
  return u && pw ? 'both' : u ? 'user' : pw ? 'password' : 'none';
})()`
}
