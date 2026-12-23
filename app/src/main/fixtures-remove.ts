// "Let admins remove a member" (FLOW_APP_DEMO_REMOVE), the change the README follows, in acme: what a removed member owned
// carries on. Its value is the stage it shows: `deciding` (its plan asks what the request leaves open, such as what
// happens to the scheduled reports the member owns), `planned` (each is answered, the plan waits for approval) or
// `built` (tested, with its page and a replay of its main test). Its plan, tests, screens and replayed pages are in
// fixtures/behaviour/members-remove/ (scripts/make-behaviour-shots.mjs draws them), its page in fixtures/record/pages/
// (scripts/make-demo-pages.py). All of it invented demo data.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TaskStatus } from '../shared/types'

export const REMOVE_CARD = { name: 'members-remove', title: 'Let admins remove a member' }
const STAGES = ['deciding', 'planned', 'built'] as const
export type RemoveStage = (typeof STAGES)[number]

export const removeStage = (): RemoveStage | null => STAGES.find((s) => s === process.env.FLOW_APP_DEMO_REMOVE) ?? null

/** The card's status while its plan still asks: every question open, nothing decided. */
export function removeStatus(name: string, s: TaskStatus): TaskStatus {
  if (name !== REMOVE_CARD.name || removeStage() !== 'deciding' || !s.plan) return s
  const open = (s.plan.open_decisions ?? []).map((q) => ({ ...q, answer: null }))
  return { ...s, plan: { ...s.plan, open_decisions: open, unanswered: open.map((q) => q.id) }, decisions: [] }
}

/** Its main test's steps, what each looks for, and its pages (the sign-in, then one per step). */
export const REMOVE_REPLAY = {
  card: REMOVE_CARD.name,
  test: 'T1',
  name: 'An admin removes a member, and their reports carry on',
  steps: ['Open Members', 'Click Remove beside Kim', 'Read what will happen', 'Confirm', 'Open Reports'],
  missing: ['no Members link on the page', 'no Remove button beside Kim', 'no text “3 scheduled reports” in the dialog', 'no Remove button in the dialog', 'no Reports link on the page']
}

export function removePages(dir: string): { url: string; html: string }[] {
  const path = join(dir, 'behaviour', REMOVE_CARD.name, 'replay.json')
  const pages = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { url: string; html: string }[]) : []
  // Index 1 is the sign-in, as in fixtures-replay.ts PAGES.
  return pages.length ? [pages[0], ...pages] : []
}
