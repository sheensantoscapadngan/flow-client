// How it's built on a review card: the tab is there once Flow has written the walkthrough, read through the
// walkthrough's own route (never the card's files route, which serves pages only: shared/taskfiles.ts). A walkthrough
// the card's status says is written and that could not be read is said on the card, in the tab, not hidden as if
// nothing were written.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-how-built-review-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 860))
  await page.setViewportSize({ width: 1100, height: 860 })
  // The demo data is there once the app has asked it for the boards.
  await expect(page.getByTestId('nav-review')).toBeVisible()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function openReview(title: string) {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('tab-read')).toBeVisible()
}

type Demo = { file: (n: string, p: string, r: string | null) => Promise<Response>; walkthrough: (n: string) => Promise<unknown>; __walkthrough?: Demo['walkthrough'] }

test('a review card with a walkthrough shows How it’s built, read without the files route', async () => {
  // As a real Flow: the card's files route refuses the walkthrough's data file.
  const refused = await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flowFixtures: Demo }).__flowFixtures
    return [(await f.file('review-onboarding-copy', 'walkthrough.json', null)).status, (await f.walkthrough('review-onboarding-copy')) != null]
  })
  expect(refused).toEqual([404, true])
  await openReview('Rewrite the onboarding emails')
  await expect(page.getByTestId('tab-built')).toBeVisible()
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  await expect(built.locator('section > h3').first()).toHaveText('What it touches')
  await expect(page.getByTestId('how-built-error')).toHaveCount(0)
})

test('a walkthrough Flow wrote that cannot be read is said on the card, in its tab', async () => {
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: Demo }).__flowFixtures
    f.__walkthrough ??= f.walkthrough.bind(f)
    const read = f.__walkthrough
    f.walkthrough = async (n: string) => {
      if (n === 'review-csv-import') throw new Error('Flow did not answer.')
      return read(n)
    }
  })
  try {
    await openReview('Import members from CSV')
    // The status says the walkthrough is written, so the tab is there, and it says why it has nothing to show.
    await expect(page.getByTestId('tab-built')).toBeVisible()
    await page.getByTestId('tab-built').click()
    await expect(page.getByTestId('how-built-error')).toHaveText(/^Couldn't read the walkthrough: /)
    await expect(page.getByTestId('how-built-error')).toContainText('did not answer')
  } finally {
    await app.evaluate(() => {
      const f = (globalThis as unknown as { __flowFixtures: Demo }).__flowFixtures
      if (f.__walkthrough) f.walkthrough = f.__walkthrough
    })
  }
})
