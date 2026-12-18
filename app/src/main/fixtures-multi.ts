// Demo data for cards across repositories (design.md section 20), shaped as lib/flowmulti.py answers: status's
// `repos`, New card's `repos`, "Add a related PR" on reviews, and the app's `apps` for the browser pane's tabs. On with
// FLOW_APP_DEMO_MULTI=1 only, so every other suite sees the demo board exactly as before.
import type { CardRequest, StreamLine, TaskStatus } from '../shared/types'
import { parsePr } from '../shared/multi'

type Raw = Record<string, unknown>

export const multiDemoOn = (): boolean => process.env.FLOW_APP_DEMO_MULTI === '1'

/** The demo card that spans three repositories: the app, its dashboard (another app) and the CLI (runs against the
 * app). */
export const MULTI_CARD = 'members-csv'

const HOME = '/Users/demo/src'

/** The demo card's changes in its other repositories, where the review's seams are. */
const LINKED_FILES = ['dashboard:src/members/ExportButton.tsx', 'dashboard:src/api/exports.ts', 'cli:src/commands/members-export.ts']

/** The apps each of the demo card's test scenarios exercised. */
const APPS: Record<string, string[]> = { T1: ['app', 'dashboard'], T2: ['app', 'dashboard'], T3: ['app'], T4: ['app', 'dashboard'], T5: ['app', 'cli'] }

/** The cross-repository review's seam ledger for the demo card, as lib/flowmulti.py seams reads it and checked_seams
 * passes it on: each agreement the review's own word (unchecked), one disagreement its finding's check confirmed, and
 * one the person decided (dropped). */
const SEAMS: Raw[] = [
  { sides: ['dashboard:src/api/exports.ts:14', 'api/members/export.ts:22'], what: "The dashboard's Export button and the app agree on what an export request carries", ok: true, finding: null, title: null, verified: 'unchecked' },
  { sides: ['dashboard:src/members/ExportButton.tsx:41', 'api/members/export.ts:58'], what: 'The dashboard reads the export the way the app reports it while it runs', ok: true, finding: null, title: null, verified: 'unchecked' },
  { sides: ['cli:src/commands/members-export.ts:30', 'docs/api/exports.md:12'], what: "The CLI's format option and the API docs on which file types an export can be", ok: false, finding: 'XR-1',
    title: 'The docs promise Excel files; the app refuses anything but CSV', verified: 'confirmed' },
  { sides: ['cli:src/commands/members-export.ts:44', 'api/members/export.ts:71'], what: 'The CLI and the app on how many members one export holds', ok: false, finding: 'XR-2',
    title: 'The CLI stops at 10,000 members; the app sends up to 50,000', verified: 'confirmed', decided: 'drop' }
]
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nameOf = (full: string) => full.split('/').pop()!.replace(/\.git$/, '').toLowerCase()
const worktree = (repo: string, branch: string) => `${HOME}/${repo}-worktrees/${branch.replace(/\//g, '-')}`

function pr(full: string, number: number, title: string, checks: string, review: string | null, body = ''): Raw {
  return { url: `https://github.com/${full}/pull/${number}`, number, title, state: 'open', source: 'github',
    details: { checks: { state: checks }, review_decision: review, conflicts: false, base: 'main', body } }
}

export class MultiDemo {
  /** The other repositories of each card that spans several (status's `repos` after the card's own). */
  private others = new Map<string, Raw[]>()

  constructor() {
    if (!multiDemoOn()) return
    this.others.set(MULTI_CARD, [
      { name: 'dashboard', repo: 'acme/dashboard', worktree: worktree('dashboard', MULTI_CARD), branch: MULTI_CARD, base: 'main', primary: false,
        pr: pr('acme/dashboard', 12, 'Dashboard: export members as CSV', 'running', null,
          'Adds **Export CSV** to the members page. The button starts an export and polls it until the file is ready.') },
      { name: 'cli', repo: 'acme/cli', worktree: worktree('cli', MULTI_CARD), branch: MULTI_CARD, base: 'release', primary: false,
        pr: pr('acme/cli', 5, 'CLI: members export', 'passing', null,
          'Adds `acme members export`, which waits for the export and saves the file. `--format` takes csv.') }
    ])
  }

  /** Status with `repos`, the card's own first, for a card that spans several; the demo card also has where its
   * repositories meet (`seams`) and the apps each test scenario exercised, in its record's evidence. */
  status(name: string, s: TaskStatus): TaskStatus {
    const rest = this.others.get(name)
    if (!rest?.length) return s
    const own: Raw = { name: 'app', repo: 'acme/app', worktree: s.task?.worktree ?? worktree('app', name), branch: s.task?.branch ?? name,
      base: 'main', primary: true, pr: s.pr?.url ? s.pr : null }
    const out = { ...s, repos: [own, ...rest] } as TaskStatus & Raw
    if (name !== MULTI_CARD) return out
    const rec = (s as unknown as Raw).record as Raw | undefined
    const evidence = Array.isArray(rec?.evidence) ? (rec!.evidence as Raw[]).map((e) => (APPS[String(e.scenario)] ? { ...e, apps: APPS[String(e.scenario)] } : e)) : null
    return { ...out, seams: SEAMS, ...(evidence ? { record: { ...rec, evidence } } : {}) } as TaskStatus
  }

  /** The demo card's walkthrough with the code it changes in the dashboard and the CLI, and the apps each scenario
   * exercised. */
  walkthrough(name: string, text: string): string {
    if (!multiDemoOn() || name !== MULTI_CARD) return text
    const w = JSON.parse(text) as Raw
    const files = Array.isArray(w.files) ? (w.files as string[]) : []
    const tests = Array.isArray(w.tests) ? (w.tests as Raw[]) : []
    return JSON.stringify({ ...w, files: [...files, ...LINKED_FILES],
      linkBases: { ...(w.linkBases as Raw | undefined), dashboard: `https://github.com/acme/dashboard/blob/${MULTI_CARD}/`, cli: `https://github.com/acme/cli/blob/${MULTI_CARD}/` },
      tests: tests.map((t) => (APPS[String(t.id)] ? { ...t, apps: APPS[String(t.id)] } : t)) })
  }

  /** New card with `repos`: each repository not on this Mac clones first. */
  async clones(req: CardRequest, onLine: (l: StreamLine) => void, speed: number) {
    for (const r of (req.repos ?? []).slice(1)) {
      if (!r.github) continue
      for (const [percent, text] of [[0, 'Cloning into ~/src'], [60, 'Receiving objects'], [100, 'Done']] as const) {
        onLine({ type: 'flow', event: 'clone', repo: r.github, percent, text })
        await sleep(300 / speed)
      }
    }
  }

  /** card_created's `repos` for a card across repositories (nothing for one), and the card remembers them. */
  created(name: string, req: CardRequest): Raw {
    const list = req.repos ?? []
    if (list.length < 2) return {}
    const entries = list.map((r, i) => {
      const full = r.github ?? `acme/${nameOf(r.repo ?? 'repo')}`
      const short = nameOf(r.github ?? r.repo ?? 'repo')
      return { name: short, repo: full, worktree: worktree(short, name), branch: name, base: r.base ?? 'main', cloned: Boolean(r.github), primary: i === 0, pr: null }
    })
    this.others.set(name, entries.slice(1))
    return { repos: entries }
  }

  /** New review's related PRs, linked as the review starts (POST /api/reviews `related`). */
  atStart(name: string, links: string[] | undefined) {
    for (const text of links ?? []) {
      const found = parsePr(text)
      if (found) this.link(name, found)
    }
  }

  private link(name: string, found: NonNullable<ReturnType<typeof parsePr>>): Raw {
    const full = `${found.owner}/${found.name}`
    const short = nameOf(found.name)
    const entry = { name: short, repo: full, worktree: `${HOME}/${short}-worktrees/review-${found.number}`, branch: `pr-${found.number}`, base: 'main',
      primary: false, pr: pr(full, found.number, `${found.name}: the other side of this change`, 'passing', 'review_required') }
    this.others.set(name, [...(this.others.get(name) ?? []), entry])
    return entry
  }

  /** "Add a related PR" on a review card, as POST /api/tasks/<id>/related streams it. */
  async related(name: string, text: string, onLine: (l: StreamLine) => void, speed: number) {
    const found = parsePr(text)
    if (!found) throw new Error("pr is a PR's GitHub URL or owner/name#number")
    const full = `${found.owner}/${found.name}`
    if (full.toLowerCase() === 'acme/app') throw new Error('That PR is in the repository this review is of; add a PR from another repository.')
    if ((this.others.get(name) ?? []).some((r) => String(r.repo).toLowerCase() === full.toLowerCase()))
      throw new Error(`This review already covers a PR in ${full}.`)
    for (const [percent, text] of [[0, 'Cloning into ~/src'], [100, 'Done']] as const) {
      onLine({ type: 'flow', event: 'clone', repo: full, percent, text })
      await sleep(300 / speed)
    }
    onLine({ type: 'flow', event: 'step', step: 'checkout', repo: full })
    await sleep(300 / speed)
    const entry = this.link(name, found)
    onLine({ type: 'flow', event: 'related', repo: entry })
    onLine({ type: 'flow', event: 'exit', code: 0, worktree: entry.worktree })
  }
}

/** The demo slot's `apps` (lib/flowmulti.py Group state) for the card across repositories: the app and the dashboard
 * each in a slot of their own, the CLI running against the app. `url` is the stand-in app's. */
export function demoApps(task: string, slot: { state?: string; url?: string | null; slot?: number | null; stack?: string | null }): Raw[] | null {
  if (process.env.FLOW_APP_DEMO_WEB_APPS === task) return demoWebApps(slot)
  if (!multiDemoOn() || task !== MULTI_CARD) return null
  const state = slot.state ?? 'none'
  const running = state === 'running' && Boolean(slot.url)
  const second = running ? slot.url!.replace('//slot1.', '//slot2.') : null
  return [
    { repo: 'app', primary: true, role: 'app', uses: [], state, url: slot.url ?? null, api: slot.url ?? null, slot: slot.slot ?? 1, stack: slot.stack ?? 'demo' },
    { repo: 'dashboard', primary: false, role: 'app', uses: ['app'], state, url: second, api: second, slot: 2, stack: 'demo-dashboard' },
    { repo: 'cli', primary: false, role: 'uses', uses: ['app'], state, url: null, api: null, slot: null, stack: null,
      env: { ACME_API_URL: running ? slot.url : null } }
  ]
}

/** FLOW_APP_DEMO_WEB_APPS=<task>: that card's one repository has two web apps (its profile's `web_apps`), a shop and
 * its admin on the same slot, as lib/flowmulti.py web_tabs answers. */
function demoWebApps(slot: { state?: string; url?: string | null; slot?: number | null; stack?: string | null }): Raw[] {
  const state = slot.state ?? 'none'
  const url = state === 'running' ? slot.url ?? null : null
  const own = { primary: true, role: 'app', uses: [], state, api: url, slot: slot.slot ?? 1, stack: slot.stack ?? 'demo' }
  return [
    { ...own, repo: 'app', label: 'shop', url },
    { ...own, repo: 'app/admin', label: 'admin', of: 'app', primary: false, url: url ? url.replace('//', '//admin.') : null }
  ]
}
