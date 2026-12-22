// A machine's own page (design.md section 13): the same page for This Mac and another machine. A head that says what
// the machine is and how it is; its checks in one status vocabulary, what needs the person as rows of their own with
// what fixes each, the rest one quiet line that opens to the areas; its cards, what runs there now and how busy it is.
// Demo data with This Mac set up and checked (FLOW_APP_DEMO_DOCTOR: fine, look, ending, or "1" for three to fix) and
// the demo machines (FLOW_APP_DEMO_MACHINES=1). Views go to docs/ux/machine-page-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')

async function launch(env: Record<string, string>) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-machine-page-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', ...env } as Record<string, string>
  })
  const page = await app.firstWindow()
  await size(app, page, 1280, 820)
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
  return { app, page, userData }
}

async function size(app: ElectronApplication, page: Page, w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await page.setViewportSize({ width: w, height: h })
}

/** The window in light and dark, as the person sees it. */
async function shot(app: ElectronApplication, page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `machine-page-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** Nothing in the top bar or the page sticks out past the window's right edge. */
async function clipped(page: Page) {
  return page.evaluate(() => {
    const right = document.documentElement.clientWidth
    const bad: string[] = []
    for (const el of document.querySelectorAll('[data-testid="top-bar"] *, [data-testid="machine"] *')) {
      const r = el.getBoundingClientRect()
      if (r.width && r.right > right + 0.5) bad.push(`${el.tagName} "${(el.textContent ?? '').slice(0, 30)}"`)
    }
    return bad
  })
}

/** The cards a machine's page lists, the ones marked running, and the words beside them count what runs the same way:
 * "N running" is the number of marks, and a machine with no cards runs nothing, whatever copies of the app are up. */
async function countsAgree(scope: Locator) {
  const said = Number((/^(\d+) running/.exec(await scope.getByTestId('machine-slots').innerText()) ?? [])[1])
  expect(said).toBe(await scope.getByTestId('running-mark').count())
  if (await scope.getByTestId('running-none').count()) expect(said).toBe(0)
}

async function openThisMac(page: Page) {
  await page.getByTestId('nav-machine').click()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  await expect(page.getByTestId('machine-head')).toBeVisible()
}

test('a healthy Mac: what it is, everything fine in one line that opens to the areas, and what runs here', async () => {
  const { app, page, userData } = await launch({ FLOW_APP_DEMO_DOCTOR: 'fine', FLOW_APP_DEMO_MACHINES: '1' })
  try {
    await openThisMac(page)
    const head = page.getByTestId('machine-head')
    // The top bar says where you are; the page's own heading says what this is and how it is.
    await expect(page.getByTestId('page-header')).toContainText(`Machines${THIS_MACHINE}`)
    await expect(head.getByTestId('machine-title')).toHaveText(THIS_MACHINE)
    await expect(page.getByTestId('machine-summary')).toHaveText('Ready')
    await expect(head.getByTestId('machine-facts')).toHaveText(/^tess-mbp·16 cores·32 GB memory/)
    // Nothing needs a look: no rows of their own, one quiet line naming the areas.
    await expect(page.getByTestId('problem')).toHaveCount(0)
    const rest = page.getByTestId('health-rest')
    await expect(rest).toHaveText(/^Everything is fine · Accounts and connections, Developer tools, Containers, Flow, Settings, Apps, Security, Testing/)
    await expect(page.getByTestId('check-group')).toHaveCount(0)
    // Its cards, each a link to its card, and how loaded this Mac is: how many of them run and the room left on the
    // right, and CPU and memory as small labelled meters. They all wait for the person, though a copy of the app is
    // still up: nothing runs.
    const running = page.getByTestId('running-here')
    await expect(running.locator('h2')).toHaveText('Cards here')
    await expect(running.getByTestId('running-card').first()).toBeVisible()
    await expect(running.getByTestId('machine-slots')).toHaveText('0 running · room for 2 more')
    await countsAgree(running)
    await expect(running.getByTestId('machine-meter')).toHaveText(['CPU35%', 'Memory9.2 of 32 GB free'])
    for (const m of await running.getByTestId('machine-meter').all()) await expect(m).toHaveAttribute('data-high', 'false')
    await expect(running.getByTestId('machine-load')).toHaveCount(0)
    expect(await clipped(page)).toEqual([])
    await shot(app, page, 'fine')

    // The line opens to every area, each "Fine" in the same words, and an area to its checks.
    await rest.click()
    await expect(rest).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('check-group-summary')).toHaveText(Array(8).fill('Fine'))
    const tools = page.locator('[data-testid=check-group][data-group="Developer tools"]')
    await tools.getByRole('button').click()
    await expect(tools).toHaveAttribute('data-open', 'true')
    await expect(tools.getByTestId('check')).toHaveCount(5)
    await expect(tools.getByTestId('check').first().getByRole('img')).toHaveAttribute('aria-label', 'Fine')
    await shot(app, page, 'fine-open')

    // Check again is in the top bar's ⋯, as on every machine's page, and the bar is never cut at a narrow window.
    await size(app, page, 980, 640)
    await expect(page.getByTestId('page-header').getByTestId('more')).toBeInViewport()
    expect(await clipped(page)).toEqual([])
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-retry').click()
    await expect(page.getByTestId('machine-summary')).toHaveText('Ready')
    await shot(app, page, 'narrow')
    await size(app, page, 1280, 820)

    // Another machine's page is the same page with its own data: mini has two to fix and runs nothing.
    await page.getByTestId('back').click()
    await page.locator('[data-testid=machine-row][data-machine=mini]').getByTestId('machine-name').click()
    const mini = page.getByTestId('machine-detail')
    await expect(mini.getByTestId('machine-title')).toHaveText('mini')
    await expect(mini.getByTestId('machine-status')).toHaveText('2 to fix')
    await expect(mini.getByTestId('machine-facts')).toHaveText('16 cores·16 GB memory')
    await expect(mini.getByTestId('problem')).toHaveText(['Codex account · Not signed in yet.Sign in', 'Containers · Installed, but not running.'])
    await expect(mini.getByTestId('health-rest')).toHaveText('Everything else is fine')
    await expect(mini.getByTestId('running-none')).toHaveText('No cards here right now.')
    // Its memory is nearly full: that meter is amber, its CPU isn't.
    await expect(mini.locator('[data-testid=machine-meter][data-kind=memory]')).toHaveAttribute('data-high', 'true')
    await expect(mini.locator('[data-testid=machine-meter][data-kind=memory]').getByTestId('machine-meter-value')).toHaveClass(/text-needs/)
    await expect(mini.locator('[data-testid=machine-meter][data-kind=cpu]')).toHaveAttribute('data-high', 'false')
    await expect(mini.getByTestId('machine-slots')).toHaveText('0 running · room for 2 more')
    await countsAgree(mini)
    await expect(page.getByTestId('page-header').getByTestId('repair')).toBeVisible()
    expect(await clipped(page)).toEqual([])
    await shot(app, page, 'remote')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('one warning: its own row with what to do, the rest folded, and the Machines row in the same words', async () => {
  const { app, page, userData } = await launch({ FLOW_APP_DEMO_DOCTOR: 'look' })
  try {
    await page.getByTestId('nav-machine').click()
    await expect(page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-status')).toHaveText('1 to look at')
    await openThisMac(page)
    await expect(page.getByTestId('machine-summary')).toHaveText('Ready · 1 to look at')
    // With only this Mac, the board's two cards Flow runs now are marked among its cards, and counted beside them.
    const running = page.getByTestId('running-here')
    await expect(running.getByTestId('machine-slots')).toHaveText('2 running · room for 3 more')
    await countsAgree(running)
    // The sidebar marks the same two cards, one change and one review (shared/running.ts runsNow).
    await expect(page.getByTestId('nav-build').getByTestId('nav-working')).toHaveText('1')
    await expect(page.getByTestId('nav-review').getByTestId('nav-working')).toHaveText('1')
    const problem = page.getByTestId('problem')
    await expect(problem).toHaveCount(1)
    await expect(problem).toHaveAttribute('data-id', 'docker.memory')
    await expect(problem).toHaveText(/^Container memory · Docker Desktop has little memory .* Raise it in its settings\.$/)
    await expect(problem.getByRole('img')).toHaveAttribute('aria-label', 'To look at')
    await expect(page.getByTestId('health-rest')).toHaveText(/^Everything else is fine · Accounts and connections, Developer tools, Flow, Settings, Apps, Security, Testing/)
    await page.getByTestId('health-rest').click()
    // The area with something to look at comes first, with its check's own words.
    await expect(page.getByTestId('check-group').first()).toHaveAttribute('data-group', 'Containers')
    await expect(page.getByTestId('check-group-summary').first()).toHaveText('1 to look at')
    await page.getByTestId('health-rest').click()
    await shot(app, page, 'look')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test("a sign-in that ends soon: its own row, saying when", async () => {
  const { app, page, userData } = await launch({ FLOW_APP_DEMO_DOCTOR: 'ending' })
  try {
    await openThisMac(page)
    await expect(page.getByTestId('machine-summary')).toHaveText('Ready · 1 to look at')
    const problem = page.getByTestId('problem')
    await expect(problem).toHaveAttribute('data-id', 'signin.claude')
    await expect(problem).toContainText(/^Claude account · Signed in\. Ends by \w{3} \d+\./)
    await page.getByTestId('health-rest').click()
    await expect(page.locator('[data-testid=check-group][data-group="Accounts"]').getByTestId('check-group-summary')).toHaveText(/^Ends \w{3} \d+$/)
    await page.getByTestId('health-rest').click()
    await shot(app, page, 'ending')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('things to fix: each its own row, to fix first, Repair in the top bar', async () => {
  const { app, page, userData } = await launch({ FLOW_APP_DEMO_DOCTOR: '1' })
  try {
    await openThisMac(page)
    await expect(page.getByTestId('machine-summary')).toHaveText('3 to fix before Flow can work here')
    await expect(page.getByTestId('problem')).toHaveCount(3)
    await expect(page.getByTestId('problem').first().getByRole('img')).toHaveAttribute('aria-label', 'To fix')
    await expect(page.getByTestId('page-header').getByTestId('repair')).toHaveText('Repair')
    await expect(page.getByTestId('health-rest')).toHaveText(/^Everything else is fine · Developer tools, Containers/)
    expect(await clipped(page)).toEqual([])
    await shot(app, page, 'fix')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('Docker storage: one quiet line with what was cleaned up, its details and setting behind it, and a nearly full disk said plainly', async () => {
  const { app, page, userData } = await launch({ FLOW_APP_DEMO_DOCTOR: 'fine', FLOW_APP_DEMO_MACHINES: '1' })
  try {
    await openThisMac(page)
    const storage = page.getByTestId('storage')
    const line = storage.getByTestId('storage-line')
    await expect(line).toHaveText(/^Docker storage · Freed 32 GB (yesterday|on \w{3} \d+)Show$/)
    // Room to spare: nothing warns, and what is behind the line waits to be asked for.
    await expect(storage.getByTestId('disk-low')).toHaveCount(0)
    await expect(storage.getByTestId('storage-details')).toHaveCount(0)
    await line.click()
    await expect(storage.getByTestId('storage-removed').getByTestId('storage-row')).toHaveText([
      '14 app images · no work uses them any more22 GB', '3 data volumes · of app copies that are gone1.8 GB', 'Build cache · not used for a week7.4 GB'])
    await expect(storage.getByTestId('storage-using').getByTestId('storage-row')).toHaveText([
      'Build cache19 GB', 'Images18 GB', 'Data of app copies2.6 GB', 'Saved starting data1.3 GB',
      '41 unused volumes with no name · Flow can’t tell whose, so it leaves them3.2 GB'])
    // The setting shows the click at once and keeps it when the page is opened again.
    const trim = storage.getByTestId('storage-trim-toggle')
    await expect(trim).toBeChecked()
    await trim.click()
    await expect(trim).not.toBeChecked()
    expect(await clipped(page)).toEqual([])
    await storage.scrollIntoViewIfNeeded()
    await shot(app, page, 'storage')
    await page.getByTestId('back').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await line.click()
    await expect(trim).not.toBeChecked()
    await expect(storage.getByTestId('storage-error')).toHaveCount(0)

    // mini's disk is nearly full: said with what is left and what uses it.
    await page.getByTestId('back').click()
    await page.locator('[data-testid=machine-row][data-machine=mini]').getByTestId('machine-name').click()
    const mini = page.getByTestId('machine-detail')
    await expect(mini.getByTestId('disk-low')).toContainText('The disk is nearly full · 8.7 GB of 245 GB free')
    await expect(mini.getByTestId('disk-low-uses')).toHaveText('Docker has build cache 16 GB, images 12 GB and saved starting data 1.3 GB.')
    await expect(mini.getByTestId('storage-line')).toHaveText('Docker storage · Nothing to clean up so farShow')
    expect(await clipped(page)).toEqual([])
    await shot(app, page, 'storage-low')

    // A machine whose Flow is older than this says nothing of it.
    await page.getByTestId('back').click()
    await page.locator('[data-testid=machine-row][data-machine=inference-2]').getByTestId('machine-name').click()
    await expect(page.getByTestId('machine-detail').getByTestId('running-here')).toBeVisible()
    await expect(page.getByTestId('storage')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
