// Behaviour and How it's built (design.md sections 17, 18 and 47, A14): a build card before the build (the plan's
// intended behaviour) and after it (its evidence page, and on How it's built the contracts, the choices made while
// building, the flows and what it touches), a review card while Flow reads, a stale walkthrough, and asking about any
// part. Each state is saved in light and dark to docs/ux/behaviour-*.png, and nothing may cross its box.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync,  rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-behaviour-'))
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
  if (process.env.DEBUG_CONSOLE) page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text().slice(0, 400)))
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 860)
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

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  // The title, not the head row: over the chat the head row is not there.
  await expect(page.getByTestId('change-title')).toBeVisible()
}

/** Elements that stick out of the view's boxes, and the page scrolling sideways. Measured once the transitions in
 * flight end: a row's chevron turning as it opens (rotate-90 over 150 ms) is a 12 px square whose box grows to 17 px
 * mid-turn, so a chevron flush with the view's edge pokes 2.5 px past it until it settles. */
async function overflow(p: Page) {
  await p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => null))))
  return p.evaluate(() => {
    const bad: string[] = []
    const scrolls = (el: Element) => ['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(el).overflowX)
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`
    for (const box of document.querySelectorAll('[data-testid="behaviour"], [data-testid="how-built"], .contract, .rule, .point, .scenario, .screen')) {
      const r = box.getBoundingClientRect()
      if (!r.width) continue
      for (const el of box.querySelectorAll('*')) {
        const e = el.getBoundingClientRect()
        if (!e.width || !e.height || getComputedStyle(el).position === 'fixed' || getComputedStyle(el).position === 'absolute') continue
        let clipped = false
        for (let a = el.parentElement; a && a !== box; a = a.parentElement) if (scrolls(a)) clipped = true
        if (!clipped && (e.right > r.right + 1 || e.left < r.left - 1)) bad.push(`${label(el)} crosses ${label(box)} by ${Math.round(e.right - r.right)}px`)
      }
    }
    // A row's words keep their room: chips wrap under them rather than squeezing them to a word a line.
    for (const st of document.querySelectorAll('[data-testid="behaviour"] [data-statement]')) {
      const w = st.getBoundingClientRect().width
      const row = st.parentElement!.getBoundingClientRect().width
      if (w && row >= 320 && w < 236) bad.push(`${label(st)} is squeezed to ${Math.round(w)}px in a ${Math.round(row)}px row`)
    }
    const content = document.querySelector('.content')
    if (content && content.scrollWidth > content.clientWidth + 1) bad.push(`the page scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`)
    return [...new Set(bad)].slice(0, 12)
  })
}

/** Every diagram in view drawn, every image loaded. */
async function settled(scope: Locator) {
  await expect(scope.locator('[data-testid="diagram"][aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
  await scope.evaluate(async (el) => {
    for (const img of el.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  await page.waitForTimeout(200)
}

/** Opens every fold in scope: each "Show …" row, each behaviour, "+N more" and the proven rows, and the ones they
 * reveal. */
async function openAll(scope: Locator) {
  // The view renders its rows after it reads the walkthrough: wait for them, or there is nothing yet to open.
  await expect(scope.locator('[data-testid="show-row"], [data-testid="behaviour-open"], [data-testid="proven-fold"]').first()).toBeVisible()
  for (let i = 0; i < 120; i++) {
    const closed = scope.locator('[data-testid="show-row"][aria-expanded="false"], [data-testid="behaviour-open"][aria-expanded="false"], [data-testid="show-more"], [data-testid="proven-fold"][aria-expanded="false"]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** How it's built, or a part of it, however long: the window grows to hold it for the shot. */
async function shootBuilt(name: string, target?: Locator) {
  const view = page.getByTestId('how-built')
  await settled(view)
  expect(await overflow(page), name).toEqual([])
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 16000)
  })
  await size(1100, Math.max(height, 860))
  await settled(view)
  await (target ?? page).screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

/** The whole view, however long: the window grows to hold it for the shot. */
async function shoot(name: string, target?: Locator) {
  const view = page.getByTestId('behaviour')
  await settled(view)
  expect(await overflow(page), name).toEqual([])
  const height = await page.evaluate(() => {
    let c = document.querySelector('[data-testid="behaviour"]')!.parentElement!
    while (c.parentElement && c.scrollHeight <= c.clientHeight + 1) c = c.parentElement
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 16000)
  })
  await size(1100, Math.max(height, 860))
  await settled(view)
  if (!target)
    await page.evaluate(() => {
      for (let a = document.querySelector('[data-testid="behaviour"]')?.parentElement; a; a = a.parentElement) a.scrollTop = 0
    })
  await (target ?? page).screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a build card before the build shows the plan's intended behaviour as one list`, async () => {
    await setTheme(theme)
    await openCard('build', 'Add retries to webhook delivery')
    await page.locator('.tabs .tab').filter({ hasText: /^Behaviour/ }).click()
    const view = page.getByTestId('intended')
    await expect(view).toBeVisible()
    // One list, never headed by the question each criterion answers (QA 2026-12-13); its decisions are Decisions'.
    await expect(view.locator('section > h2')).toHaveText(['What will be true'])
    await expect(view.getByTestId('planned-decisions')).toHaveCount(0)
    await expect(view.getByTestId('criterion').first()).toHaveAttribute('data-status', 'planned')
    await shoot(`behaviour-build-before-${theme}`)
  })

  test(`${theme}: a build card after the build opens on its page; How it's built holds the contracts, the choices and the flows`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // Ready to test: the card opens on Behaviour, the evidence page.
    await expect(page.locator('.tabs .tab.active')).toHaveText(/^Behaviour/)
    await expect(page.getByTestId('evidence-page')).toBeVisible()
    // One Try it, the top bar's, on every tab (QA fresh P1). It opens the change beside the page.
    await page.getByTestId('try-it-header').click()
    await expect(page.getByTestId('browser-pane')).toBeVisible()
    // ⌘B, as Try it pressed again, closes it.
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.getByTestId('browser-split')).toHaveCount(0)
    await page.getByTestId('tab-built').click()
    const built = page.getByTestId('how-built')
    // How it's built starts with What it touches; the contracts are there: an endpoint beside its sibling, a changed
    // one before and after.
    await expect(built.locator('section > h3').first()).toHaveText('What it touches')
    await openAll(built.getByTestId('what-it-touches'))
    await expect(built.getByTestId('contract')).toHaveCount(2)
    await expect(built.getByTestId('sibling').getByTestId('difference')).not.toHaveCount(0)
    // The changed one: Before and After over the same request and response, the words that differ marked.
    const changed = built.getByTestId('contract').filter({ has: page.getByTestId('side-toggle') })
    await expect(changed.getByTestId('diff-word').first()).toBeVisible()
    await expect(built.getByTestId('touches-inventory')).toBeVisible()
    for (const id of ['C1', 'I1']) await expect(built.locator(`[data-behaviour-id="${id}"]`).first(), id).toBeAttached()
    await shootBuilt(`behaviour-contract-${theme}`, built.getByTestId('what-it-touches'))
    await expect(built.locator('[data-decision-id="DC2"]')).toBeAttached()
    await expect(built.locator('[data-decision-id="DC1"]')).toHaveCount(0)
    await expect(built.getByTestId('flow')).toHaveText([/An export, from the click to the file/, /Where an export starts/, /^Data/])
  })
}

test('a risk to decide is asked about from its choice, and Risks checked never lists it again', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const thread = page.getByTestId('inline-ask')
  await page.getByTestId('tab-decisions').click()
  // A risk to decide is asked about from its choice; Risks checked never lists it again (ToDecide.tsx).
  const choice = page.getByTestId('change-choice').and(page.locator('[data-kind="risk"]')).first()
  await choice.scrollIntoViewIfNeeded()
  await choice.getByTestId('choice-ask-flow').click()
  await expect(thread).toBeVisible()
  await expect(thread.getByTestId('inline-quote')).not.toBeEmpty()
  await page.keyboard.press('Escape')
  await expect(thread).toBeHidden()
  const risks = page.getByTestId('risks-fold')
  await risks.getByTestId('show-row').click()
  await expect(risks.getByTestId('risks')).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a review's Behaviour while Flow reads: the author's words above one waiting state`, async () => {
    await setTheme(theme)
    await openCard('review', 'Add filters to search')
    await page.getByTestId('tab-read').click()
    // While the review runs, the PR in its author's words, then one waiting state (components/RunGate.tsx).
    await expect(page.getByTestId('run-gate')).toContainText('Flow is reviewing the change')
    await expect(page.getByTestId('run-gate')).toContainText('This fills in when the review is done. Nothing needed from you.')
    await expect(page.getByText('The author says')).toBeVisible()
    // Above the wait, so the tab is never only a wait (design.md section 32).
    expect((await page.getByTestId('author-says').boundingBox())!.y).toBeLessThan((await page.getByTestId('run-gate').boundingBox())!.y)
    expect(await overflow(page)).toEqual([])
    await page.screenshot({ path: join(shots, `behaviour-review-reading-${theme}.png`), animations: 'disabled' })
  })
}

test("a review's walkthrough written before the latest changes says so on How it's built, and a part of it can be raised", async () => {
  await setTheme('light')
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  // A quiet mark, with when it was written in its tooltip (the fixture's status carries no automatic update).
  const mark = view.getByTestId('stale-mark')
  await expect(mark).toContainText(/^May be out of date/)
  await expect(mark).toHaveAttribute('title', /^Written before the latest changes/)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(100)
    await mark.screenshot({ path: join(shots, `behaviour-review-stale-${theme}.png`) })
  }
  await setTheme('light')
  // No versions: a round changes the rows, and each says what changed since you read it.
  await expect(view.getByTestId('versions')).toHaveCount(0)
  await expect(view).not.toContainText(/\bv[12]\b/)
  // On a review, a part of How it's built can become a finding of your own.
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-built').click()
  await openAll(view)
  const first = view.locator('.askable:has([data-testid=comment-this]) >> visible=true').first()
  await first.hover()
  await expect(first.getByTestId('comment-this').first()).toHaveText('Raise')
  await first.getByTestId('comment-this').first().click()
  await expect(page.getByTestId('comment-sheet')).toBeVisible()
  await expect(page.getByTestId('comment-what')).toContainText('Nothing goes up until you post your review.')
  await page.getByTestId('comment-text').fill('Newest first should hold on every page.')
  await page.getByTestId('comment-send').click()
  await expect(page.getByTestId('comment-done')).toContainText('Added to your findings', { timeout: 10_000 })
  await expect(page.getByTestId('comment-error')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('asking about a part opens a conversation with it quoted', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  // The contract card's own Ask (the code inside it has its own, for the request or response alone), on How it's
  // built: its thread opens in line, under the card, the box taking the first key (design.md section 19).
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  const touches = built.getByTestId('what-it-touches')
  await openAll(touches)
  const contract = touches.getByTestId('contract').first().locator('..')
  await contract.hover()
  await contract.getByTestId('ask-this').last().click()
  const thread = page.getByTestId('inline-ask')
  await expect(thread).toBeVisible()
  await expect(thread).toHaveAttribute('data-thread', /^ask:/)
  await expect(thread.getByTestId('inline-quote')).not.toBeEmpty()
  await expect(thread.locator('textarea')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(thread).toBeHidden()

  // A disputed claim in a system diagram's notes: on How it's built, with its own thread there too.
  await openAll(built)
  await built.getByTestId('discuss-disputed').first().click()
  await expect(thread).toBeVisible()
  await page.keyboard.press('Escape')
})

test('Update writes a stale walkthrough again, and How it’s built follows', async () => {
  await setTheme('light')
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  await view.getByTestId('update').click()
  await expect(view.getByTestId('updating')).toBeVisible()
  await page.screenshot({ path: join(shots, 'behaviour-updating-light.png') })
  await expect(view.getByTestId('updating')).toBeHidden({ timeout: 10_000 })
  await expect(view.getByTestId('stale-mark')).toHaveCount(0)
})

// A point worth raising is a row on Findings (design.md section 32) when it restates no finding: Comment on it records
// that and notes the comment at the point's line, at once. Nothing goes to GitHub here.
test('Comment on it, on Findings, keeps a walkthrough point as your comment', async () => {
  await setTheme('light')
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-decisions').click()
  const point = page.locator('[data-testid="finding-row"][data-source="point"]').first()
  await expect(point).toHaveAttribute('data-state', 'open')
  await expect(point.getByTestId('finding-comment')).toHaveText('Comment on it')
  await expect(point.getByTestId('finding-drop')).toHaveText('Drop it')
  const title = await point.getByTestId('finding-title').innerText()
  await point.getByTestId('finding-comment').click()
  await point.getByTestId('finding-choose-go').click()
  // It moves to Your comments, a fold below what still needs you.
  await page.getByTestId('findings-comments-toggle').click()
  const kept = page.getByTestId('findings-comments').getByTestId('finding-row').filter({ hasText: title }).first()
  await expect(kept).toHaveAttribute('data-state', 'comment')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.screenshot({ path: join(shots, `behaviour-comment-${theme}.png`) })
  }
  await setTheme('light')
})

test('a point worth raising and a disputed claim each have their own thread', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  // On Decisions, Raise it records the choice and opens the point's own thread.
  await page.getByTestId('tab-decisions').click()
  const choice = page.locator('[data-testid="change-choice"][data-entity="raise:1"]')
  await expect(choice.getByTestId('choice-ask')).toHaveText('Raise this?')
  const thread = page.getByTestId('inline-ask')
  // Ask about this, in view on every choice, opens a thread about it before anything is chosen (2026-12-14).
  await expect(choice.getByTestId('choice-ask-flow')).toBeVisible()
  await choice.getByTestId('choice-ask-flow').click()
  await expect(thread).toBeVisible()
  await expect(choice).not.toHaveAttribute('data-chosen', /./)
  await page.keyboard.press('Escape')
  await choice.getByTestId('choice-act').click()
  await expect(thread).toHaveAttribute('data-thread', 'raise:1')
  await thread.locator('textarea').fill('Why does this matter?')
  await thread.locator('textarea').press('Enter')
  // The reply names the point by its title (its claim, not the stake it opens with), never by its key.
  await expect(thread).toContainText('On the walkthrough this is “The invoices export queues a second export', { timeout: 10_000 })
  await expect(thread).not.toContainText('raise:1')
  await page.screenshot({ path: join(shots, 'behaviour-thread-light.png') })
  await page.keyboard.press('Escape')
  // Raised, it is recorded, and says so in place.
  await expect(choice).toHaveAttribute('data-chosen', 'Raise it')
  await expect(choice.getByTestId('choice-made')).toHaveText('Recorded: Raise it')
  // Decided, it is on the record, as the point itself, with nothing to see running.
  await page.getByTestId('decisions-record-line').click()
  const raised = page.getByTestId('decision').filter({ has: page.getByTestId('decision-chosen').getByText('Raise it', { exact: true }) })
  await expect(raised).toBeVisible()
  await expect(raised).not.toContainText('Raise:')
  await expect(raised).not.toHaveAttribute('data-followed', /./)
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  await openAll(view)
  await view.getByTestId('discuss-disputed').first().click()
  await expect(thread).toHaveAttribute('data-thread', 'disputed:flows:1')
  await page.keyboard.press('Escape')
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: Details by area, at the end of How it's built, names the files, and a reference the diff leaves out opens the file at the branch's head`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // How the code does it, not proof: on How it's built, its last part, and nowhere on Behaviour with the proof.
    await page.getByTestId('tab-behaviour').click()
    await expect(page.getByTestId('evidence-page')).toBeVisible()
    await expect(page.getByTestId('details-fold')).toHaveCount(0)
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    await expect(view.getByTestId('details-by-area')).toBeVisible()
    expect(await view.evaluate((el) => {
      const parts = [...el.querySelectorAll('[data-testid="design-decisions"], [data-testid="how-parts-fit"], [data-testid="details-by-area"]')]
      return parts.at(-1)?.getAttribute('data-testid')
    })).toBe('details-by-area')
    await view.getByTestId('details-fold').getByTestId('show-row').click()
    const chapter = view.getByTestId('chapter').first()
    await chapter.getByRole('button').first().click()
    // The one place file names show.
    await expect(chapter.getByTestId('code-ref').first()).not.toHaveText('code')
    await chapter.getByTestId('code-ref').first().click()
    const code = page.getByTestId('code-sheet')
    await expect(code.getByTestId('file-note')).toContainText('Unchanged on this branch')
    await expect(code.getByTestId('file-lines').locator('[data-hit]').first()).toBeVisible()
    await page.screenshot({ path: join(shots, `behaviour-code-file-${theme}.png`) })
    await page.keyboard.press('Escape')
  })
}

// A behaviour whose decision contradicts another card's says so in its signpost, "A decision conflicts", and nothing on
// One job per tab (QA fresh P4): Behaviour carries no decision chip, not even for a conflict. The Next panel says the
// conflict, and its note opens Decisions at it, where Settle it › Accept the change records this change's answer as
// replacing the other change's.
test('a decision that conflicts with another change is said by the Next panel and settled on Decisions, never on Behaviour', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('evidence-page')).toBeVisible()
  await expect(view.getByTestId('row-conflict')).toHaveCount(0)
  await expect(view.getByTestId('decision-chip')).toHaveCount(0)
  await expect(view.getByText(/Needs a decision|Settles (a|\d+) decisions?|A decision conflicts/)).toHaveCount(0)
  await page.getByTestId('next').getByTestId('next-note').filter({ hasText: /conflicts? with earlier ones/ }).click()
  const conflict = page.getByTestId('decision-conflict')
  await expect(conflict).toHaveCount(1)
  await expect(conflict).toContainText('Conflicts with ‘7 days, for every emailed link’ (decided 3 Dec on ‘Org invites’)')
  await conflict.getByTestId('conflict-settle').click()
  await page.getByTestId('accept-change-go').click()
  await expect(page.getByTestId('decision-conflict')).toHaveCount(0, { timeout: 10_000 })
})

// What it touches: the database and the API routes a reviewer signs off on, first on How it's built
// (2026-12-14), open from the start when something changes. Every row is asked about like any other, and each route
// opens to its contract.
for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: How it's built starts with What it touches: the migration and the routes, each row its own`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    await expect(view.locator('section > h3').first()).toHaveText('What it touches')
    const u = view.getByTestId('underneath-fold')
    await expect(u).toHaveAttribute('data-open', '')
    await expect(u.getByTestId('show-row').first()).toContainText('1 new table and 1 migration; 1 new route, 1 changed; 1 new job')
    // The database: each schema change before and after, the migration by name and whether it reverses.
    await expect(u.getByTestId('underneath-schema').getByTestId('underneath-row')).toHaveCount(3)
    await expect(u.getByTestId('underneath-row').first()).toContainText('member_exports')
    await expect(u.getByTestId('underneath-migration')).toContainText('db/migrations/20261212_member_exports.sql')
    await expect(u.getByTestId('reversible')).toHaveText('Reversible')
    await expect(u.getByTestId('underneath-none-database')).toHaveCount(0)
    // The routes: method and path, what changes, the nearest route for a new one, and its contract when opened.
    const routes = u.getByTestId('underneath-route')
    await expect(routes).toHaveCount(2)
    await expect(routes.first()).toContainText('POST /api/members/export')
    await expect(routes.first()).toContainText('nearest: POST /api/invoices/export')
    await routes.first().getByTestId('show-row').click()
    await expect(routes.first().getByTestId('contract')).toBeVisible()
    await expect(routes.first().getByTestId('sibling')).toBeVisible()
    // Opened in its row, the contract is its body: the row's line already says its kind, its path and its chips.
    await expect(routes.first().getByTestId('contract')).toHaveAttribute('data-in-row', 'true')
    await expect(routes.first().getByTestId('contract-open')).toHaveCount(0)
    await expect(routes.first().locator('[data-testid="contract"] [data-testid^="kind-"]')).toHaveCount(0)
    await expect(routes.first().getByTestId('contract-request')).toBeVisible()
    await expect(routes.first().getByTestId('contract-response')).toBeVisible()
    await routes.nth(1).getByTestId('show-row').click()
    await expect(routes.nth(1).getByTestId('side-toggle')).toHaveCount(2)
    await expect(routes.nth(1).getByTestId('diff-word').first()).toBeVisible()
    await expect(u.getByTestId('underneath-other')).toContainText('members-export')
    await expect(u.getByTestId('underneath-unlisted')).toHaveCount(0)
    for (const id of ['D1', 'D2', 'D3', 'M1', 'P1', 'P2', 'X1']) await expect(u.locator(`[data-behaviour-id="${id}"]`).first(), id).toBeAttached()
    await shootBuilt(`behaviour-underneath-${theme}`, u)
    // A row is asked about like any other.
    const m1 = u.getByTestId('underneath-migration')
    await m1.hover()
    await m1.getByTestId('ask-this').click()
    await expect(page.getByTestId('ask-sheet').or(page.getByTestId('inline-ask'))).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByTestId('tab-behaviour').click()
  })
}

