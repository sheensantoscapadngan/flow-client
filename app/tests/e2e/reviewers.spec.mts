// Review comments (design.md section 21) on demo data (FLOW_APP_DEMO_REVIEWERS): the PR of "Show reports in the
// viewer's timezone" has four threads from lead, sam and a bot; sam's asks what lead's does. The card shows on the Build
// board, and its Decisions tab goes through the comments one at a time with Flow's read of each (what they ask, whether
// the reviewer is right and why, the suggested choice), never deciding, making or posting anything by itself. Each
// choice acts at once and folds the comment to its row: Fix it (made in the background and checked: Fixed), Push back
// (a line why, the reply drafted in the person's words and their reason checked against the code), Skip. Replies post
// per row, or several with one confirm; the sheet shows exactly what goes to GitHub, and the stand-in of GitHub records
// each post on the main process's `__flowAddressPosts`; Cancel sends nothing. Signed out of gh, the sheet says what to
// run and cannot post. A fix an earlier Flow made by itself waits on the person: Keep or Take it out. Views go to
// docs/ux/reviewers-*.png in light and dark.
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
  await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText(`${n} review comment${n === 1 ? " waits" : "s wait"} on you.`)
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText(String(n))
}

async function openReviewers(n = 4) {
  await openCard()
  await needYou(n)
  // Each comment needs a choice, so they are on Decisions, first (QA 2026-12-13).
  await page.getByTestId('tab-decisions').click()
  await expect(item()).toBeVisible()
}

const row = (state: string) => page.locator(`[data-testid="comment-row"][data-state="${state}"]`)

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

  test('one comment at a time: Flow\'s read and its suggestion, then the person\'s choice, each acting at once', async () => {
    await openReviewers()
    await expect(page.getByTestId('reviewers-title')).toHaveText('Review comments')
    await expect(page.getByTestId('reviewers-line')).toHaveText('4 comments wait on you')
    // The raw feed of the PR's comments is gone: everything else is a click away on GitHub.
    await expect(page.getByTestId('pr-comments')).toHaveCount(0)

    // Open already, the first comment taking the keys.
    await expect(thread()).toBeFocused()
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 3')
    await expect(thread().getByTestId('thread-where')).toHaveText('lead on format.ts:42')
    await expect(thread().getByTestId('thread-said')).toContainText('A report run at 11pm in Sydney')
    // sam's comment asks the same thing: handled as one.
    await expect(thread().getByTestId('thread-also')).toContainText('sam: “Same problem in the PDF export, I think.”')
    await expect(thread().getByTestId('thread-about')).toHaveText("They ask: The dates in a report's CSV export, for viewers ahead of UTC")
    await expect(thread().getByTestId('thread-read')).toHaveText('Flow’s read: They’re right. format.ts:42 slices the UTC date, so a row at 11pm in Sydney lands on the next day.')
    await expect(thread().getByTestId('thread-suggested')).toHaveText("Suggested: Fix it: The CSV export writes each date in the viewer's timezone, as the report page shows it.")
    // The code is a click away.
    await expect(thread().getByTestId('thread-hunks')).toHaveCount(0)
    await thread().getByTestId('thread-code').click()
    await expect(thread().getByTestId('thread-hunks')).toContainText('src/reports/format.ts:42')
    await expect(thread().getByTestId('thread-hunks')).toContainText('src/reports/pdf.ts:17')
    await shot('thread')
    // A read, never an act: nothing was made or posted before the person chose.
    expect(await fixes()).toEqual([])
    expect(await posts()).toEqual([])

    // a asks about the comment in the card's floating Ask, with the reviewer's words quoted.
    await thread().focus()
    await page.keyboard.press('a')
    await expect(page.getByTestId('inline-ask')).toHaveAttribute('data-thread', 'pr:PRRT_kwDOa9101')
    await page.keyboard.press('Escape')

    // f: Fix it. The next comment comes at once; the fix is made in the background and checked, then the row says Fixed.
    await thread().focus()
    await page.keyboard.press('f')
    await expect(thread().getByTestId('thread-at')).toHaveText('2 of 3')
    await expect(row('fixed')).toHaveCount(1, { timeout: 15_000 })
    await expect(row('fixed').getByTestId('comment-state')).toHaveText('Fixed')
    await expect(row('fixed').getByTestId('comment-who')).toHaveText('lead on format.ts:42')
    const f = await fixes()
    expect(f).toHaveLength(1)
    expect(f[0].noNext).toBe(true)
    expect(f[0].message).toContain('src/reports/format.ts:42')
    expect(f[0].message).toContain('src/reports/pdf.ts:17')

    // p: Push back, with a line why. Flow drafts the reply in those words and checks the reason against the code.
    await expect(thread().getByTestId('thread-read')).toContainText('Every other date goes through viewerZone()')
    await thread().focus()
    await page.keyboard.press('p')
    await page.getByTestId('push-back-input').fill('A setting is a change of its own')
    await shot('push-back')
    await page.getByTestId('push-back-send').click()
    await expect(thread().getByTestId('thread-at')).toHaveText('3 of 3')
    await expect(row('pushed_back').getByTestId('comment-state')).toHaveText('Pushed back')
    await expect(row('pushed_back').getByTestId('comment-reply')).toHaveText('Reply: “Kept it as is: a setting is a change of its own.”')
    // The code bears the reason out: nothing says otherwise.
    await expect(row('pushed_back').getByTestId('comment-objection')).toHaveCount(0)

    // s: Skip the bot's nit. Nothing waits on you now, and nothing went to GitHub.
    await expect(thread().getByTestId('thread-suggested')).toHaveText('Suggested: Skip')
    await thread().focus()
    await page.keyboard.press('s')
    await expect(thread()).toHaveCount(0)
    await expect(row('skipped')).toHaveCount(1)
    await expect(page.getByTestId('next').getByTestId('next-says')).not.toContainText('wait on you')
    expect(await posts()).toEqual([])
    await shot('rows')
  })

  test('replies post per row, or several with one confirm that shows exactly what goes to GitHub', async () => {
    // One row's Post: the sheet shows its replies (both comments of the group). Cancel sends nothing.
    await row('fixed').getByTestId('comment-post').click()
    const sheet = page.getByTestId('post-sheet')
    await expect(sheet.getByTestId('post-text')).toHaveText([
      "Done. The CSV export now writes dates in the viewer's timezone, the same as the page.",
      "Done. The PDF export uses the viewer's timezone too."
    ])
    await sheet.getByTestId('post-cancel').click()
    await expect(sheet).toHaveCount(0)
    expect(await posts()).toEqual([])

    // Several at once: the rows' boxes, then one confirm.
    await row('fixed').getByTestId('comment-pick').check()
    await row('pushed_back').getByTestId('comment-pick').check()
    await expect(page.getByTestId('post-picked').getByTestId('post-replies')).toHaveText('Post 3 replies and push')
    await page.getByTestId('post-picked').getByTestId('post-replies').click()
    await expect(sheet.getByTestId('post-item')).toHaveCount(3)
    await expect(sheet.getByTestId('post-push')).toContainText('format.ts, pdf.ts')
    await expect(sheet).not.toContainText('@')
    await shot('confirm')
    const texts = await sheet.getByTestId('post-text').allTextContents()
    await sheet.getByTestId('post-ok').click()
    // Posted: each row says what it was, with the reply as it went up.
    await expect(row('pushed_back').getByTestId('comment-reply')).toHaveText('Posted: “Kept it as is: a setting is a change of its own.”')
    await expect(row('fixed')).toHaveCount(2)
    const p = await posts()
    expect(p).toHaveLength(1)
    expect(p[0].push).toBe(true)
    expect(p[0].replies.map((r) => r.text)).toEqual(texts)
    await shot('answered')

    // Nothing waits on you any more: the board's chip goes.
    await page.getByTestId('nav-build').click()
    await expect(tile().getByTestId('tile-reviewers')).toHaveCount(0)
    await expect.poll(buildCount).toBe(counted - 1)
  })
})

test.describe('a push back the code disagrees with', () => {
  test.beforeAll(() => launch('1'))
  test.afterAll(close)

  test('says what the code says otherwise, on the row and again before anything goes up', async () => {
    await openReviewers()
    await thread().focus()
    await page.keyboard.press('p')
    await page.getByTestId('push-back-input').fill('The export is meant to be in UTC')
    await page.getByTestId('push-back-send').click()
    const objection = 'The code says otherwise: format.ts:42 slices the UTC date, so a row at 11pm in Sydney lands on the next day.'
    await expect(row('pushed_back').getByTestId('comment-objection')).toHaveText(objection)
    await row('pushed_back').getByTestId('comment-post').click()
    await expect(page.getByTestId('post-sheet').getByTestId('post-objection')).toHaveText(objection)
    await page.getByTestId('post-sheet').getByTestId('post-cancel').click()
    // Nothing was made or posted: a push back changes no code.
    expect(await posts()).toEqual([])
    expect(await fixes()).toEqual([])
  })
})

// A Post clicked while the fix its replies describe is still being made is taken at once: it waits for that fix, says
// so where it was clicked with Cancel, and posts once the fix is made, as the card's owner does (lib/flowintent.py
// post.replies, wait.fixes). The demo holds the fix a few seconds (`__flowNet`, fixtures-net.ts) to see it wait.
test.describe('a post clicked before its fix is made', () => {
  test.beforeAll(() => launch('1'))
  test.afterAll(close)

  test('waits for the fix, with Cancel, then posts', async () => {
    await openReviewers()
    await app.evaluate(() => {
      const g = globalThis as { __flowNet?: Record<string, { delay?: number }> }
      g.__flowNet = { ...g.__flowNet, fix: { delay: 6000 } }
    })
    await thread().focus()
    await page.keyboard.press('f')
    await expect(row('fixing')).toHaveCount(1)
    const post = async () => {
      await row('fixing').getByTestId('comment-post').click()
      await page.getByTestId('post-sheet').getByTestId('post-ok').click()
    }
    await post()
    const waiting = page.getByTestId('post-waiting')
    await expect(waiting).toContainText('Making the 2 fixes first, then posting.')
    await expect(page.getByTestId('reviewers-error')).toHaveCount(0)
    // Cancel takes the click back: nothing goes up, and the fix goes on.
    await waiting.getByTestId('post-waiting-cancel').click()
    await expect(waiting).toHaveCount(0)
    await expect(row('fixing')).toHaveCount(1)
    // Clicked again, it waits again, then posts once the fix is made.
    await post()
    await expect(waiting).toContainText('Making the 2 fixes first, then posting.')
    await expect.poll(posts, { timeout: 20_000 }).toHaveLength(1)
    const p = await posts()
    expect(p[0].push).toBe(true)
    expect(p[0].replies.map((r) => r.key).sort()).toEqual(['PRRT_kwDOa9101-59101', 'PRRT_kwDOa9102-59102'])
    expect(await fixes()).toHaveLength(1)
    await expect(waiting).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByTestId('reviewers-error')).toHaveCount(0)
    await expect(row('fixed').first().getByTestId('comment-reply')).toHaveText("Posted: “Done. The CSV export now writes dates in the viewer's timezone, the same as the page.”", { timeout: 10_000 })
  })
})

test.describe('signed out of GitHub', () => {
  test.beforeAll(() => launch('signed-out'))
  test.afterAll(close)

  test('the sheet says what to run, and nothing can be posted', async () => {
    await openReviewers()
    // ↵ takes Flow's suggestion, as the person's choice.
    await thread().focus()
    await page.keyboard.press('Enter')
    await expect(row('fixed')).toHaveCount(1, { timeout: 15_000 })
    await row('fixed').getByTestId('comment-post').click()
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
// a line, and its suggestion is your decision (no fresh draft) (design.md "Answered once").
test.describe('a comment restating a finding you decided', () => {
  test.beforeAll(() => launch('decided'))
  test.afterAll(close)

  test('says what you decided, and offers that as the answer', async () => {
    await openReviewers(5)
    for (const [n, key] of [[1, 'f'], [2, 'p'], [3, 's']] as const) {
      await expect(thread().getByTestId('thread-at')).toHaveText(`${n} of 4`)
      await expect(thread().getByTestId('thread-decided')).toHaveCount(0)
      await thread().focus()
      await page.keyboard.press(key)
      if (key === 'p') {
        await page.getByTestId('push-back-input').fill('A setting is a change of its own')
        await page.getByTestId('push-back-send').click()
      }
    }
    await expect(thread().getByTestId('thread-at')).toHaveText('4 of 4')
    await expect(thread().getByTestId('thread-said')).toContainText('Archived accounts still show up in the export list')
    await expect(thread().getByTestId('thread-decided')).toHaveText('You dropped this as “Archived accounts still appear in the export list”.')
    await expect(thread().getByTestId('thread-decided')).toHaveAttribute('data-tier', 'carried')
    await expect(thread().getByTestId('proposal')).toHaveAttribute('data-action', 'reply')
    await expect(thread().getByTestId('proposal-reply')).toHaveText('We decided to leave this as it is: admins still export the reports of archived accounts.')
    await shot('decided')
    await thread().getByTestId('choose-answer').click()
    await expect(row('answered').getByTestId('comment-reply')).toHaveText('Reply: “We decided to leave this as it is: admins still export the reports of archived accounts.”')
    expect(await posts()).toEqual([])
  })
})

// "made": an earlier Flow, when it still acted alone, made the two exports' fix. It waits on you as "Fix already made":
// Keep makes it yours (nothing is made again), Take it out takes it out of the code and the comment waits on you.
test.describe('a fix an earlier Flow made by itself', () => {
  test.beforeAll(() => launch('made'))
  test.afterAll(close)

  test('waits on you to keep it; nothing is decided, made or posted for you', async () => {
    await openReviewers(4)
    await expect(row('fix_made')).toHaveCount(1)
    await expect(row('fix_made').getByTestId('comment-state')).toHaveText('Fix already made')
    await expect(row('fix_made')).toContainText('2 comments')
    await expect(row('fix_made').getByTestId('comment-reply')).toHaveText("Reply: “Done. The CSV export now writes dates in the viewer's timezone, the same as the page.”")
    // No Post for it until you keep it, and the comments still to go through count around it.
    await expect(row('fix_made').getByTestId('comment-post')).toHaveCount(0)
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 2')
    await shot('made')
    await row('fix_made').getByTestId('made-keep').click()
    await expect(row('fixed')).toHaveCount(1)
    await needYou(2)
    expect(await fixes()).toEqual([])
    expect(await posts()).toEqual([])
  })
})

test.describe('taking out a fix an earlier Flow made', () => {
  test.beforeAll(() => launch('made'))
  test.afterAll(close)

  test('the comment then waits on you, first, with nothing to post', async () => {
    await openReviewers(4)
    await row('fix_made').getByTestId('made-take-out').click()
    await expect(row('fix_made')).toHaveCount(0)
    await expect(thread().getByTestId('thread-at')).toHaveText('1 of 3')
    await expect(thread().getByTestId('thread-said')).toContainText('A report run at 11pm in Sydney')
    await needYou(4)
    expect(await posts()).toEqual([])
  })
})
