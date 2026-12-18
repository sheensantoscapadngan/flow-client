// The proof run's real record (fixtures/record/proof.json, built by lib/flowrecord.py from the run's own
// folder) on a finished card, FLOW_APP_DEMO_PROOF=1: every test row says what it was
// and what it saw, with its screenshots, and no two read the same; each decision's chips name different behaviours;
// the choices about code are the How it's built tab's, each part saying what it is; a criterion's facets say what they hold; no engine IDs show.
// The card's plan, test pass and walkthrough are the run's own too (fixtures/behaviour/proof/, scrubbed of local paths),
// so the Behaviour tab reads that card. Its What changed underneath part, written before the real card had one, says
// what the diff shows (two frontend pages, nothing underneath) until the proof run's Update replaces it: the "none"
// case. Saved in light and dark to docs/ux/record-proof-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { facetsWithinTwoClicks } from '../helpers/facets.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const { engineWords } = createRequire(import.meta.url)('../../src/shared/display.ts') as typeof import('../../src/shared/display')
const TITLE = 'Say “Organization name is required” at sign-up'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-proof-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_PROOF: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await size(1100, 860)
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: TITLE }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

/** The whole tab, however long: the window grows to hold it for the shot. */
async function shoot(name: string) {
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 6000)
  })
  await size(1100, Math.max(height, 860))
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await page.waitForTimeout(150)
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

/** The window as it is, unscrolled or where it was left: the first screen at 1440 x 900. */
async function shootScreen(name: string) {
  await page.waitForTimeout(150)
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
}

/** What a scope says, without code: what the person reads. */
const words = (sel: string) => page.evaluate((s) => {
  const copy = document.querySelector(s)!.cloneNode(true) as HTMLElement
  copy.querySelectorAll('code, pre, kbd').forEach((n) => n.remove())
  return copy.textContent ?? ''
}, sel)

/** Every behaviour's row shown (the proven ones, "+N more") and opened to what proves it. */
async function openRows() {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** Every line of proof in the rows opened to what it saw (only failing or needs-you proof opens by itself). */
async function openLines() {
  const closed = page.getByTestId('what-it-does').locator('[data-testid=evidence-item][data-open=false]')
  for (let i = 0; i < 80 && (await closed.count()); i++) await closed.first().getByTestId('evidence-item-toggle').click()
}

// The proof is each behaviour's row on Behaviour, opened (2026-12-18: there is no Evidence tab).
test('Behaviour: each test says what it was and what it saw, with its screenshots, and no two lines read the same', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.getByTestId('tab-behaviour').click()
    const view = page.getByTestId('behaviour')
    await expect(view).toBeVisible()
    await openRows()
    // No count line: the header says how many are proven, and each behaviour its own (QA 2026-12-13).
    await expect(view.getByText(/\d+ of \d+ proven/)).toHaveCount(0)
    await expect(view.locator('[data-testid="evidence-state"][data-state="unproven"]')).toHaveCount(1)
    // The code checks open from their line, so every row is in view.
    if ((await view.getByTestId('code-checks-toggle').getAttribute('aria-expanded')) === 'false') await view.getByTestId('code-checks-toggle').click()
    await openLines()
    // Every line on the card, its name with what it saw: none twice, none an engine ID.
    const rows = (await view.getByTestId('evidence-item').evaluateAll((els) => els.map((e) => {
      const time = e.querySelector('[title]')?.parentElement?.lastElementChild
      return (e.textContent ?? '').replace(time?.textContent ?? '', '').trim()
    })))
    expect(rows.length).toBeGreaterThan(8)
    expect(rows.filter((r, i) => rows.indexOf(r) !== i)).toEqual([])
    await expect(view.getByTestId('evidence-item').filter({ hasText: 'Empty name, v2' })).toContainText('no /api/ request')
    // The run's screenshots show, loaded.
    const shot = view.getByTestId('evidence-item').filter({ hasText: 'Empty name, v1' }).locator('img').first()
    await expect(shot).toBeVisible()
    expect(await shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
    // A state is never its own behaviour: it sits under the criterion it shows, or around the change (FS6, FS7, FS12,
    // and the rule it keeps and the case that stays the same, R6 and U6), counted nowhere; the fold says what it holds.
    await expect(view.getByTestId('behaviour-item')).toHaveCount(6)
    const a2 = view.locator('[data-testid="behaviour-item"][data-entity="A2"]')
    // Where it shows is the row's own to say once, never again in its proof (2026-12-14).
    await expect(view.getByTestId('evidence-facets')).toHaveCount(0)
    await expect(view.getByTestId('row-proof').getByText(/^Where it shows/)).toHaveCount(0)
    // "Checked against the code" only where it is all there is, never beside a test with its video.
    await expect(a2.getByTestId('also-checked')).toHaveCount(0)
    expect(engineWords(await words('[data-testid="behaviour"]')).map((f) => `${f.name}: ${f.match}`)).toEqual([])
    await shoot(`record-proof-evidence-${theme}`)
    // Closed again: as the tab opens, with every check passed.
    await view.getByTestId('code-checks-toggle').click()
    await expect(view.getByTestId('code-checks-toggle')).toHaveAttribute('aria-expanded', 'false')
  }
})

// One question on the proof (2026-12-14): is each behaviour proven, and how. One list, by behaviour, the code
// checks one line above it, in the tab's header (2026-12-18); no section about the whole change or across it; one
// fold, closed, for everything the tests captured; Details by area is How it's built's.
test('Behaviour: one list, the code checks one line at its top, and one fold for everything the tests captured', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.getByTestId('tab-behaviour').click()
    const view = page.getByTestId('behaviour')
    await expect(view.getByTestId('behaviour-item').first()).toBeVisible()
    for (const gone of ['About the whole change', 'Across the change']) await expect(page.getByText(gone)).toHaveCount(0)
    for (const gone of ['evidence-across', 'evidence-loose', 'details-fold', 'evidence-untied']) await expect(page.getByTestId(gone), gone).toHaveCount(0)
    // The project's three own checks are one line, first in the list, in plain words, and closed while they all passed.
    const checks = view.getByTestId('code-checks')
    await expect(checks).toHaveCount(1)
    // In the header line, before the first row: nothing of the list comes before it.
    await expect(view.getByTestId('proof-header').getByTestId('code-checks')).toHaveCount(1)
    expect(await checks.evaluate((el) => {
      const rows = document.querySelector('[data-testid="behaviours"]')!
      return Boolean(el.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING)
    })).toBe(true)
    await expect(checks.getByTestId('code-checks-toggle')).toHaveText('The project’s own checks · lint, formatting and types all pass')
    await expect(checks).toHaveAttribute('data-state', 'passed')
    await expect(checks.getByTestId('code-checks-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(checks.getByTestId('evidence-item')).toHaveCount(0)
    // It opens to each check, with what it printed and Ask; nowhere else on the tab.
    await checks.getByTestId('code-checks-toggle').click()
    await expect(checks.getByTestId('evidence-item')).toHaveCount(3)
    await expect(checks.getByTestId('evidence-item').first().getByTestId('ask-row')).toBeAttached()
    await expect(view.getByTestId('evidence-item').filter({ hasText: 'oxlint' })).toHaveCount(1)
    await checks.getByTestId('code-checks-toggle').click()
    // One fold at the end, closed, with a switch of the kinds it holds, each counted.
    const fold = view.getByTestId('evidence-captured')
    await expect(fold.getByTestId('captured-toggle')).toHaveText(/^Everything the tests captured/)
    await expect(fold.getByTestId('captured-toggle')).toHaveAttribute('aria-expanded', 'false')
    await expect(fold.getByTestId('captured-switch')).toHaveCount(0)
    await shoot(`evidence-one-list-${theme}`)
    await fold.getByTestId('captured-toggle').click()
    const kinds = await fold.getByTestId('captured-switch').getByRole('radio').allInnerTexts()
    expect(kinds.length).toBeGreaterThan(2)
    for (const k of kinds) expect(k).toMatch(/^(Screens|Videos|Journeys|Timings|States|Words|Sent)\s*\d+$/)
    await expect(fold.getByTestId('captured-panel')).toBeVisible()
    await fold.getByTestId('captured-timings').click()
    await expect(fold.getByTestId('captured-panel')).toHaveAttribute('data-kind', 'timings')
    await expect(fold.getByTestId('waits')).toBeVisible()
    await fold.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, `evidence-captured-${theme}.png`), animations: 'disabled' })
    await fold.getByTestId('captured-toggle').click()
  }
})

test('Behaviour: "Also shown by" opens the proof right there, and read rows open without losing their mark', async () => {
  await setTheme('light')
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  const rows = view.getByTestId('behaviour-item')
  await expect(rows.first()).toBeVisible()
  await openRows()
  // Never a jump: no "Shown by … ↑" rows; the proof shown under another row is named once, on one line.
  await expect(view.getByTestId('evidence-ref')).toHaveCount(0)
  const lines = view.getByTestId('evidence-also-line')
  expect(await lines.count()).toBeGreaterThan(0)
  for (const t of await lines.allTextContents()) {
    expect(t.startsWith('Also shown by:')).toBe(true)
    expect(t.match(/Also shown by/g)).toHaveLength(1)
  }
  for (const row of await rows.all()) expect(await row.getByTestId('evidence-also-line').count()).toBeLessThanOrEqual(1)
  // The row a name points at, with the proof in full: marked read, it folds.
  const name = lines.first().getByTestId('evidence-also-name').first()
  const id = (await name.getAttribute('data-id'))!
  const viewer = lines.first().locator('xpath=ancestor::*[@data-testid="behaviour-item"]')
  const holder = rows.filter({ has: page.locator(`[data-testid=evidence-item][data-entity="${id}"]`) })
  await expect(holder).toHaveCount(1)
  const entity = (await holder.getAttribute('data-entity'))!
  const home = view.locator(`[data-testid=behaviour-item][data-entity="${entity}"]`)
  await home.getByTestId('read-mark').locator('input').check()
  await expect(home).toHaveAttribute('data-read', 'read')
  await expect(home).toHaveAttribute('data-read-collapsed', '')
  const marks = () => page.evaluate(() => [...document.querySelectorAll('[data-read-key]')].map((el) => `${el.getAttribute('data-read-key')}=${el.getAttribute('data-read')}`).join(' '))
  const before = await marks()
  // Its name on another row opens that proof right there: what it did, what it saw, its screenshots. The row it
  // lives in stays folded and read; nothing scrolls away.
  await name.click()
  await expect(name).toHaveAttribute('aria-expanded', 'true')
  const peek = viewer.getByTestId('evidence-also-peek')
  await expect(peek).toHaveCount(1)
  await expect(peek.getByTestId('evidence-item')).toBeVisible()
  await expect(peek.getByTestId('evidence-seen').or(peek.getByTestId('evidence-failed')).first()).toBeVisible()
  await expect(home).toHaveAttribute('data-read-collapsed', '')
  expect(await marks()).toBe(before)
  await viewer.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await viewer.screenshot({ path: join(shots, `evidence-also-shown-by-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
  // And closes again.
  await name.click()
  await expect(peek).toHaveCount(0)
  expect(await marks()).toBe(before)
  // A read row opens on a click, still read.
  await home.click({ position: { x: 40, y: 12 } })
  await expect(home).not.toHaveAttribute('data-read-collapsed', '')
  await expect(home).toHaveAttribute('data-read', 'read')
  await expect(home.getByTestId('read-mark')).toHaveAttribute('data-state', 'read')
  await expect(home.locator(`[data-testid=evidence-item][data-entity="${id}"]`)).toBeVisible()
  // Opened at it from elsewhere (its status chip), a folded read row opens too, still read: fold it again, then click
  // its chip.
  await home.getByTestId('read-mark').locator('input').uncheck()
  await home.getByTestId('read-mark').locator('input').check()
  await expect(home).toHaveAttribute('data-read-collapsed', '')
  const chip = home.getByTestId('criterion').getByTestId('evidence-chip')
  // The chip opens the row at its proof, in place (issue 29): the proof is the row's own now, so nothing leaves the
  // tab and there is no way back to show.
  await chip.click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  await expect(home).toHaveAttribute('data-open', '')
  await expect(home).not.toHaveAttribute('data-read-collapsed', '')
  await expect(home).toHaveAttribute('data-read', 'read')
  await expect(home.locator(`[data-testid=evidence-item][data-entity="${id}"]`)).toBeVisible()
  await expect(home).toBeInViewport()
  await expect(page.getByTestId('jump-back')).toHaveCount(0)
  // Leave it as it was.
  await home.getByTestId('read-mark').locator('input').uncheck()
  await expect(home).toHaveAttribute('data-read', 'unread')
})

test('Decisions: the choice about behaviour leads, the code choices are a line pointing to How it’s built, the run’s own under About the work, and chips never collide', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.getByTestId('tab-decisions').click()
    const view = page.getByTestId('decisions-view')
    await expect(view.getByTestId('decisions-current').getByTestId('decision')).toHaveCount(1)
    // Which change the proof run builds is about the work, not the product: folded apart, with no status.
    await expect(view.getByTestId('decisions-work-toggle')).toHaveText('About the work · 1')
    // No summary line: the header and the groups already count them (QA 2026-12-13).
    await expect(view.getByTestId('decisions-summary')).toHaveCount(0)
    await expect(view.getByTestId('decisions-current').getByTestId('decision-followed')).toHaveText('Followed')
    // The choices about code are not listed here again: one line says where they are (2026-12-14), and how many of
    // them Flow made (2026-12-18).
    await expect(view.getByTestId('decisions-build')).toHaveText('Flow made 3 of the 4 choices about the code, which change nothing people see. They are on How it’s built.')
    await expect(view.getByTestId('decision')).toHaveCount(1)
    // On each decision, every chip names a different behaviour, and none ends on a dangling word.
    for (const d of await view.getByTestId('decision').all()) {
      const chips = await d.getByTestId('decision-about').allTextContents()
      expect(new Set(chips).size, chips.join(' | ')).toBe(chips.length)
      for (const c of chips) expect(c).not.toMatch(/\b(a|an|the|of|to|with|and|or|longer)$/i)
    }
    expect(engineWords(await words('[data-testid="decisions-view"]')).map((f) => `${f.name}: ${f.match}`)).toEqual([])
    await shoot(`record-proof-decisions-${theme}`)
    await view.getByTestId('decisions-build-link').click()
    await expect(page.locator('.tabs .tab.active')).toHaveText(/^How it’s built/)
  }
})

test('How it’s built: its own tab after Decisions, one line saying what it is, and each choice saying what each part is', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    // After Decisions, there being no Evidence tab (2026-12-18); the Chat is a build card's first tab (the one it opens
    // on while Flow works).
    const labels = (await page.locator('[data-testid^="tab-"]').allInnerTexts()).map((l) => l.replace(/\s*\d+$/, ''))
    expect(labels.indexOf('How it’s built')).toBe(labels.indexOf('Decisions') + 1)
    expect(labels.slice(0, 4)).toEqual(['Chat', 'Behaviour', 'Decisions', 'How it’s built'])
    expect(labels).not.toContain('Evidence')
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    await expect(view.getByTestId('how-built-lead')).toHaveText('How the code does it: what it touches underneath, the choices made while building and why, and how the parts fit together. What people see is on Behaviour.')
    // It starts with What it touches: one line, as nothing underneath changes, opening to each area said explicitly.
    await expect(view.locator('section > h3').first()).toHaveText('What it touches')
    const under = view.getByTestId('underneath-fold')
    await expect(under.getByTestId('show-row').first()).toHaveText(/^Nothing underneath changes: the change is two frontend pages/)
    // Closed as it first shows (the dark pass finds it as the light one left it).
    if (theme === 'light') {
      await expect(under).not.toHaveAttribute('data-open', '')
      await under.getByTestId('show-row').first().click()
    }
    await expect(under.getByTestId('underneath-none-database')).toHaveText('No database change')
    await expect(under.getByTestId('underneath-none-routes')).toHaveText('No API route changed')
    await expect(under.getByTestId('underneath-none-also')).toHaveText('No config, permission, job, outside service or dependency change')
    await expect(under.getByTestId('underneath-unlisted')).toHaveCount(0)
    // The four choices the record files as about code (the one about behaviour, DC1, is Decisions').
    const choices = view.getByTestId('build-choice')
    await expect(choices).toHaveCount(4)
    await expect(view.locator('[data-decision-id="DC1"]')).toHaveCount(0)
    const first = choices.first()
    await expect(first.getByTestId('choice-made')).toHaveText('Define the schema inline in each page')
    await expect(first.getByTestId('choice-instead')).toHaveText('Rather than a new shared organization-name schema')
    await expect(first.getByTestId('choice-why')).toHaveText(/^Why: It is two lines/)
    await expect(first.getByTestId('choice-precedent')).toHaveText('Same as: The account step also defines its own required messages')
    await expect(first.getByTestId('ask-this')).toBeAttached()
    // No capital mid-sentence after "Rather than", and no label the record uses for questions.
    for (const t of await view.getByTestId('choice-instead').allInnerTexts()) expect(t).not.toMatch(/^Rather than [A-Z][a-z]+ [a-z]/)
    await expect(view.getByText(/^(Instead of|Precedent)\b/)).toHaveCount(0)
    // The system diagrams are here, not on Behaviour.
    await expect(view.getByTestId('how-parts-fit').getByTestId('flow').first()).toBeVisible()
    expect(engineWords(await words('[data-testid="how-built"]')).map((f) => `${f.name}: ${f.match}`)).toEqual([])
    // Each choice in the code (2026-12-15): where it is in the change, and beside "Same as" the existing code it copies.
    await expect(first.getByTestId('choice-code')).toContainText('In the code')
    await expect(first.getByTestId('choice-code-ref')).toHaveText(['SignUpPage.tsx:37-45', 'AdminSignUpPage.tsx:55-63'])
    await expect(first.getByTestId('choice-precedent-code')).toHaveText(['adminSignUpSchema.ts:6-15'])
    await expect(first.getByTestId('choice-precedent-code')).toHaveAttribute('title', 'The existing code it copies: web/src/pages/admin/SignUpPage/adminSignUpSchema.ts:6-15')
    // A repository rule has no code to point at, and says nothing about code.
    await expect(choices.nth(3).getByTestId('choice-code')).toHaveCount(0)
    await expect(choices.nth(3).getByTestId('choice-precedent-code')).toHaveCount(0)
    await shoot(`record-proof-how-built-${theme}`)
    // A chip opens the change's diff beside the page, the choice's lines marked and in view.
    await first.getByTestId('choice-code-ref').first().click()
    const sheet = page.getByTestId('code-sheet')
    await expect(sheet).toContainText('web/src/pages/admin/SignUpPage/SignUpPage.tsx:37-45')
    await expect(sheet.getByTestId('diff-lines').locator('[data-hit]')).toHaveCount(9)
    await expect(sheet.getByTestId('diff-lines').locator('[data-hit]').first()).toBeInViewport()
    await shootScreen(`record-proof-how-built-code-${theme}`)
    // The code it copies, which the change leaves alone: the whole file at the branch's head, in the same sheet.
    await sheet.getByRole('button', { name: 'Close' }).click()
    await first.getByTestId('choice-precedent-code').click()
    await expect(sheet).toContainText('web/src/pages/admin/SignUpPage/adminSignUpSchema.ts:6-15')
    await expect(sheet.getByTestId('file-note')).toHaveText(/^Unchanged on this branch/)
    await expect(sheet.getByTestId('file-lines').locator('[data-hit]')).toHaveCount(10)
    await expect(sheet.getByTestId('file-lines').locator('[data-hit]').first()).toContainText('export const adminSignUpSchema')
    await shootScreen(`record-proof-how-built-precedent-${theme}`)
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)
  }
})

test('Behaviour: what it is, what it does and whether it can be approved fit the first screen, counted as the record counts it', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await size(1440, 900)
    await page.getByTestId('tab-behaviour').click()
    const view = page.getByTestId('behaviour')
    await expect(view.getByTestId('headline')).toBeVisible()
    // Its own walkthrough, so no fallback to the plan.
    await expect(page.getByText('Flow didn\'t write this change\'s behaviours')).toHaveCount(0)
    // The first screen, unscrolled: the headline and the behaviours are in view. A1 waits on Your step, so its row is
    // open with the step inside it (2026-12-18) and the list runs on past the screen: its first row's line is in it.
    await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
    const bottom = await page.evaluate(() => window.innerHeight)
    for (const [id, at] of [['headline', view.getByTestId('headline')], ['what-it-does', view.getByTestId('behaviour-item').first().getByTestId('criterion')]] as const) {
      const box = (await at.boundingBox())!
      expect(box.y + box.height, `${id} ends inside the first screen`).toBeLessThanOrEqual(bottom)
    }
    // No approve strip: what needs the person is the Next panel's and Decisions' (QA 2026-12-13).
    await expect(view.getByTestId('approve-strip')).toHaveCount(0)
    // The rows around the change are one quiet line, never under a behaviour and never counted: the states it sits
    // beside, the rule it keeps (R6) and the scripts it leaves as they were (U6).
    await expect(view.getByTestId('around-line')).toHaveText('+ 5 things around it, unchanged')
    // A1 is not proven, and says why in one line; the evidence it rests on is the opened row's.
    const why = view.getByTestId('why-not')
    await expect(why).toHaveCount(1)
    await expect(why).toContainText('couldn’t be tested')
    // A1's row is open by itself, with its step (2026-12-18), so it names that evidence; a closed row never does.
    await expect(view.locator('[data-testid=behaviour-item]:not([data-open]) [data-testid=why-not-ref]')).toHaveCount(0)
    await expect(view.locator('[data-testid=behaviour-item][data-open] [data-testid=why-not] [data-testid=why-not-ref]').first()).toBeVisible()
    expect(engineWords(await words('[data-testid="behaviour"]')).map((f) => `${f.name}: ${f.match}`)).toEqual([])
    await shootScreen(`behaviour-first-screen-${theme}`)
    // One row per behaviour the count counts, the six criteria, every one in view: the one that needs the person,
    // then the proven ones behind one fold (2026-12-18), with no "+N more".
    const rows = view.getByTestId('behaviour-item')
    await expect(view.getByTestId('proven-fold')).toHaveText('5 more, proven · 5 unread')
    if ((await view.getByTestId('proven-fold').getAttribute('aria-expanded')) === 'false') await view.getByTestId('proven-fold').click()
    await expect(rows).toHaveCount(6)
    await expect(view.getByTestId('what-it-does').getByTestId('show-more')).toHaveCount(0)
    // One status per row, never "Proven · test, code check", and no "Seen in" line.
    for (const t of await view.getByTestId('behaviour-item').getByTestId('evidence-chip').allInnerTexts()) expect(t).toMatch(/^(Proven|Not proven|Out of date|Fails)$/)
    await expect(view.getByText(/^Seen in /)).toHaveCount(0)
    // A behaviour opens in place to everything about it: before and now (the one rule it changes, R1, said once),
    // who it affects (the people who leave the name empty), its proof, and its facets under small tags.
    const first = rows.filter({ has: page.locator('[data-behaviour-id="A2"]') }).first()
    await first.getByTestId('behaviour-open').click()
    const detail = first.getByTestId('behaviour-detail')
    await expect(detail.getByTestId('before-after')).toContainText('Name must be at least 1 character')
    await expect(detail.getByTestId('before-after')).toContainText('Organization name is required')
    await expect(detail.getByTestId('behaviour-affects').locator('[data-behaviour-id="U1"]')).toContainText('Empty name submitted on the organization step')
    await expect(detail.getByTestId('behaviour-proof')).toBeVisible()
    // The rule it keeps alongside (R5) is under Still holds; R1 is not said again under it.
    await expect(detail.locator('[data-testid="facet-group"][data-tag="Still holds"] [data-behaviour-id="R5"]')).toBeVisible()
    await expect(detail.locator('[data-testid="facet-group"] [data-behaviour-id="R1"]')).not.toContainText('Before:')
    // Tagged by what each is (a state, a wait), never by the question it answers (QA 2026-12-13).
    const tags = await detail.getByTestId('facet-group').evaluateAll((els) => els.map((e) => e.getAttribute('data-tag')))
    expect(tags.some((t) => ['States', 'Waits', 'Journeys'].includes(t ?? ''))).toBe(true)
    expect(tags.filter((t) => ['Looks', 'Feels', 'Behaves', 'Rule', 'Rules', 'Underneath'].includes(t ?? ''))).toEqual([])
    expect(await detail.getByTestId('facet').count()).toBeGreaterThan(0)
    await first.scrollIntoViewIfNeeded()
    await shootScreen(`behaviour-opened-${theme}`)
    await first.getByTestId('behaviour-open').click()
    await view.getByTestId('around-line').click()
    expect(await view.getByTestId('around-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-behaviour-id')).sort())).toEqual(['FS12', 'FS6', 'FS7', 'R6', 'U6'])
    for (const id of ['FS6', 'FS7', 'FS12', 'R6', 'U6']) await expect(view.locator(`[data-testid="facet"][data-behaviour-id="${id}"]`)).toHaveCount(0)
    await expect(view.getByTestId('around')).toContainText('Still holds')
    await view.getByTestId('around-line').click()
    // How the code does it, and what it touches, is its own tab: no choices, system diagrams, rules, contracts or
    // What it touches here, nor a How it works heading (2026-12-14).
    for (const gone of ['design-decisions', 'how-built', 'flow', 'flows-intro', 'underneath-fold', 'what-it-touches', 'reference', 'ref-works'])
      await expect(view.getByTestId(gone), gone).toHaveCount(0)
    await expect(view.getByText(/^(How it works|The rules|What changes for existing users|What changed underneath)$/)).toHaveCount(0)
    await shoot(`record-proof-behaviour-${theme}`)
    await size(1440, 900)
    // Opened, A1's why names the evidence it rests on, and its chips bring that proof into view, in the row (issue 29).
    const a1 = rows.filter({ has: page.locator('[data-behaviour-id="A1"]') }).first()
    // Open by itself, with its step inside.
    const wasOpen = (await a1.getAttribute('data-open')) !== null
    if (!wasOpen) await a1.getByTestId('behaviour-open').click()
    const ref = a1.getByTestId('why-not-ref').first()
    await ref.click()
    await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
    await expect(a1.getByTestId('row-proof').getByTestId('evidence-item').first()).toBeInViewport()
    if (!wasOpen) await a1.getByTestId('behaviour-open').click()
  }
  await size(1100, 860)
})

// Nothing is out of reach: every facet the proof card's record holds is under its behaviour within two clicks.
test('Behaviour: every facet in the record is within two clicks of the first screen', async () => {
  await setTheme('light')
  await size(1440, 900)
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('headline')).toBeVisible()
  expect(await facetsWithinTwoClicks(view, join(root, 'fixtures', 'record', 'proof.json'))).toBeGreaterThanOrEqual(30)
})
