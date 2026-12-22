// What the engine really writes, read the way a person reads it: the demo data is written by hand, so
// engine-words.spec cannot catch what a real card shows. Point FLOW_APP_REAL_HOME at a throwaway HOME holding copies
// of real cards (its work/ folder, and .config/flow/machine.json with a home_port of its own) and this opens each
// build card's Behaviour, Decisions and Evidence and fails on engine words there: finding keys, question and scenario
// IDs, the reviewers' names, and test names standing in for behaviours. Skipped without it; it never touches this
// Mac's own flow. For the two-repository live run (tests/multi_live.py --keep DIR), set FLOW_APP_REAL_ENV to its
// DIR/env.json: the app launches with that environment (its HOME, work folder and stand-in agents).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const given = process.env.FLOW_APP_REAL_ENV ? (JSON.parse(readFileSync(process.env.FLOW_APP_REAL_ENV, 'utf8')) as Record<string, string>) : null
const home = process.env.FLOW_APP_REAL_HOME ?? given?.HOME
const { engineWords } = createRequire(import.meta.url)('../../src/shared/display.ts') as typeof import('../../src/shared/display')

/** Words that are the engine's, not the reader's, beyond engineWords: the reviewers by name, cross-repo IDs. */
const MORE: { name: string; re: RegExp }[] = [
  { name: 'reviewer name', re: /\bCodex\b/g },
  { name: 'cross-repo ID', re: /\bXR-\d+/g }
]

test.skip(!home, 'FLOW_APP_REAL_HOME (or FLOW_APP_REAL_ENV) names a HOME with copies of real cards')
test.setTimeout(240_000)

let app: ElectronApplication
let page: Page
let userData: string
const env = { ...process.env } as Record<string, string>
for (const k of ['FLOW_CONFIG_DIR', 'FLOW_WORK_DIR', 'FLOW_APP_DATA', 'FLOW_APP_DEMO']) delete env[k]
Object.assign(env, given ?? {}, { HOME: home ?? '', FLOW_APP_ENGINE: join(root, '..'), FLOW_APP_SETUP: '0', FLOW_APP_INHERIT_ENV: '1', FLOW_APP_HIDDEN: '1' })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-real-'))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root, env: { ...env, FLOW_APP_USER_DATA: userData } })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 900 })
})

test.afterAll(async () => {
  await app?.close()
  try {
    execFileSync(join(root, '..', 'bin', 'flow'), ['home', 'stop'], { env })
  } catch {
    // Nothing was running.
  }
  rmSync(userData, { recursive: true, force: true })
})

/** The main area's text without code, every fold open: what the person can read. */
async function readable(): Promise<string> {
  const main = page.locator('main')
  const view = main.locator('[data-testid="behaviour"], [data-testid="evidence-view"], [data-testid="decisions-view"]')
  for (let i = 0; i < 200; i++) {
    const closed = view.locator('[data-testid="show-row"][aria-expanded="false"], [data-testid="show-more"], button[aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click().catch(() => {})
  }
  await page.waitForTimeout(500)
  return main.evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('code, pre, kbd, script, style, [data-code], .sr-only').forEach((n) => n.remove())
    return copy.textContent ?? ''
  })
}

test('real cards read in people’s words', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('tile').first()).toBeVisible({ timeout: 90_000 })
  const titles = (await page.getByTestId('tile').locator('.tile-title').allTextContents()).map((t) => t.trim())
  const found: string[] = []
  let read = 0
  for (const title of titles) {
    await page.getByTestId('nav-build').click()
    await page.getByTestId('tile').filter({ hasText: title }).first().locator('.tile-title').click()
    await expect(page.getByTestId('head-row')).toBeVisible()
    for (const id of ['behaviour', 'decisions', 'evidence']) {
      const tab = page.getByTestId(`tab-${id}`)
      if (!(await tab.count())) continue
      await tab.click()
      await expect(page.locator('[data-testid="behaviour"], [data-testid="evidence-view"], [data-testid="decisions-view"]').first()).toBeVisible({ timeout: 30_000 })
      const text = await readable()
      read++
      // FLOW_APP_REAL_OUT keeps what was read, and a shot of it, for a person to look over.
      if (process.env.FLOW_APP_REAL_OUT) {
        const name = `${title.replace(/\W+/g, '-').slice(0, 40)}-${id}`
        writeFileSync(join(process.env.FLOW_APP_REAL_OUT, `${name}.txt`), await page.locator('main').innerText())
        await screenshot(page, join(process.env.FLOW_APP_REAL_OUT, `${name}.png`), { fullPage: true })
      }
      for (const f of [...engineWords(text), ...MORE.flatMap((m) => [...text.matchAll(m.re)].map((x) => ({ name: m.name, match: x[0] })))])
        found.push(`${title}, ${id}: ${f.name} ${f.match}`)
      // A walkthrough part is not a piece of evidence of its own.
      if (id === 'evidence' && (await page.locator('[data-testid=evidence-item][data-kind=codex]').count()))
        found.push(`${title}, evidence: walkthrough parts as evidence rows`)
      // A behaviour is a sentence, not a test's name ("average", "empty").
      if (id === 'evidence')
        for (const b of await page.getByTestId('evidence-behaviour').locator('> div:first-child > div:first-child').allInnerTexts()) {
          const line = b.split('\n')[0].replace(/^Not proven:\s*/, '')
          if (line.split(/\s+/).length < 3) found.push(`${title}, evidence: a test name as a behaviour, ‘${line}’`)
        }
    }
  }
  expect(read, 'tabs read').toBeGreaterThan(0)
  expect(found).toEqual([])
})
