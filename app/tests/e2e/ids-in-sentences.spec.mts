// A sentence that names one of Flow's ids says the thing's name (the person, 2027-01-01: "nobody knows about these
// codes"). A review writes "A6 covers only an empty cart. T8 and T9 miss it, as PLAN-2 says": the ids are the card's own, and
// every view of the card shows each as what it is and its short name, never the id, and never the sentence with the id
// cut out of it ("and miss it, as says").
//
// The demo's own words keep clear of ids, so this check puts them there: every sentence of every card's status and
// walkthrough gets one more that names the card's ids, as a model may write it ("This goes against A1 and T1, as
// PLAN-1 says."), through the data source's test hook (main/fixtures-net.ts). Then it walks every card of both boards,
// every tab, with everything open, and fails on an id in what people read (shared/display.ts ENGINE_PATTERNS) or on
// the added sentence read with a hole in it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { closeApp } from '../helpers/close-app.mts'
import { BUILD_TABS, REVIEW_TABS, wordsOf } from '../helpers/words.mts'

const root = join(import.meta.dirname, '..', '..')
const { engineWords } = createRequire(import.meta.url)('../../src/shared/display.ts') as typeof import('../../src/shared/display')
let app: ElectronApplication
let page: Page
let userData: string
const { visibleText, tiles, openCard, tab, openAll } = wordsOf(() => page)

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ids-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1360, height: 900 })
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await citeIds()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/**
 * From here on, every sentence of a card's status and walkthrough is followed by one that names the card's own ids:
 * a behaviour's, a test's, a finding's and a point's, whichever the card has.
 */
async function citeIds() {
  await app.evaluate(() => {
    type Json = Record<string, unknown>
    const cited = new Map<string, string>()
    const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === 'object') : [])
    const id = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null)
    const first = (list: Json[], key: string, re: RegExp) => list.map((x) => id(typeof x[key] === 'string' ? (x[key] as string).split('@')[0] : null, re)).find(Boolean) ?? null
    /** The sentence for a card: "This goes against A1 and T1, as PLAN-1 says." with what the card has. */
    const sentenceFor = (s: Json): string => {
      const plan = (s.plan ?? {}) as Json
      const a = first(arr((s.record as Json | undefined)?.behaviours), 'id', /^[AB]\d+$/) ?? first(arr(plan.criteria), 'id', /^[AB]\d+$/)
      const t = first([...arr(plan.scenarios), ...arr((s.test as Json | undefined)?.scenarios)], 'id', /^[TX]\d+$/)
      const f = first(arr((plan.review as Json | undefined)?.findings), 'id', /^PLAN-\d+$/) ?? first(arr((s.findings as Json | undefined)?.open), 'key', /^[A-Z]{2,4}-\d+$/)
      const things = [a, t].filter(Boolean)
      if (!things.length && !f) return ''
      return ` This goes against ${things.length ? things.join(' and ') : f}${f && things.length ? `, as ${f} says` : ''}.`
    }
    // What is never a sentence of Flow's: where a thing is, what it is called in code, what was run and what came
    // back, and a comment as it is or will be on GitHub (`body`), which reads as it was written.
    const NOT_WORDS = /(^|_)(path|paths|file|files|url|href|cmd|command|commands|request|response|body|log|diff|patch|code|html|branch|folder|dir|src|session|at|sha|image|shot|video)$/
    const cite = (v: unknown, add: string, key = ''): unknown => {
      if (typeof v === 'string') {
        const words = v.trim().split(/\s+/).length
        return words >= 3 && !NOT_WORDS.test(key) && !/^[/{[<]|:\/\//.test(v.trim()) && !v.includes('```') ? `${v.trimEnd()}${add}` : v
      }
      if (Array.isArray(v)) return v.map((x) => cite(x, add, key))
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Json).map(([k, x]) => [k, k === 'task' || k === 'running' || k === 'base' || k === 'pr' || k === 'chats' ? x : cite(x, add, k)]))
      return v
    }
    ;(globalThis as { __flowNet?: Record<string, unknown> }).__flowNet = {
      task: { change: (value: unknown, name: unknown) => {
        const add = sentenceFor((value ?? {}) as Json)
        cited.set(String(name), add)
        return add ? cite(value, add) : value
      } },
      walkthrough: { change: (value: unknown, name: unknown) => (cited.get(String(name)) ? cite(value, cited.get(String(name))!) : value) }
    }
  })
}

const seen: string[] = []
let sentences = 0
test.beforeEach(() => void seen.splice(0))
async function clean(where: string) {
  const text = await visibleText()
  for (const f of engineWords(text)) seen.push(`${where} · ${f.name}: ${f.match}`)
  // The added sentence, wherever it shows: whole, with each thing named ("the behavior “…”", "a test").
  for (const m of text.matchAll(/This goes against([^.]{0,200})\./g)) {
    sentences++
    const thing = String.raw`(?:the|a|an|another) [a-z ]+?(?: “[^”]+”)?`
    if (!new RegExp(String.raw`^ ${thing}(?: and ${thing})?(?:, as ${thing} says)?$`).test(m[1])) seen.push(`${where} · a sentence with a hole: “This goes against${m[1]}.”`)
  }
  // Where each one is, for whoever mends it: the test ids around the text that still says an id.
  if (seen.length) for (const at of await places()) seen.push(`${where} · in ${at}`)
}

/** The parts of the window whose words, tooltips or labels still name an id, by the test ids around them. */
async function places(): Promise<string[]> {
  return page.evaluate(() => {
    const out = new Set<string>()
    const bad = (text: string) => /This goes against(?: [A-Z]+-?\d+|,| and,)/.test(text) || /\b(?:[AT]\d+|PLAN-\d+|BUG-\d+)\b/.test(text)
    const at = (from: Element | null, what: string) => {
      const ids: string[] = []
      for (let el = from as HTMLElement | null; el && ids.length < 4; el = el.parentElement) if (el.dataset.testid) ids.push(el.dataset.testid)
      out.add(`${ids.reverse().join(' > ') || '(no test id)'}${what}`)
    }
    const main = document.querySelector('main') ?? document.body
    const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    const said = (text: string) => `: “${text.trim().slice(0, 60)}…”`
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (bad(n.textContent ?? '') && !n.parentElement?.closest('code, pre, kbd, [data-code], .xterm')) at(n.parentElement, said(n.textContent ?? ''))
    for (const el of main.querySelectorAll('[title], [aria-label], img[alt]'))
      for (const a of ['title', 'aria-label', 'alt']) if (bad(el.getAttribute(a) ?? '')) at(el, ` (its ${a})${said(el.getAttribute(a) ?? '')}`)
    return [...out]
  })
}
function report(what: string) {
  const all = [...new Set(seen.splice(0))]
  expect(all, `ids in the sentences of ${what}`).toEqual([])
}

for (const [board, tabs] of [['build', BUILD_TABS], ['review', REVIEW_TABS]] as const) {
  test(`every ${board} card, every tab: a sentence that names an id says the thing's name`, async () => {
    test.setTimeout(600_000)
    sentences = 0
    const titles = await tiles(board)
    // A tile says what its card waits for, with that card's names, while no card is open.
    await clean(`the ${board} board`)
    for (const title of titles) {
      await openCard(board, title)
      await expect(page.locator('.tabs [aria-current=page]')).toHaveCount(1)
      for (const id of tabs) {
        if (!(await tab(id))) continue
        await openAll()
        await clean(`${title}: ${id}`)
      }
    }
    // The sentences were there to be read: the check saw them, many times over.
    expect(sentences).toBeGreaterThan(20)
    report(`the ${board} cards`)
  })
}
