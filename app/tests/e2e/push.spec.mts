// A change on the engine's side reaches the open card (design.md section 46, "Pushed, not polled"): pushed, within
// 300 ms, where the card's Flow has a feed (the demo feed, FLOW_APP_DEMO_FEED: a line goes through main/feed.ts's
// stream, the preload's `card-push` and push.ts; a `card` line laid over the status at once, a `stale` line read
// again); and where it has none (an older Flow, as the demo data is by default), by the card's own reads, within two
// seconds. Both on a busy card (FLOW_APP_DEMO_BUSY). A `card` line's head renames the card with no read at all, and the
// boards, watched too, read the cards again on a `board` line and otherwise poll only as a safety net.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

async function launch(feed: boolean) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-push-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_FEED: feed ? '1' : '' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 900 })
}

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** Opens the card, and keeps the name the app reads its status by. */
async function openCard(): Promise<string> {
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown>; __flowSeen?: string }
    g.__flowNet ??= {}
    g.__flowNet.task = { change: (v: unknown, name: unknown) => ((g.__flowSeen = String(name)), v) }
  })
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as { __flowSeen?: string }).__flowSeen ?? null)).not.toBeNull()
  return app.evaluate(() => (globalThis as { __flowSeen?: string }).__flowSeen!)
}

test('without a feed, a change on the engine’s side shows within two seconds by the card’s own reads', async () => {
  await launch(false)
  await openCard()
  await expect(page.getByTestId('work-entry')).toHaveCount(2)
  // The engine's side changes: the write-up ends.
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet!.task = { change: (v: { entries?: { id: string }[] }) => ({ ...v, entries: (v.entries ?? []).filter((e) => !e.id.endsWith('-writeup')) }) }
  })
  const at = Date.now()
  await expect(page.getByTestId('work-entry')).toHaveCount(1, { timeout: 2000 })
  console.log(`Seen by the card's reads in ${Date.now() - at} ms`)
})

type DemoFeed = { __flowFeed?: { send: (l: unknown) => void; cards: () => string[]; board: () => boolean } }
type NetCalls = { __flowNetCalls?: Record<string, number> }

test('with a feed, a pushed line shows within 300 ms, and a stale line is read again', async () => {
  await launch(true)
  const name = await openCard()
  await expect(page.getByTestId('work-entry')).toHaveCount(2)
  // The card's stream is open on the demo engine.
  await expect.poll(() => app.evaluate(() => (globalThis as DemoFeed).__flowFeed!.cards())).toContain(name)

  // A `stale` line: the engine's status changed (the title, from the terminal); the card reads it again at once, long
  // before its safety poll.
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet!.task = { change: (v: { task?: object }) => ({ ...v, task: { ...v.task, title: 'Average of no numbers' } }) }
  })
  let at = Date.now()
  await app.evaluate((_e, key) => (globalThis as DemoFeed).__flowFeed!.send({ type: 'stale', card: key, rev: 2, what: ['status'] }), name)
  await expect(page.getByTestId('change-title')).toHaveText('Average of no numbers', { timeout: 300 })
  console.log(`Stale, read again and shown in ${Date.now() - at} ms`)

  // A `card` line: what runs on the card, laid over the status shown at once.
  at = Date.now()
  await app.evaluate((_e, key) => (globalThis as DemoFeed).__flowFeed!.send({ type: 'card', card: key, rev: 1_000_000, sections: { entries: [] } }), name)
  await expect(page.getByTestId('work-entry')).toHaveCount(0, { timeout: 300 })
  console.log(`Pushed and shown in ${Date.now() - at} ms`)
})

test('with a feed, a card line’s head renames the open card at once, before any status is read', async () => {
  await launch(true)
  const name = await openCard()
  await expect.poll(() => app.evaluate(() => (globalThis as DemoFeed).__flowFeed!.cards())).toContain(name)
  // The status the card reads keeps its old title: only the line's head can rename it.
  const at = Date.now()
  await app.evaluate((_e, key) => (globalThis as DemoFeed).__flowFeed!.send({ type: 'card', card: key, rev: 1_000_000,
    sections: { head: { title: 'Average of no numbers' } } }), name)
  await expect(page.getByTestId('change-title')).toHaveText('Average of no numbers', { timeout: 300 })
  console.log(`Renamed from the card line in ${Date.now() - at} ms`)
})

test('with a feed, the board polls only as a safety net and shows a tile’s change on a board line at once', async () => {
  await launch(true)
  await page.getByTestId('nav-build').click()
  const tile = page.getByTestId('tile').filter({ hasText: CARD })
  await expect(tile).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as DemoFeed).__flowFeed!.board())).toBe(true)
  const calls = () => app.evaluate(() => (globalThis as NetCalls).__flowNetCalls?.tasks ?? 0)
  // Pushed, the cards are not read every two seconds any more: a quiet stretch longer than the old poll comes.
  await expect.poll(async () => {
    const before = await calls()
    await page.waitForTimeout(2500)
    return (await calls()) - before
  }, { timeout: 20_000, intervals: [0] }).toBe(0)
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    g.__flowNet.tasks = { change: (v: { title?: string }[]) => v.map((t) => (t.title === 'Make average handle empty lists' ? { ...t, title: 'Average of no numbers' } : t)) }
  })
  const at = Date.now()
  await app.evaluate(() => (globalThis as DemoFeed).__flowFeed!.send({ type: 'board', rev: 2 }))
  await expect(page.getByTestId('tile').filter({ hasText: 'Average of no numbers' })).toBeVisible({ timeout: 300 })
  console.log(`Board line read and shown in ${Date.now() - at} ms`)
})
