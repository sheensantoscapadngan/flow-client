// The proof run's real record (fixtures/record/proof.json, built by lib/flowrecord.py from the run's own
// folder) on a finished card, FLOW_APP_DEMO_PROOF=1: each decision's chips name different behaviours; the choices
// about code are the How it's built tab's, each part saying what it is; no engine IDs show.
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

test('Decisions: no choice needs a second look on a finished card, so they are one line on record, opened in place, and chips never collide', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.getByTestId('tab-decisions').click()
    const view = page.getByTestId('decisions-view')
    // Every choice followed or not yet checked, none in conflict: no question open, nothing worth a second look
    // (0.5.1). What needs an answer is the walkthrough's risks and points to raise, above.
    await expect(view.getByTestId('decision-open')).toHaveCount(0)
    await expect(view.getByTestId('decisions-look')).toHaveCount(0)
    const line = view.getByTestId('decisions-record-line')
    await expect(line).toHaveText('5 choices on record · 2 not seen running yet')
    await expect(view.getByTestId('decision')).toHaveCount(0)
    await line.click()
    await expect(view.getByTestId('decisions-record-rows').getByTestId('decision')).toHaveCount(5)
    // Opened, a row says it all, and every chip names a different behaviour, none ending on a dangling word.
    for (const d of await view.getByTestId('decision').all()) {
      await d.getByTestId('decision-fold').click()
      const chips = await d.getByTestId('decision-about').allTextContents()
      expect(new Set(chips).size, chips.join(' | ')).toBe(chips.length)
      for (const c of chips) expect(c).not.toMatch(/\b(a|an|the|of|to|with|and|or|longer)$/i)
    }
    expect(engineWords(await words('[data-testid="decisions-view"]')).map((f) => `${f.name}: ${f.match}`)).toEqual([])
    await view.getByTestId('decisions-record-rows').getByTestId('decision').first().scrollIntoViewIfNeeded()
    await shoot(`record-proof-decisions-${theme}`)
    for (const d of await view.getByTestId('decision').all()) await d.getByTestId('decision-fold').click()
    // Which change the proof run builds is about the work, not the product: under Notes only.
    await view.locator('[data-testid=decisions-record-filter][data-filter=notes]').click()
    await expect(view.getByTestId('decisions-record-rows').getByTestId('decision')).toHaveCount(1)
    await view.locator('[data-testid=decisions-record-filter][data-filter=all]').click()
    await line.click()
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
    // Each choice in the code (2026-12-15), one click away (2026-12-22): no place in the code shows until the row's
    // `</>` control, with how many, opens where it is in the change and the existing code it copies.
    const toggle = first.getByTestId('code-places-toggle')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toHaveAccessibleName('3 places in the code')
    await expect(view.getByTestId('code-place')).toHaveCount(0)
    await expect(view.getByTestId('choice-code')).toHaveCount(0)
    // A repository rule has no code to point at, and says nothing about code.
    await expect(choices.nth(3).getByTestId('code-places-toggle')).toHaveCount(0)
    await page.mouse.move(0, 0)
    await shoot(`record-proof-how-built-${theme}`)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(first.getByTestId('choice-code')).toContainText('In the code')
    await expect(first.getByTestId('choice-code').getByTestId('code-place')).toHaveText(['SignUpPage.tsx:37-45', 'AdminSignUpPage.tsx:55-63'])
    const copies = first.getByTestId('choice-precedent-code').getByTestId('code-place')
    await expect(copies).toHaveText(['adminSignUpSchema.ts:6-15'])
    await expect(copies).toHaveAttribute('title', 'The existing code it copies: web/src/pages/admin/SignUpPage/adminSignUpSchema.ts:6-15')
    // "Same as" keeps its sentence: it is what the choice copies, not where.
    await expect(first.getByTestId('choice-precedent')).toHaveText('Same as: The account step also defines its own required messages')
    // A chip opens the change's diff beside the page, the choice's lines marked and in view.
    await first.getByTestId('choice-code').getByTestId('code-place').first().click()
    const sheet = page.getByTestId('code-sheet')
    await expect(sheet).toContainText('web/src/pages/admin/SignUpPage/SignUpPage.tsx:37-45')
    await expect(sheet.getByTestId('diff-lines').locator('[data-hit]')).toHaveCount(9)
    await expect(sheet.getByTestId('diff-lines').locator('[data-hit]').first()).toBeInViewport()
    await shootScreen(`record-proof-how-built-code-${theme}`)
    // The code it copies, which the change leaves alone: the whole file at the branch's head, in the same sheet.
    await sheet.getByRole('button', { name: 'Close' }).click()
    await copies.click()
    await expect(sheet).toContainText('web/src/pages/admin/SignUpPage/adminSignUpSchema.ts:6-15')
    await expect(sheet.getByTestId('file-note')).toHaveText(/^Unchanged on this branch/)
    await expect(sheet.getByTestId('file-lines').locator('[data-hit]')).toHaveCount(10)
    await expect(sheet.getByTestId('file-lines').locator('[data-hit]').first()).toContainText('export const adminSignUpSchema')
    await shootScreen(`record-proof-how-built-precedent-${theme}`)
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)
    // A click again folds them away.
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(view.getByTestId('code-place')).toHaveCount(0)
  }
})

