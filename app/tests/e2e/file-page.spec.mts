// A card's own page (a follow-up round) in its sandboxed frame shows text written from a PR, and every flow-file
// answer is readable by it: it can still run its own scripts, but it sends nothing anywhere, flow-file included
// (index.ts, FILE_PAGE_CSP). The window itself still reads a card's files.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const TASK = 'review-fix-average'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-file-page-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  // Nothing on the web is fetched in tests (the pages carry their libraries).
  await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_d, cb) => cb({ cancel: true })))
  page = await app.firstWindow()
  await expect(page.getByTestId('nav-build')).toBeVisible()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test("a card's page in its frame cannot read flow-file answers or send them on", async () => {
  // The window reads a card's files as before.
  const fromWindow = await page.evaluate(async (t) => {
    const r = await fetch(`flow-file://task/${t}/followup/round-1.html`)
    return { ok: r.ok, csp: r.headers.get('content-security-policy') }
  }, TASK)
  expect(fromWindow.ok).toBe(true)
  expect(fromWindow.csp).toContain("default-src 'none'")

  await page.evaluate((t) => {
    const f = document.createElement('iframe')
    f.setAttribute('sandbox', 'allow-scripts')
    f.src = `flow-file://task/${t}/followup/round-1.html`
    document.body.appendChild(f)
  }, TASK)
  await expect.poll(() => page.frames().some((f) => f.url().endsWith('/followup/round-1.html'))).toBe(true)
  const frame = page.frames().find((f) => f.url().endsWith('/followup/round-1.html'))!
  await frame.waitForLoadState('domcontentloaded')
  // It renders with the library it carries: none comes from the web, which the policy no longer allows.
  expect(await frame.evaluate(() => typeof (window as unknown as { marked?: unknown }).marked)).toBe('object')
  expect(fromWindow.csp).not.toContain('https:')
  await expect.poll(() => frame.evaluate(() => document.querySelectorAll('main p, main li, main h2, main h3').length)).toBeGreaterThan(0)
  const read = await frame.evaluate(async (t) => {
    try {
      const r = await fetch(`flow-file://task/${t}/walkthrough.html`)
      return `read ${r.status}`
    } catch {
      return 'refused'
    }
  }, TASK)
  expect(read).toBe('refused')
  // Nor out to anywhere else (a 127.0.0.1 address: nothing leaves the Mac).
  const sent = await frame.evaluate(async () => {
    try {
      await fetch('http://127.0.0.1:9/x', { mode: 'no-cors' })
      return 'sent'
    } catch {
      return 'refused'
    }
  })
  expect(sent).toBe('refused')
})
