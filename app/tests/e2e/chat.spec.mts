// The chat (design.md section 12) on the demo data's stand-in engine: a pasted screenshot goes from a chip to the
// agent as an image block and shows as a thumbnail; messages typed during a turn queue up and go out in order; Stop
// (Esc) ends a turn and the next message carries on. Shots in dark and light.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'chat')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-'))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4' } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 820 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The same view in dark and in light, at 1100 and 1440 wide. */
async function shot(name: string) {
  for (const width of [1100, 1440]) {
    await page.setViewportSize({ width, height: 820 })
    for (const theme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, t) => {
        nativeTheme.themeSource = t
      }, theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
    }
  }
  await page.setViewportSize({ width: 1100, height: 820 })
}

/** The page's own chat: only the transcript scrolls, and the box sits at the bottom of the window. */
async function pinned() {
  const r = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    const box = document.querySelector('[data-testid=composer]')!
    return { pageScrolls: c.scrollHeight > c.clientHeight + 1, gap: innerHeight - box.getBoundingClientRect().bottom }
  })
  expect(r.pageScrolls).toBe(false)
  expect(r.gap).toBeGreaterThanOrEqual(8)
  expect(r.gap).toBeLessThanOrEqual(32)
}

const box = () => page.getByTestId('composer-input')
const turns = () => page.getByTestId('turn')
const sent = () => app.evaluate(() => (globalThis as unknown as { __flowFixtures: { sent: { session: string; message: any }[] } }).__flowFixtures.sent)

/** Pastes a PNG of the given size into the box, the way a screenshot is pasted. */
const pasteImage = (width: number, height: number) =>
  box().evaluate(async (el, [w, h]) => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')!
    g.fillStyle = '#3b82f6'
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#fafafa'
    g.fillRect(w * 0.1, h * 0.3, w * 0.5, h * 0.12)
    const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, [width, height])

test('open the planning chat', async () => {
  await page.getByText('Show an empty state on the invoices page').click()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
  // No Done in the top bar; the header still says where the change is and what to do next (design.md section 24);
  // the chat takes the rest of the window.
  await expect(page.getByTestId('top-bar').getByTestId('chat-done')).toHaveCount(0)
  await expect(page.getByTestId('stepper').locator('[data-step=planning]')).toHaveAttribute('data-status', 'needs')
  await expect(page.getByTestId('next')).toBeVisible()
  await pinned()
  await shot('1-empty')
})

test('a pasted screenshot: a chip, then sent as an image block, then a thumbnail that opens full size', async () => {
  await box().click()
  await pasteImage(3136, 1200)
  const chip = page.getByTestId('attachment-chip')
  await expect(chip).toHaveCount(1)
  await expect(chip).toHaveAttribute('data-state', 'ready')
  await expect(chip.locator('img')).toBeVisible()
  // Remove works, and a second paste is a chip again.
  await chip.hover()
  await page.getByTestId('attachment-remove').click()
  await expect(chip).toHaveCount(0)
  await pasteImage(3136, 1200)
  await expect(chip).toHaveAttribute('data-state', 'ready')
  await box().fill('The empty state looks like this today. Match the other empty states.')
  await shot('2-attached')
  await box().press('Enter')

  // Sent: the box is empty again, the message shows its thumbnail, and Claude got the picture itself.
  await expect(chip).toHaveCount(0)
  await expect(box()).toHaveValue('')
  const msg = page.getByTestId('user-message').last()
  await expect(msg).toContainText('Match the other empty states.')
  await expect(msg.getByTestId('sent-image')).toBeVisible()
  const got = await sent()
  expect(got).toHaveLength(1)
  const blocks = got[0].message.message.content
  expect(blocks.map((b: { type: string }) => b.type)).toEqual(['image', 'text'])
  expect(blocks[0].source.media_type).toBe('image/png')
  expect(blocks[1].text).toBe('The empty state looks like this today. Match the other empty states.')
  // Scaled in the app to 1568px on the long edge before it left: the PNG's own header says so.
  const png = Buffer.from(blocks[0].source.data, 'base64')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1568, 600])

  // While Claude works: a live line; then the work folds into one row with the answer under it.
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('work-row').last()).toHaveText(/^Worked for \ds · read 1 file, ran 2 commands$/)
  await expect(page.getByTestId('answer').last()).toContainText('TypeError')
  await expect(page.getByTestId('plan-updated')).toBeVisible()
  await shot('3-sent')
  await page.getByTestId('work-row').last().click()
  await expect(page.getByTestId('tool')).toHaveCount(3)
  await shot('4-work-open')
  await page.getByTestId('work-row').last().click()

  // The thumbnail opens full size; Esc closes it.
  await msg.getByTestId('sent-image').click()
  await expect(page.getByTestId('lightbox')).toBeVisible()
  await shot('5-full-size')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('lightbox')).toHaveCount(0)

  // Copy takes the answer.
  await page.getByTestId('answer').last().hover()
  await turns().last().locator('[data-from=assistant]').getByTestId('copy').click()
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('TypeError')

  // "Plan updated" opens the plan.
  await page.getByTestId('plan-updated').click()
  await expect(page.getByTestId('plan-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-sheet')).toHaveCount(0)
})

test('messages typed while Claude works queue up and go out in order', async () => {
  await box().fill('Run the whole suite')
  await box().press('Enter')
  await expect(page.getByTestId('stop-turn')).toBeVisible()
  await expect(page.getByTestId('work-row').last()).toHaveText('Run the test suite…')
  await box().fill('Then check the empty state copy')
  await box().press('Enter')
  await box().fill('And the dark theme')
  await page.getByTestId('send').click()
  await expect(page.getByTestId('queued')).toHaveCount(2)
  await expect(page.getByTestId('queued').first()).toContainText('Then check the empty state copy')
  await pinned()
  await shot('6-queued')
  await expect(page.getByTestId('queued')).toHaveCount(0, { timeout: 20_000 })
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  const said = await page.getByTestId('user-message').allTextContents()
  expect(said.slice(-3).map((t) => t.replace(/\d{1,2}:\d{2}.*$/, '').trim())).toEqual(['Run the whole suite', 'Then check the empty state copy', 'And the dark theme'])
})

test('Stop (Esc) ends the turn; the next message carries on', async () => {
  await box().fill('Run the whole suite')
  await box().press('Enter')
  await expect(page.getByTestId('work-row').last()).toHaveText('Run the test suite…')
  await shot('7-working')
  // A message queued behind the stopped turn comes back to the box instead of going out.
  await box().fill('Then the integration tests')
  await box().press('Enter')
  await expect(page.getByTestId('queued')).toHaveCount(1)
  await box().press('Escape')
  await expect(turns().last()).toHaveAttribute('data-state', 'stopped', { timeout: 10_000 })
  await expect(page.getByTestId('work-row').last()).toHaveText(/ · stopped$/)
  await expect(page.getByTestId('queued')).toHaveCount(0)
  await expect(box()).toHaveValue('Then the integration tests')
  await expect(page.getByTestId('stop-turn')).toHaveCount(0)
  await expect(page.getByTestId('chat-error')).toHaveCount(0)
  await shot('8-stopped')
  await box().fill('Go on, but only the unit tests')
  await page.getByTestId('send').click()
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('answer').last()).toContainText('TypeError')
})

test('edits show as diffs inside the work', async () => {
  await box().fill('Fix it with a guard for empty lists')
  await box().press('Enter')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  const row = page.getByTestId('work-row').last()
  await expect(row).toHaveText(/^Worked for 12s · read 1 file, searched once, ran 1 command, edited 2 files$/)
  await row.click()
  await turns().last().getByTestId('tool').filter({ hasText: 'Edited average.js' }).click()
  await expect(turns().last().getByTestId('diff').first()).toContainText('xs.length ? xs.reduce')
  await turns().last().getByTestId('diff').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('10-diff')
  await row.click()
  // Decision and scenario IDs the card knows are links to their panels, shown by name: the reply says "Q1" and "T1",
  // the person reads the question and the test, the whole question in the tooltip (shared/chatrefs.ts).
  const answer = page.getByTestId('answer').last()
  await expect(answer.locator('[data-testid=chat-ref][data-ref=Q1]')).toBeVisible()
  await expect(answer.locator('[data-testid=chat-ref][data-ref=Q1]')).toHaveText('Round')
  await expect(answer.locator('[data-testid=chat-ref][data-ref=Q1]')).toHaveAttribute('title', 'Round?')
  await expect(answer.locator('[data-testid=chat-ref][data-ref=T1]')).toHaveText('average')
  expect(await answer.textContent()).not.toMatch(/\b(Q1|T1)\b/)
  // A name reads as words in the sentence, not as code.
  expect(await answer.locator('[data-testid=chat-ref][data-ref=Q1]').evaluate((el) => getComputedStyle(el).fontFamily))
    .toBe(await answer.evaluate((el) => getComputedStyle(el).fontFamily))
  await answer.locator('[data-testid=chat-ref][data-ref=Q1]').scrollIntoViewIfNeeded()
  await shot('11-named-ids')
  await answer.locator('[data-testid=chat-ref][data-ref=Q1]').click()
  await expect(page.getByTestId('tab-decisions')).toHaveClass(/on|active|selected/)
  await page.getByTestId('tab-conversation').click()
})

test('scrolled up, a pill jumps back to the latest', async () => {
  await page.getByTestId('turn').first().hover()
  await page.mouse.wheel(0, -4000)
  await expect(page.getByTestId('jump-latest')).toBeVisible()
  // The pill floats just above the box, not over the middle of the transcript.
  const [pill, input] = await Promise.all([page.getByTestId('jump-latest').boundingBox(), box().boundingBox()])
  expect(input!.y - (pill!.y + pill!.height)).toBeLessThan(80)
  await shot('9-jump')
  await page.getByTestId('jump-latest').click()
  await expect(page.getByTestId('jump-latest')).toHaveCount(0)
})

test('what is typed stays when you switch tabs and come back', async () => {
  await box().fill('Half a thought about the empty state')
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('tab-conversation').click()
  await expect(box()).toHaveValue('Half a thought about the empty state')
  await box().fill('')
})
