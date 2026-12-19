// Settings (design.md sections 33 and 34): one setup for every machine. Models (which AI runs what, from the engine's
// one role table) and Review lanes (which reviews run, for every repository or one, and lanes of one's own). Demo data
// with the demo machines (FLOW_APP_DEMO_MACHINES=1): This Mac has Claude Code and Codex; mini has Gemini too, and its
// Building was set to Codex, whose sign-in there has gone. A machine's page keeps only its AI tools and what isn't set
// up there. Views go to docs/ux/models-*.png and docs/ux/lanes-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')

async function launch() {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-models-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_DOCTOR: 'fine', FLOW_APP_DEMO_MACHINES: '1' } as Record<string, string>
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900))
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
  return { app, page, userData }
}

/** A section in light and dark, scrolled into view: Models by default. */
async function shot(app: ElectronApplication, page: Page, name: string, testid = 'models') {
  const el = page.getByTestId(testid).first()
  await el.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    // A section taller than the window is shown from its top, as the page shows it, never cut under the top bar.
    const tall = await el.evaluate((e) => e.getBoundingClientRect().height > window.innerHeight - 80)
    if (tall) await el.evaluate((e) => e.scrollIntoView({ block: 'start' }))
    await (tall ? page : el).screenshot({ path: join(shots, `${testid === 'models' ? 'models' : testid}-${name}-${theme}.png`) })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test("Settings' Models: six roles as Flow runs them today, a tool per role, Use recommended; every machine gets them, and a machine's page says what isn't set up there", async () => {
  const { app, page, userData } = await launch()
  try {
    // ⌘, opens Settings, as in any Mac app; it says the setup is every machine's.
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.getByTestId('settings')).toBeVisible()
    await expect(page.getByTestId('nav-settings')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('settings-where')).toHaveText(`The same on every machine. Changes save at once and apply to ${THIS_MACHINE}, inference-2 and mini.`)
    const models = page.getByTestId('models')
    await expect(models).toBeVisible()
    // The tools here, then the engine's roles in its order, each row's fields showing what runs, chosen or not.
    await expect(models.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codex'])
    const role = (id: string) => models.locator(`[data-testid=models-role][data-role=${id}]`)
    await expect(models.getByTestId('models-role').locator('span.font-medium')).toHaveText(['Default', 'Building', 'Testing', 'Plan review', 'Code review', 'Write-ups'])
    // Under each role, what it used here this week, so the effort chosen can be judged.
    await expect(role('testing').getByTestId('models-week')).toHaveText('Last 7 days: 4.1M tokens, about $11.20')
    await expect(role('code_review').getByTestId('models-week')).toHaveText('Last 7 days: 5.9M tokens, at least $7.80')
    await expect(models.getByTestId('models-today')).toHaveCount(0)
    await expect(role('plan_review').getByTestId('models-tool-select')).toHaveValue('claude')
    await expect(role('plan_review').getByTestId('models-model')).toHaveValue('fable')
    await expect(role('writeups').getByTestId('models-model')).toHaveValue('sonnet')
    await expect(role('writeups').getByTestId('models-effort')).toHaveValue('xhigh')
    await expect(role('build').getByTestId('models-model')).toHaveAttribute('placeholder', 'Claude Code decides')
    // Code review's mix is a choice in the tool field: no model or effort, a line saying what it does.
    await expect(role('code_review').getByTestId('models-tool-select')).toHaveValue('mix')
    await expect(role('code_review').getByTestId('models-mix')).toHaveText('Each review runs on the tool it was made for.')
    await expect(role('code_review').getByTestId('models-model')).toHaveCount(0)
    // Nobody chose these: nothing to reset.
    await expect(models.getByTestId('models-reset')).toHaveCount(0)
    // Use recommended is a quiet link by the title, saying what it sets and why only on hover; none where it already
    // runs so.
    await expect(models.getByTestId('models-recommend')).toHaveCount(0)
    await expect(role('default').getByTestId('models-use-recommended')).toHaveCount(0)
    await expect(role('build').getByTestId('models-use-recommended')).toHaveAttribute('title', 'Sets Claude Code · claude-opus-5-5 · high. The strongest model you have: it writes the code.')
    await expect(role('build').getByTestId('models-effort').locator('option').first()).toHaveText('Claude Code decides')
    // Only tools set up here can be chosen.
    const options = role('build').getByTestId('models-tool-select').locator('option')
    await expect(options).toHaveText(['Claude Code', 'Codex', 'Gemini CLI (not set up)'])
    await expect(options.nth(2)).toBeDisabled()
    await expect(role('code_review').getByTestId('models-tool-select').locator('option')).toHaveText(['Claude Code and Codex', 'Claude Code', 'Codex', 'Gemini CLI (not set up)'])
    await shot(app, page, 'this-mac')

    // Use recommended sets the role, at once: the tool, its model and effort show as chosen.
    await role('build').getByTestId('models-use-recommended').click()
    await expect(role('build')).toHaveAttribute('data-set', 'claude')
    await expect(role('build').getByTestId('models-model')).toHaveValue('claude-opus-5-5')
    await expect(role('build').getByTestId('models-effort')).toHaveValue('high')
    await expect(role('build').getByTestId('models-use-recommended')).toHaveCount(0)
    await expect(role('build').getByTestId('models-reset')).toHaveText('Reset')
    // Testing, unset, runs as Building now does; its medium effort comes only from its own Use recommended.
    await expect(role('testing')).not.toHaveAttribute('data-set')
    await expect(role('testing').getByTestId('models-model')).toHaveValue('claude-opus-5-5')
    await expect(role('testing').getByTestId('models-effort')).toHaveValue('high')
    await expect(role('testing').getByTestId('models-use-recommended')).toHaveAttribute('title',
      /^Sets Claude Code · claude-opus-5-5 · medium\. It mostly drives the browser and records what it sees, so medium effort is enough and costs less; put it back to high if its verdicts look wrong\.$/)
    await role('testing').getByTestId('models-use-recommended').click()
    await expect(role('testing')).toHaveAttribute('data-set', 'claude')
    await expect(role('testing').getByTestId('models-effort')).toHaveValue('medium')
    await expect(role('build').getByTestId('models-effort')).toHaveValue('high')
    // The model's suggestions are the app's own list, in its normal weight (the browser's datalist drew them bold),
    // and picking one saves it.
    await role('build').getByTestId('models-model').click()
    const suggestions = role('build').getByTestId('models-model-option')
    await expect(suggestions.first()).toBeVisible()
    expect(await suggestions.first().evaluate((el) => getComputedStyle(el).fontWeight)).toBe('400')
    await shot(app, page, 'model-list')
    await suggestions.filter({ hasText: 'claude-sonnet-5-5' }).click()
    await expect(role('build').getByTestId('models-model-list')).toHaveCount(0)
    await expect(role('build').getByTestId('models-model')).toHaveValue('claude-sonnet-5-5')
    await page.keyboard.press('Tab')
    await role('build').getByTestId('models-use-recommended').click()
    await expect(role('build').getByTestId('models-model')).toHaveValue('claude-opus-5-5')
    // Another tool for Code review: Codex, its model typed freely and its own efforts.
    await role('code_review').getByTestId('models-tool-select').selectOption('codex')
    await expect(role('code_review')).toHaveAttribute('data-set', 'codex')
    await expect(role('code_review').getByTestId('models-effort').locator('option')).toHaveText(['Codex decides', 'low', 'medium', 'high', 'xhigh'])
    await role('code_review').getByTestId('models-model').fill('gpt-5.5')
    await role('code_review').getByTestId('models-model').press('Enter')
    await expect(role('code_review').getByTestId('models-model')).toHaveValue('gpt-5.5')
    // A review only reads: nothing to warn about. Write-ups on Codex edit files, outside Flow's command checks.
    await expect(role('code_review').getByTestId('models-warning')).toHaveCount(0)
    await role('writeups').getByTestId('models-tool-select').selectOption('codex')
    await expect(role('writeups').getByTestId('models-warning')).toHaveText([/^Flow's command checks .* apply only to Claude Code; its sandbox keeps its edits inside the change's folders\.$/])
    await shot(app, page, 'this-mac-set')
    // The mix puts Code review back to Flow's own choice.
    await role('code_review').getByTestId('models-tool-select').selectOption('mix')
    await expect(role('code_review')).not.toHaveAttribute('data-set')
    await expect(role('code_review').getByTestId('models-mix')).toBeVisible()
    await expect(role('code_review').getByTestId('models-reset')).toHaveCount(0)
    // Reset hands a chosen row back to Flow: its fields show what Flow runs again, and Reset goes.
    await role('build').getByTestId('models-reset').click()
    await expect(role('build')).not.toHaveAttribute('data-set')
    await expect(role('build').getByTestId('models-tool-select')).toHaveValue('claude')
    await expect(role('build').getByTestId('models-model')).toHaveValue('')
    await expect(role('build').getByTestId('models-effort')).toHaveValue('')
    await expect(role('build').getByTestId('models-reset')).toHaveCount(0)
    await expect(role('build').getByTestId('models-use-recommended')).toBeVisible()

    await expect(page.getByTestId('settings-not-everywhere')).toHaveCount(0)

    // This Mac's page: only its AI tools, and the way to Settings. Nothing to choose there.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    const here = page.getByTestId('models')
    await expect(here.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codex'])
    await expect(here.getByTestId('models-tool-select')).toHaveCount(0)
    await here.getByTestId('models-open-settings').click()
    await expect(page.getByTestId('settings')).toBeVisible()

    // mini took This Mac's choices: Write-ups names Codex, whose sign-in there is gone, so its page says so, with Set up.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=mini]').getByTestId('machine-name').click()
    const there = page.getByTestId('machine-detail').getByTestId('models')
    await expect(there.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codexnot signed in· not used', 'Gemini CLI'])
    await expect(there.getByTestId('models-role')).toHaveCount(1)
    await expect(there.getByTestId('models-role')).toHaveText(/^Write-ups\s*uses Codex, which isn't set up on mini\s*·\s*Set up$/)
    await shot(app, page, 'remote')
    // Set up opens that machine's setup.
    await there.getByTestId('models-set-up').click()
    await expect(page.getByTestId('machine-setup')).toBeVisible()
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('Settings\' Review lanes: a preset for every repository, one repository its own, a lane of your own, and back', async () => {
  const { app, page, userData } = await launch()
  try {
    await page.getByTestId('nav-settings').click()
    const lanes = page.getByTestId('lanes')
    await expect(lanes).toBeVisible()
    const lane = (id: string) => lanes.locator(`[data-testid=lane][data-lane=${id}]`)
    // Nothing set: every lane runs, which is Thorough.
    await expect(lanes.locator('[data-testid=lanes-preset][aria-checked=true]')).toHaveText('Thorough')
    await expect(lanes.getByTestId('lane')).toHaveCount(12)
    await expect(lanes.locator('[data-testid=lane][data-on]')).toHaveCount(12)
    await shot(app, page, 'thorough', 'lanes')

    // Quick for every repository: the bug review alone, and the last lane on can't be turned off.
    await lanes.locator('[data-testid=lanes-preset][data-preset=quick]').click()
    await expect(lanes.locator('[data-testid=lanes-preset][aria-checked=true]')).toHaveText('Quick')
    await expect(lanes.locator('[data-testid=lane][data-on]')).toHaveCount(1)
    await expect(lane('review-bugs').getByTestId('lane-toggle')).toBeDisabled()
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Quick, unless a repository has its own')
    // Turning one more on is a choice of one's own.
    await lane('review-security').getByTestId('lane-toggle').click()
    await expect(lane('review-security').getByTestId('lane-toggle')).toBeChecked()
    await expect(lanes.locator('[data-testid=lanes-preset][aria-checked=true]')).toHaveCount(0)
    await expect(lanes.getByTestId('lanes-preset-says')).toHaveText('Lanes picked one by one.')

    // One repository keeps every lane: it follows the default until something changes there.
    const repo = await lanes.getByTestId('lanes-scope').locator('option').nth(1).getAttribute('value')
    expect(repo).toBeTruthy()
    await lanes.getByTestId('lanes-scope').selectOption(repo!)
    await expect(lanes.getByTestId('lanes-choice')).toContainText("Follows every repository's")
    await lanes.locator('[data-testid=lanes-preset][data-preset=thorough]').click()
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Thorough')
    await expect(lanes.getByTestId('lanes-scope').locator('option').nth(1)).toContainText('its own')

    // A lane of one's own, there: a name and what to look for, on where it was added.
    await lanes.getByTestId('lanes-add').click()
    await lanes.getByTestId('lane-name').fill('Rate limits')
    await lanes.getByTestId('lane-look-for').fill('Every new public endpoint has a rate limit, and a test that hits it.')
    await lanes.getByTestId('lane-keep').click()
    await expect(lane('review-lane-rate-limits')).toHaveAttribute('data-on', 'true')
    await expect(lane('review-lane-rate-limits')).toContainText('Rate limitsYours')
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Thorough, plus Rate limits')
    await shot(app, page, 'own', 'lanes')
    // A name Flow's lanes already have is refused, in words.
    await lanes.getByTestId('lanes-add').click()
    await lanes.getByTestId('lane-name').fill('Security')
    await lanes.getByTestId('lane-look-for').fill('x')
    await lanes.getByTestId('lane-keep').click()
    await expect(page.getByTestId('lanes-error-line')).toHaveText('there is already a lane called Security')
    await lanes.getByTestId('lane-form').getByRole('button', { name: 'Cancel' }).click()

    // Edit it, then remove it everywhere; then the repository follows every repository's again.
    await lane('review-lane-rate-limits').hover()
    await lane('review-lane-rate-limits').getByTestId('lane-edit').click()
    await lanes.getByTestId('lane-look-for').fill('Public endpoints are rate limited.')
    await lanes.getByTestId('lane-keep').click()
    await expect(lane('review-lane-rate-limits')).toContainText('Public endpoints are rate limited.')
    await lane('review-lane-rate-limits').hover()
    await lane('review-lane-rate-limits').getByTestId('lane-remove').click()
    await lane('review-lane-rate-limits').getByTestId('lane-remove-yes').click()
    await expect(lane('review-lane-rate-limits')).toHaveCount(0)
    await lanes.getByTestId('lanes-inherit').click()
    await expect(lanes.getByTestId('lanes-choice')).toContainText("Follows every repository's: 2 of 12 lanes")
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
