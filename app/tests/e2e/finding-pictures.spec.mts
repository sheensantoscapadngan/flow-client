// Pictures on a finding of your own (design.md section 32): pasted into Add a finding, a picture is a chip, then a
// thumbnail on the finding's row that opens full size; a file that is not a picture is refused in words; the drafted
// comment shows the picture and says it is not posted, and so does the confirm before posting; removed, it is gone from
// the row and from the draft at once. The pictures here are plain coloured rectangles.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const CARD = 'Retry failed card payments'
const TASK = 'review-billing-retries'
const NOT_POSTED = 'This picture is not posted: GitHub takes no images from Flow. Only the words go up; add it on GitHub yourself afterwards.'
let app: ElectronApplication
let page: Page
let userData: string

type G = { __flowDraftEach?: boolean; __flowCommentPosts?: string[][][] }
type Point = { source?: string; note?: string; pictures?: { id: string; name: string }[] }
type F = { task: (n: string) => Promise<{ discuss?: { points: Point[] } }> }

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-finding-pictures-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  // Every comment the person raises is drafted, as `flow comments --draft-only` drafts them.
  await app.evaluate(() => {
    ;(globalThis as unknown as G).__flowDraftEach = true
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const box = () => page.getByTestId('add-finding-text')
const form = () => page.getByTestId('add-finding')
const mine = () => page.getByTestId('findings-list').getByTestId('finding-row').filter({ hasText: 'The retry count stays at 0' })
const posts = () => app.evaluate(() => (globalThis as unknown as G).__flowCommentPosts ?? [])

/** Pastes a file into Add a finding: a PNG that is one plain rectangle, or a text file. */
const paste = (kind: 'picture' | 'text') =>
  box().evaluate(async (el, k) => {
    const dt = new DataTransfer()
    if (k === 'text') dt.items.add(new File(['notes'], 'notes.txt', { type: 'text/plain' }))
    else {
      const c = document.createElement('canvas')
      c.width = 640
      c.height = 360
      const g = c.getContext('2d')!
      g.fillStyle = '#3b82f6'
      g.fillRect(0, 0, 640, 360)
      const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'))
      dt.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    }
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, kind)

test('a pasted picture is a chip in Add a finding; a file that is not a picture is refused in words', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).click()
  await page.getByTestId('tab-decisions').click()
  await box().click()
  await paste('picture')
  const chip = form().getByTestId('attachment-chip')
  await expect(chip).toHaveCount(1)
  await expect(chip).toHaveAttribute('data-state', 'ready')
  await expect(chip.locator('img')).toBeVisible()
  await expect(form().getByTestId('add-finding-pictures-note')).toHaveText(`Flow reads the picture with your words. ${NOT_POSTED}`)

  // Not a picture: refused before anything is uploaded, with why and what to do; the finding does not go with it.
  await paste('text')
  await expect(chip).toHaveCount(2)
  await expect(chip.nth(1)).toHaveAttribute('data-state', 'failed')
  const note = form().getByTestId('add-finding-note')
  await expect(note).toHaveText('notes.txt is not a picture. A finding takes pictures only: PNG, JPEG, GIF or WebP. Remove it to add the finding.')
  await box().fill('The retry count stays at 0 after a failed payment')
  await box().press('Enter')
  await expect(note).toBeVisible()
  await expect(mine()).toHaveCount(0)
  await chip.nth(1).getByTestId('attachment-remove').click()
  await expect(chip).toHaveCount(1)
  await expect(note).toHaveCount(0)

  // Removing the picture and pasting it again works as in the chat.
  await chip.getByTestId('attachment-remove').click()
  await expect(chip).toHaveCount(0)
  await paste('picture')
  await expect(chip).toHaveAttribute('data-state', 'ready')
})

test('added, the finding’s row shows the thumbnail, which opens full size', async () => {
  await box().press('Enter')
  await expect(mine()).toHaveAttribute('data-source', 'own')
  await expect(box()).toHaveValue('')
  await expect(form().getByTestId('attachment-chip')).toHaveCount(0)
  const thumb = mine().getByTestId('finding-pictures').getByTestId('picture')
  await expect(thumb).toHaveCount(1)
  await expect(thumb.locator('img')).toBeVisible()
  // The picture went with the words to the engine.
  const points = await app.evaluate(async (_e, name) => {
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    return (await f.task(name)).discuss?.points ?? []
  }, TASK)
  const own = points.filter((p) => p.source === 'own')
  expect(own).toHaveLength(1)
  expect(own[0].pictures).toHaveLength(1)
  expect(own[0].pictures![0].name).toMatch(/^Screenshot .*\.png$/)

  await thumb.getByRole('button', { name: /^Open Screenshot/ }).click()
  await expect(page.getByTestId('viewer-close')).toBeVisible()
  await page.getByTestId('viewer-close').click()
  await expect(page.getByTestId('viewer-close')).toHaveCount(0)

  // Opened, the detail shows it larger, and says what it is for.
  await mine().getByTestId('finding-open').click()
  const detail = mine().getByTestId('finding-detail-pictures')
  await expect(detail.getByTestId('picture')).toHaveCount(1)
  await expect(detail.getByTestId('finding-pictures-note')).toHaveText(`Flow reads this picture with your words. ${NOT_POSTED}`)
})

test('the drafted comment shows the picture and says it is not posted; so does the confirm before posting', async () => {
  await page.getByTestId('tab-comments').click()
  const draft = page.getByTestId('comments').getByTestId('draft').filter({ hasText: 'The retry count stays at 0' })
  await expect(draft).toHaveCount(1)
  await expect(draft.getByTestId('draft-pictures').getByTestId('draft-picture')).toHaveCount(1)
  await expect(draft.getByTestId('draft-pictures-not-posted')).toHaveText(NOT_POSTED)
  await draft.getByTestId('draft-pick').check()
  await page.getByTestId('post-picked').click()
  const ask = page.getByTestId('post-picked-confirm')
  await expect(ask).toContainText('Post 1 comment to the PR?')
  await expect(ask.getByTestId('post-picked-pictures')).toHaveText(NOT_POSTED)
  // Cancelled: nothing went up.
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(ask).toHaveCount(0)
  expect(await posts()).toEqual([])
  await draft.getByTestId('draft-pick').uncheck()
})

test('removed while the finding is a draft, the picture is gone from the row and the draft at once', async () => {
  await page.getByTestId('tab-decisions').click()
  const toggle = page.getByTestId('findings-comments-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  if ((await mine().getByTestId('finding-open').getAttribute('aria-expanded')) === 'false') await mine().getByTestId('finding-open').click()
  const detail = mine().getByTestId('finding-detail-pictures')
  await detail.getByTestId('picture').hover()
  await detail.getByTestId('picture-remove').click()
  await expect(mine().getByTestId('picture')).toHaveCount(0)
  await expect(mine().getByTestId('finding-detail-pictures')).toHaveCount(0)
  await page.getByTestId('tab-comments').click()
  const draft = page.getByTestId('comments').getByTestId('draft').filter({ hasText: 'The retry count stays at 0' })
  await expect(draft).toHaveCount(1)
  await expect(draft.getByTestId('draft-pictures')).toHaveCount(0)
  await expect(draft.getByTestId('draft-pictures-not-posted')).toHaveCount(0)
})
