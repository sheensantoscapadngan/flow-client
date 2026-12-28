// What the person sees never goes back in time (design.md section 43, "Never back in time"). On demo data with Flow
// made slow and made to answer the reads after each click with the card as it was before the click, while saying it
// has applied the click (what a Flow that is still building its status again answers, main/fixtures-net.ts), the page
// is looked at in every frame after a click until it has settled:
//   - a finding decided with a remark leaves Needs you once and never shows there again, the next one takes the
//     keyboard and keeps it, and the remark is on the row where decided findings go;
//   - every [data-intent] on the toured cards' tabs, the ones behind a choice that opens a line first too: the part of
//     the page the click changes never shows again a state it had left, whatever kind of request the button sends (a new
//     kind's button is toured by default);
//   - two rows marked read one after the other each go read once.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
// How long the page is watched after a click: past the slowed answer and the reads from before the click after it.
const WATCH = 5200
// Clicks that open a confirm or another page, or take the card away: nothing of theirs stays on the page to watch.
const SKIP = new Set(['delete', 'done.mark', 'done.merge', 'inbox.start', 'inbox.hide'])
const TOUR: [string, string[]][] = [
  ['Make average handle empty lists', ['decisions', 'behaviour']],
  ['Export members as CSV', ['behaviour', 'decisions']],
  ['Show reports in the viewer’s timezone', ['decisions']]
]
const MUST = ['decide']
// Choices that send nothing themselves: each opens a line in its row, and the line's own button records it (a finding's
// Fix it, Drop and Later, components/panels.tsx DecideRow).
const OPENS = '[data-testid=decide] button:visible:not([data-testid=decide-cancel])'
// The kinds Flow does at once (a record written), as the engine lists them: done when answered.
const RECORDS = Object.entries(JSON.parse(readFileSync(join(root, '..', 'lib', 'flowintent_kinds.json'), 'utf8')) as Record<string, { records_only: boolean }>)
  .filter(([, k]) => k.records_only).map(([kind]) => kind)
let app: ElectronApplication
let page: Page
let userData: string

async function launch(env: Record<string, string> = {}) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-never-back-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', ...env } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 900))
  await page.setViewportSize({ width: 1360, height: 900 })
}

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/**
 * Flow's weather: every request takes `delay` ms, and for `lag` ms after Flow takes one, every read of the card's
 * status is the card as it was before the click, marked as being built again, with what runs on it as it is now and
 * the click, once done, listed as applied. `served()`: how many such reads the app was given so far.
 */
async function behind(delay: number, lag: number) {
  await app.evaluate((_e, [delay, lag, records]) => {
    type Status = Record<string, unknown>
    const w = { ids: [] as string[], before: new Map<string, Status>(), until: new Map<string, number>(), served: 0 }
    const g = globalThis as { __flowNet?: Record<string, unknown>; __flowBehind?: typeof w }
    g.__flowBehind = w
    g.__flowNet = {
      ...g.__flowNet,
      intent: {
        delay,
        change: (value: { state?: string } | null, card: string, body: { id: string; kind: string }) => {
          // Flow lists a request as applied once it is done: a record at its answer, here; work it starts when that
          // ends, which the demo data lists itself (main/fixtures-busy.ts). The demo data without an owner answers
          // nothing here, and the request is then done by its older call.
          if (value ? value.state === 'done' : records.includes(body.kind)) w.ids.push(body.id)
          w.until.set(card, Date.now() + lag)
          return value
        }
      },
      markRead: { delay },
      task: {
        change: (value: Status, name: string) => {
          const was = w.before.get(name)
          const applied = [...((value.applied as string[] | undefined) ?? []), ...w.ids]
          const live = Object.fromEntries(['rev', 'entries', 'intents'].filter((k) => k in value).map((k) => [k, value[k]]))
          if (Date.now() < (w.until.get(name) ?? 0)) {
            if (!was) return value
            w.served++
            return { ...was, ...live, applied, stale: true }
          }
          w.before.set(name, structuredClone(value))
          return { ...value, applied }
        }
      }
    }
  }, [delay, lag, RECORDS] as const)
}
const served = () => app.evaluate(() => (globalThis as { __flowBehind?: { served: number } }).__flowBehind?.served ?? 0)
/** Once the weather has the open card as it is now (the `cards`th one opened): what it answers with after the next
 * click. */
const settled = (cards = 1) => expect.poll(() => app.evaluate(() => (globalThis as { __flowBehind?: { before: Map<string, unknown> } }).__flowBehind?.before.size ?? 0), { timeout: 10_000 }).toBeGreaterThanOrEqual(cards)

/**
 * Watches the page in every frame from the next pointer press for `ms`: `what` (a function's source, called with the
 * pressed element) says what is looked at, as a string; returns each state in the order it showed, a state that
 * stayed over several frames once.
 */
async function watch(what: string, ms: number) {
  await page.evaluate(({ what, ms }) => {
    const w = window as unknown as { __watched?: Promise<string[]> }
    const look = new Function(`return (${what})`)() as (el: Element) => () => string
    w.__watched = new Promise((done) => {
      document.addEventListener('pointerdown', (e) => {
        const snap = look(e.target as Element)
        const seen: string[] = [snap()]
        const end = performance.now() + ms
        const frame = () => {
          const now = snap()
          if (now !== seen[seen.length - 1]) seen.push(now)
          if (performance.now() > end) return done(seen)
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }, { capture: true, once: true })
    })
  }, { what, ms })
  return () => page.evaluate(() => (window as unknown as { __watched: Promise<string[]> }).__watched)
}

/** Opens the next choice on the page not opened yet (`done`), and types its line where it needs one: the button that
 * records it, or null when there is none left. */
async function openChoice(done: Set<string>) {
  const all = page.locator(OPENS)
  for (let i = 0, count = await all.count(); i < count; i++) {
    const id = `opens|${await all.nth(i).getAttribute('data-testid')}`
    if (done.has(id)) continue
    done.add(id)
    await all.nth(i).click()
    const line = page.getByTestId('decide-reason')
    const save = line.getByTestId('decide-save')
    if (await save.isDisabled()) await line.getByRole('textbox').fill('It can wait for the next release.')
    await expect(save).toBeEnabled()
    return { b: save, kind: (await save.getAttribute('data-intent')) ?? '' }
  }
  return null
}

/** The states that showed, left, and showed again. */
const cameBack = (seen: string[]) => seen.filter((s, i) => seen.indexOf(s) !== i)

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function onTab(id: string) {
  const tab = page.getByTestId(`tab-${id}`)
  if (!(await tab.isVisible())) return false
  if ((await tab.getAttribute('aria-current')) !== 'page') await tab.click()
  await expect(tab).toHaveAttribute('aria-current', 'page')
  return true
}

test('a finding decided with a remark leaves Needs you once and never shows there again', async () => {
  await launch()
  await openCard('review', 'Fix average')
  await onTab('decisions')
  await expect(page.getByTestId('findings-list')).toBeVisible()
  const needs = page.getByTestId('findings-needs').getByTestId('finding-row')
  const first = needs.first()
  const key = (await first.getAttribute('data-ask-row'))!
  const after = (await needs.nth(1).getAttribute('data-ask-row'))!
  const count = await needs.count()
  await behind(600, 2500)
  await settled()
  await first.getByTestId('finding-comment').click()
  await first.getByTestId('finding-choose-note').fill('Ask why half even.')
  // In every frame: the rows under Needs you, its count, and the row that has the keyboard.
  const watched = await watch(`() => () => JSON.stringify({
    needs: [...document.querySelectorAll('[data-testid=findings-needs] [data-testid=finding-row]')].map((r) => r.getAttribute('data-ask-row')),
    label: document.querySelector('[data-testid=findings-needs-label]')?.textContent ?? null,
    comments: document.querySelector('[data-testid=findings-comments-toggle]')?.textContent ?? null,
    focus: document.activeElement?.closest('[data-testid=finding-row]')?.getAttribute('data-ask-row') ?? null
  })`, WATCH)
  await first.getByTestId('finding-choose-go').click()
  const seen = (await watched()).map((s) => JSON.parse(s) as { needs: string[]; label: string | null; comments: string | null; focus: string | null })
  expect(await served(), 'reads from before the click came after its answer').toBeGreaterThanOrEqual(2)
  // It left once: there in the frames before, in none after.
  const there = seen.map((s) => s.needs.includes(key))
  const left = there.indexOf(false)
  expect(left, 'the row left Needs you').toBeGreaterThan(-1)
  expect(there.slice(left), 'and never showed there again').toEqual(there.slice(left).map(() => false))
  // The count dropped once, and Your comments took it once.
  expect([...new Set(seen.map((s) => s.label))]).toEqual([`Needs you · ${count}`, `Needs you · ${count - 1}`])
  expect(cameBack(seen.map((s) => `${s.label}|${s.comments}|${s.needs.join(',')}`))).toEqual([])
  // The next one that needs the person has the keyboard from the frame the row left, and keeps it.
  expect([...new Set(seen.slice(left).map((s) => s.focus))]).toEqual([after])
  // Where decided findings go, with the remark.
  await page.getByTestId('findings-comments-toggle').click()
  const decided = page.getByTestId('findings-list').locator(`[data-ask-row="${key}"]`)
  await expect(decided).toHaveAttribute('data-state', 'comment')
  await expect(decided.getByTestId('finding-note-text')).toHaveText('Ask why half even.')
  await expect(page.getByTestId('findings-list').locator(`[data-ask-row="${key}"]`)).toHaveCount(1)
})

test('after any click, the part of the page it changes never shows again a state it had left', async () => {
  test.setTimeout(600_000)
  // A test run a click starts goes on for longer than the click is watched: one that ended meanwhile would rightly show
  // its row as it was before the click, tested just now.
  await launch({ FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_FINDINGS: 'average-empty-lists', FLOW_APP_DEMO_REVIEWERS: '1', FLOW_APP_DEMO_TEST_MS: '3000' })
  await behind(500, 2500)
  const clicks: { kind: string; where: string; back: string[]; seen: string[] }[] = []
  // Behaviour's row for running the tests while one it started goes on: its buttons are there again once that ends.
  const testing = page.locator('[data-testid^=run-tests][data-state=testing]')
  for (const [title, tabs] of TOUR) {
    await openCard('build', title)
    await settled(TOUR.findIndex((t) => t[0] === title) + 1)
    for (const tab of tabs) {
      if (!(await onTab(tab))) continue
      const done = new Set<string>()
      for (let n = 0; n < 25; n++) {
        const all = page.locator('[data-intent]:visible:not([disabled])')
        let next: { b: Locator; kind: string } | null = null
        for (let i = 0, count = await all.count(); i < count && !next; i++) {
          const b = all.nth(i)
          const kind = (await b.getAttribute('data-intent')) ?? ''
          const id = `${kind}|${(await b.getAttribute('data-testid')) ?? ''}|${((await b.textContent()) ?? '').trim().slice(0, 40)}`
          if (!kind || SKIP.has(kind) || done.has(id)) continue
          done.add(id)
          next = { b, kind }
        }
        next ??= await openChoice(done)
        if (!next && (await testing.count())) {
          await expect(testing).toHaveCount(0, { timeout: 60_000 })
          continue
        }
        if (!next) break
        // The part of the page the click changes: the outermost [data-intent-region] around the button, by its words
        // and its rows' states. A running clock's seconds are not a state.
        const watched = await watch(`(el) => {
          let region = el.closest('[data-intent-region]')
          for (let up = region?.parentElement?.closest('[data-intent-region]'); up; up = up.parentElement?.closest('[data-intent-region]')) region = up
          return () => !region ? 'none' : !region.isConnected ? 'gone'
            : region.innerText.replace(/\\d+ ?(s|sec|min|m)\\b/g, '#').replace(/\\s+/g, ' ') + ' | ' + [...region.querySelectorAll('[data-state]')].map((x) => x.getAttribute('data-state')).join(',')
        }`, WATCH)
        const clicked = await next.b.click({ timeout: 2000 }).then(() => true, () => false)
        if (!clicked) {
          // Nothing was pressed: the watch is still armed for the next press.
          await page.mouse.click(2, 2)
          await watched()
          continue
        }
        const seen = await watched()
        clicks.push({ kind: next.kind, where: `${title} · ${tab}`, back: cameBack(seen), seen })
        await page.keyboard.press('Escape')
        if (!(await page.getByTestId('head-row').isVisible())) await openCard('build', title)
        await onTab(tab)
      }
    }
  }
  console.log(`\nStates the clicked part showed, Flow slow and behind after each answer:\n${clicks.map((c) => `  ${c.kind} (${c.where}): ${c.seen.length} states${c.back.length ? `, one came back:\n${c.seen.map((x, i) => `      ${i + 1}. ${x}`).join('\n')}` : ''}`).join('\n')}\n`)
  const kinds = new Set(clicks.map((c) => c.kind))
  for (const k of MUST) expect(kinds, `clicked ${k}`).toContain(k)
  expect(await served(), 'reads from before a click came after its answer').toBeGreaterThan(4)
  for (const c of clicks) expect(c.back, `${c.kind} on ${c.where}`).toEqual([])
})

test('two rows marked read one after the other each go read once', async () => {
  await launch()
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-built').click()
  const rows = page.locator('[data-read-key][data-read=unread]')
  await expect(rows.first()).toBeVisible()
  const keys = [(await rows.nth(0).getAttribute('data-read-key'))!, (await rows.nth(1).getAttribute('data-read-key'))!]
  const mark = (key: string) => page.locator(`[data-read-key="${key}"]`).getByTestId('read-mark').first().getByRole('checkbox')
  await behind(500, 2500)
  await settled()
  const watched = await watch(`() => () => JSON.stringify(${JSON.stringify(keys)}.map((k) => document.querySelector('[data-read-key="' + CSS.escape(k) + '"]')?.getAttribute('data-read') ?? null))`, 3500)
  await mark(keys[0]).check()
  await mark(keys[1]).check()
  const seen = (await watched()).map((s) => JSON.parse(s) as (string | null)[])
  for (const i of [0, 1]) {
    const states = seen.map((s) => s[i]).filter((s, n, all) => s !== all[n - 1])
    expect(states, `the ${i ? 'second' : 'first'} row`).toEqual(['unread', 'read'])
  }
  await expect(page.locator(`[data-read-key="${keys[0]}"]`)).toHaveAttribute('data-read', 'read')
  await expect(page.locator(`[data-read-key="${keys[1]}"]`)).toHaveAttribute('data-read', 'read')
})
