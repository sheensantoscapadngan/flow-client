// The pictures of the README (../README.md) and of docs/how-it-works.md, each in light and dark, from the demo data. One
// change is carried through them, "Let admins remove a member" (src/main/fixtures-remove.ts).
//   readme-<name>-<theme>.png     how-it-works' pictures: the window, at 2x;
//   readme-<name>-<theme>.webp    the README's: the hero (two windows on a backdrop), and one per feature, cropped to the
//                                 part it is about, some of them short clips (helpers/clip.mts).
// They are drawn at 2x whatever the screen, in a window narrow enough to read at the width GitHub gives a README (about
// 840 px). The sidebar's note that this is demo data is hidden here, never in the app. To refresh them:
// npm run test:e2e -- tests/e2e/readme.spec.mts
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp, { type OverlayOptions } from 'sharp'
import { Clip, type Frame } from '../helpers/clip.mts'
import { closeApp } from '../helpers/close-app.mts'
import { openItem } from '../helpers/item.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { settle } from '../helpers/settle.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CHANGE = 'Let admins remove a member'
let app: ElectronApplication
let page: Page
let userData: string

test.afterAll(() => quit())

/** The app started again with the demo card a picture needs, at the stage it shows. */
async function again(extra: Record<string, string>) {
  await quit()
  userData = mkdtempSync(join(tmpdir(), 'flow-app-readme-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root, '--force-device-scale-factor=2'],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '', ...extra } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await ready()
}

async function quit() {
  if (!app) return
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

/** The window up, without the note that this is demo data and the scrollbar of a scrolled page, and with a thin edge:
 *  a light picture has none of its own on GitHub's white page. */
async function ready() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await page.addStyleTag({ content: `[data-testid="source-note"] { visibility: hidden !important }
    *::-webkit-scrollbar { display: none }
    body::after { content: ''; position: fixed; inset: 0; z-index: 9999; pointer-events: none; border: 1px solid rgb(128 128 128 / 35%) }` })
}

async function size(width: number, height: number) {
  // The app's window, not the demo's offscreen stand-in page (main/standin-browser.ts).
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((x) => !x.webContents.isOffscreen())!.setContentSize(w, h), [width, height] as const)
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
}

async function shot(name: string, height: number, width = 1080) {
  await size(width, height)
  // Nothing in a picture says it is a demo.
  await expect(page.getByText(/demo data|stand-in/i).filter({ visible: true })).toHaveCount(0)
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await settle(page)
    await page.waitForTimeout(400)
    await screenshot(page, join(shots, `readme-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function open(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('what an idea touches: a question the plan raises, and what each answer means', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'deciding' })
  await open('build', CHANGE)
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByText('What happens to the scheduled reports a removed member owns?')).toBeVisible()
  await shot('decide', 760)
})

test('the plan: what will be true, waiting to be approved', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'planned' })
  await open('build', CHANGE)
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('q-plan')).toBeVisible()
  await expect(page.getByTestId('primary')).toContainText('Build')
  await shot('plan', 640)
})

test('the change: what it does now, seen working', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'built' })
  await open('build', CHANGE)
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('evidence-page')).toBeVisible()
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  // From "The change" down: the card's header is in the plan's picture, the proof is this one's.
  await size(1080, 860)
  await scrollTo(theChange(), 12)
  await page.mouse.move(0, 0)
  await shot('change', 860)
})

test('changing direction: a line of the page, shown back as it would be, before anything is made', async () => {
  await size(1080, 940)
  await scrollTo(theChange(), 12)
  await shift(2).getByTestId('change-this').click()
  await page.getByTestId('inline-ask').getByTestId('composer-input').fill(DIFFERENT)
  await page.keyboard.press('Enter')
  await offered()
  await shot('direction', 940)
  await page.getByTestId('change-not-now').click()
  await page.getByTestId('inline-close').click()
})

test('the reviews of a change: what they found, and what happened to it', async () => {
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('ledger-toggle').click()
  await expect(page.getByTestId('ledger-screened')).toBeVisible()
  await page.mouse.move(0, 0)
  await shot('checks', 660)
  await page.getByTestId('ledger-toggle').click()
})

test('a replay: the steps beside the page, one click from taking over', async () => {
  await size(1200, 700)
  await page.getByTestId('tab-behaviour').click()
  await openItem(page, 'scenario:T1')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  const pane = page.getByTestId('browser-pane')
  // Setting up, signing in, then its first two steps.
  for (let i = 0; i < 4; i++) {
    await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('next'))
    await page.waitForTimeout(300)
  }
  await expect(pane.getByTestId('replay-words')).toContainText('step 3 of 5', { timeout: 20_000 })
  await pane.getByTestId('pane-expand').click()
  await page.mouse.move(0, 0)
  await shot('replay', 700, 1200)
})

test('a review: what is wrong, for whom, and your choice', async () => {
  await again({ FLOW_APP_DEMO_SHOP: '1' })
  await open('review', 'Search your orders')
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('finding-row').first()).toBeVisible()
  await shot('review', 760)
})

test('a command-line replay: the steps beside a terminal, one click from taking over', async () => {
  await again({ FLOW_APP_DEMO_CLI: '1' })
  await size(1200, 700)
  await open('build', 'Export orders as JSON from the command line')
  await page.getByTestId('tab-behaviour').click()
  await openItem(page, 'scenario:T1')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  const pane = page.getByTestId('browser-pane')
  await pane.getByTestId('pane-expand').click()
  await page.mouse.move(0, 0)
  await expect(pane.getByTestId('replay-words')).toContainText('step 2 of 3', { timeout: 20_000 })
  await shot('terminal', 700, 1200)
})

// ------------------------------------------------------------------------------ the README's own pictures

type Theme = 'light' | 'dark'
const THEMES: Theme[] = ['light', 'dark']
const art = (name: string, theme: Theme) => join(shots, `readme-${name}-${theme}.webp`)

/** The card open in a small window without the sidebar, in one theme: what is left is big enough to read. */
async function compact(theme: Theme, env: Record<string, string>, board: 'build' | 'review', title: string, width = 660, height = 600) {
  await again(env)
  await app.evaluate(({ BrowserWindow, nativeTheme }, t) => {
    nativeTheme.themeSource = t
    BrowserWindow.getAllWindows().find((x) => !x.webContents.isOffscreen())!.setMinimumSize(300, 300)
  }, theme)
  await page.emulateMedia({ colorScheme: theme })
  await size(width, height)
  await open(board, title)
  await page.getByRole('button', { name: 'Hide the sidebar' }).click()
  // The thin edge is the window's (ready): a cropped part has its own on the page.
  await page.addStyleTag({ content: 'body::after { display: none }' })
  await settle(page)
}

/** A tab of the open card, with nothing lit up under a pointer the picture doesn't show. */
async function onTab(id: string) {
  await page.getByTestId(`tab-${id}`).click()
  await page.mouse.move(0, 0)
}

/** Around an element, with some of the page beside it; the window's own edges stop it. */
async function around(target: Locator, pad: { top?: number; bottom?: number; height?: number } = {}): Promise<Frame> {
  const box = (await target.boundingBox())!
  const [w, h] = await page.evaluate(() => [innerWidth, innerHeight])
  const y = Math.max(0, Math.round(box.y - (pad.top ?? 16)))
  return { x: 0, y, width: w, height: Math.min(h - y, Math.round(pad.height ?? box.height + (pad.top ?? 16) + (pad.bottom ?? 16))) }
}

/** Scrolls what holds an element so that it is `top` px under the top of the scrolled part. */
const scrollTo = (target: Locator, top: number) => target.evaluate((el, top) => {
  let box = el.parentElement!
  while (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
  box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - top
}, top)

/** The top of a finished change's page, and one of the lines under it: what was true, and what is now. */
const theChange = () => page.getByTestId('evidence-page').getByText('The change', { exact: true })
const shift = (n: number) => page.getByTestId('shift').nth(n - 1)

/** What the person says should be different, and the offer it comes back as (fixtures-remove.ts removeChange). */
const DIFFERENT = 'Let the admin choose who takes over each report'
async function offered() {
  await expect(page.getByTestId('change-offer').getByTestId('diff-after')).toContainText('whoever the admin chooses', { timeout: 20_000 })
  await expect(shift(2).getByTestId('item-change')).toHaveAttribute('data-state', 'offer', { timeout: 20_000 })
  await page.mouse.move(0, 0)
  await expect(page.getByTestId('change-make')).toBeInViewport({ ratio: 1 })
  await settle(page)
}

/** The demo's replay moved on by one, to a step of its five. */
async function nextStep(step: number) {
  await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('next'))
  if (step > 0) await expect(page.getByTestId('browser-pane').getByTestId('replay-words')).toContainText(`step ${step} of 5`, { timeout: 20_000 })
  await page.waitForTimeout(500)
}

/** The README's test replaying, on its first step: the pane it plays in, and where that is. */
async function replaying(): Promise<{ pane: Locator; frame: Frame }> {
  await openItem(page, 'scenario:T1')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  const pane = page.getByTestId('browser-pane')
  await expect(pane.getByTestId('replay-words')).toBeVisible()
  await page.mouse.move(0, 0)
  // Its data and its sign-in come first.
  await nextStep(0)
  await nextStep(1)
  const box = (await pane.boundingBox())!
  return { pane, frame: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) } }
}

for (const theme of THEMES) {
  test(`${theme}: an idea's question, and the behavior a plan promises`, async () => {
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'deciding' }, 'build', CHANGE)
    await onTab('decisions')
    const question = page.getByText('What happens to the scheduled reports a removed member owns?')
    await scrollTo(question, 40)
    await settle(page)
    const idea = new Clip(page, await around(question, { top: 26, height: 300 }))
    await idea.hold(1000)
    await idea.save(art('idea', theme), 1000)

    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'planned' }, 'build', CHANGE)
    await onTab('behaviour')
    const heading = page.getByText('What will be true', { exact: true })
    await scrollTo(heading, 30)
    await settle(page)
    const shape = new Clip(page, await around(heading, { top: 18, height: 346 }))
    await shape.hold(1000)
    await shape.save(art('shape', theme), 1000)
  })

  test(`${theme}: what the reviews of a change found, and that it is fixed`, async () => {
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'built' }, 'build', CHANGE)
    await onTab('decisions')
    await page.getByTestId('ledger-toggle').click()
    await expect(page.getByTestId('ledger-screened')).toBeVisible()
    await page.mouse.move(0, 0)
    await settle(page)
    // From the count to what was set aside.
    const end = (await page.getByTestId('ledger-screened').boundingBox())!
    const totals = page.getByTestId('ledger-totals')
    const checks = new Clip(page, await around(totals, { top: 14, height: end.y + end.height - (await totals.boundingBox())!.y + 28 }))
    await checks.hold(1000)
    await checks.save(art('checks', theme), 1000)
  })

  test(`${theme}: what a change does now, then each behavior seen working`, async () => {
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'built' }, 'build', CHANGE)
    await onTab('behaviour')
    const start = theChange()
    await scrollTo(start, 14)
    await settle(page)
    const see = new Clip(page, await around(start, { top: 12, height: 400 }))
    await see.hold(2600)
    const tiles = page.getByText(/^Seen working · \d+$/)
    const far = (await tiles.boundingBox())!.y - (await start.boundingBox())!.y
    for (let i = 1; i <= 14; i++) {
      const t = i / 14
      const e = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2
      await scrollTo(start, 14 - far * e)
      await see.hold(45)
    }
    await see.hold(3200)
    await see.save(art('see', theme), 1000)
  })

  test(`${theme}: a replay, taken over`, async () => {
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'built' }, 'build', CHANGE, 1100, 520)
    await onTab('behaviour')
    const { pane, frame } = await replaying()
    const replay = new Clip(page, frame)
    await replay.point(frame.x + 330, frame.y + frame.height - 50)
    await replay.hold(1300)
    for (const step of [2, 3]) {
      await nextStep(step)
      await replay.hold(step === 3 ? 1800 : 1300)
    }
    const take = pane.getByRole('button', { name: 'Pause and take over' })
    await replay.to(take)
    await replay.hold(350)
    await take.click()
    await expect(pane.getByText('Yours now')).toBeVisible()
    await page.waitForTimeout(500)
    await replay.hold(2600)
    await replay.save(art('replay', theme), 1500)
  })

  test(`${theme}: another direction: Change on a line, the line shown back changed, and made`, async () => {
    // Tall enough for the whole offer in the panel, which takes at most 60% of the window.
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'built' }, 'build', CHANGE, 900, 920)
    await onTab('behaviour')
    await scrollTo(theChange(), 14)
    await settle(page)
    const direction = new Clip(page, await around(theChange(), { top: 12, height: 770 }))
    await direction.point(560, 420)
    await direction.hold(1200)
    const change = shift(2).getByTestId('change-this')
    await direction.to(change)
    await direction.hold(400)
    await change.click()
    await settle(page)
    await direction.point(560, 420)
    await direction.hold(700)
    await direction.type(DIFFERENT)
    await direction.hold(500)
    await page.keyboard.press('Enter')
    await offered()
    await direction.hold(4200)
    await direction.to(page.getByTestId('change-make'))
    await direction.hold(350)
    await page.getByTestId('change-make').click()
    await expect(shift(2).getByTestId('item-change')).toContainText('Flow is making it', { timeout: 20_000 })
    await page.getByTestId('inline-close').click()
    await direction.point(560, 420)
    await settle(page)
    await direction.hold(3000)
    await direction.save(art('direction', theme), 1500)
  })

  test(`${theme}: a finding on someone's pull request, commented on`, async () => {
    await compact(theme, { FLOW_APP_DEMO_SHOP: '1' }, 'review', 'Search your orders')
    await onTab('decisions')
    const row = page.getByTestId('finding-row').first()
    await scrollTo(row, 44)
    await settle(page)
    const review = new Clip(page, await around(row, { top: 34, height: 330 }))
    await review.point(560, 420)
    await review.hold(2400)
    await review.to(row.getByTestId('finding-comment'))
    await review.hold(300)
    await row.getByTestId('finding-comment').click()
    await settle(page)
    await review.hold(500)
    await review.type('Take the shop from the session instead')
    await review.hold(500)
    await review.to(row.getByTestId('finding-choose-go'))
    await review.hold(300)
    await row.getByTestId('finding-choose-go').click()
    await page.waitForTimeout(900)
    await review.hold(2400)
    await review.save(art('review', theme), 1000)
  })

  test(`${theme}: the hero: a change seen working, and its replay in front`, async () => {
    await compact(theme, { FLOW_APP_DEMO_REMOVE: 'built' }, 'build', CHANGE, 900, 620)
    await onTab('behaviour')
    await scrollTo(theChange(), 14)
    await settle(page)
    const back = await screenshot(page, join(userData, 'back.png'))
    await size(1100, 560)
    const { frame } = await replaying()
    await nextStep(2)
    await nextStep(3)
    const window = await screenshot(page, join(userData, 'front.png'))
    const front = await sharp(window).extract({ left: frame.x * 2, top: frame.y * 2, width: frame.width * 2, height: frame.height * 2 }).png().toBuffer()
    await hero(theme, back, front)
  })
}

/** The app's window, and a replay in front of it, on a backdrop in its blue. */
async function hero(theme: Theme, back: Buffer, front: Buffer) {
  const W = 1680
  const H = 1140
  const dark = theme === 'dark'
  const windows = [
    { png: back, w: 1360, x: 64, y: 64, h: 0, buttons: true },
    { png: front, w: 860, x: W - 860 - 48, y: 0, h: 0, buttons: false }
  ]
  for (const o of windows) {
    const m = await sharp(o.png).metadata()
    o.h = Math.round((o.w * m.height!) / m.width!)
  }
  windows[1].y = H - windows[1].h - 48
  const R = 18
  const svg = (inner: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${inner}</svg>`)
  const backdrop = svg(`<defs>
    <linearGradient id="b" x1="0" y1="0" x2="1" y2="1">${dark
      ? '<stop offset="0" stop-color="#101a33"/><stop offset=".55" stop-color="#1d3a8a"/><stop offset="1" stop-color="#0b1020"/>'
      : '<stop offset="0" stop-color="#dbeafe"/><stop offset=".55" stop-color="#93b8fb"/><stop offset="1" stop-color="#4f83f1"/>'}</linearGradient>
    <radialGradient id="g" cx=".82" cy=".12" r=".6"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.14 : 0.55}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
    </defs><rect width="${W}" height="${H}" fill="url(#b)"/><rect width="${W}" height="${H}" fill="url(#g)"/>`)
  const shadow = (o: (typeof windows)[number]) => svg(`<defs><filter id="s" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="26"/></filter></defs>
    <rect x="${o.x}" y="${o.y + 22}" width="${o.w}" height="${o.h}" rx="${R}" fill="${dark ? '#000' : '#0a1433'}" fill-opacity="${dark ? 0.55 : 0.42}" filter="url(#s)"/>`)
  // The window's own edge, and the three buttons macOS puts in the corner the app leaves free for them.
  const edge = (o: (typeof windows)[number], scale: number) => svg(`<rect x="${o.x + 0.75}" y="${o.y + 0.75}" width="${o.w - 1.5}" height="${o.h - 1.5}" rx="${R}" fill="none" stroke="${dark ? '#fff' : '#0a1433'}" stroke-opacity="${dark ? 0.18 : 0.14}" stroke-width="1.5"/>
    ${(o.buttons ? ['#ff5f57', '#febc2e', '#28c840'] : []).map((c, i) => `<circle cx="${o.x + (20 + i * 20) * scale}" cy="${o.y + 20 * scale}" r="${6 * scale}" fill="${c}"/>`).join('')}`)
  const layers: OverlayOptions[] = []
  for (const o of windows) {
    const css = (await sharp(o.png).metadata()).width! / 2
    const rounded = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${o.w}" height="${o.h}"><rect width="${o.w}" height="${o.h}" rx="${R}" fill="#fff"/></svg>`)
    layers.push({ input: shadow(o) })
    layers.push({ input: await sharp(o.png).resize(o.w, o.h).composite([{ input: rounded, blend: 'dest-in' }]).png().toBuffer(), left: o.x, top: o.y })
    layers.push({ input: edge(o, o.w / css) })
  }
  const flat = await sharp(backdrop).composite(layers).png().toBuffer()
  await sharp(flat).webp({ quality: 88 }).toFile(art('hero', theme))
}
