// The plan sheet (Read the plan, in ⋯) at the issue's window width: it opens at half the window, its text wraps with
// no sideways scroll, its left edge drags it wider (by pointer and by keyboard), a double-click puts it back at half,
// and the width chosen is kept when it opens again. Screenshots go to FLOW_APP_SHOTS/plan-sheet.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'plan-sheet')
const WIDTH = 1158
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-sheet-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: WIDTH, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const sheet = () => page.getByTestId('plan-sheet')
const handle = () => sheet().getByTestId('sheet-resize')
const width = async () => (await sheet().boundingBox())!.width

async function openPlan() {
  await page.getByTestId('more').click()
  await page.getByTestId('read-plan').click()
  await expect(sheet()).toBeVisible()
}

test('the plan opens at half the window, wraps its text, and drags wider by its left edge', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.evaluate(() => localStorage.clear())
  await openPlan()

  // Half the window, not a narrow strip.
  expect(Math.abs((await width()) - WIDTH / 2)).toBeLessThan(2)

  // The whole plan, with its long code line: nothing in the sheet scrolls sideways but the code block itself. A real
  // plan names long paths with no place to break (the issue's sideways scrollbar): one goes in the plan's text and
  // one in a line of the panel's own, as a question or a review finding would put it.
  await sheet().getByTestId('file-doc').first().click()
  await expect(sheet().locator('.md pre').first()).toBeVisible()
  await sheet().evaluate((el) => {
    const path = 'src/renderer/src/components/record/ArchivedReportCollectionRedirectWithEveryOwnerRoute.tsx'
    const md = el.querySelector('.md')!
    md.insertAdjacentHTML('beforeend', `<p>Keep <code>${path}</code> as it is.</p>`)
    el.querySelector('[data-testid=plan-panel]')!.insertAdjacentHTML('beforeend', `<div class="text-[13px]">${path}</div>`)
  })
  const sideways = await sheet().evaluate((el) =>
    [el, ...el.querySelectorAll<HTMLElement>('*')]
      .filter((n) => !n.closest('pre') && /auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth + 1)
      .map((n) => `${n.tagName} ${n.className}`))
  expect(sideways).toEqual([])
  const box = (await sheet().boundingBox())!
  const pre = (await sheet().locator('.md pre').first().boundingBox())!
  expect(pre.x + pre.width).toBeLessThanOrEqual(box.x + box.width)
  await page.screenshot({ path: join(shots, 'plan-half.png') })

  // A drag of the left edge 150 px to the left makes it 150 px wider.
  const h = (await handle().boundingBox())!
  await page.mouse.move(h.x + h.width / 2, h.y + 200)
  await page.mouse.down()
  await page.mouse.move(h.x + h.width / 2 - 75, h.y + 200, { steps: 4 })
  await page.mouse.move(h.x + h.width / 2 - 150, h.y + 200, { steps: 4 })
  await page.mouse.up()
  expect(Math.abs((await width()) - (WIDTH / 2 + 150))).toBeLessThan(3)
  await page.screenshot({ path: join(shots, 'plan-dragged.png') })

  // Dragged all the way, it stops short, leaving the card beside it.
  const h2 = (await handle().boundingBox())!
  await page.mouse.move(h2.x + h2.width / 2, h2.y + 200)
  await page.mouse.down()
  await page.mouse.move(5, h2.y + 200, { steps: 6 })
  await page.mouse.up()
  expect(Math.abs((await width()) - (WIDTH - 360))).toBeLessThan(2)

  // The width chosen is kept: closed and opened again, it is as wide.
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
  await openPlan()
  expect(Math.abs((await width()) - (WIDTH - 360))).toBeLessThan(2)

  // A double-click puts it back at half; the arrow keys on the edge move it too.
  await handle().dblclick()
  expect(Math.abs((await width()) - WIDTH / 2)).toBeLessThan(2)
  await handle().focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  expect(Math.abs((await width()) - (WIDTH / 2 + 64))).toBeLessThan(2)
  await page.keyboard.press('ArrowRight')
  expect(Math.abs((await width()) - (WIDTH / 2 + 32))).toBeLessThan(2)
  await expect(handle()).toHaveAttribute('role', 'separator')
  await expect(handle()).toHaveAttribute('aria-valuenow', String(Math.round(WIDTH / 2 + 32)))
})
