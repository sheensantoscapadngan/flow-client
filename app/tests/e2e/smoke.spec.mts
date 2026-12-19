// Launches the built app on the captured fixtures and walks the slice a person would: the board, a card that needs a
// decision, the plan with Fable's review, a streamed conversation turn, a behaviour's proof, and the machine screen.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findChrome, launchChrome, serveTestPage, type TestChrome } from '../helpers/chrome.mts'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots')
let app: ElectronApplication
let page: Page
let userData: string
let chrome: TestChrome | null = null
let testPage: { url: string; close: () => void } | null = null
const chromeExe = findChrome()

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-test-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  // The agent's browser for the live pane: a throwaway headless Chrome on a local page.
  if (chromeExe) {
    testPage = await serveTestPage()
    chrome = await launchChrome(chromeExe, testPage.url)
  }
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_BROWSER_ENDPOINT: chrome?.endpoint ?? '' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  chrome?.close()
  testPage?.close()
  rmSync(userData, { recursive: true, force: true })
})

test('board shows every card in its column', async () => {
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(page.locator('.column-head')).toHaveText([/^Planning/, /^Building/, /^Discussion/, /^In review/])
  // A change that needs you stays in its stage, first, with its badge: a serious finding after the build is talked
  // through, in Discussion.
  await expect(page.getByTestId('column-discussion').getByTestId('tile').first()).toContainText('Needs you')
  // So does one whose page has open or conflicting decisions: the board and its Next panel agree (QA fresh P3).
  await expect(page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).getByTestId('tile-needs')).toBeVisible()
  await expect(page.getByTestId('column-planning').getByTestId('tile')).toHaveCount(2)
  await expect(page.getByTestId('source-note')).toContainText('Demo data')
  await page.screenshot({ path: join(shots, '1-board.png') })
})

test('a card that needs you says so in the Next panel, and its one button opens the decision', async () => {
  await page.getByText('Make average handle empty lists').click()
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('A serious finding needs your decision.')
  await expect(page.getByTestId('stepper').locator('[data-step=discussion]')).toHaveAttribute('data-status', 'needs')
  await next.getByTestId('primary').click()
  const finding = page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })
  await expect(finding.getByTestId('decide-fix')).toBeEnabled()
  await page.screenshot({ path: join(shots, '2-card-needs-you.png') })
  // Drop asks why first; saving it moves the card on.
  await finding.getByTestId('decide-drop').click()
  await finding.getByLabel('Reason').fill('callers check for empty lists first')
  await page.getByTestId('decide-save').click()
  await expect(next.getByTestId('primary')).toHaveText('Open the pull request', { timeout: 5000 })
  // The proof, in its behaviours' rows on Behaviour (the Evidence tab joined it, 2026-12-18): a test, and what it
  // captured once its line is open.
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  await expect(view).toBeVisible()
  const scenario = view.locator('[data-testid=row-proof] [data-testid=evidence-item][data-kind=scenario]').first()
  const media = view.locator('[data-testid=row-proof] :is(img, [data-testid=evidence-video])').first()
  for (let i = 0; i < 40 && !(await media.isVisible()); i++) {
    const closed = view.locator('[data-testid="proven-fold"][aria-expanded="false"], [data-testid="show-more"], [data-testid="behaviour-open"][aria-expanded="false"], [data-testid="evidence-item-toggle"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  await expect(scenario).toBeVisible()
  await expect(media).toBeVisible()
  await page.screenshot({ path: join(shots, '3-behaviour-proof.png') })
  await page.getByTestId('back').click()
})

test('planning: answer the open decision, the turn streams, the plan panel shows the review', async () => {
  await page.getByText('Show an empty state on the invoices page').click()
  // The card opens on Decisions, where the question is asked once; the Next panel points to it.
  await expect(page.getByTestId('next').getByTestId('next-says')).toContainText('1 question')
  const question = page.getByTestId('decision-open')
  await expect(question).toContainText('Round?')
  await page.screenshot({ path: join(shots, '4-planning-decision.png') })
  // An earlier invoices card already decided it; Decide again keeps the plan's own answers (record.spec covers Use this).
  await expect(question.getByTestId('decided-before-line')).toHaveText(/^Decided before on ‘Round totals on the invoices page’: round half up/)
  await question.getByTestId('decided-before-again').click()
  // The plan gives no other answers: one short button uses the recommendation, said in full above it.
  await question.getByTestId('decision-use-recommended').click()
  await expect(page.getByTestId('user-message').last()).toContainText('round half up')
  await expect(page.getByTestId('work-row').last()).toBeVisible()
  await expect(page.locator('[data-testid=turn][data-state=done]').last()).toBeVisible({ timeout: 15000 })
  await page.screenshot({ path: join(shots, '5-conversation.png') })
  await expect(page.getByTestId('primary')).toContainText('Approve plan', { timeout: 5000 })
  await page.getByTestId('more').click()
  await page.getByTestId('read-plan').click()
  await expect(page.getByTestId('plan-review')).toContainText('Misses the empty list')
  // A settled question is a decision: it lives in Decisions, and the plan links there.
  await expect(page.getByTestId('plan-questions')).toHaveCount(0)
  await expect(page.getByTestId('plan-decisions')).toContainText(/decisions? · in Decisions/)
  await expect(page.getByTestId('plan-panel')).not.toContainText('Fable')
  await page.screenshot({ path: join(shots, '6-plan-panel.png') })
  await page.keyboard.press('Escape')
  // A refusal reads as one sentence where the click was (the Next panel's line), never the engine's JSON.
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { action: (...a: unknown[]) => Promise<unknown> } }).__flowFixtures
    const action = f.action
    f.action = async () => {
      f.action = action
      throw new Error('{"error": "flow approve (pid 71510) stopped", "reason": "the worktree has uncommitted changes."}')
    }
  })
  await page.getByTestId('primary').click()
  const line = page.getByTestId('next').getByTestId('starting-line')
  await expect(line.getByTestId('starting-words')).toHaveText("Couldn't approve the plan: the worktree has uncommitted changes.")
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(100)
    // Text and what is behind it differ enough to read (WCAG's 4.5:1).
    expect(await line.getByTestId('starting-words').evaluate((el) => {
      const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number)
      const lum = (c: string) => {
        const [r, g, b] = rgb(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      let box: Element | null = el
      while (box && /rgba\(.*,\s*0\)|transparent/.test(getComputedStyle(box).backgroundColor)) box = box.parentElement
      const [a, b] = [lum(getComputedStyle(el).color), lum(getComputedStyle(box ?? document.body).backgroundColor)].sort((x, y) => y - x)
      return (a + 0.05) / (b + 0.05)
    })).toBeGreaterThan(4.5)
    await page.screenshot({ path: join(shots, `refused-${theme}.png`) })
  }
  await line.getByTestId('starting-dismiss').click()
  await expect(line).toHaveCount(0)
  // Approving starts the run; the Next panel follows it until the run stops for the deferred finding.
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText('A serious finding needs your decision.', { timeout: 5000 })
  await expect(page.getByTestId('primary')).toHaveText('Decide')
  // What stopped it is the Next panel's, with its button: there is no history tab to look in (2026-12-18).
  await expect(page.getByTestId('tab-activity')).toHaveCount(0)
  await page.screenshot({ path: join(shots, '7-stopped.png') })
})

test('a new card streams its first planning turn, then opens', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByRole('button', { name: 'New change' }).click()
  await page.getByRole('dialog').locator('textarea').fill('Let people archive old projects')
  await page.getByRole('button', { name: 'Start planning' }).click()
  await expect(page.getByRole('heading', { name: 'Let people archive old projects' })).toBeVisible()
  await expect(page.locator('[data-testid=turn][data-state=done]').last()).toBeVisible({ timeout: 15000 })
  await expect(page.getByTestId('user-message').first()).toContainText('Let people archive old projects')
  await page.screenshot({ path: join(shots, '8-new-card.png') })
})

test('browser pane: Try it (⌘B) beside the card starts it, never a port', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV').click()
  await page.keyboard.press('ControlOrMeta+b')
  const pane = page.getByTestId('browser-pane')
  await expect(pane).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(pane.getByTestId('browser-view')).toHaveAttribute('partition', 'persist:slot-demo-1')
  await expect(pane.getByTestId('address')).toHaveValue('/')
  expect(await pane.innerText()).not.toMatch(/localhost|127\.0\.0\.1|:\d{2,5}/)
  await page.waitForTimeout(800)
  // A webview is its own surface; the window's native capture shows it as a person sees it.
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
  mkdirSync(shots, { recursive: true })
  writeFileSync(join(shots, '10-preview.png'), Buffer.from(png, 'base64'))
})

test('live pane: while Claude tests, frames stream, take over drives the agent page, hand back stops it', async () => {
  test.skip(!chrome, 'no Chrome on this Mac')
  const title = async () => {
    const list = (await (await fetch(`${chrome!.endpoint}/json/list`)).json()) as { type: string; title: string }[]
    return list.find((t) => t.type === 'page')?.title
  }
  // The fixtures never show a test running; the card's status says one is, so Claude is the one using the app.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const task = handlers.get('task')!
    // A poll answers {ok, value} (index.ts `polled`).
    handlers.set('task', async (...a: unknown[]) => {
      const r = (await task(...a)) as { ok: boolean; value?: { task?: { name?: string }; running?: unknown[] } }
      const s = r.value
      return s?.task?.name === 'members-csv' ? { ...r, value: { ...s, running: [{ lock: 'run', command: 'test', pid: 1 }] } } : r
    })
  })
  const pane = page.getByTestId('browser-pane')
  await expect(pane.getByTestId('claude-driving')).toHaveText('Flow is trying it', { timeout: 10_000 })
  const img = pane.getByTestId('live-surface').locator('img')
  await expect(img).toBeVisible()
  await page.screenshot({ path: join(shots, '11-live-pane.png') })
  // Before taking over, a click does nothing to the agent's page.
  const box = (await img.boundingBox())!
  const natural = await img.evaluate((el: HTMLImageElement) => ({ w: el.naturalWidth, h: el.naturalHeight }))
  const at = (x: number, y: number) => ({ x: box.x + (x / 1280) * box.width, y: box.y + (y / ((1280 * natural.h) / natural.w)) * box.height })
  await page.mouse.click(at(140, 70).x, at(140, 70).y)
  await page.waitForTimeout(200)
  expect(await title()).toBe('start')
  await pane.getByTestId('takeover').click()
  await expect(pane.getByTestId('you-driving')).toHaveText('You\'re in control')
  await page.mouse.click(at(140, 70).x, at(140, 70).y)
  await expect.poll(title).toBe('clicked')
  await page.mouse.click(at(190, 185).x, at(190, 185).y)
  await page.keyboard.type('hi')
  await expect.poll(title).toBe('typed:hi')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(shots, '12-live-taken-over.png') })
  await pane.getByTestId('takeover').click()
  await expect(pane.getByTestId('claude-driving')).toBeVisible()
  await page.keyboard.type('zz')
  await page.waitForTimeout(200)
  expect(await title()).toBe('typed:hi')
  // Flow is testing in it: Try it says so; ⌘B closes the pane.
  await expect(page.getByTestId('try-it-state')).toHaveText(/Flow is testing/)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(pane).toHaveCount(0)
})

test('machine screen lists flow doctor results', async () => {
  await page.getByTestId('nav-machine').click()
  await expect(page.getByRole('heading', { name: 'Machines' })).toBeVisible()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  await expect(page.getByTestId('page-header')).toContainText(THIS_MACHINE)
  await page.screenshot({ path: join(shots, '13-machine.png') })
})
