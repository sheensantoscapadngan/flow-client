// Review cards on the captured stand-in review (design.md section 6) and the PR chip (section 7): the review board,
// Behaviour, which a review opens on under the author's words, Findings (design.md section 32: one row per problem, each your comment or
// dropped at once, your own findings among them), reading, editing and posting the comments, the follow-up, a new
// review from the waiting list, and PR links that open only on GitHub.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots')
let app: ElectronApplication
let page: Page
let userData: string

/** What the main process asked the OS to open (shell.openExternal is replaced, so nothing really opens). */
const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
/** Whether the demo fails to save a decision (fixtures.ts decideFails). */
const decideFails = (on: boolean) => app.evaluate((_e, v) => { (globalThis as { __flowDemoDecideFails?: boolean }).__flowDemoDecideFails = v }, on)

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-review-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened.push(url)
    }
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('the review board has a column per phase and PR chips that open on GitHub', async () => {
  await page.getByTestId('nav-review').click()
  for (const [id, label, n] of [['reviewing', 'Reviewing', 1], ['your_turn', 'Your turn', 4], ['waiting_on_author', 'Waiting on author', 1]] as const) {
    await expect(page.getByTestId(`column-${id}`).locator('.column-head')).toContainText(label)
    await expect(page.getByTestId(`column-${id}`).getByTestId('tile')).toHaveCount(n)
  }
  // No Done column (design.md section 24): a finished review leaves the board for Done · N.
  await expect(page.getByTestId('column-done')).toHaveCount(0)
  const tile = page.getByTestId('tile').filter({ hasText: 'Fix average' })
  const chip = tile.getByTestId('pr-chip')
  await expect(chip).toHaveText('#7')
  await expect(chip).toHaveClass(/open/)
  await expect(chip).toHaveAttribute('title', /Fix average/)
  await screenshot(page, join(shots, 'r1-review-board.png'))

  // In a tile the chip only shows: the tile opens the card.
  await expect(chip).not.toHaveAttribute('role', 'link')

  // The main process opens GitHub pages only.
  for (const url of ['https://evil.example.com/acme/app/pull/7', 'http://github.com/acme/app/pull/7', 'file:///etc/hosts', 'https://github.com.evil.example/x'])
    expect(await page.evaluate((u) => window.flow.openGithub(u), url)).toBe(false)
  expect(await opened()).toHaveLength(0)
})

const theme = async (t: 'light' | 'dark') => {
  await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
  await page.emulateMedia({ colorScheme: t })
  await page.waitForTimeout(250)
}

// A review opens on Behaviour (2026-12-18; on its Pull request tab from 2026-12-14 until that tab went): the author's
// words at its top, collapsed to a few lines until the person opens them, a choice kept for every review.
test('a review opens on Behaviour under the author\'s words; the size opens the diff; the PR chip opens it on GitHub', async () => {
  await page.getByText('Fix average').click()
  await expect(page.getByTestId('stepper').locator('[data-step=your_turn]')).toHaveAttribute('data-status', 'needs')
  const tabs = page.locator('[data-testid^="tab-"]')
  await expect(tabs.first()).toHaveAttribute('data-testid', 'tab-conversation')
  await expect(page.getByTestId('tab-pr')).toHaveCount(0)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Behaviour/)
  const says = page.getByTestId('author-says')
  await expect(says).toContainText('The author says')
  // Collapsed by default: a few lines of the author's words, opened in place.
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'true')
  await expect(says.getByTestId('author-words-gist')).toHaveText(/^Round half up in average, and a title helper/)
  await expect(says.getByTestId('author-words-toggle')).toHaveText('Read all')
  const folded = (await says.boundingBox())!.height
  await says.getByTestId('author-words-toggle').click()
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'false')
  await expect(says.getByTestId('author-words')).toContainText('Closes ENG-131.')
  await expect(says.getByTestId('author-words-toggle')).toHaveText('Show less')
  expect((await says.boundingBox())!.height).toBeGreaterThan(folded)
  // The choice is the person's, for every review and across restarts: another review opens with it open, also after
  // the window loads again; collapsed again, it stays collapsed there too.
  await page.getByTestId('back').click()
  await page.getByText('Add filters to search').click()
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'false')
  await page.reload()
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('nav-review').click()
  await page.getByText('Fix average').click()
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'false')
  await says.getByTestId('author-words-toggle').click()
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'true')
  await page.getByTestId('back').click()
  await page.getByText('Add filters to search').click()
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'true')
  await page.getByTestId('back').click()
  await page.getByText('Fix average').click()
  // Under them, the evidence page: what the change does (The change, Was and Now), then what was seen running.
  await expect(page.getByTestId('read').getByTestId('the-change')).toBeVisible()
  await expect(page.getByTestId('read').getByTestId('count-strip')).toBeVisible()
  await expect(page.getByTestId('head-row').getByTestId('author')).toBeVisible()
  // The head row's size opens the diff (View changes, design.md section 24).
  await page.getByTestId('head-row').getByTestId('pr-size').click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  await screenshot(page, join(shots, 'r2-review-behaviour-top.png'))
  // The chip opens the PR on GitHub and leaves the tab where it is (issue #12).
  const before = (await opened()).length
  await page.locator('.card-head').getByTestId('pr-chip').click()
  await expect.poll(async () => (await opened()).length).toBe(before + 1)
  expect((await opened()).at(-1)).toMatch(/^https:\/\/github\.com\/.+\/pull\/\d+$/)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Behaviour/)
})

// Findings (design.md section 32): one row per problem, each your comment or dropped the moment you say so, with
// what your review holds so far where you look. Nothing is decided by default; there is no Apply.
test('Findings: Go through findings opens the first one; Comment on it and Drop it take effect at once, with Undo', async () => {
  const says = page.getByTestId('next-says')
  // One action, one path: the findings. Behaviour is the evidence page, which has nothing to mark read, so no reading
  // line counts it (0.5.0).
  await expect(says).toHaveText(/^Your review so far: 1 comment · \d+ to go\.$/)
  await expect(page.getByTestId('primary')).toHaveText('Go through findings')
  await expect(page.getByTestId('next').getByRole('button', { name: /read/i })).toHaveCount(0)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await screenshot(page, join(shots, `r3-findings-before-${t}.png`))
  }
  await theme('light')
  await page.getByTestId('primary').click()
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Findings/)
  const list = page.getByTestId('findings-list')
  const rows = list.getByTestId('finding-row')
  const needs = page.getByTestId('findings-needs').getByTestId('finding-row')
  // What still needs you is the list, first; the first one not decided is open.
  const first = rows.filter({ has: page.locator('[data-testid=finding-detail]') })
  await expect(first).toHaveCount(1)
  await expect(first).toHaveAttribute('data-state', 'open')
  const left = await needs.count()
  await expect(page.getByTestId('findings-needs-label')).toHaveText(`Needs you · ${left}`)
  await expect(needs.and(page.locator('[data-state=open]'))).toHaveCount(left)
  // The one decided before is folded away under Your comments: one line, its comment when opened.
  const comments = page.getByTestId('findings-comments-toggle')
  await expect(comments).toHaveText('Your comments · 1')
  await expect(comments).toHaveAttribute('aria-expanded', 'false')
  const bug = rows.filter({ hasText: 'average() returns NaN for an empty list' })
  await expect(bug).toHaveCount(0)
  await comments.click()
  await expect(bug).toHaveAttribute('data-state', 'comment')
  await expect(bug.getByTestId('finding-your-comment')).toHaveCount(0)
  await bug.getByTestId('finding-open').click()
  await expect(bug.getByTestId('finding-your-comment')).toHaveText('Raise it: the dashboard is the first page new accounts see.')
  await bug.getByTestId('finding-open').click()
  // No sections by likelihood, no checkboxes: the likelihood is a small word on the row.
  await expect(page.getByTestId('findings').locator('input[type=checkbox]')).toHaveCount(0)
  await expect(rows.filter({ hasText: 'Rounding moved from half up to half even' }).getByTestId('finding-likely')).toHaveText('Likely')
  // The failing test is in the finding it shows, in plain words; the raw lines are behind Details.
  const sec = rows.filter({ hasText: 'Report title puts the user' })
  await sec.getByTestId('finding-open').click()
  // Each failing test is a card of its own: its name, then what it expected and what it got, under labels.
  await expect(sec.getByTestId('finding-test').first()).toContainText('A name with markup shows as text in the report title')
  await expect(sec.getByTestId('finding-test').first()).toContainText('Expected')
  await expect(sec.getByTestId('finding-test-got').first()).toContainText('The title shows Ann')
  await expect(sec.getByTestId('finding-raw')).toHaveCount(0)
  await sec.getByTestId('finding-details').click()
  await expect(sec.getByTestId('finding-raw')).toContainText('TEST-3: opened /report?name=')
  await sec.getByTestId('finding-open').click()

  // Comment on it asks, in the row, what the comment should say (optional); Comment then moves the row to Your
  // comments, with the comment and Edit and Undo; the next one that needs you opens in its place and takes the
  // keyboard; the tally moves where you look.
  const cdx = rows.filter({ hasText: 'Rounding moved from half up to half even' })
  await cdx.getByTestId('finding-comment').click()
  await expect(cdx).toHaveAttribute('data-state', 'open')
  await cdx.getByTestId('finding-choose-go').click()
  await expect(cdx).toHaveAttribute('data-state', 'comment')
  await expect(page.getByTestId('findings-comments').getByTestId('finding-row').filter({ hasText: 'Rounding moved from half up to half even' })).toHaveCount(1)
  await expect(page.getByTestId('findings-needs-label')).toHaveText(`Needs you · ${left - 1}`)
  const opened = needs.filter({ has: page.locator('[data-testid=finding-detail]') })
  await expect(opened).toHaveCount(1)
  await expect(opened).toBeFocused()
  await expect(cdx.getByTestId('finding-undo')).toBeVisible()
  await cdx.getByTestId('finding-open').click()
  await expect(cdx.getByTestId('finding-your-comment')).not.toBeEmpty()
  await expect(cdx.getByTestId('finding-edit')).toBeVisible()
  await expect(page.getByTestId('findings-tally')).toHaveText(/^Your review so far: 2 comments · \d+ to go$/)
  await expect(says).toHaveText(/^Your review so far: 2 comments · \d+ to go\.$/)
  // Edit changes the words that go up.
  await cdx.getByTestId('finding-edit').click()
  await cdx.locator('textarea').fill('Is half even on purpose? Reports change by a cent.')
  await cdx.getByTestId('finding-keep').click()
  await expect(cdx.getByTestId('finding-your-comment')).toHaveText('Is half even on purpose? Reports change by a cent.')

  // Drop it: folded away under Dropped, with Undo; Undo puts it back in Needs you to decide.
  const imp = rows.filter({ hasText: 'Two callers still pass the old precision argument' })
  await imp.getByTestId('finding-drop').click()
  await imp.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-dropped-toggle')).toHaveText('Dropped · 1')
  await expect(imp).toHaveCount(0)
  await page.getByTestId('findings-dropped-toggle').click()
  await expect(imp).toHaveAttribute('data-state', 'drop')
  await expect(page.getByTestId('findings-tally')).toHaveText(/^Your review so far: 2 comments · 1 dropped · \d+ to go$/)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await screenshot(page, join(shots, `r3-findings-after-${t}.png`))
  }
  await theme('light')
  await imp.getByTestId('finding-undo').click()
  await expect(imp).toHaveAttribute('data-state', 'open')
  await expect(needs.filter({ hasText: 'Two callers still pass the old precision argument' })).toHaveCount(1)
  await expect(page.getByTestId('findings-dropped')).toHaveCount(0)
  await expect(page.getByTestId('findings-tally')).toHaveText(/^Your review so far: 2 comments · \d+ to go$/)

  // A save that fails puts it back in Needs you, open, saying why on its row with Try again, which saves it.
  await decideFails(true)
  await imp.getByTestId('finding-drop').click()
  await imp.getByTestId('finding-choose-go').click()
  await expect(imp.getByTestId('finding-line')).toContainText('Flow could not reach the change to save it.')
  await expect(imp).toHaveAttribute('data-state', 'open')
  await expect(imp.getByTestId('finding-open')).toHaveAttribute('aria-expanded', 'true')
  await decideFails(false)
  await imp.getByTestId('finding-line-retry').click()
  if (!(await imp.count())) await page.getByTestId('findings-dropped-toggle').click()
  await expect(imp).toHaveAttribute('data-state', 'drop')
  await expect(imp.getByTestId('finding-line')).toHaveCount(0)
  await imp.getByTestId('finding-undo').click()
  await expect(imp).toHaveAttribute('data-state', 'open')

  // Comment on all the clear defects is one explicit click, with Undo until they go up together.
  const all = page.getByTestId('comment-all')
  await expect(all).toHaveText(/^Comment on all \d+ clear defects$/)
  const n = Number((await all.innerText()).match(/\d+/)![0])
  await all.click()
  await expect(page.getByTestId('comment-all-done')).toContainText(`Commented on ${n}. They go up together once Flow has drafted them.`)
  await expect(imp).toHaveAttribute('data-state', 'comment')
  await page.getByTestId('comment-all-undo').click()
  await expect(imp).toHaveAttribute('data-state', 'open')
  await expect(page.getByTestId('comment-all')).toBeVisible()
  // The tidy-ups are a quiet fold at the end.
  await expect(page.getByTestId('tidy-toggle')).toContainText('Tidy-ups · 2')
})

// Ad hoc findings: raising one while going through the review is easy (2026-12-14).
test('a finding of your own: from the box on Findings, from ⌘K, from a highlight', async () => {
  const rows = page.getByTestId('findings-list').getByTestId('finding-row')
  const box = page.getByTestId('add-finding-text')
  await box.fill('The total has no currency in calc.js:30')
  await box.press('Enter')
  const mine = rows.filter({ hasText: 'The total has no currency' })
  await expect(mine).toHaveAttribute('data-source', 'own')
  await expect(mine.getByTestId('finding-yours')).toHaveText('Yours')
  await expect(mine).toHaveAttribute('data-state', 'comment')
  // It lands at the top of Your comments, which opens for it.
  await expect(page.getByTestId('findings-comments').getByTestId('finding-row').first()).toHaveAttribute('data-source', 'own')
  await expect(box).toHaveValue('')
  await screenshot(page, join(shots, 'r3b-findings-yours.png'))

  // ⌘K from another tab: the Findings tab, the cursor in the box.
  await page.getByTestId('tab-read').click()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-item').filter({ hasText: 'Add a finding' }).click()
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Findings/)
  await expect(box).toBeFocused()

  // A highlight on Behaviour: Raise as finding, beside Ask.
  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('read').getByTestId('evidence-page')
  // What a test was seen doing: the caption of its cell.
  const story = view.getByTestId('seen-grid').getByTestId('item-title').first()
  await story.waitFor({ timeout: 15_000 })
  await story.selectText()
  await story.dispatchEvent('mouseup')
  await page.getByTestId('selection-ask').getByTestId('raise-finding').click()
  const sheet = page.getByTestId('comment-sheet')
  await expect(sheet).toContainText('Raise as finding')
  await sheet.getByTestId('comment-text').fill('The empty case needs a dash, not 0.')
  await sheet.getByTestId('comment-send').click()
  await expect(sheet.getByTestId('comment-done')).toContainText(/Added to your findings\. /)
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('findings-comments-toggle').click()
  await expect(rows.filter({ hasText: 'The empty case needs a dash, not 0.' })).toHaveAttribute('data-source', 'own')

  // And on the diff, from the head row's size: View changes takes a highlight the same way.
  await page.getByTestId('tab-read').click()
  await page.getByTestId('head-row').getByTestId('pr-size').click()
  const line = page.getByTestId('diff-body').first().locator('.whitespace-pre').nth(1)
  await line.selectText()
  await line.dispatchEvent('mouseup')
  await page.getByTestId('selection-ask').getByTestId('raise-finding').click()
  await expect(sheet).toBeVisible()
  await sheet.getByTestId('comment-text').fill('This line rounds before it sums.')
  await sheet.getByTestId('comment-send').click()
  await expect(sheet.getByTestId('comment-done')).toContainText(/Added to your findings\. /)
  await screenshot(page, join(shots, 'r3c-findings-from-diff.png'))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('findings-comments-toggle').click()
  await expect(rows.filter({ hasText: 'This line rounds before it sums.' })).toHaveAttribute('data-source', 'own')
})

test('every finding decided: Flow drafts the comments by itself, where they will appear', async () => {
  await page.getByTestId('tab-decisions').click()
  const rows = page.getByTestId('findings-list').getByTestId('finding-row')
  // One click a row: after each, the next one not decided opens.
  for (let i = 0; i < 20 && (await rows.filter({ has: page.locator('[data-testid=finding-act]') }).count()); i++) {
    const open = rows.filter({ has: page.locator('[data-testid=finding-act]') }).first()
    const title = await open.getByTestId('finding-title').innerText()
    await open.getByTestId(/Long|Unlikely|Not confirmed/.test(await open.innerText()) ? 'finding-drop' : 'finding-comment').click()
    await open.getByTestId('finding-choose-go').click()
    await expect(page.getByTestId('findings-needs').getByTestId('finding-row').filter({ hasText: title })).toHaveCount(0)
  }
  // Nothing left that needs you: one quiet line, the tidy-ups still to go.
  await expect(page.getByTestId('findings-needs-none')).toHaveText('Only the tidy-ups below are left.')
  await page.getByTestId('tidy-toggle').click()
  // The last one decided moves the review on (to the Comments tab), so each click waits for the one before.
  const tidy = page.getByTestId('tidy').getByTestId('finding-row').filter({ has: page.locator('[data-testid=finding-act]') })
  await expect(tidy).toHaveCount(2)
  await tidy.first().getByTestId('finding-drop').click()
  await tidy.first().getByTestId('finding-choose-go').click()
  await expect(tidy).toHaveCount(1)
  await tidy.first().getByTestId('finding-drop').click()
  // Everything the card says at its top and on Comments from the last decision until the drafts are in, as each
  // change lands: a step too short to poll for still counts. And whether the panel has a way to take the work back
  // (Cancel while it starts, Stop once it runs).
  await page.evaluate(() => {
    const said: string[] = []
    const way = '[data-testid=next] :is([data-testid=work-cancel-start], [data-testid=starting-cancel], [data-testid=stop-run])'
    const read = () => [...['[data-testid=next-says]', '[data-testid=next] [data-testid=primary]', '[data-testid=starting-words]',
      '[data-testid=drafting-line]', '[data-testid=drafting-failed]']
      .map((at) => document.querySelector(at)?.textContent?.trim()), document.querySelector(way) ? 'way back' : '']
      .filter(Boolean).join(' | ')
    const watch = new MutationObserver(() => {
      const now = read()
      if (now && said[said.length - 1] !== now) said.push(now)
    })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    ;(globalThis as { __drafting?: { said: string[]; watch: MutationObserver } }).__drafting = { said, watch }
  })
  await tidy.first().getByTestId('finding-choose-go').click()

  // Every finding decided: Claude drafts the comments by itself, where they will appear, with how long is left.
  // Nothing is posted from here: each goes up when the person posts it.
  await expect(page.getByTestId('drafting-line')).toHaveText(/^Drafting \d+ comments…$/, { timeout: 5000 })
  await expect(page.getByTestId('drafting-bar')).toHaveAttribute('role', 'progressbar')
  await expect(page.getByTestId('drafting-left')).toHaveText(/left|longer than usual/)
  await expect(page.getByTestId('comments')).toContainText('Each goes to GitHub only when you post it.')
  await expect(page.getByTestId('primary')).toHaveCount(0)
  await expect(page.getByTestId('next-says')).toHaveText('Drafting your comments. Nothing needed from you.')
  await expect(page.getByTestId('next').getByTestId('progress-line')).toHaveCount(0)
  await screenshot(page, join(shots, 'r4b-drafting.png'))
  // From the last decision to the drafts, the card only ever said it was drafting: never that drafting failed or
  // didn't finish, not even for a moment while the drafting started.
  await expect(page.getByTestId('comments').getByTestId('draft')).toHaveCount(3, { timeout: 10_000 })
  const said = await page.evaluate(() => {
    const d = (globalThis as { __drafting?: { said: string[]; watch: MutationObserver } }).__drafting!
    d.watch.disconnect()
    return d.said
  })
  expect(said.some((l) => l.includes('Drafting your comments.')), said.join('\n')).toBe(true)
  expect(said.filter((l) => /didn.t finish|couldn.t draft|draft again/i.test(l)), said.join('\n')).toEqual([])
  // Starting as running, the drafting has its way back: never a moment it says it drafts with no Cancel or Stop.
  expect(said.filter((l) => l.includes('Drafting your comments.') && !l.includes('way back')), said.join('\n')).toEqual([])
  await page.getByTestId('tab-read').click()
  // Behaviour is the evidence page (0.5.0): what the review's tests were seen doing, each test a cell with its picture.
  const overview = page.getByTestId('read').getByTestId('evidence-page')
  const cells = overview.getByTestId('seen-grid').getByTestId('page-item')
  await expect(cells).toHaveCount(2, { timeout: 15_000 })
  await expect(overview).toContainText('average')
  await screenshot(page, join(shots, 'r5-read-walkthrough.png'))
  // Each test opens in the pane with what it checked and its result (issue 29).
  await cells.first().click()
  const pane = page.getByTestId('item-pane-body')
  await expect(pane.getByTestId('pane-case').first()).toHaveAttribute('data-result', 'works')
  await expect(pane.getByTestId('pane-case').first()).toContainText('The average page shows the mean of the numbers entered')
  await screenshot(page, join(shots, 'r6-read-test-report.png'))
  await page.keyboard.press('Escape')
  await expect(pane).toHaveCount(0)
})

test("a review's tabs are named as a change's, and it has the one Chat", async () => {
  // Behaviour, not "Overview"; never "PR"; and a Chat, as a change has (QA fresh P13).
  const labels = await page.locator('[data-testid^="tab-"]').allInnerTexts()
  expect(labels.map((l) => l.replace(/\s*\d+$/, ''))).toContain('Behaviour')
  expect(labels.join('|')).not.toMatch(/Overview|\bPR\b/)
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
  await expect(page.getByTestId('chat')).toContainText('Ask about the pull request, or say what you would raise with its author.')
  await expect(page.getByTestId('composer-input')).toBeVisible()
  await page.getByTestId('tab-read').click()
})

test('comments: edit a draft, then post each one by itself, at once', async () => {
  // Nothing needs you on Findings now: one quiet line, and a link to where your comments are.
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('findings-needs-none')).toHaveText(/^All decided\. \d+ comments still to post, each from the Comments tab$/)
  await expect(page.getByTestId('findings-needs-label')).toHaveCount(0)
  await page.getByTestId('findings-to-comments').click()
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Comments/)
  await page.getByTestId('tab-comments').click()
  // The next thing is to look at the drafts: each has its own Post, and nothing goes up together (design.md section 31).
  await expect(page.getByTestId('next-says')).toHaveText('3 drafted comments to look at.', { timeout: 10_000 })
  await expect(page.getByTestId('drafting')).toHaveCount(0)
  const drafts = page.getByTestId('comments').getByTestId('draft')
  await expect(drafts).toHaveCount(3)
  // Where it goes, one click away beside Edit and Post.
  await expect(drafts.first().getByTestId('draft-where')).toHaveCount(0)
  await drafts.first().getByTestId('code-places-toggle').click()
  await expect(drafts.first().getByTestId('draft-where').getByTestId('code-place')).toHaveText('calc.js:2')
  await drafts.first().getByTestId('code-places-toggle').click()
  await expect(drafts.first()).toContainText('average() returns NaN for an empty list')
  await expect(drafts.first()).not.toContainText('BUG-1')

  // flow's status can lag a save by a few seconds (a slow `flow status` in flight, its cache): for 8 s after the save,
  // the stand-in answers with the status from before it, marked as being built again (`stale`), as Flow marks one
  // (design.md "Never back in time"). The saved text stays on screen all the same, and the confirmation lists it.
  await app.evaluate(() => {
    type F = { task: (n: string) => Promise<unknown>; editDraft: (n: string, i: number, b: string) => Promise<unknown>; caughtUp?: () => void }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    const task = f.task.bind(f)
    const edit = f.editDraft.bind(f)
    let until = 0
    let before: { name: string; status: unknown } | null = null
    f.editDraft = async (name, n, body) => {
      before = { name, status: structuredClone(await task(name)) }
      until = Date.now() + 8000
      return edit(name, n, body)
    }
    f.task = async (name) => (Date.now() < until && before?.name === name ? { ...(structuredClone(before.status) as object), stale: true } : task(name))
    f.caughtUp = () => {
      until = 0
    }
  })
  await drafts.first().hover()
  await drafts.first().getByTestId('draft-edit').click()
  await drafts.first().getByTestId('draft-body').fill('An empty list makes `average` divide by zero. Could it return 0 when `xs` is empty?')
  await drafts.first().getByTestId('draft-save').click()
  // Read, not waited for: the old text must never come back, not even for a moment.
  await expect(drafts.first().getByTestId('draft-body')).toHaveCount(0)
  for (const wait of [0, 700, 1500]) {
    await page.waitForTimeout(wait)
    expect(await drafts.first().textContent()).toContain('Could it return 0 when')
  }

  // A decision changes after drafting (as `flow decide` does): only its draft is written again, by itself, and the
  // edited one stays as the person left it. Posting waits for it.
  type F = { caughtUp: () => void; changeDecision: (n: string, i: number) => Promise<void> }
  await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    f.caughtUp()
    await f.changeDecision('review-fix-average', 2)
  })
  await expect(page.getByTestId('drafting-line')).toHaveText('Drafting 1 comment again…', { timeout: 5000 })
  await expect(drafts.nth(1).getByTestId('draft-stale')).toHaveText('Drafting it again…')
  await expect(drafts.nth(1).getByTestId('draft-edit')).toHaveCount(0)
  await expect(page.getByTestId('primary')).toHaveCount(0)
  await screenshot(page, join(shots, 'r7a-redrafting.png'))
  await expect(page.getByTestId('drafting')).toHaveCount(0, { timeout: 10_000 })
  await expect(drafts.nth(1)).toHaveAttribute('data-stale', 'false')
  expect(await drafts.first().textContent()).toContain('Could it return 0 when')
  // No batch, no queue: every draft has its own Post, and nothing says what goes up together.
  await expect(drafts.getByTestId('draft-post')).toHaveCount(3)
  for (const i of [0, 1, 2]) await expect(drafts.nth(i).getByTestId('draft-post')).toBeEnabled()
  await expect(page.getByTestId('post-button')).toHaveCount(0)
  await expect(page.getByTestId('post-progress')).toHaveCount(0)
  // Posting several at once is opt-in: a checkbox on each, Select all, and nothing picked until the person picks.
  await expect(drafts.getByTestId('draft-pick')).toHaveCount(3)
  for (const i of [0, 1, 2]) await expect(drafts.nth(i).getByTestId('draft-pick')).not.toBeChecked()
  await expect(page.getByTestId('pick-all')).not.toBeChecked()
  await expect(page.getByTestId('post-picked')).toHaveCount(0)
  await expect(page.getByTestId('next-secondary')).toHaveCount(0)
  // Before the review is up there are no threads with the author yet.
  await expect(page.getByTestId('threads-part')).toHaveCount(0)

  // The person says more in two findings' threads after drafting: the draft Flow wrote is drafted again by itself, with
  // what they said; the one they edited stays as they wrote it.
  type T = { talkAbout: (n: string, i: number) => Promise<void> }
  await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flowFixtures: T }).__flowFixtures
    await f.talkAbout('review-fix-average', 1)
    await f.talkAbout('review-fix-average', 3)
  })
  await expect(page.getByTestId('drafting-line')).toHaveText('Drafting 1 comment again…', { timeout: 5000 })
  await expect(page.getByTestId('drafting')).toContainText('Only the drafts whose findings you said more about since.')
  await expect(drafts.nth(2).getByTestId('draft-stale')).toHaveText('Drafting it again…')
  await expect(drafts.first()).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('drafting')).toHaveCount(0, { timeout: 10_000 })
  await expect(drafts.nth(2)).toHaveAttribute('data-stale', 'false')
  expect(await drafts.first().textContent()).toContain('Could it return 0 when')

  // Post sends that one comment at once: a spinner on it while it goes up; the others stay ready to post by themselves
  // (a click never waits on another, design.md "Clicks answer at once").
  type G = { __flowPostGate?: Promise<void>; __flowPostOpen?: () => void; __flowPostFail?: string; __flowCommentPosts?: string[][][] }
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = new Promise<void>((done) => (g.__flowPostOpen = done))
  })
  const sent = await app.evaluate(() => ((globalThis as unknown as G).__flowCommentPosts ?? []).length)
  await drafts.first().getByTestId('draft-post').click()
  await expect(drafts.first().getByTestId('draft-post')).toHaveAttribute('aria-busy', 'true')
  await expect(drafts.nth(1).getByTestId('draft-post')).toBeEnabled()
  await screenshot(page, join(shots, 'r7-comments.png'))
  // Its own Post is never a dead button while it goes up: a second press joins that post, nothing is sent twice.
  await expect(drafts.first().getByTestId('draft-post')).toBeEnabled()
  await drafts.first().getByTestId('draft-post').click()
  await expect(drafts.first().getByTestId('draft-post')).toHaveText('Posting…')
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = undefined
    g.__flowPostOpen?.()
  })
  // Once up it says Posted, with its link on GitHub, where it was.
  await expect(drafts.first().getByTestId('draft-posted')).toContainText('Posted')
  await expect(drafts.first()).toHaveAttribute('data-posted', 'true')
  expect(await app.evaluate(() => ((globalThis as unknown as G).__flowCommentPosts ?? []).length)).toBe(sent + 1)
  expect(await drafts.first().textContent()).toContain('Could it return 0 when')
  await drafts.first().getByTestId('draft-posted-link').click()
  expect((await opened()).at(-1)).toBe('https://github.com/acme/app/pull/7#pullrequestreview-1')
  await expect(page.getByTestId('next-says')).toHaveText('2 more drafted comments to look at.')
  await expect(page.getByTestId('stepper').locator('[data-step=your_turn]')).toHaveAttribute('data-status', 'needs')

  // GitHub refusing it: why, in plain words, on that comment; nothing else moves, and Post tries again.
  await app.evaluate(() => {
    ;(globalThis as unknown as G).__flowPostFail = 'GitHub did not accept the review: the pull request is locked.'
  })
  await drafts.nth(1).getByTestId('draft-post').click()
  await expect(drafts.nth(1).getByTestId('draft-post-why')).toHaveText("Couldn't post it: GitHub did not accept the review: the pull request is locked.")
  await expect(drafts.nth(1).getByTestId('draft-post-retry')).toHaveText('Try again')
  await expect(drafts.nth(1)).toHaveAttribute('data-posted', 'false')
  await screenshot(page, join(shots, 'r8-post-failed.png'))

  // The two left, picked and posted together: one Post names them, one confirm sends them as one review. A posted
  // comment has no checkbox; Cancel posts nothing and keeps the pick.
  const posts = () => app.evaluate(() => ((globalThis as unknown as G).__flowCommentPosts ?? []).map((p) => p.length))
  await expect(drafts.first().getByTestId('draft-pick')).toHaveCount(0)
  await drafts.nth(1).getByTestId('draft-pick').check()
  await expect(page.getByTestId('post-picked')).toHaveText('Post 1 comment')
  await drafts.nth(2).getByTestId('draft-pick').check()
  await expect(page.getByTestId('pick-all')).toBeChecked()
  await expect(page.getByTestId('post-picked')).toHaveText('Post 2 comments')
  // Each one's own Post is still there, as it was.
  for (const i of [1, 2]) await expect(drafts.nth(i).getByTestId('draft-post')).toBeEnabled()
  await page.getByTestId('post-picked').click()
  await expect(page.getByTestId('post-picked-confirm')).toContainText('Post 2 comments to the PR as one review?')
  await page.getByTestId('post-picked-confirm').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('post-picked-confirm')).toHaveCount(0)
  expect(await posts()).toEqual([1])
  for (const i of [1, 2]) await expect(drafts.nth(i).getByTestId('draft-pick')).toBeChecked()

  // GitHub refusing the review: why, on each of the two, and both stay picked.
  await app.evaluate(() => {
    ;(globalThis as unknown as G).__flowPostFail = 'GitHub did not accept the review: the pull request is locked.'
  })
  await page.getByTestId('post-picked').click()
  await page.getByTestId('post-picked-confirm-ok').click()
  for (const i of [1, 2]) {
    await expect(drafts.nth(i).getByTestId('draft-post-why')).toHaveText("Couldn't post it: GitHub did not accept the review: the pull request is locked.")
    await expect(drafts.nth(i).getByTestId('draft-pick')).toBeChecked()
    await expect(drafts.nth(i)).toHaveAttribute('data-posted', 'false')
  }
  expect(await posts()).toEqual([1])

  // Posted again: each shows going up the moment Post is confirmed, then Posted with its link, in one review.
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = new Promise<void>((done) => (g.__flowPostOpen = done))
  })
  await page.getByTestId('post-picked').click()
  await page.getByTestId('post-picked-confirm-ok').click()
  for (const i of [1, 2]) await expect(drafts.nth(i).getByTestId('draft-post')).toHaveAttribute('aria-busy', 'true', { timeout: 1000 })
  await expect(page.getByTestId('post-picked')).toHaveCount(0)
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = undefined
    g.__flowPostOpen?.()
  })
  for (const i of [1, 2]) {
    await expect(drafts.nth(i)).toHaveAttribute('data-posted', 'true')
    await expect(drafts.nth(i).getByTestId('draft-post-error')).toHaveCount(0)
    await expect(drafts.nth(i).getByTestId('draft-posted-link')).toBeVisible()
  }
  // The first by itself, the other two together: two reviews.
  expect(await posts()).toEqual([1, 2])
  await expect(page.getByTestId('pick-row')).toHaveCount(0)

  // The last one up: the review waits on the author.
  await expect(page.getByTestId('next-says')).toHaveText('Waiting on teammate. Flow says when they push or reply.', { timeout: 5000 })
  await expect(page.getByTestId('stepper').locator('[data-step=waiting_on_author]')).toHaveAttribute('data-status', 'now')
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  // What is posted is on GitHub, and its thread is below on the same tab. There is no Conversation tab (2026-12-18).
  await expect(page.getByTestId('tab-followup')).toHaveCount(0)
  await page.getByTestId('tab-comments').click()
  await expect(page.getByTestId('comments').locator('[data-testid=draft][data-posted=false]')).toHaveCount(0)
  await expect(page.getByTestId('threads-part')).toBeVisible()
})

test('follow-up: Review what changed once the author pushed; each comment says where it stands', async () => {
  // The whole back-and-forth is rounds.spec.mts'; here, the card's one action and its threads.
  await page.getByTestId('back').click()
  await page.getByText('Dark mode for the dashboard').click()
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  await expect(page.getByTestId('next-says')).toHaveText('priya pushed 2 new commits since your review: 1 of your 3 comments looks addressed.')
  await page.getByTestId('primary').click()
  // The round's own finding is on Findings, decided first; the threads are the conversation with priya.
  await expect(page.getByTestId('primary')).toHaveText('Go through them', { timeout: 5000 })
  await page.getByTestId('tab-comments').click()
  const threads = page.getByTestId('thread')
  await expect(threads).toHaveCount(3)
  await expect(threads.getByTestId('thread-state')).toHaveText(['Fixed', 'Answered', 'Still open'])
  await expect(page.getByTestId('round-line')).toContainText('Round 2')
  // The tab says what it is for at its top; each reply has its own Post.
  await expect(page.getByTestId('round-head')).toContainText('Reply to priya')
  await expect(page.getByTestId('round-intro')).toContainText('Each goes to GitHub when you post it.')
  await expect(page.getByTestId('post-button')).toHaveCount(0)
  await screenshot(page, join(shots, 'r9-followup.png'), { fullPage: true })
  await threads.first().getByTestId('code-places-toggle').click()
  await threads.first().getByTestId('thread-where').getByTestId('code-place').click()
  // A comment opens its thread on GitHub.
  expect((await opened()).at(-1)).toBe('https://github.com/acme/app/pull/21#discussion_r100')
})

test('after a round: the new comment and two replies, picked, go up from one confirm', async () => {
  type G = { __flowPostGate?: Promise<void>; __flowPostOpen?: () => void; __flowCommentPosts?: string[][][]; __flowRoundPosts?: { id: string }[][] }
  // The round's new finding, kept as a comment: Flow drafts it, above the threads.
  await page.getByTestId('tab-comments').click()
  await page.getByTestId('round-findings-go').click()
  const row = page.locator('[data-testid=findings-needs] [data-testid=findings-round][data-round="2"]').getByTestId('finding-row')
  await row.getByTestId('finding-comment').click()
  await row.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-needs-none')).toBeVisible()
  await page.getByTestId('tab-comments').click()
  const draft = page.getByTestId('to-post').getByTestId('draft')
  await expect(draft).toHaveCount(1, { timeout: 10_000 })
  const threads = page.getByTestId('thread')

  // Nothing picked: each item has its checkbox and its own Post, and no Post for several shows.
  await expect(draft.getByTestId('draft-pick')).not.toBeChecked()
  await expect(threads.getByTestId('reply-pick')).toHaveCount(3)
  await expect(page.getByTestId('post-picked')).toHaveCount(0)
  // Select all, then leave one reply out (by keyboard: a real checkbox).
  await page.getByTestId('pick-all').check()
  await expect(page.getByTestId('post-picked')).toHaveText('Post 1 comment and 3 replies')
  await threads.nth(2).getByTestId('reply-pick').focus()
  await page.keyboard.press('Space')
  await expect(threads.nth(2).getByTestId('reply-pick')).not.toBeChecked()
  await expect(page.getByTestId('pick-all')).not.toBeChecked()
  await expect(page.getByTestId('post-picked')).toHaveText('Post 1 comment and 2 replies')

  const before = await app.evaluate(() => ((globalThis as unknown as G).__flowCommentPosts ?? []).length)
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = new Promise<void>((done) => (g.__flowPostOpen = done))
  })
  await page.getByTestId('post-picked').click()
  await expect(page.getByTestId('post-picked-confirm')).toContainText('Post 1 comment and 2 replies to the PR?')
  await page.getByTestId('post-picked-confirm-ok').click()
  // Going up from the click, each where it is.
  await expect(draft.getByTestId('draft-post')).toHaveAttribute('aria-busy', 'true', { timeout: 1000 })
  for (const i of [0, 1]) await expect(threads.nth(i).getByTestId('reply-going')).toHaveText('· Posting…', { timeout: 1000 })
  await expect(threads.nth(2).getByTestId('reply-post')).toBeEnabled()
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = undefined
    g.__flowPostOpen?.()
  })
  await expect(draft).toHaveAttribute('data-posted', 'true')
  for (const i of [0, 1]) await expect(threads.nth(i).getByTestId('reply-done')).toHaveAttribute('data-done', 'posted')
  // One comments call with the comment, one replies call with both replies.
  const sent = await app.evaluate(() => {
    const g = globalThis as unknown as G
    return { comments: g.__flowCommentPosts ?? [], replies: (g.__flowRoundPosts ?? []).map((p) => p.map((r) => r.id)) }
  })
  expect(sent.comments.length).toBe(before + 1)
  expect(sent.comments.at(-1)).toEqual([['D1']])
  expect(sent.replies).toEqual([['BUG-1', 'CDX-1']])

  // The reply left out is still there to post by itself, unpicked.
  await expect(threads.nth(2).getByTestId('reply-pick')).not.toBeChecked()
  await expect(page.getByTestId('post-picked')).toHaveCount(0)
  await threads.nth(2).getByTestId('reply-post').click()
  await expect(threads.nth(2).getByTestId('reply-done')).toHaveAttribute('data-done', 'posted')
  expect(await app.evaluate(() => ((globalThis as unknown as G).__flowRoundPosts ?? []).map((p) => p.map((r) => r.id)))).toEqual([['BUG-1', 'CDX-1'], ['IMP-1']])
})

test('a new review from the waiting list starts and lands ready to read', async () => {
  await page.getByTestId('back').click()
  await page.getByTestId('new').click()
  // One field: the PRs waiting on you, in a picker that also takes a pasted link.
  await page.getByTestId('pr-button').click()
  const waiting = page.locator('[data-testid=pr-list] [data-title="Requested from you"]').getByTestId('pr-option')
  await expect(waiting).toHaveCount(2)
  await expect(waiting.first()).toContainText('Cache the pricing table')
  await expect(waiting.first()).toContainText('devon · acme/app')
  await screenshot(page, join(shots, 'r10-new-review.png'))
  await waiting.first().click()
  await expect(page.getByTestId('where')).toHaveText('Reviews in /fixture/repo')
  // A pasted link picks the PR and its repository; one not on this Mac is cloned first.
  await page.getByTestId('pr-button').click()
  await page.getByTestId('pr-search').fill('https://github.com/acme/web/pull/5')
  await page.locator('[data-testid=pr-list] [data-title="From the link"]').getByTestId('pr-option').click()
  await expect(page.getByTestId('where')).toHaveText(/^Clones acme\/web first/)
  await page.getByTestId('pr-button').click()
  await page.getByTestId('pr-search').fill('pricing')
  await page.getByTestId('pr-option').first().click()
  await page.getByTestId('start-review').click()
  await expect(page.getByTestId('change-title')).toHaveText('Cache the pricing table')
  await expect(page.getByTestId('crumb')).toHaveText('Cache the pricing table')
  await expect(page.getByTestId('primary')).toHaveText('Go through findings', { timeout: 5000 })
  // It opens on Behaviour, the author's words (or the wait for them) at its top.
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('author-says')).toBeVisible()
  await expect(page.locator('.card-head').getByTestId('pr-chip')).toHaveText('#31')
})

test('build cards show their PR too', async () => {
  await page.getByTestId('nav-build').click()
  const chip = page.getByTestId('column-in_review').getByTestId('pr-chip')
  await expect(chip).toHaveText('#42')
  await page.getByTestId('column-in_review').getByTestId('tile').click()
  // A click opens the PR on GitHub (issue #12).
  await page.locator('.card-head').getByTestId('pr-chip').click()
  await expect.poll(async () => (await opened()).at(-1)).toBe('https://github.com/acme/app/pull/42')
  await screenshot(page, join(shots, 'r11-build-pr-chip.png'))
})

// A review card splits as a change's does (2026-12-14): Behaviour answers "what does it do for people?" with what was
// seen running (the evidence page, 0.5.0) and nothing of how the code does it; How it's built answers "how does the
// code do it, and what does it touch?", starting with What it touches.
test("a review's Behaviour is what was seen running, and How it's built starts with What it touches", async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Rewrite the onboarding emails' }).click()
  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('read').getByTestId('evidence-page')
  // Its two tests, each a cell with its picture; what no test went through is one line.
  await expect(view.getByTestId('seen-grid').getByTestId('page-item')).toHaveCount(2, { timeout: 15_000 })
  await expect(view.getByTestId('seen-grid')).toContainText('Settings listed three emails')
  // The settings screen as it was, seen on the old app before the change, beside it.
  await expect(view.locator('[data-testid="page-item"][data-key="scenario:T1"] [data-testid="frame"][data-pair="true"]')).toHaveCount(1)
  await expect(view.getByTestId('never-seen')).toContainText('1 never seen running')
  for (const gone of ['reference', 'ref-works', 'rule-folds', 'underneath-fold', 'what-it-touches', 'contracts', 'existing'])
    await expect(page.getByTestId('read').getByTestId(gone), gone).toHaveCount(0)
  await expect(view.getByText(/^(How it works|The rules|What changes for existing users|What changed underneath)$/)).toHaveCount(0)
  await screenshot(page, join(shots, 'r12-review-behaviour-split.png'))
  // How it's built: what it touches first, the contracts there with their request and response.
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  await expect(built.locator('section > h3').first()).toHaveText('What it touches')
  const touches = built.getByTestId('what-it-touches')
  const fold = touches.getByTestId('underneath-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('show-row').first().click()
  await expect(touches).toContainText('POST /api/onboarding/preview')
  await screenshot(page, join(shots, 'r13-review-how-built.png'))
})
