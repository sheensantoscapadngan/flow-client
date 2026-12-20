// Reviewers said (design.md section 21) on demo data (FLOW_APP_DEMO_REVIEWERS): the PR of "Show reports in the
// viewer's timezone" has four threads from lead, sam and a bot; sam's asks what lead's does. The card shows on the Build
// board with "Reviewers said", and its Decisions tab goes through them one at a time: a fix accepted with a key, a
// reply adjusted in a line, a bot's nit skipped; then the fixes are made together (made and checked, no run after),
// and "Post 3 replies and push" shows exactly what goes to GitHub and sends it only on confirm. The stand-in of GitHub
// records each post on the main process's `__flowAddressPosts`; Cancel sends nothing. Signed out of gh, the sheet says
// what to run and cannot post. Only comments that need the person show: what Flow handled alone folds into one closed
// line, and when none needs them the section is gone and the Next panel says what Flow handled in a quiet line, which
// shows them read-only with Undo. Views go to docs/ux/reviewers-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const TITLE = 'Show reports in the viewer’s timezone'
let app: ElectronApplication
let page: Page
let userData: string
let counted = 0
async function buildCount() {
  const c = page.getByTestId('nav-build').locator('.count')
  return (await c.count()) ? Number(await c.textContent()) : 0
}

async function launch(mode: string) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-reviewers-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REVIEWERS: mode } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
}

async function close() {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `reviewers-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const posts = () => app.evaluate(() => (globalThis as { __flowAddressPosts?: { replies: { key: string; text: string }[]; push: boolean }[] }).__flowAddressPosts ?? [])
const fixes = () => app.evaluate(() => (globalThis as { __flowFixes?: { name: string; message: string; noNext: boolean }[] }).__flowFixes ?? [])
const tile = () => page.getByTestId('tile').filter({ hasText: TITLE })
const item = () => page.locator('[data-testid="needs-item"][data-needs="reviewers"]')
const thread = () => page.getByTestId('reviewer-thread')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await tile().locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** The Next panel counts the comments that need you, and the Decisions tab, where they are answered, says the same. */
async function needYou(n: number) {
  await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText(`${n} new review comment${n === 1 ? '' : 's'} on your pull request.`)
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText(String(n))
}

async function openReviewers(n = 4) {
  await openCard()
  await needYou(n)
  // Each comment needs a choice, so they are on Decisions, first (QA 2026-12-13).
  await page.getByTestId('tab-decisions').click()
  await expect(item()).toBeVisible()
}

test.describe('reviewers waiting', () => {
  test.beforeAll(() => launch('1'))
  test.afterAll(close)

  test('the card shows up by itself on the Build board, and the sidebar counts it', async () => {
    await page.getByTestId('nav-build').click()
    // Four comments wait on you; the bot's nit counts too until it is skipped.
    await expect(tile().getByTestId('tile-reviewers')).toHaveText('4 comments to address')
    // At the top of its column, with the cards that need you.
    await expect(page.getByTestId('column-in_review').getByTestId('tile').first()).toContainText(TITLE)
    counted = await buildCount()
    expect(counted).toBeGreaterThan(0)
    await shot('board')
  })

  test('one thread at a time: a fix accepted with a key, a reply adjusted in a line, a nit skipped', async () => {
    await openReviewers()
    await expect(page.getByTestId('reviewers-section').locator('h3')).toHaveText('Comments on your pull request')
    // The tile's four comments, and the three threads they are gone through as: sam's asks what lead's does (QA R11).
    await expect(item()).toContainText('4 comments in 3 threads from lead, sam and lint-bot · Flow has a proposal for each')
    await shot('row')

    // Open already, the first thread taking the keys.
    await expect(thread()).toBeFocused()
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 3')
    await expect(thread().getByTestId('thread-said')).toContainText('A report run at 11pm in Sydney')
    // sam's comment asks the same thing: handled as one.
    await expect(thread().getByTestId('thread-also')).toContainText('sam: “Same problem in the PDF export, I think.”')
    await expect(thread().getByTestId('thread-about')).toHaveText("About: The dates in a report's CSV export, for viewers ahead of UTC")
    await expect(thread().getByTestId('proposal')).toHaveAttribute('data-action', 'fix')
    // The code is a click away.
    await expect(thread().getByTestId('thread-hunks')).toHaveCount(0)
    await thread().getByTestId('thread-code').click()
    await expect(thread().getByTestId('thread-hunks')).toContainText('src/reports/format.ts:42')
    await expect(thread().getByTestId('thread-hunks')).toContainText('src/reports/pdf.ts:17')
    await shot('thread')

    // a asks about the thread in the card's floating Ask, with the reviewer's words quoted.
    await thread().focus()
    await page.keyboard.press('a')
    await expect(page.getByTestId('inline-ask')).toHaveAttribute('data-thread', 'pr:PRRT_kwDOa9101')
    await page.keyboard.press('Escape')

    // ↵ accepts and moves on.
    await thread().focus()
    await page.keyboard.press('Enter')
    await expect(thread().getByTestId('thread-at')).toHaveText('2 of 3')
    await expect(thread().getByTestId('proposal')).toHaveAttribute('data-action', 'reply')

    // e adjusts in a line; Claude writes it again.
    await page.keyboard.press('e')
    await page.getByTestId('adjust-input').fill('A setting can come in its own change')
    await shot('adjust')
    await page.getByTestId('adjust-send').click()
    await expect(thread().getByTestId('proposal-reply')).toHaveText("Kept it as is: the rest of the app uses the browser's timezone, and a setting for it is a bigger change than this one. A setting can come in its own change.")
    await thread().getByTestId('thread-accept').click()

    // The bot's nit: Claude proposes skipping it.
    await expect(thread().getByTestId('thread-at')).toHaveText('3 of 3')
    await expect(thread().getByTestId('thread-accept')).toContainText('Skip it')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('reviewers-summary')).toBeVisible()
  })

  test('the fixes are made together, then Post shows exactly what goes to GitHub and sends it only on confirm', async () => {
    const summary = page.getByTestId('reviewers-summary')
    await expect(summary.getByTestId('decided')).toHaveCount(3)
    // The replies describe a fix not made yet: Post is never disabled for it, and says its click makes the fix first.
    await expect(summary.getByTestId('post-replies')).toBeEnabled()
    await expect(summary.getByTestId('post-held')).toHaveText('Posting makes the fix first: its reply describes it.')
    await expect(summary.getByTestId('make-fixes')).toHaveText('Make the fix')
    await summary.getByTestId('make-fixes').click()
    await expect(summary.getByTestId('what-changed')).toContainText("The CSV export writes each date in the viewer's timezone, as the report page shows it.")
    await expect(summary.getByTestId('post-replies')).toBeEnabled()
    await expect(summary.getByTestId('post-held')).toHaveCount(0)
    // Made by the card's discussion and checked, with no run after it: nothing pushed or posted by itself.
    const f = await fixes()
    expect(f).toHaveLength(1)
    expect(f[0].noNext).toBe(true)
    expect(f[0].message).toContain('src/reports/format.ts:42')
    expect(f[0].message).toContain('src/reports/pdf.ts:17')
    expect(await posts()).toEqual([])
    await shot('summary')

    // The sheet: each reply as it will be posted, and the push. Cancel sends nothing.
    await expect(summary.getByTestId('post-replies')).toHaveText('Post 3 replies and push')
    await summary.getByTestId('post-replies').click()
    const sheet = page.getByTestId('post-sheet')
    await expect(sheet.getByTestId('post-item')).toHaveCount(3)
    await expect(sheet.getByTestId('post-text')).toHaveText([
      "Done. The CSV export now writes dates in the viewer's timezone, the same as the page.",
      "Done. The PDF export uses the viewer's timezone too.",
      "Kept it as is: the rest of the app uses the browser's timezone, and a setting for it is a bigger change than this one. A setting can come in its own change."
    ])
    await expect(sheet.getByTestId('post-push')).toContainText('format.ts, pdf.ts')
    await expect(sheet).not.toContainText('@')
    await shot('confirm')
    await sheet.getByTestId('post-cancel').click()
    await expect(sheet).toHaveCount(0)
    expect(await posts()).toEqual([])

    await summary.getByTestId('post-replies').click()
    const texts = await sheet.getByTestId('post-text').allTextContents()
    await sheet.getByTestId('post-ok').click()
    // Posted: one closed line, the replies inside.
    const fold = page.getByTestId('reviewers-answered')
    await expect(fold.getByTestId('fold-toggle')).toHaveText('Answered 3 · Waiting on the reviewer · Show')
    await expect(page.getByTestId('answered')).toHaveCount(0)
    const p = await posts()
    expect(p).toHaveLength(1)
    expect(p[0].push).toBe(true)
    expect(p[0].replies.map((r) => r.text)).toEqual(texts)
    await fold.getByTestId('fold-toggle').click()
    await expect(page.getByTestId('answered')).toHaveCount(3)
    await shot('answered')

    // Nothing waits on you any more: the board's chip goes.
    await page.getByTestId('nav-build').click()
    await expect(tile().getByTestId('tile-reviewers')).toHaveCount(0)
    await expect.poll(buildCount).toBe(counted - 1)
  })
})

test.describe('signed out of GitHub', () => {
  test.beforeAll(() => launch('signed-out'))
  test.afterAll(close)

  test('the sheet says what to run, and nothing can be posted', async () => {
    await openReviewers()
    for (const n of [1, 2, 3]) {
      await expect(thread().getByTestId('thread-at')).toHaveText(`${n} of 3`)
      await expect(thread()).toBeFocused()
      await page.keyboard.press('Enter')
    }
    const summary = page.getByTestId('reviewers-summary')
    await summary.getByTestId('make-fixes').click()
    await expect(summary.getByTestId('post-replies')).toBeEnabled()
    await summary.getByTestId('post-replies').click()
    const sheet = page.getByTestId('post-sheet')
    await expect(sheet.getByTestId('post-needs')).toContainText('gh is not signed in to GitHub.')
    await expect(sheet.getByTestId('post-needs')).toContainText('gh auth login')
    await expect(sheet.getByTestId('post-ok')).toBeDisabled()
    await shot('signed-out')
    await page.keyboard.press('Escape')
    expect(await posts()).toEqual([])
  })
})

// "decided": a fifth comment, sam's, restates a finding you dropped on the card, its code as it was then. It says so in
// a line, its proposal is your decision (no fresh draft), and it does not wait on you (design.md "Answered once").
test.describe('a comment restating a finding you decided', () => {
  test.beforeAll(() => launch('decided'))
  test.afterAll(close)

  test('says what you decided, and offers that as the reply', async () => {
    await openReviewers(5)
    for (const n of [1, 2, 3]) {
      await expect(thread().getByTestId('thread-at')).toHaveText(`${n} of 4`)
      await expect(thread().getByTestId('thread-decided')).toHaveCount(0)
      await expect(thread()).toBeFocused()
      await page.keyboard.press('Enter')
    }
    await expect(thread().getByTestId('thread-at')).toHaveText('4 of 4')
    await expect(thread().getByTestId('thread-said')).toContainText('Archived accounts still show up in the export list')
    await expect(thread().getByTestId('thread-decided')).toHaveText('You dropped this as “Archived accounts still appear in the export list”.')
    await expect(thread().getByTestId('thread-decided')).toHaveAttribute('data-tier', 'carried')
    // Said once: no "About" repeating the finding's title, and nothing waits on you.
    await expect(thread().getByTestId('thread-about')).toHaveCount(0)
    await expect(thread().getByTestId('thread-needs-you')).toHaveCount(0)
    await expect(thread().getByTestId('proposal')).toHaveAttribute('data-action', 'reply')
    await expect(thread().getByTestId('proposal-reply')).toHaveText('We decided to leave this as it is: admins still export the reports of archived accounts.')
    await shot('decided')
    await page.keyboard.press('Enter')
    const summary = page.getByTestId('reviewers-summary')
    await expect(summary.getByTestId('decided')).toHaveCount(4)
    await expect(summary.getByTestId('decided').last()).toContainText('We decided to leave this as it is')
    expect(await posts()).toEqual([])
  })
})

// "auto": Flow handled the comments alone (flow address --auto). It made both fixes and skipped the bot's nit; lead's
// settings question waits on you, with why. Undo takes one of Flow's decisions back, and that comment then waits on you.
test.describe('Flow handled them alone', () => {
  test.beforeAll(() => launch('auto'))
  test.afterAll(close)

  test('the comments that need you come first with why, then what Flow did, each with Undo', async () => {
    // Only lead's question needs you: the Next panel and the Decisions tab count that one, not what Flow handled.
    await openReviewers(1)
    await expect(page.getByTestId('reviewers-line')).toHaveText('1 comment from lead · Flow has a proposal for each')
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 1')
    await expect(thread().getByTestId('thread-needs-you')).toHaveText('Needs you: Asks why there is no timezone setting, and no recorded decision gives the reason')
    // What Flow handled alone is one closed line under it, with Undo inside.
    const handled = page.getByTestId('flow-handled')
    await expect(handled.getByTestId('fold-toggle')).toHaveText('Flow handled 3 · Show')
    await expect(handled.getByTestId('flow-handled-item')).toHaveCount(0)
    await shot('auto')
    await handled.getByTestId('fold-toggle').click()
    await expect(handled.getByTestId('flow-handled-item')).toHaveCount(2)
    await expect(handled.getByTestId('flow-handled-item').first()).toContainText('The CSV export writes each date in the viewer\'s timezone')
    await expect(handled.getByTestId('flow-handled-item').first()).toContainText('2 comments')

    // Taking back the bot's skip: it waits on you too, and nothing was sent.
    await handled.getByTestId('flow-handled-item').filter({ hasText: 'report header' }).getByTestId('flow-undo').click()
    await expect(page.getByTestId('reviewers-line')).toHaveText('2 comments from lead and lint-bot · Flow has a proposal for each')
    await needYou(2)
    await expect(handled.getByTestId('fold-toggle')).toHaveText('Flow handled 2 · Hide')
    await expect(handled.getByTestId('flow-handled-item')).toHaveCount(1)
    await thread().getByTestId('thread-accept').click()
    await expect(thread().getByTestId('thread-needs-you')).toHaveText('Needs you: You took back what Flow decided')
    expect(await posts()).toEqual([])
  })
})

// "handled": Flow handled every comment alone, so none needs you. The Decisions tab has no section and counts nothing
// for them; the Next panel says what Flow handled in one quiet line, which shows them read-only with Undo, and Post.
test.describe('Flow handled every comment', () => {
  test.beforeAll(() => launch('handled'))
  test.afterAll(close)

  const note = () => page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'Flow handled' })
  const sheet = () => page.getByTestId('flow-handled-sheet')

  test('no section on Decisions, one quiet line in the Next panel, read-only with Undo', async () => {
    await openCard()
    await expect(note()).toHaveText('Flow handled 4 comments on the PR · Show')
    await expect(page.getByTestId('next').getByTestId('next-says')).not.toContainText('on your pull request')
    await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveCount(0)
    await page.getByTestId('tab-decisions').click()
    await expect(page.getByTestId('reviewers-section')).toHaveCount(0)

    await note().click()
    await expect(sheet().getByTestId('flow-handled-item')).toHaveCount(3)
    // Read-only: nothing to accept, adjust or skip; Undo stays, and Post (nothing goes to GitHub until you post).
    await expect(sheet().getByTestId('thread-accept')).toHaveCount(0)
    await expect(sheet().getByTestId('flow-undo')).toHaveCount(3)
    await expect(sheet().getByTestId('post-replies')).toHaveText('Post 3 replies and push')
    await shot('handled')

    // Undo one: it needs you now, so the section is back on Decisions with it, and the counts say 1.
    await sheet().getByTestId('flow-handled-item').filter({ hasText: 'report header' }).getByTestId('flow-undo').click()
    await expect(sheet().getByTestId('flow-handled-item')).toHaveCount(2)
    await sheet().getByTestId('flow-handled-close').click()
    await needYou(1)
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 1')
    await expect(thread().getByTestId('thread-said')).toContainText('prefer `const`')
    // Skipped: nothing needs you again, and the section goes.
    await thread().getByTestId('thread-accept').click()
    await expect(page.getByTestId('reviewers-section')).toHaveCount(0)
    await expect(note()).toHaveText('Flow handled 3 comments on the PR · Show')
    expect(await posts()).toEqual([])
  })

  test('Post from the quiet line sends what Flow drafted, and the line goes', async () => {
    await note().click()
    await sheet().getByTestId('post-replies').click()
    const post = page.getByTestId('post-sheet')
    await expect(post.getByTestId('post-item')).toHaveCount(3)
    await post.getByTestId('post-ok').click()
    await expect(sheet()).toHaveCount(0)
    const p = await posts()
    expect(p).toHaveLength(1)
    expect(p[0].replies).toHaveLength(3)
    await expect(note()).toHaveCount(0)
  })
})
