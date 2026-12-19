// Whether each decision is followed (design.md section 19), judged from what was seen running: the status chip beside
// each answer with its why and What you'd see (the evidence's screenshot one click from full size), the counts above
// them, a decision not followed said by the Next panel with Fix the code and Change the decision, and Show it, which
// reruns the tests that would show it. Saved in light and dark to docs/ux/followed-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-followed-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => void ((globalThis as unknown as { __opened: string[] }).__opened ??= []).push(url)
  })
  page = await app.firstWindow()
  await size(1100, 900)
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

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const row = (id: string) => page.locator(`[data-testid=decision][data-entity="${id}"]`)

/** Nothing in a decision row sticks out of it, and the page never scrolls sideways. */
async function overflow() {
  return page.evaluate(() => {
    const bad: string[] = []
    for (const box of document.querySelectorAll('[data-testid="decision"], [data-testid="stops"]')) {
      const r = box.getBoundingClientRect()
      for (const el of box.querySelectorAll('*')) {
        const e = el.getBoundingClientRect()
        if (!e.width || ['fixed', 'absolute'].includes(getComputedStyle(el).position)) continue
        if (e.right > r.right + 1) bad.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" crosses by ${Math.round(e.right - r.right)}px`)
      }
    }
    const content = document.querySelector('.content')
    if (content && content.scrollWidth > content.clientWidth + 1) bad.push('the page scrolls sideways')
    return [...new Set(bad)].slice(0, 8)
  })
}

/** The whole page, however long: the window grows to hold it for the shot. */
async function shoot(name: string) {
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 6000)
  })
  await size(1100, Math.max(height, 900))
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await page.waitForTimeout(150)
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 900)
}

test('each decision says whether it is followed, from what was seen running', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    const view = page.getByTestId('decisions-view')
    // No summary line: the header and the groups count them (QA 2026-12-13); nothing is not followed here.
    await expect(view.getByTestId('decisions-summary')).toHaveCount(0)
    await expect(view.getByTestId('followed-not')).toHaveCount(0)
    // Made choices nothing is wrong with are on the record (0.5.1): its one line opened, and their rows.
    await view.getByTestId('decisions-record-line').click()
    for (const id of ['plan:Q4', 'discuss:D1', 'plan:Q1']) await row(id).getByTestId('decision-fold').click()

    // Followed: the chip beside the answer, why in a quiet line, and What you'd see with what showed it.
    const q4 = row('plan:Q4')
    await expect(q4.getByTestId('decision-followed')).toHaveText('Followed')
    await expect(q4.getByTestId('decision-followed-why')).toHaveText('The export test and your own look both show it there.')
    const line = q4.getByTestId('expect')
    await expect(line).toHaveAttribute('data-seen', 'seen')
    await expect(line).toContainText('Export CSV sits beside Invite member')
    await expect(line.getByTestId('expect-shot')).toHaveCount(2)
    // Not seen yet and out of date, each with Show it.
    await expect(row('plan:Q2#2').getByTestId('decision-followed')).toHaveText('Not seen yet')
    await expect(row('plan:Q2#2').getByTestId('decision-show')).toBeVisible()
    await expect(row('discuss:D1').getByTestId('decision-followed')).toHaveText('Out of date')
    await expect(q4.getByTestId('decision-show')).toHaveCount(0)
    expect(await overflow()).toEqual([])
    await shoot(`followed-decisions-${theme}`)
  }

  // The screenshot opens full size in one click.
  const q4 = row('plan:Q4')
  await q4.getByTestId('expect-shot').first().locator('button').click()
  await expect(page.getByTestId('media-viewer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-viewer')).toHaveCount(0)
  // A ref without media is a chip: CI's opens its page; a test's opens Behaviour at what it proves.
  const ci = row('plan:Q1').getByTestId('expect-ref').filter({ hasText: 'unit' })
  await expect(ci).toHaveAttribute('data-kind', 'ci')
  await ci.click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened?: string[] }).__opened ?? [])).toContain('https://github.com/acme/app/actions/runs/1')
})

test('Show it reruns the tests that would show a decision, and it reads followed once they hold', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('decisions-record-line').click()
  const d1 = row('discuss:D1')
  await d1.getByTestId('decision-fold').click()
  await expect(d1.getByTestId('decision-followed')).toHaveText('Out of date')
  await d1.getByTestId('decision-show').click()
  await expect(d1.getByTestId('decision-show')).toHaveText('Showing it…')
  await expect(d1.getByTestId('decision-followed')).toHaveText('Followed', { timeout: 15_000 })
  await expect(d1.getByTestId('decision-show')).toHaveCount(0)
})

test('a decision not followed is a Needs-you item: what you would see, what was seen instead, and three ways on', async () => {
  // The engine's record and needs-you item for a decision a test saw not followed (docs/shapes-record.md).
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }).__flowFixtures
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      if (n !== 'members-csv') return s
      const rec = s.record as { decisions: Record<string, unknown>[]; evidence: Record<string, unknown>[]; attention: { look: unknown[]; rest: { ids: string[] } } }
      const instead = 'A second export started too; two emails arrived.'
      return {
        ...s,
        record: {
          ...rec,
          evidence: rec.evidence.map((e) => (e.id === 'test:T5' ? { ...e, result: 'fails', raw_result: 'fail', fresh: true, observed: instead } : e)),
          decisions: rec.decisions.map((d) => (d.id === 'discuss:D1' ? {
            ...d,
            expect: [{ id: 'E1', what: 'A second export while one runs is refused, saying one is on its way', via: 'test', state: 'not_followed', refs: ['test:T5'] }],
            followed: { state: 'not_followed', why: 'The test started a second export while one ran.', refs: ['test:T5'], checked_at: '2026-12-12T12:00:00', instead }
          } : d)),
          // Not followed, it is worth a second look (lib/flowattention.py's W1).
          attention: { ...rec.attention, look: [...rec.attention.look, { id: 'discuss:D1', why: 'not_followed', with: [], judged: true }],
            rest: { ...rec.attention.rest, ids: rec.attention.rest.ids.filter((id) => id !== 'discuss:D1') } }
        },
        needs_you: [...((s.needs_you as unknown[]) ?? []), { code: 'decision_not_followed', title: 'A decision is not followed', detail: null, action: 'decisions',
          items: [{ key: 'discuss:D1', label: 'Refuse it, saying one is already on its way', instead }], decisions: ['discuss:D1'] }]
      }
    }
  })
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await openCard('Export members as CSV')
    // The Next panel says it, with what the test saw instead and the two ways on (design.md section 24).
    const next = page.getByTestId('next')
    await expect(next).toHaveAttribute('data-state', 'needs_you')
    await expect(next.getByTestId('next-says')).toHaveText("What was built doesn't follow a decision: Refuse it, saying one is already on its way.")
    await expect(next.getByTestId('next-note').first()).toHaveText(/^Seen instead: A second export started too; two emails arrived/)
    await expect(next.getByTestId('primary')).toHaveText('Fix the code')
    await expect(next.getByTestId('next-secondary')).toHaveText('Change the decision')
    expect(await overflow()).toEqual([])
    await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
    await page.screenshot({ path: join(shots, `followed-needs-you-${theme}.png`), animations: 'disabled' })
  }
  // The note opens Decisions at that decision, with the test that saw it.
  await page.getByTestId('next').getByTestId('next-note').first().click()
  await expect(row('discuss:D1')).toBeFocused()
  await expect(row('discuss:D1').getByTestId('decision-followed')).toHaveCount(0)
  // The one state that needs the person, said once, as why it is worth a second look.
  await expect(row('discuss:D1').getByTestId('decision-reason')).toHaveText('Not followed')

  // Change the decision: what holds now, recorded to replace it, from its row (the Next panel takes it back to
  // Decisions from another tab).
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('next').getByTestId('next-secondary').click()
  await expect(row('discuss:D1').getByTestId('record-say-form')).toBeVisible()
  await page.keyboard.press('Escape')

  // Fix the code: Fix it's path, told the decision, what you'd see and what was seen instead.
  await page.getByTestId('next').getByTestId('primary').click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __flowFixes?: { message: string; noNext: boolean }[] }).__flowFixes?.at(-1) ?? null)).toEqual({
    name: 'members-csv',
    message: 'Make the code follow this decision: Refuse it, saying one is already on its way. If it\'s followed, you\'d see: A second export while one runs is refused, saying one is on its way. ' +
      'The test saw instead: A second export started too; two emails arrived. Change the code, not the decision, then run the test that showed it.',
    noNext: false
  })
})
