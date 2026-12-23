// Repositories, bases and branches show at once wherever they are picked (design.md section 14, "Shown from what is
// known"), on the demo data's stand-in engine with a GitHub that answers nothing until the test says so
// (main/fixtures-github.ts): from what the app last knew after a restart, held still while the list grows, and never in
// the way of going on. "At once" is the frame after the click.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { whole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
type Github = { holds?: boolean; branches?: Record<string, string[]> }
let app: ElectronApplication
let page: Page
let userData: string

async function launch(github?: 'holds') {
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      ...(github ? { FLOW_APP_DEMO_GITHUB: github } : {}) } as Record<string, string> })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 760 })
  await page.getByTestId('nav-build').click()
}
const github = (g: Github) => app.evaluate((_e, now) => void ((globalThis as { __github?: Github }).__github = now), g)

/** Clicks `testid` and reads each of `read` in the next frame. */
const click = (testid: string, read: string[]) => page.evaluate(({ testid, read }) => new Promise<(string | null)[]>((done) => {
  document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)!.click()
  requestAnimationFrame(() => done(read.map((t) => document.querySelector(`[data-testid="${t}"]`)?.textContent ?? null)))
}), { testid, read })
/** Clicks the row `key` of an open picker and reads `read` in the next frame. */
const pick = (picker: string, key: string, read: string) => page.evaluate(({ picker, key, read }) => new Promise<string | null>((done) => {
  document.querySelector<HTMLElement>(`[data-testid="${picker}-option"][data-key="${key}"]`)!.click()
  requestAnimationFrame(() => done(document.querySelector(`[data-testid="${read}"]`)?.textContent ?? null))
}), { picker, key, read })
const rows = (picker: string) => page.getByTestId(`${picker}-option`)

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pickers-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/last-used', '/fixture/older'] }))
  await launch()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('a change is started from a repository and a base, with GitHub answering', async () => {
  await page.getByTestId('new').click()
  await expect(page.getByTestId('repo-value')).toHaveText('last-used')
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('acme/web')
  await rows('repo').first().click()
  await expect(page.getByTestId('base-value')).toHaveText('trunk')
  await page.getByTestId('base-button').click()
  await expect(rows('base')).toHaveCount(3)
  await rows('base').filter({ hasText: 'next' }).click()
  await page.getByTestId('new-card').locator('textarea').fill('Show the plan on the invoice')
  await page.getByTestId('start').click()
  await expect(page.getByTestId('new-card')).toHaveCount(0)
  await expect.poll(() => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).bases).toEqual({ 'acme/web': 'next' })
  await closeApp(app)
})

test('after a restart, with GitHub silent: the last repository, its base and every list are there in the first frame', async () => {
  await launch('holds')
  const from = Date.now()
  expect(await click('new', ['repo-value', 'base-value'])).toEqual(['acme/web', 'next'])
  const opened = Date.now()
  const [list] = await click('repo-button', ['repo-list'])
  console.log(`New change: the repository and its base in ${opened - from} ms, the repositories ${Date.now() - opened} ms after the click on them`)
  for (const name of ['last-used', 'older', 'acme/app', 'acme/web', 'Show all 11']) expect(list).toContain(name)
  // It says GitHub is still being asked, quietly, beside what is known.
  await expect(page.getByTestId('repo-reading')).toBeVisible()
  await page.getByTestId('repo-search').press('Escape')
  const [branches] = await click('base-button', ['base-list'])
  for (const name of ['trunk', 'next', 'release/4.2']) expect(branches).toContain(name)
  await expect(page.getByTestId('base-reading')).toBeVisible()
  await page.getByTestId('base-search').press('Escape')
})

test('a repository never opened: its default branch in the same frame, a name can be typed, and the change starts', async () => {
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('billing')
  await expect(rows('repo')).toHaveCount(1)
  expect(await pick('repo', 'acme/billing', 'base-value')).toBe('main')
  const [list] = await click('base-button', ['base-list'])
  expect(list).toContain('main')
  expect(list).toContain('Getting the branches from GitHub…')
  await page.getByTestId('base-search').fill('fix/late-fees')
  await expect(rows('base')).toHaveText([/Use fix\/late-fees/])
  await page.getByTestId('base-search').press('Enter')
  await expect(page.getByTestId('base-value')).toHaveText('fix/late-fees')
  // Another repository beside it, as quickly.
  await page.getByTestId('add-repo').click()
  await page.getByTestId('extra-repo-button').click()
  await page.getByTestId('extra-repo-search').fill('infra')
  await expect(rows('extra-repo')).toHaveCount(1)
  expect(await pick('extra-repo', 'acme/infra', 'extra-base-value')).toBe('main')
  await page.getByTestId('new-card').locator('textarea').fill('Send late fees once')
  await expect(page.getByTestId('start')).toBeEnabled()
  await page.getByTestId('start').click()
  await expect(page.getByTestId('new-card')).toHaveCount(0)
  await expect.poll(() => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).bases)
    .toEqual({ 'acme/web': 'next', 'acme/billing': 'fix/late-fees', 'acme/infra': 'main' })
  await page.getByTestId('nav-build').click()
})

test('the list grows and shrinks behind the person: rows, highlight and words typed stay where they are', async () => {
  // The next New change opens with what was started last, though its base was never on a list.
  expect(await click('new', ['repo-value', 'base-value'])).toEqual(['acme/billing', 'fix/late-fees'])
  const words = page.getByTestId('new-card').locator('textarea')
  await words.fill('Words being typed')
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('acme/web')
  expect(await pick('repo', 'acme/web', 'base-value')).toBe('next')
  await page.getByTestId('base-button').click()
  await rows('base').filter({ hasText: 'release/4.2' }).click()
  await page.getByTestId('base-button').click()
  const next = rows('base').filter({ hasText: 'next' })
  await next.hover()
  const at = await next.boundingBox()
  await github({ branches: { 'acme/web': ['trunk', 'hotfix', 'alpha', 'next'] } })
  // The new ones come after; the one deleted on GitHub says so in its place, and can't be picked.
  await expect(rows('base')).toHaveText([/trunk/, 'next', 'hotfix', 'alpha'])
  await expect(page.getByTestId('base-gone')).toHaveText('release/4.2Not on GitHub now')
  await expect(next).toHaveAttribute('aria-selected', 'true')
  expect(await next.boundingBox()).toEqual(at)
  await expect(page.getByTestId('base-reading')).toHaveCount(0)
  await page.getByTestId('base-search').press('Escape')
  // It was picked: said on the last line, and the pick stays the person's.
  await expect(page.getByTestId('base-value')).toHaveText('release/4.2')
  await expect(page.getByTestId('base-note')).toContainText('GitHub has no release/4.2 now')
  await expect(words).toHaveValue('Words being typed')
  // Opened again, it is GitHub's list.
  await page.getByTestId('base-button').click()
  await expect(rows('base')).toHaveText([/trunk/, 'hotfix', 'alpha', 'next'])
  await expect(page.getByTestId('base-gone')).toHaveCount(0)
  await page.getByTestId('base-search').press('Escape')
})

test('thousands of branches open and search at once', async () => {
  await github({ branches: { 'acme/api': ['main', ...Array.from({ length: 5000 }, (_, i) => `team/work-${i}`)] } })
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('acme/api')
  await rows('repo').first().click()
  await page.getByTestId('base-button').click()
  await expect(page.getByTestId('base-more')).toHaveText('4801 more. Type to find one.')
  await expect(rows('base')).toHaveCount(200)
  await page.getByTestId('base-search').press('Escape')
  const ms = await page.evaluate(() => new Promise<number>((done) => {
    const at = performance.now()
    document.querySelector<HTMLElement>('[data-testid="base-button"]')!.click()
    requestAnimationFrame(() => setTimeout(() => done(performance.now() - at), 0))
  }))
  console.log(`5001 branches: the list opened in ${Math.round(ms)} ms`)
  expect(ms).toBeLessThan(500)
  await page.getByTestId('base-search').fill('work-4999')
  await expect(rows('base')).toHaveText(['team/work-4999', /Use work-4999/])
  await page.getByTestId('base-search').press('Escape')
  await page.getByTestId('new-card').getByRole('button', { name: 'Cancel' }).click()
})

test('in a short window the dialog scrolls, and every list in it still opens whole', async () => {
  await page.setViewportSize({ width: 1100, height: 520 })
  await page.getByTestId('new').click()
  const dialog = page.getByTestId('new-card')
  for (let i = 0; i < 2; i++) await page.getByTestId('add-repo').click()
  // The dialog stays in the window, and what doesn't fit is a scroll away.
  const box = (await dialog.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(520)
  for (const picker of [...await page.getByTestId('repo').all(), ...await page.getByTestId('base').all(), ...await page.getByTestId('extra-repo').all(), page.getByTestId('ticket')]) {
    await picker.scrollIntoViewIfNeeded()
    await picker.getByRole('button').click()
    await whole(picker)
    await picker.getByRole('combobox').press('Escape')
  }
  await page.getByTestId('start').scrollIntoViewIfNeeded()
  await expect(page.getByTestId('start')).toBeInViewport()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.setViewportSize({ width: 1100, height: 760 })
})

test("a pull request pasted in New chat: nothing moves when GitHub finds it, or doesn't", async () => {
  await github({ holds: true })
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-new').click()
  const paste = (text: string) => page.evaluate((t) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, text)
  const places = async () => [await page.getByTestId('chat-pull').boundingBox(), await page.getByTestId('add-repo').boundingBox(), await page.getByTestId('chat-start').boundingBox()]
  for (const [link, says] of [['acme/app#42', 'found'], ['acme/secret#7', 'failed']]) {
    await github({ holds: true })
    await paste(link)
    await expect(page.getByTestId('chat-pull')).toHaveAttribute('data-state', 'looking')
    await page.waitForTimeout(200) // the dialog has opened
    const at = await places()
    await github({})
    await expect(page.getByTestId('chat-pull')).toHaveAttribute('data-state', says)
    expect(await places()).toEqual(at)
    await page.getByTestId('chat-pull-remove').click()
  }
  await page.getByTestId('new-chat').getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('nav-build').click()
})

test('New chat and New review list what is known with GitHub silent, and so does an older Flow that answers late', async () => {
  await github({ holds: true })
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-new').click()
  const [list] = await click('chat-repo-button', ['chat-repo-list'])
  for (const name of ['last-used', 'acme/web']) expect(list).toContain(name)
  await page.getByTestId('chat-repo-search').press('Escape')
  await page.getByTestId('new-chat').getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('nav-review').click()
  await page.getByTestId('new').click()
  await page.getByTestId('pr-button').click()
  await page.getByTestId('pr-search').fill('https://github.com/acme/web/pull/3')
  await expect(rows('pr')).toHaveText([/acme\/web #3/])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // An older engine asks GitHub before it answers anything.
  await app.evaluate(() => void ((globalThis as { __flowNet?: object }).__flowNet = { repos: { delay: 6000 }, branches: { delay: 6000 } }))
  await page.getByTestId('nav-build').click()
  // The base used last was typed, and GitHub has said since that it has none by that name.
  expect(await click('new', ['repo-value', 'base-value', 'base-note'])).toEqual(['acme/billing', 'main', 'GitHub has no fix/late-fees now. This starts from main.'])
  const [all] = await click('repo-button', ['repo-list'])
  for (const name of ['last-used', 'acme/web']) expect(all).toContain(name)
})
