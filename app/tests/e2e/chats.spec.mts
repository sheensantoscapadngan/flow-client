// Chats (design.md section 37) on the demo data's stand-in engine (src/main/fixtures-chats.ts): Chat beside Build and
// Review, where a new chat about a repository talks an idea through, proposes what to build, and Build this makes the
// card and opens it, the chat then saying what it is building; closing, reopening and deleting a chat; and more than
// one chat on a card, kept across a reload, and closed again, every one alike (Plan and a review's own chat too).
// Views go to docs/ux/chats-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole, whole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chats-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chats-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** Nothing on the page scrolls sideways. */
async function noSideways() {
  const wide = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return c.scrollWidth - c.clientWidth
  })
  expect(wide).toBeLessThanOrEqual(1)
}

const box = () => page.getByTestId('composer-input')
const rows = () => page.getByTestId('repo-chat-row')

test('Chat sits beside Build and Review, and ⌘3 opens it with the chats there', async () => {
  const nav = page.locator('nav').getByRole('button')
  await expect(page.getByTestId('nav-chat')).toBeVisible()
  await expect(nav.nth(0)).toHaveAttribute('data-testid', 'nav-build')
  await expect(nav.nth(1)).toHaveAttribute('data-testid', 'nav-review')
  await expect(nav.nth(2)).toHaveAttribute('data-testid', 'nav-chat')
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByTestId('chats-page')).toBeVisible()
  await expect(page.getByTestId('nav-chat')).toHaveAttribute('aria-current', 'page')
  // The newest open chat is open: its repositories, the change it is building, and what it proposes.
  await expect(rows()).toHaveCount(2)
  await expect(page.getByTestId('repo-chat-closed')).toHaveText('Closed (1)')
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('Could people download their invoices as PDFs?')
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Download invoices as PDF')
  await expect(page.getByTestId('turn')).toHaveCount(2)
  await noSideways()
  await shot('page')
  await rows().filter({ hasText: 'Empty states across the billing pages' }).click()
  await expect(page.getByTestId('chat-building')).toHaveText('Building: Show an empty state on the invoices page')
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/app', 'acme/api'])
  // At the window's narrowest, the list and the chat still fit side by side.
  await narrow(async () => {
    await noSideways()
    await expect(page.getByTestId('repo-chat-list')).toBeVisible()
    await expect(box()).toBeVisible()
  })
})

/** The window at its narrowest (main/index.ts minWidth), then back. */
async function narrow(check: () => Promise<void>) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 820))
  await page.setViewportSize({ width: 980, height: 820 })
  try {
    await check()
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.setViewportSize({ width: 1280, height: 820 })
  }
}

test('a new chat with no repository: talk, Build this asks where, and the card opens in Build (flow#7)', async () => {
  await page.getByTestId('repo-chat-new').click()
  const dialog = page.getByTestId('new-chat')
  await expect(dialog).toBeVisible()
  // Nothing is picked for the person: a chat may start before they know which repository it is about.
  await expect(page.getByTestId('chat-repo-value')).toHaveCount(0)
  await expect(page.getByTestId('chat-start')).toBeEnabled()
  await shot('new')
  await page.getByTestId('chat-start').click()
  await expect(dialog).toHaveCount(0)
  // The chat opens with the box ready to type in, and says what it is for; a repository can be added any time.
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('New chat')
  await expect(page.getByTestId('repo-chat-repo')).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-add-repo')).toHaveText('Add a repository')
  await expect(box()).toBeFocused()
  await expect(page.getByTestId('chat')).toContainText('Talk through an idea, ask how something works, or explore before you build.')
  await page.keyboard.type('Could we let people archive old projects from the sidebar?')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  // Titled by its first message; nothing to build yet.
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('Could we let people archive old projects from the sidebar?')
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await box().fill("Let's build it: an Archive action in each project's menu.")
  await box().press('Enter')
  await expect(page.getByTestId('chat-ready')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Let people archive old projects from the sidebar')
  await noSideways()
  await shot('ready')

  // Build this: the brief, editable, and the base branch; Start building makes the card and opens it.
  await page.getByTestId('chat-ready-build').click()
  await expect(page.getByTestId('build-sheet')).toBeVisible()
  // No repository yet: Build this asks where, the one used last first.
  await expect(page.getByTestId('build-repo-pick-value')).toHaveText('acme/app')
  await expect(page.getByTestId('build-title')).toHaveValue('Let people archive old projects from the sidebar')
  await expect(page.getByTestId('build-notes')).toHaveValue(/Archive action/)
  await expect(page.getByTestId('build-base-value')).toHaveText('main')
  await page.getByTestId('build-title').fill('Archive old projects from the sidebar')
  await shot('build')
  await page.getByTestId('build-start').click()
  // New change's own progress, then the card in Build, its chat open.
  await expect(page.getByTestId('crumb')).toHaveText('Archive old projects from the sidebar', { timeout: 20_000 })
  await expect(page.getByTestId('nav-build')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')

  // Back in Chat, it says what it is building, and that opens the card.
  await page.getByTestId('nav-chat').click()
  const row = rows().filter({ hasText: 'Could we let people archive old projects' })
  await row.click()
  await expect(row.getByTestId('repo-chat-row-building')).toHaveText('Building: Archive old projects from the sidebar')
  await expect(page.getByTestId('chat-building')).toHaveText('Building: Archive old projects from the sidebar')
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/app'])
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await shot('building')
  await page.getByTestId('chat-building').click()
  await expect(page.getByTestId('crumb')).toHaveText('Archive old projects from the sidebar')
})

test('a repository is added to a chat later, from its header', async () => {
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-new').click()
  // With no other machine there is nothing to pick: New chat says nothing of where it runs, and no chat names a machine.
  await expect(page.getByTestId('new-chat')).toBeVisible()
  await expect(page.getByTestId('chat-on')).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-row-machine')).toHaveCount(0)
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('New chat')
  await expect(page.getByTestId('repo-chat-machine')).toHaveCount(0)
  await page.getByTestId('repo-chat-add-repo').click()
  await expect(page.getByTestId('chat-add-repo')).toBeVisible()
  await expect(page.getByTestId('chat-add-repo-pick-value')).toHaveText('acme/app')
  await page.getByTestId('chat-add-repo-save').click()
  await expect(page.getByTestId('chat-add-repo')).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/app'])
  await expect(page.getByTestId('repo-chat-add-repo')).toHaveText('Add')
})

test('Not yet sets a change aside, and Build this at the top still offers it', async () => {
  await page.getByTestId('nav-chat').click()
  await rows().filter({ hasText: 'Could people download their invoices' }).click()
  await page.getByTestId('chat-not-yet').click()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  // The header's Build this offers the change that was set aside, with the words the chat settled.
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-title')).toHaveValue('Download invoices as PDF', { timeout: 10_000 })
  // The base branch is the sheet's last row: its list opens over the sheet, whole, and a click in it picks.
  await page.getByTestId('build-base-button').click()
  await whole(page.getByTestId('build-base'))
  await shot('build-base')
  await page.getByTestId('build-base-option').last().click()
  await expect(page.getByTestId('build-base-list')).toHaveCount(0)
  await expect(page.getByTestId('build-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('build-sheet')).toHaveCount(0)
})

test('close, reopen and delete a chat', async () => {
  await rows().filter({ hasText: 'Could people download their invoices' }).click()
  await page.getByTestId('more').click()
  await page.getByTestId('repo-chat-close').click()
  await expect(page.getByTestId('repo-chat-closed')).toHaveText('Closed (2)')
  // A closed chat reads as it was, with Reopen; its box stays, and says sending reopens it.
  await expect(page.getByTestId('chat-closed')).toHaveText('This chat is closed. Sending a message reopens it.')
  await expect(box()).toBeEnabled()
  await page.getByTestId('repo-chat-reopen').click()
  await expect(page.getByTestId('repo-chat-closed')).toHaveText('Closed (1)')
  await expect(page.getByTestId('chat-closed')).toHaveCount(0)
  await expect(box()).toBeVisible()

  // Closed again, a message sent there reopens it and is answered: never turned away.
  await page.getByTestId('more').click()
  await page.getByTestId('repo-chat-close').click()
  await expect(page.getByTestId('repo-chat-closed')).toHaveText('Closed (2)')
  await box().fill('Could the PDF carry the company logo?')
  await box().press('Enter')
  await expect(page.getByTestId('user-message').last()).toContainText('Could the PDF carry the company logo?')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('repo-chat-closed')).toHaveText('Closed (1)', { timeout: 10_000 })
  await expect(page.getByTestId('chat-closed')).toHaveCount(0)

  // Delete asks first, in the app's own dialog; Cancel keeps it.
  await page.getByTestId('repo-chat-closed').click()
  await rows().filter({ hasText: 'A weekly digest email?' }).click()
  await page.getByTestId('more').click()
  await page.getByTestId('repo-chat-delete').click()
  await expect(page.getByTestId('repo-chat-delete-confirm')).toBeVisible()
  await shot('delete')
  await page.getByTestId('repo-chat-delete-confirm-ok').click()
  await expect(page.getByTestId('repo-chat-closed')).toHaveCount(0)
  await expect(rows().filter({ hasText: 'A weekly digest email?' })).toHaveCount(0)
})

test('⌘K offers New chat and each open chat', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('billing')
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Empty states across the billing pages' })).toBeVisible()
  await page.getByTestId('palette-input').fill('new chat')
  await page.getByTestId('palette-item').filter({ hasText: 'New chat' }).first().click()
  await expect(page.getByTestId('new-chat')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('new-chat')).toHaveCount(0)
})

// ------------------------------------------------------------------------------------------------ on a card

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat-strip')).toBeVisible()
}

const chips = () => page.getByTestId('chat-chip')
const chip = (id: string) => page.locator(`[data-testid=chat-chip][data-id="${id}"]`)
const closedItem = (id: string) => page.locator(`[data-testid=chat-closed-item][data-id="${id}"]`)

test("a card's chats: Plan while it plans, + New chat, a turn in it, back to Plan, and a reload keeps them", async () => {
  await openCard('Add retries to webhook delivery')
  // No Main chat: the plan's conversation is the chat named Plan, and it is the one shown.
  await expect(page.getByTestId('chat-strip')).not.toContainText('Main')
  await expect(chips()).toHaveCount(1)
  await expect(chip('plan')).toHaveText('Plan')
  await expect(chip('plan')).toHaveAttribute('data-active', 'true')
  await page.getByTestId('chat-new').click()
  await expect(chips()).toHaveCount(2)
  await expect(chips().last()).toHaveAttribute('data-active', 'true')
  // While the plan is open, a chat answers questions and leaves the plan to the Plan chat; there is no Done here.
  await expect(page.getByTestId('chat')).toContainText('the plan itself changes in the Plan chat')
  await expect(page.getByTestId('chat-done')).toHaveCount(0)
  await expect(box()).toBeFocused()
  await page.keyboard.type('How are failed deliveries logged today?')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('answer').last()).toContainText('Plan')
  await expect(chips().last().getByTestId('chat-chip-title')).toHaveText('How are failed deliveries logged today?', { timeout: 5_000 })
  await noSideways()
  await shot('card')
  await narrow(noSideways)

  // Plan is the plan's conversation as it was.
  await chip('plan').getByRole('button').first().click()
  await expect(page.getByTestId('chat')).not.toContainText('How are failed deliveries logged today?')

  // Renamed in place: a double-click on its chip.
  await chips().last().getByRole('button').first().dblclick()
  await page.getByTestId('chat-title-input').fill('Failed deliveries')
  await page.getByTestId('chat-title-input').press('Enter')
  await expect(chips().last().getByTestId('chat-chip-title')).toHaveText('Failed deliveries')
  await chips().last().getByRole('button').first().click()

  // A reload keeps the chats and the one that was open.
  await page.reload()
  await page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).locator('.tile-title').click()
  await page.getByTestId('tab-conversation').click()
  await expect(chips().last().getByTestId('chat-chip-title')).toHaveText('Failed deliveries')
  await expect(chips().last()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('user-message')).toContainText('How are failed deliveries logged today?')

  // Plan closes as any chat does: ⋯ › Close, then under Closed, and reopened from there as it was.
  await chip('plan').getByRole('button').first().click()
  await page.getByTestId('chat-more').click()
  await expect(page.getByTestId('chat-rename')).toHaveCount(0)
  await page.getByTestId('chat-close-menu').click()
  await expect(chip('plan')).toHaveCount(0)
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await page.getByTestId('chat-closed-menu').click()
  await expect(closedItem('plan')).toContainText('Reopen')
  await expectWhole(page.getByRole('menu'))
  await closedItem('plan').click()
  await expect(chips().first()).toHaveAttribute('data-id', 'plan')
  await expect(chip('plan')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('chat')).not.toContainText('How are failed deliveries logged today?')
})

test("once approved, Plan is closed to read; closing the last chat leaves the box, and sending starts a chat with Done discussing", async () => {
  await openCard('Export members as CSV')
  // Its own chats: one open, one closed, and Plan to read.
  await expect(chips()).toHaveCount(1)
  await expect(page.getByTestId('chat-strip')).not.toContainText('Main')
  await expect(page.getByTestId('chat-closed-menu')).toHaveText('Closed (2)')
  await chips().first().getByRole('button').first().click()
  await expect(page.getByTestId('chat')).toContainText('streams rows as it reads them')
  await shot('card-after-approval')

  // Plan, from Closed: read, with no box.
  await page.getByTestId('chat-closed-menu').click()
  await expect(page.locator('[data-testid=chat-closed-item][data-id=plan]')).toContainText('Read')
  await page.locator('[data-testid=chat-closed-item][data-id=plan]').click()
  await expect(chip('plan')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('chat-closed')).toContainText('The plan is approved')
  await expect(box()).toHaveCount(0)

  // Closing the last open chat leaves the box alone, and it says sending starts a chat.
  await chips().first().getByRole('button').first().click()
  await chips().first().getByTestId('chat-close').click()
  await expect(chips()).toHaveCount(0)
  await expect(page.getByTestId('chat')).toContainText('Sending starts a chat')
  await expect(page.getByTestId('chat-closed-menu')).toHaveText('Closed (3)')
  // Sending starts one: the message shows at once, and the new chat takes it.
  await box().fill('Can the export include the member’s role?')
  await box().press('Enter')
  await expect(page.getByTestId('user-message').last()).toContainText('Can the export include the member’s role?')
  await expect(chips()).toHaveCount(1, { timeout: 10_000 })
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(chips().first().getByTestId('chat-chip-title')).toHaveText('Can the export include the member’s role?', { timeout: 5_000 })
  // A chat that may edit has its own Done discussing (79.9: there is no Main that alone had it).
  await expect(page.getByTestId('chat-done')).toHaveText('Done discussing', { timeout: 15_000 })
  await page.getByTestId('chat-done').click()
  await expect(page.getByTestId('chat')).toContainText('The fixes check out', { timeout: 10_000 })

  // A closed chat of its own is reopened from Closed.
  await page.getByTestId('chat-closed-menu').click()
  await page.getByTestId('chat-closed-item').filter({ hasText: 'Column order in the file' }).click()
  await expect(chips()).toHaveCount(2)
  await expect(chips().filter({ hasText: 'Column order in the file' })).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('chat')).toContainText('Name, email, then joined')
})

test("while a card's new chat is being made, what is typed next goes to it, and after Stop it takes the next message", async () => {
  const net = (o: object) => app.evaluate((_e, v) => void ((globalThis as { __flowNet?: object }).__flowNet = v), o)
  const closeAll = async () => {
    while (await chips().count()) {
      const n = await chips().count()
      await chips().first().getByRole('button').first().click()
      await chips().first().getByTestId('chat-close').click()
      await expect(chips()).toHaveCount(n - 1)
    }
  }
  await closeAll()
  await net({ 'intent:chat.new': { delay: 800, times: 1 } })
  await box().fill('Who may export?')
  await box().press('Enter')
  await expect(box()).toHaveValue('')
  await box().fill('And since when?')
  await expect(chips()).toHaveCount(1)
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(box()).toHaveValue('And since when?')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await box().fill('')
  await closeAll()
  await expect(box()).toHaveValue('')
  // What is typed there goes along to a chat of their own making too.
  await box().fill('And until when?')
  await page.getByTestId('chat-new').click()
  await expect(chips()).toHaveCount(1)
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(box()).toHaveValue('And until when?')
  await box().fill('')
  await closeAll()

  // On a card that remembers no chat, as one whose plan was just approved: the box is there because there is none.
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await openCard('Export members as CSV')
  await expect(chips()).toHaveCount(0)
  await net({ 'intent:chat.new': { delay: 800, times: 1 } })
  await box().fill('Is it logged?')
  await box().press('Enter')
  await page.getByTestId('stop-turn').click()
  await expect(box()).toHaveValue('Is it logged?')
  await expect(chips()).toHaveCount(1)
  await expect(chips().first()).toHaveAttribute('data-active', 'false')
  await box().press('Enter')
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('user-message')).toHaveText([/Is it logged\?/])
  await expect(chips()).toHaveCount(1)
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })

  // Or they open that chat themselves: the question is in its box.
  await closeAll()
  await net({ 'intent:chat.new': { delay: 800, times: 1 } })
  await box().fill('By whom?')
  await box().press('Enter')
  await page.getByTestId('stop-turn').click()
  await expect(box()).toHaveValue('By whom?')
  await expect(chips()).toHaveCount(1)
  await chips().first().getByRole('button').first().click()
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(box()).toHaveValue('By whom?')
  await box().fill('')

  // Sent there by a button elsewhere on the card, with more typed before the chat is made: one chat for both.
  await closeAll()
  await net({ 'intent:chat.new': { delay: 1500, times: 1 } })
  await page.getByTestId('tab-behaviour').click()
  await page.getByRole('button', { name: 'Prove it' }).first().click()
  await expect(page.getByTestId('user-message')).toContainText('Nothing proves this yet')
  await box().fill('On both plans?')
  await box().press('Enter')
  await expect(page.getByTestId('user-message')).toHaveText([/Nothing proves this yet/, /On both plans\?/], { timeout: 20_000 })
  await expect(chips()).toHaveCount(1)
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
})

test("an old card's Main turns are its Earlier discussion, to read", async () => {
  await openCard('Show reports in the viewer’s timezone')
  await page.getByTestId('chat-closed-menu').click()
  await page.locator('[data-testid=chat-closed-item][data-id=earlier]').click()
  await expect(chip('earlier')).toHaveText('Earlier discussion')
  // What the person typed there, and not Flow's own fixes (those are What Flow did).
  await expect(page.getByTestId('user-message')).toHaveCount(1)
  await expect(page.getByTestId('user-message')).toContainText('Does the weekly report still start on Monday')
  await expect(page.getByTestId('chat')).not.toContainText('Make the fixes I decided now')
  await expect(box()).toHaveCount(0)
})

test("a review card's own chat is its first chat, titled by its first message, and closes and reopens as any chat", async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await page.getByTestId('tab-conversation').click()
  await expect(chips()).toHaveCount(2)
  await expect(page.getByTestId('chat-strip')).not.toContainText('Main')
  await expect(chips().first()).toHaveAttribute('data-id', 'review')
  // Its first message titles it.
  await chip('review').getByRole('button').first().click()
  await box().fill('Why is the average rounded down?')
  await box().press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(chip('review').getByTestId('chat-chip-title')).toHaveText('Why is the average rounded down?', { timeout: 5_000 })

  // Like the chat beside it, it has ×: closed, it waits under Closed and the next chat shows.
  await chips().last().hover()
  await expect(chips().last().getByTestId('chat-close')).toBeVisible()
  await chip('review').hover()
  await chip('review').getByTestId('chat-close').click()
  await expect(chip('review')).toHaveCount(0)
  await expect(page.getByTestId('chat-closed-menu')).toHaveText('Closed (1)')
  await expect(chips().first()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('chat')).toContainText('It answers 0')
  // Reopened from Closed, first again, its conversation as it was.
  await page.getByTestId('chat-closed-menu').click()
  await expect(closedItem('review')).toContainText('Reopen')
  await closedItem('review').click()
  await expect(chips().first()).toHaveAttribute('data-id', 'review')
  await expect(chip('review')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('user-message').first()).toContainText('Why is the average rounded down?')

  // ⋯ › Close too; with the other chat closed as well, the box alone, where sending starts a chat.
  await page.getByTestId('chat-more').click()
  await page.getByTestId('chat-close-menu').click()
  await chips().first().getByTestId('chat-close').click()
  await expect(chips()).toHaveCount(0)
  await expect(page.getByTestId('chat-closed-menu')).toHaveText('Closed (2)')
  await expect(page.getByTestId('chat')).toContainText('Sending starts a chat')
  await page.getByTestId('chat-closed-menu').click()
  await closedItem('review').click()
  await expect(chip('review')).toHaveAttribute('data-active', 'true')
  await page.getByTestId('chat-new').click()
  await expect(page.getByTestId('chat')).toContainText('it changes nothing')
  await expect(chips()).toHaveCount(2)
})
