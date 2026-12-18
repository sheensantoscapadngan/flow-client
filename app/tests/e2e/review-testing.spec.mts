// A review's comments while its test pass runs (design.md section 6): they are text only, so once every finding is
// decided Flow drafts them at once, beside the tests, and Post review is there before the tests end. Posting is still
// the person's one click and its one confirmation.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const card = 'review-fix-average'
let app: ElectronApplication
let page: Page
let userData: string

type F = {
  action: (n: string, a: string) => Promise<unknown>
  task: (n: string) => Promise<{ triage?: { undecided: string[] } }>
  decideBatch: (n: string, items: { key: string; decision: string; note?: string }[]) => Promise<void>
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-review-testing-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // Each test scenario takes 8 s: the pass outlasts the drafting and the post.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_TEST_MS: '8000' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('every finding decided while the tests run: the comments are drafted at once, and Post review is there before the tests end', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByText('Fix average').click()
  await expect(page.getByTestId('stepper')).toBeVisible()
  // The test pass starts, then the person decides the last findings while it runs.
  await app.evaluate(async (_e, name) => {
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    await f.action(name, 'test')
  }, card)
  await expect(page.getByTestId('next-says')).toHaveText('Testing. Nothing needed from you.', { timeout: 5000 })
  await app.evaluate(async (_e, name) => {
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    const keys = (await f.task(name)).triage?.undecided ?? []
    await f.decideBatch(name, keys.map((key, i) => ({ key, decision: i % 2 ? 'drop' : 'comment' })))
  }, card)

  // Drafting starts at once, beside the tests, where the drafts will appear: never the raised findings alone.
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Comments/, { timeout: 5000 })
  await expect(page.getByTestId('drafting-line')).toHaveText(/^Drafting \d+ comments…$/, { timeout: 5000 })
  await expect(page.getByTestId('comments')).not.toContainText('You raised')
  await expect(page.getByTestId('next-says')).toHaveText('Testing, and drafting your comments. Nothing needed from you.')
  await expect(page.getByTestId('drafting-failed')).toHaveCount(0)

  // Drafted while the tests still run: they are there to read and edit, and Post review is the next thing to do,
  // with Stop (the test pass's) beside it.
  const drafts = page.getByTestId('comments').getByTestId('draft')
  await expect(drafts).toHaveCount(3, { timeout: 10_000 })
  await expect(page.getByTestId('drafting')).toHaveCount(0)
  await expect(page.getByTestId('next-says')).toHaveText('Testing. 3 comments drafted. Read them, then post your review.')
  await expect(page.getByTestId('primary')).toHaveText('Post review (3)')
  await expect(page.getByTestId('stop-run')).toBeVisible()
  await drafts.first().hover()
  await expect(drafts.first().getByTestId('draft-edit')).toBeVisible()

  // The same one confirmation as ever, then it is posted; the tests go on.
  await page.getByTestId('primary').click()
  const confirm = page.getByTestId('post-confirm')
  await expect(confirm).toContainText('Post 3 comments to #7?')
  await confirm.getByTestId('post-confirm-ok').click()
  await expect(page.getByTestId('post-bar')).toHaveCount(0, { timeout: 5000 })
  await expect(page.getByTestId('threads-part')).toBeVisible()
  await expect(page.getByTestId('next-says')).toHaveText('Testing. Nothing needed from you.')
})
