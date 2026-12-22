// Every click answers at once (design.md section 43, "Clicks answer at once"): on demo cards that are busy (two things
// running on each, FLOW_APP_DEMO_BUSY) with Flow slowed to five seconds for every request (main/fixtures-net.ts), each
// [data-intent] on the cards' tabs is clicked, and the part of the page it changes (its [data-intent-region]) changes
// within the target: the answer never waits for Flow. A request Flow refuses rolls back where it was shown and says
// why in plain words, with Try again.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { median, timeAnswer } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const TARGET = 100
// One click may land on a busy frame of the test machine; none may wait for Flow (five seconds here).
const CEILING = 250
// Clicks that open a confirm or another page, or take the card away: their answer is the dialog, timed elsewhere.
const SKIP = new Set(['delete', 'done.mark', 'done.merge', 'inbox.start', 'inbox.hide'])
// The cards toured, and their tabs.
const TOUR: [string, string[]][] = [
  ['Make average handle empty lists', ['decisions', 'behaviour']],
  ['Export members as CSV', ['behaviour', 'decisions']],
  ['Show reports in the viewer’s timezone', ['decisions']]
]
// Kinds the tour must have clicked, so a page that lost its buttons fails here rather than passing on nothing.
const MUST = ['decide', 'stop']
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-instant-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_FINDINGS: 'average-empty-lists', FLOW_APP_DEMO_REVIEWERS: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1240, 900))
  await page.setViewportSize({ width: 1240, height: 900 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

type Hook = { delay?: number; reason?: string; times?: number }
async function net(method: string, hook: Hook | null) {
  await app.evaluate((_e, [m, h]) => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    if (!h) return void delete g.__flowNet[m as string]
    g.__flowNet[m as string] = h
  }, [method, hook] as const)
}

/** Flow slowed to five seconds for every request, streamed ones included. */
async function slow() {
  for (const m of ['intent', 'stopEntry', 'cancelIntent', 'turn', 'fix', 'retest', 'action']) await net(m, { delay: 5000 })
}

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function onTab(id: string) {
  const tab = page.getByTestId(`tab-${id}`)
  if (!(await tab.isVisible())) return false
  if ((await tab.getAttribute('aria-current')) !== 'page') await tab.click()
  await expect(tab).toHaveAttribute('aria-current', 'page')
  return true
}

/** The next visible, enabled [data-intent] on the page not clicked yet (by its kind and its place). */
async function nextButton(seen: Set<string>) {
  const all = page.locator('[data-intent]:visible:not([disabled])')
  const n = await all.count()
  for (let i = 0; i < n; i++) {
    const b = all.nth(i)
    const kind = (await b.getAttribute('data-intent')) ?? ''
    if (!kind || SKIP.has(kind)) continue
    const id = `${kind}|${(await b.getAttribute('data-testid')) ?? ''}|${((await b.textContent()) ?? '').trim().slice(0, 40)}`
    if (seen.has(id)) continue
    seen.add(id)
    return { b, kind }
  }
  return null
}

test('every click on a busy card shows its answer at once, with Flow slow', async () => {
  test.setTimeout(240_000)
  await slow()
  const times: { kind: string; ms: number | null; where: string }[] = []
  for (const [title, tabs] of TOUR) {
    await openCard(title)
    for (const tab of tabs) {
      if (!(await onTab(tab))) continue
      // A finding's choices each open their line first (Fix it's on how, 0.5.10): the line's own button sends the
      // decision, so it is the one to time.
      const fix = page.getByTestId('decide-fix').first()
      if (await fix.isVisible()) await fix.click()
      const seen = new Set<string>()
      for (let n = 0; n < 25; n++) {
        const next = await nextButton(seen)
        if (!next) break
        const t = await timeAnswer(page, () => next.b.click({ timeout: 2000 }).catch(() => {}))
        times.push({ kind: next.kind, ms: t.ms, where: `${title} · ${tab}` })
        await page.keyboard.press('Escape')
        // A click that moved the page elsewhere: back to the card's tab.
        if (!(await page.getByTestId('head-row').isVisible())) await openCard(title)
        await onTab(tab)
      }
    }
  }
  const fmt = (x: number | null) => (x == null ? 'no answer' : `${Math.round(x)} ms`)
  console.log(`\nClick to its answer, Flow slowed to 5 s, the card busy:\n${times.map((t) => `  ${t.kind} (${t.where}): ${fmt(t.ms)}`).join('\n')}\n` +
    `  median ${fmt(median(times.map((t) => t.ms)))}, target ${TARGET} ms\n`)
  const kinds = new Set(times.map((t) => t.kind))
  for (const k of MUST) expect(kinds, `clicked ${k}`).toContain(k)
  for (const t of times) {
    expect(t.ms, `${t.kind} on ${t.where} answered`).not.toBeNull()
    expect(t.ms!, `${t.kind} on ${t.where}`).toBeLessThanOrEqual(CEILING)
  }
  expect(median(times.map((t) => t.ms))!).toBeLessThanOrEqual(TARGET)
})

test('a request Flow refuses rolls back where it showed, says why in plain words, and Try again sends it again', async () => {
  await net('intent:decide', { delay: 400, reason: 'failed.engine' })
  await openCard('Make average handle empty lists')
  await onTab('decisions')
  const row = page.getByTestId('finding').filter({ hasText: 'The averages page skips the sign-in check' })
  await expect(row).toBeVisible()
  if (!(await row.getByTestId('decide-defer').isVisible())) await row.locator('button[aria-expanded]').first().click()
  await row.getByTestId('decide-defer').click()
  await row.getByLabel('Reason').fill('A separate change covers it')
  const t = await timeAnswer(page, () => row.getByTestId('decide-save').click())
  expect(t.ms).not.toBeNull()
  expect(t.ms!).toBeLessThanOrEqual(CEILING)
  // Shown decided at once, then back, open, with Flow's reason on the row, in the app's words, and Try again.
  await expect(row.getByTestId('finding-line')).toContainText('Flow couldn’t do that. Try again.', { timeout: 5000 })
  await expect(row.getByTestId('finding-decided')).toHaveCount(0)
  await net('intent:decide', null)
  await row.getByTestId('finding-line-retry').click()
  await expect(row.getByTestId('finding-decided')).toHaveText('Left for later', { timeout: 5000 })
})
