// Read marks on How it's built (design.md sections 19 and 28), on demo data, for progress only: every part the tab
// shows (the database, each API route, each other change underneath, each contract no route opens to, everything
// people and clients touch, each change from the plan, each choice made while building, How the parts fit together) has
// Mark read, and folds to its line once read; nothing the tab shows is outside a row with a mark but its own words. The
// tab has its own "N of M read", Next unread (`n`), Show unread only and a quiet count, on a build card and on a review
// card; none of it counts in the Next panel's quiet "N not read yet", and a done card shows no marks. A row read before
// that changed since is unread again and says what changed. Saved in light and dark to docs/ux/read-marks-built-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-read-built-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  // Read in an earlier round, as they were then: a route that said something else, and a choice whose code was elsewhere.
  // A choice's code is kept by the engine's key per place (`path#hash`, lib/flowcarry.py code_ref_key): a mark kept
  // before the keys (`path:line`) has nothing to compare, so the earlier round here kept a key.
  writeFileSync(join(userData, 'demo-read-marks.json'), JSON.stringify({ 'members-csv': { 'h:route:P2': '00000000', 'h:choice:DC3': '00000000' } }))
  writeFileSync(join(userData, 'demo-read-seen.json'), JSON.stringify({
    'members-csv': { 'h:route:P2': { does: 'Returns the export as it was' }, 'h:choice:DC3': { code: ['shop/old-export.js#0a1b2c3d'] } }
  }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      // A review merged on GitHub: a done card.
      FLOW_APP_DEMO_DONE: JSON.stringify({ 'review-csv-import': 'merged' }),
      // "Search your orders", whose walkthrough has a contract no route opens to (its command line).
      FLOW_APP_DEMO_SHOP: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900))
  await page.setViewportSize({ width: 1100, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await setTheme('light')
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

const row = (key: string) => page.locator(`[data-read-key="${key}"]`)
const bar = () => page.locator('[data-testid=read-bar][data-tab=built]')
const progress = () => bar().getByTestId('read-progress')
const unreadOn = (tab: string) => page.getByTestId(`tab-${tab}`).getByTestId('unread-count')
const check = (key: string) => row(key).getByTestId('read-mark').first().getByRole('checkbox').check()

/** What How it's built shows outside every row with a mark: only the tab's own words should be (its lead and bar, the
 * headings and What it touches' line, notes on what was not checked, the way back), and Details by area, the
 * walkthrough's reference. */
async function unmarked(): Promise<string[]> {
  const fold = page.getByTestId('underneath-fold').getByTestId('show-row').first()
  if ((await fold.count()) && (await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  return page.getByTestId('how-built').evaluate((root) => {
    const own = ['how-built-lead', 'stale', 'updating', 'read-bar', 'not-checked', 'unchecked', 'underneath-missing', 'details-by-area', 'ask-actions', 'jump-back-bar']
      .map((t) => `[data-testid=${t}]`).concat('h3', '[data-testid=underneath-fold] > :first-child').join(', ')
    const out: string[] = []
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement
      if (!n.textContent?.trim() || !el?.checkVisibility() || el.closest('[data-read-key]') || el.closest(own)) continue
      out.push(n.textContent.trim().slice(0, 60))
    }
    return out
  })
}

test('a build card: each row of What it touches and each choice is marked read, folds, and counts on the tab alone', async () => {
  await openCard('build', 'Export members as CSV')
  // Nothing on Behaviour or Decisions is marked read (the evidence page says on its row what changed), and How it's
  // built adds nothing to the Next panel: it has no "not read yet" line.
  const note = page.getByTestId('next-note').filter({ hasText: 'not read yet' })
  await expect(page.getByTestId('next')).toBeVisible()
  await expect(note).toHaveCount(0)

  await page.getByTestId('tab-built').click()
  await expect(bar()).toBeVisible()
  // Read before and changed since: the route says what it did then, the choice where its code was.
  await expect(progress()).toHaveText('0 of 12 read · 2 changed')
  await expect(unreadOn('built')).toHaveText('12')
  // Everything it shows is in a row with a mark.
  expect(await unmarked()).toEqual([])
  await expect(row('h:route:P2')).toHaveAttribute('data-read', 'changed')
  await expect(row('h:route:P2').getByTestId('read-mark').first()).toHaveText('Mark read again')
  await expect(row('h:route:P2').getByTestId('read-changes')).toContainText('Changed since you read it:')
  // Its words were rewritten, so the meaning check says what changed in a phrase (the demo's stand-in for it), not
  // word by word.
  await expect(row('h:route:P2').getByTestId('read-changes')).toContainText(/Now: “.+”/)
  await expect(row('h:route:P2').getByTestId('read-changes')).not.toContainText('What it does was')
  await expect(row('h:choice:DC3')).toHaveAttribute('data-read', 'changed')
  // Its code is no longer where it was (the choice names no code now): said by file, not by line.
  await expect(row('h:choice:DC3').getByTestId('read-changes')).toContainText('No longer points at shop/old-export.js')

  // A route: opened, then marked read, it closes to its line, its chips and its mark still in view.
  const route = row('h:route:P1')
  await route.getByTestId('show-row').first().click()
  await expect(route).toHaveAttribute('data-open', '')
  await check('h:route:P1')
  await expect(route).toHaveAttribute('data-read', 'read')
  await expect(route).toHaveAttribute('data-read-collapsed', '')
  await expect(route).not.toHaveAttribute('data-open', '')
  await expect(route.getByTestId('read-mark').first()).toHaveText('Read')
  await expect(progress()).toHaveText('1 of 12 read · 2 changed')
  await expect(unreadOn('built')).toHaveText('11')
  // Opened again, it stays read; closed, it folds back.
  await route.getByTestId('show-row').first().click()
  await expect(route).not.toHaveAttribute('data-read-collapsed', '')
  await expect(route).toHaveAttribute('data-read', 'read')
  await route.getByTestId('show-row').first().click()
  await expect(route).toHaveAttribute('data-read-collapsed', '')

  // The database, another change underneath and everything people and clients touch, each read as one.
  await check('h:db')
  await expect(row('h:db')).toHaveAttribute('data-read-collapsed', '')
  await expect(row('h:db').getByTestId('underneath-none-database')).toBeHidden()
  await check('h:also:X1')
  await expect(row('h:also:X1')).toHaveAttribute('data-read-collapsed', '')

  // A choice folds to what was chosen; why and where it is in the code hide until it is opened again.
  const choice = row('h:choice:DC2')
  await expect(choice.getByTestId('choice-why')).toBeVisible()
  await check('h:choice:DC2')
  await expect(choice).toHaveAttribute('data-read-collapsed', '')
  await expect(choice.getByTestId('choice-made')).toBeVisible()
  await expect(choice.getByTestId('choice-why')).toBeHidden()
  await choice.click({ position: { x: 40, y: 12 } })
  await expect(choice).not.toHaveAttribute('data-read-collapsed', '')
  await expect(choice.getByTestId('choice-why')).toBeVisible()

  // A changed one, read again, is read; one that did not change stays read and folded.
  await check('h:route:P2')
  await expect(row('h:route:P2')).toHaveAttribute('data-read', 'read')
  await expect(row('h:route:P2').getByTestId('read-changes')).toHaveCount(0)
  await expect(route).toHaveAttribute('data-read-collapsed', '')
  await expect(progress()).toHaveText('5 of 12 read · 1 changed')
  await expect(unreadOn('built')).toHaveText('7')

  // Next unread goes to what is left, in page order; `n` to the one after: the build's first change from the plan.
  await bar().getByTestId('next-unread').click()
  await expect(row('h:inventory')).toHaveAttribute('data-focused', 'true')
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('n')
  await expect(row('h:deviation:1')).toHaveAttribute('data-focused', 'true')
  await page.waitForTimeout(1700)
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await shoot('read-marks-built')

  // How the parts fit together: each journey, its diagrams with it, is marked read and folds to its line.
  const journey = page.locator('[data-testid=flow][data-read-key]').first()
  const jkey = (await journey.getAttribute('data-read-key'))!
  expect(jkey).toMatch(/^h:flow:/)
  await journey.getByTestId('show-row').first().click()
  await expect(journey).toHaveAttribute('data-open', '')
  await check(jkey)
  await expect(row(jkey)).toHaveAttribute('data-read', 'read')
  await expect(row(jkey)).not.toHaveAttribute('data-open', '')
  await expect(progress()).toHaveText('6 of 12 read · 1 changed')
  // A journey without a diagram (its words only) is read the same way.
  const words = page.locator('[data-testid=flow][data-read-key]').nth(2)
  await check((await words.getAttribute('data-read-key'))!)
  await expect(progress()).toHaveText('7 of 12 read · 1 changed')

  // A change from the plan folds to what the build did; why hides until it is opened again.
  const deviation = row('h:deviation:1')
  await expect(deviation.getByTestId('deviation-why')).toBeVisible()
  await check('h:deviation:1')
  await expect(deviation).toHaveAttribute('data-read-collapsed', '')
  await expect(deviation.getByTestId('deviation-summary')).toBeVisible()
  await expect(deviation.getByTestId('deviation-why')).toBeHidden()
  await expect(progress()).toHaveText('8 of 12 read · 1 changed')
  await deviation.click({ position: { x: 40, y: 12 } })
  await expect(deviation).not.toHaveAttribute('data-read-collapsed', '')
  await expect(deviation.getByTestId('deviation-why')).toBeVisible()

  // Show unread only: what is read leaves the tab until it is turned off.
  await bar().getByTestId('unread-only').getByRole('checkbox').check()
  await expect(route).toBeHidden()
  await expect(row('h:inventory')).toBeVisible()
  await bar().getByTestId('unread-only').getByRole('checkbox').uncheck()
  await expect(route).toBeVisible()

  // None of it counts in the Next panel's line.
  await expect(note).toHaveCount(0)
})

test('a review card reads its How it’s built the same way, and Next unread opens What it touches to a row folded in it', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-built').click()
  await expect(bar()).toBeVisible()
  const { total } = await (async () => {
    const m = /(\d+) of (\d+) read/.exec((await progress().textContent()) ?? '')
    return { total: Number(m?.[2]) }
  })()
  expect(total).toBeGreaterThan(1)
  await expect(unreadOn('built')).toHaveText(String(total))
  // What it touches starts folded: Next unread opens it to the first row in it.
  const fold = page.getByTestId('underneath-fold')
  await expect(fold).not.toHaveAttribute('data-open', '')
  await bar().getByTestId('next-unread').click()
  await expect(fold).toHaveAttribute('data-open', '')
  const at = page.locator('[data-built-read][data-focused=true]')
  await expect(at).toHaveAttribute('data-read', 'unread')
  const key = (await at.getAttribute('data-read-key'))!
  await check(key)
  await expect(row(key)).toHaveAttribute('data-read', 'read')
  await expect(progress()).toHaveText(`1 of ${total} read`)
  await expect(unreadOn('built')).toHaveText(String(total - 1))
  const choice = page.locator('[data-testid=build-choice][data-read-key]').first()
  await choice.getByTestId('read-mark').getByRole('checkbox').check()
  await expect(choice).toHaveAttribute('data-read-collapsed', '')
  await expect(progress()).toHaveText(`2 of ${total} read`)
  // How it's built adds nothing to the Next panel: no reading line there.
  await expect(page.getByTestId('next-note').filter({ hasText: / read · Next unread$/ })).toHaveCount(0)
})

test('a contract no route opens to is one row with its mark, open until read, folded to its line once read', async () => {
  await openCard('review', 'Search your orders')
  await page.getByTestId('tab-built').click()
  await expect(bar()).toBeVisible()
  const total = Number(/of (\d+) read/.exec((await progress().textContent()) ?? '')?.[1])
  expect(await unmarked()).toEqual([])
  const contract = row('h:contract:C2')
  await expect(page.getByTestId('touches-contracts')).toContainText('Other contracts')
  await expect(contract).toHaveAttribute('data-testid', 'touches-contract')
  await expect(contract.getByTestId('show-row').first()).toContainText('shop orders search')
  // Unread, it shows the contract as it always has; marked read, it closes to its line, its mark still in view.
  await expect(contract).toHaveAttribute('data-open', '')
  await expect(contract.getByTestId('contract')).toBeVisible()
  // In its row, the contract is its body: the row's line already says its kind and name and carries its chips.
  await expect(contract.getByTestId('contract')).toHaveAttribute('data-in-row', 'true')
  await expect(contract.getByTestId('contract-open')).toHaveCount(0)
  await check('h:contract:C2')
  await expect(contract).toHaveAttribute('data-read', 'read')
  await expect(contract).toHaveAttribute('data-read-collapsed', '')
  await expect(contract).not.toHaveAttribute('data-open', '')
  await expect(contract.getByTestId('contract')).toHaveCount(0)
  await expect(contract.getByTestId('read-mark').first()).toHaveText('Read')
  await expect(progress()).toHaveText(`1 of ${total} read`)
  await expect(unreadOn('built')).toHaveText(String(total - 1))
  // Opened again it stays read; closed, it folds back.
  await contract.getByTestId('show-row').first().click()
  await expect(contract.getByTestId('contract')).toBeVisible()
  await expect(contract).not.toHaveAttribute('data-read-collapsed', '')
  await expect(contract).toHaveAttribute('data-read', 'read')
  await contract.getByTestId('show-row').first().click()
  await expect(contract).toHaveAttribute('data-read-collapsed', '')
  // Read, it starts closed the next time the tab is drawn.
  await page.getByTestId('tab-read').click()
  await page.getByTestId('tab-built').click()
  await expect(contract).toHaveAttribute('data-read-collapsed', '')
  await expect(contract).not.toHaveAttribute('data-open', '')
})

test('a search or a link that lands on a row folded as read opens it there, still read, whatever the row', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-built').click()
  await expect(bar()).toBeVisible()
  const choice = row('h:choice:DC2')
  const fold = async () => {
    await choice.getByTestId('read-mark').getByRole('checkbox').uncheck()
    await check('h:choice:DC2')
    await expect(choice).toHaveAttribute('data-read-collapsed', '')
    await expect(choice.getByTestId('choice-why')).toBeHidden()
  }
  await fold()
  const read = (await progress().textContent())!
  // Found by its why, on the choice's own hit (not the walkthrough's chapter that says it too).
  const find = async () => {
    await page.keyboard.press('ControlOrMeta+f')
    await page.getByTestId('find-input').fill('a double click would make two files')
    await page.locator('[data-testid=find-hit][data-tab=built]').filter({ hasText: 'One export at a time per organisation' }).first().click()
    await expect(page.getByTestId('tab-built')).toHaveAttribute('aria-current', 'page')
  }
  // From another tab: ⌘F finds the choice's why, folded away; going there opens the row, and it stays read.
  await page.getByTestId('tab-decisions').click()
  await find()
  await expect(choice).not.toHaveAttribute('data-read-collapsed', '')
  await expect(choice.getByTestId('choice-why')).toBeVisible()
  await expect(choice).toHaveAttribute('data-read', 'read')
  await expect(progress()).toHaveText(read)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('find-bar')).toHaveCount(0)
  // With the tab already open, the same.
  await fold()
  await find()
  await expect(choice).not.toHaveAttribute('data-read-collapsed', '')
  await expect(choice.getByTestId('choice-why')).toBeVisible()
  await expect(choice).toHaveAttribute('data-read', 'read')
  await page.keyboard.press('Escape')

  // A row that opens to what it holds (a route, to its request and response) opens with the row, however the row is
  // opened again: here a click on the row beside its line, not on its own Show.
  const route = row('h:route:P1')
  await check('h:route:P1')
  await expect(route).toHaveAttribute('data-read-collapsed', '')
  await expect(route).not.toHaveAttribute('data-open', '')
  const box = (await route.boundingBox())!
  const line = (await route.getByTestId('show-row').first().boundingBox())!
  await route.click({ position: { x: line.x + line.width + 4 - box.x, y: line.y + line.height / 2 - box.y } })
  await expect(route).not.toHaveAttribute('data-read-collapsed', '')
  await expect(route).toHaveAttribute('data-open', '')
  await expect(route).toHaveAttribute('data-read', 'read')
  // Closed by its own Show, it folds back.
  await route.getByTestId('show-row').first().click()
  await expect(route).toHaveAttribute('data-read-collapsed', '')
  await expect(route).not.toHaveAttribute('data-open', '')
})

test('a done card shows How it’s built without marks', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('done-link').click()
  await page.getByTestId('done-list').getByTestId('done-row').filter({ hasText: 'Import members from CSV' }).click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-built').click()
  await expect(page.getByTestId('how-built')).toBeVisible()
  await expect(bar()).toHaveCount(0)
  await expect(page.locator('[data-built-read]')).toHaveCount(0)
  await expect(page.getByTestId('how-built').getByTestId('read-mark')).toHaveCount(0)
  await expect(unreadOn('built')).toHaveCount(0)
})
