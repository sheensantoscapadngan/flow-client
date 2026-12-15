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
const rows = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object' && !Array.isArray(x)) : []

/** The logins and values test-report.md's JSON block carries; an unreadable or old report has none. */
export function testAccess(report: string | null | undefined): TestAccess {
  if (!report) return NONE
  const data = lastJsonBlock(report)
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
