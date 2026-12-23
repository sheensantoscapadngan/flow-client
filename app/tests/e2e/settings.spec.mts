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
import { screenshot } from '../helpers/screenshot.mts'
import { expectLineWhole, expectWhole } from '../helpers/whole.mts'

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
    await screenshot(tall ? page : el, join(shots, `${testid === 'models' ? 'models' : testid}-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test("Settings' Models: seven roles as Flow runs them today, a tool per role, Use recommended; every machine gets them, and a machine's page says what isn't set up there", async () => {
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
    await expect(models.getByTestId('models-role').locator('span.font-medium')).toHaveText(['Default', 'Building', 'Testing', 'Plan review', 'Code review', 'Second look', 'Write-ups'])
    await expect(models.getByTestId('models-today')).toHaveCount(0)
    await expect(role('plan_review').getByTestId('models-tool-select')).toHaveValue('claude')
    await expect(role('plan_review').getByTestId('models-model')).toHaveValue('fable')
    await expect(role('writeups').getByTestId('models-model')).toHaveValue('sonnet')
    await expect(role('writeups').getByTestId('models-effort')).toHaveValue('xhigh')
    await expect(role('build').getByTestId('models-model')).toHaveAttribute('placeholder', 'Claude Code decides')
    // Code review is one tool, the main reviewer: unset, the one that didn't build (Codex). The Second look, the other.
    await expect(role('code_review').getByTestId('models-tool-select')).toHaveValue('codex')
    await expect(role('code_review').getByTestId('models-model')).toHaveAttribute('placeholder', 'Codex decides')
    await expect(role('second_look').getByTestId('models-tool-select')).toHaveValue('claude')
    await expect(role('second_look').getByTestId('models-use-recommended')).toHaveAttribute('title', /^Sets Claude Code · opus\. /)
    await expect(models.getByTestId('models-mix')).toHaveCount(0)
    // Nobody chose these: nothing to reset.
    await expect(models.getByTestId('models-reset')).toHaveCount(0)
    // Use recommended is a quiet link by the title, saying what it sets and why only on hover; none where it already
    // runs so.
    await expect(models.getByTestId('models-recommend')).toHaveCount(0)
    await expect(role('default').getByTestId('models-use-recommended')).toHaveCount(0)
    await expect(role('build').getByTestId('models-use-recommended')).toHaveAttribute('title', 'Sets Claude Code · opus · high. The strongest model you have: it writes the code.')
    await expect(role('build').getByTestId('models-effort').locator('option').first()).toHaveText('Claude Code decides')
    // Only tools set up here can be chosen.
    const options = role('build').getByTestId('models-tool-select').locator('option')
    await expect(options).toHaveText(['Claude Code', 'Codex', 'Gemini CLI (not set up)'])
    await expect(options.nth(2)).toBeDisabled()
    await expect(role('code_review').getByTestId('models-tool-select').locator('option')).toHaveText(['Claude Code', 'Codex', 'Gemini CLI (not set up)'])
    await shot(app, page, 'this-mac')

    // Use recommended sets the role, at once: the tool, its model and effort show as chosen.
    await role('build').getByTestId('models-use-recommended').click()
    await expect(role('build')).toHaveAttribute('data-set', 'claude')
    await expect(role('build').getByTestId('models-model')).toHaveValue('opus')
    await expect(role('build').getByTestId('models-effort')).toHaveValue('high')
    await expect(role('build').getByTestId('models-use-recommended')).toHaveCount(0)
    await expect(role('build').getByTestId('models-reset')).toHaveText('Reset')
    // Testing, unset, runs as Building now does; its medium effort comes only from its own Use recommended.
    await expect(role('testing')).not.toHaveAttribute('data-set')
    await expect(role('testing').getByTestId('models-model')).toHaveValue('opus')
    await expect(role('testing').getByTestId('models-effort')).toHaveValue('high')
    await expect(role('testing').getByTestId('models-use-recommended')).toHaveAttribute('title',
      /^Sets Claude Code · opus · medium\. It mostly drives the browser and records what it sees, so medium effort is enough and costs less; put it back to high if its verdicts look wrong\.$/)
    await role('testing').getByTestId('models-use-recommended').click()
    await expect(role('testing')).toHaveAttribute('data-set', 'claude')
    await expect(role('testing').getByTestId('models-effort')).toHaveValue('medium')
    await expect(role('build').getByTestId('models-effort')).toHaveValue('high')
    // The model's suggestions are the app's own list, in its normal weight (the browser's datalist drew them bold),
    // and picking one saves it.
    // Every row's list shows whole, the last row's too, at the bottom of its card and of the window; and every field's
    // text has its whole line.
    for (const id of ['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups']) {
      for (const at of ['end', 'start'] as const) {
        await role(id).evaluate((el, block) => el.scrollIntoView({ block }), at)
        await role(id).getByTestId('models-model').click()
        await expectWhole(role(id).getByTestId('models-model-list'))
        await page.keyboard.press('Escape')
        await expect(role(id).getByTestId('models-model-list')).toHaveCount(0)
      }
      for (const field of ['models-tool-select', 'models-model', 'models-effort']) await expectLineWhole(role(id).getByTestId(field))
    }
    await expectLineWhole(page.getByTestId('lanes-scope'))
    await role('writeups').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await role('writeups').getByTestId('models-model').click()
    await shot(app, page, 'model-list-last')
    await page.keyboard.press('Escape')
    await role('build').getByTestId('models-model').click()
    const suggestions = role('build').getByTestId('models-model-option')
    await expect(suggestions.first()).toBeVisible()
    expect(await suggestions.first().evaluate((el) => getComputedStyle(el).fontWeight)).toBe('400')
    await shot(app, page, 'model-list')
    // They are what the tool itself offers: its moving names first, each with the exact model it stands for today.
    await expect(suggestions).toHaveText(['opusfollows the newest · now claude-opus-5-5', 'sonnetfollows the newest · now claude-sonnet-5-5',
      'haikufollows the newest · now claude-haiku-5-5', 'fablefollows the newest · now claude-fable-5-2', 'claude-opus-5Opus 5', 'claude-sonnet-5Sonnet 5'])
    await role('build').locator('[data-testid=models-model-option][data-model=sonnet]').click()
    await expect(role('build').getByTestId('models-model-list')).toHaveCount(0)
    await expect(role('build').getByTestId('models-model')).toHaveValue('sonnet')
    await expect(role('build').getByTestId('models-check')).toHaveText('Claude Code accepted sonnet: today it runs as claude-sonnet-5-5.')
    await page.keyboard.press('Tab')
    await role('build').getByTestId('models-use-recommended').click()
    await expect(role('build').getByTestId('models-model')).toHaveValue('opus')
    // Code review's model, typed freely, makes the row chosen as it runs: Codex, with its own efforts.
    await role('code_review').getByTestId('models-model').fill('gpt-5.5')
    await role('code_review').getByTestId('models-model').press('Enter')
    await expect(role('code_review')).toHaveAttribute('data-set', 'codex')
    await expect(role('code_review').getByTestId('models-effort').locator('option')).toHaveText(['Codex decides', 'low', 'medium', 'high', 'xhigh'])
    await expect(role('code_review').getByTestId('models-model')).toHaveValue('gpt-5.5')
    // A review only reads: nothing to warn about. Write-ups on Codex edit files, outside Flow's command checks.
    await expect(role('code_review').getByTestId('models-warning')).toHaveCount(0)
    await role('writeups').getByTestId('models-tool-select').selectOption('codex')
    await expect(role('writeups').getByTestId('models-warning')).toHaveText([/^Flow's command checks .* apply only to Claude Code; its sandbox keeps its edits inside the change's folders\.$/])
    await shot(app, page, 'this-mac-set')
    // The Second look set to Code review's own tool runs on the other one, and says why; Reset hands it back.
    await role('second_look').getByTestId('models-tool-select').selectOption('codex')
    await expect(role('second_look')).toHaveAttribute('data-set', 'codex')
    await expect(role('second_look').getByTestId('models-tool-select')).toHaveValue('claude')
    await expect(role('second_look').getByTestId('models-instead')).toHaveText('Set to Codex, which Code review runs on, so it runs on Claude Code.')
    await role('second_look').getByTestId('models-reset').click()
    await expect(role('second_look')).not.toHaveAttribute('data-set')
    await expect(role('second_look').getByTestId('models-instead')).toHaveCount(0)
    // Reset puts Code review back to Flow's own choice.
    await role('code_review').getByTestId('models-reset').click()
    await expect(role('code_review')).not.toHaveAttribute('data-set')
    await expect(role('code_review').getByTestId('models-tool-select')).toHaveValue('codex')
    await expect(role('code_review').getByTestId('models-model')).toHaveValue('')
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

test("Settings' Models follow the tool: a typed model is checked with it and saved only when accepted, a row says what it last ran on, and an exact model says when the tool has another", async () => {
  const { app, page, userData } = await launch()
  try {
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    const models = page.getByTestId('models')
    const role = (id: string) => models.locator(`[data-testid=models-role][data-role=${id}]`)
    // Plan review runs on Claude Code's moving name; the row says the exact model its last run reported.
    await expect(role('plan_review').getByTestId('models-model')).toHaveValue('fable')
    await expect(role('plan_review').getByTestId('models-ran')).toHaveText('Last ran on claude-fable-5-2')
    await expect(role('build').getByTestId('models-ran')).toHaveCount(0)
    await expect(models.getByTestId('models-newer')).toHaveCount(0)

    // A typed model the tool doesn't offer: said in plain words, and not saved (the row is still Flow's choice).
    const field = role('build').getByTestId('models-model')
    await field.fill('claude-typo-9')
    await field.press('Enter')
    await expect(role('build').getByTestId('models-check')).toHaveAttribute('data-state', 'unknown')
    await expect(role('build').getByTestId('models-check')).toHaveText("Claude Code doesn't offer a model named claude-typo-9 to this account. Check the spelling, or pick one it offers. Not saved.")
    await expect(role('build')).not.toHaveAttribute('data-set')
    await expect(role('build').getByTestId('models-reset')).toHaveCount(0)
    await shot(app, page, 'check-unknown')
    // One the tool knows but the plan doesn't include: not saved either.
    await field.fill('claude-opus-lab')
    await field.press('Enter')
    await expect(role('build').getByTestId('models-check')).toHaveText("Claude Code knows claude-opus-lab, but it isn't available on your plan. Not saved.")
    await expect(role('build')).not.toHaveAttribute('data-set')
    // Any model the tool accepts can be typed: accepted, it is saved, and offered from then on.
    await field.fill('claude-opus-4-9')
    await field.press('Enter')
    await expect(role('build').getByTestId('models-check')).toHaveText('Claude Code accepted claude-opus-4-9.')
    await expect(role('build')).toHaveAttribute('data-set', 'claude')
    await expect(field).toHaveValue('claude-opus-4-9')
    // An exact model in a family the tool has moved on in: one quiet line, and nothing changes until Switch to it.
    await expect(role('build').getByTestId('models-newer')).toHaveText('Claude Code now offers Opus 5.5.Switch to it')
    await expect(field).toHaveValue('claude-opus-4-9')
    await shot(app, page, 'newer')
    await role('build').getByTestId('models-newer-switch').click()
    await expect(field).toHaveValue('opus')
    await expect(role('build').getByTestId('models-newer')).toHaveCount(0)
    await field.click()
    await expect(role('build').locator('[data-testid=models-model-option][data-model=claude-opus-4-9]')).toBeVisible()
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('Settings\' Review lanes: presets first, the lanes one by one on demand, Custom when they are no preset, one repository its own, a lane of your own, and back', async () => {
  const { app, page, userData } = await launch()
  try {
    await page.getByTestId('nav-settings').click()
    const lanes = page.getByTestId('lanes')
    await expect(lanes).toBeVisible()
    const lane = (id: string) => lanes.locator(`[data-testid=lane][data-lane=${id}]`)
    const chosen = lanes.locator('[data-testid=lanes-preset][aria-checked=true]')
    const oneByOne = lanes.getByTestId('lanes-one-by-one')
    // Nothing set: Standard. Three presets and the chosen one's line; the lanes wait behind one closed row.
    await expect(lanes.getByTestId('lanes-preset')).toHaveText(['Thorough', 'Standard', 'Quick'])
    await expect(chosen).toHaveText('Standard')
    await expect(lanes.getByTestId('lanes-preset-says')).toHaveText('What breaks, and what it can break elsewhere.')
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Standard, unless a repository has its own')
    await expect(oneByOne).toHaveAttribute('aria-expanded', 'false')
    await expect(oneByOne).toHaveText(/^Choose lanes one by one · 7 of 12 on\s*Show$/)
    // With a second AI tool set up, nothing chosen is skipped here.
    await expect(lanes.getByTestId('lanes-skipped')).toHaveCount(0)
    await expect(lanes.getByTestId('lane')).toHaveCount(0)
    await expect(lanes.getByTestId('lanes-add')).toHaveCount(0)
    await shot(app, page, 'standard', 'lanes')

    // Opened: every lane, Standard's seven on, then Add a lane.
    await oneByOne.click()
    await expect(oneByOne).toHaveAttribute('aria-expanded', 'true')
    await expect(lanes.getByTestId('lane')).toHaveCount(12)
    await expect(lanes.locator('[data-testid=lane][data-on]')).toHaveCount(7)
    await expect(lanes.getByTestId('lanes-add')).toBeVisible()
    // Bugs, second look runs on the Second look's tool, and says which; the other lanes on the main reviewer.
    await expect(lane('review-bugs-codex').getByTestId('lane-runs-on')).toHaveText('Runs on the Second look: Claude Code')
    await expect(lanes.getByTestId('lane-runs-on')).toHaveCount(1)

    // Quick for every repository: the bug review alone, and the last lane on can't be turned off.
    await lanes.locator('[data-testid=lanes-preset][data-preset=quick]').click()
    await expect(chosen).toHaveText('Quick')
    await expect(lanes.locator('[data-testid=lane][data-on]')).toHaveCount(1)
    await expect(lane('review-bugs').getByTestId('lane-toggle')).toBeDisabled()
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Quick, unless a repository has its own')
    // Turning one more on is no preset: Custom, said as a choice of its own with how many lanes run.
    await lane('review-security').getByTestId('lane-toggle').click()
    await expect(lane('review-security').getByTestId('lane-toggle')).toBeChecked()
    await expect(chosen).toHaveText('Custom')
    await expect(lanes.getByTestId('lanes-preset')).toHaveText(['Thorough', 'Standard', 'Quick', 'Custom'])
    await expect(lanes.getByTestId('lanes-preset-says')).toHaveText('2 lanes, picked one by one.')
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Custom, unless a repository has its own')

    // Closed, then Settings opened again: a Custom choice opens its lanes by itself, so what runs is never hidden.
    await oneByOne.click()
    await expect(lanes.getByTestId('lane')).toHaveCount(0)
    await page.getByTestId('nav-build').click()
    await page.getByTestId('nav-settings').click()
    await expect(chosen).toHaveText('Custom')
    await expect(oneByOne).toHaveAttribute('aria-expanded', 'true')
    await expect(lanes.locator('[data-testid=lane][data-on]')).toHaveCount(2)
    await shot(app, page, 'custom', 'lanes')

    // One repository keeps every lane: it follows the default until something changes there. A preset picked from
    // Custom works as any preset does, and the lanes that opened by themselves fold away again.
    const repo = await lanes.getByTestId('lanes-scope').locator('option').nth(1).getAttribute('value')
    expect(repo).toBeTruthy()
    await lanes.getByTestId('lanes-scope').selectOption(repo!)
    await expect(lanes.getByTestId('lanes-choice')).toHaveText("Follows every repository's: Custom. A change here gives it its own.")
    await expect(chosen).toHaveText('Custom')
    await lanes.locator('[data-testid=lanes-preset][data-preset=thorough]').click()
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Thorough')
    await expect(lanes.getByTestId('lanes-preset')).toHaveText(['Thorough', 'Standard', 'Quick'])
    await expect(lanes.getByTestId('lanes-scope').locator('option').nth(1)).toContainText('its own')
    await expect(lanes.getByTestId('lane')).toHaveCount(0)
    await expect(oneByOne).toHaveText(/^Choose lanes one by one · 12 of 12 on\s*Show$/)

    // A lane of one's own, there: a name and what to look for, on where it was added.
    await oneByOne.click()
    await lanes.getByTestId('lanes-add').click()
    await lanes.getByTestId('lane-name').fill('Rate limits')
    await lanes.getByTestId('lane-look-for').fill('Every new public endpoint has a rate limit, and a test that hits it.')
    // It runs on the main reviewer unless set to the Second look.
    const form = lanes.getByTestId('lane-form')
    await expect(form.locator('[data-testid=lane-runs-on-pick][aria-checked=true]')).toHaveText('Main reviewer')
    await expect(form.getByTestId('lane-runs-on')).toHaveText("On Codex, with Flow's own lanes")
    await lanes.getByTestId('lane-keep').click()
    await expect(lane('review-lane-rate-limits')).toHaveAttribute('data-on', 'true')
    await expect(lane('review-lane-rate-limits')).toContainText('Rate limitsYours')
    await expect(lanes.getByTestId('lanes-choice')).toHaveText('Thorough, plus Rate limits')
    await expect(chosen).toHaveText('Thorough')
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
    await lanes.locator('[data-testid=lane-runs-on-pick][data-runs-on=second]').click()
    await expect(lanes.getByTestId('lane-form').getByTestId('lane-runs-on')).toHaveText("Another model than the main reviewer's: Claude Code")
    await lanes.getByTestId('lane-keep').click()
    await expect(lane('review-lane-rate-limits')).toContainText('Public endpoints are rate limited.')
    await expect(lane('review-lane-rate-limits').getByTestId('lane-runs-on')).toHaveText('Runs on the Second look: Claude Code')
    await lane('review-lane-rate-limits').hover()
    await lane('review-lane-rate-limits').getByTestId('lane-remove').click()
    await lane('review-lane-rate-limits').getByTestId('lane-remove-yes').click()
    await expect(lane('review-lane-rate-limits')).toHaveCount(0)
    await lanes.getByTestId('lanes-inherit').click()
    await expect(lanes.getByTestId('lanes-choice')).toHaveText("Follows every repository's: Custom. A change here gives it its own.")
    await expect(lanes.getByTestId('lanes-preset-says')).toHaveText('2 lanes, picked one by one.')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

// With one AI tool there is no second look (design.md sections 33 and 34): the Models page has no row for it, and every
// lane that runs on it says, in words, that it needs a second AI tool and that a review skips it until then.
test('Settings with one AI tool: no Second look row, and the lanes that need one say so', async () => {
  const { app, page, userData } = await launch()
  try {
    await expect(page.getByTestId('nav-build')).toBeVisible()
    // This Mac with Claude Code alone, as the engine answers then: Code review on Claude Code, nothing for the Second look.
    await app.evaluate(() => {
      const g = globalThis as { __flowNet?: Record<string, unknown> }
      g.__flowNet = { ...g.__flowNet, models: { change: (v: { used: string[]; tools: { id: string }[]; roles: { id: string }[] }) => ({ ...v, used: ['claude'],
        tools: v.tools.map((t) => (t.id === 'codex' ? { ...t, installed: false, signed_in: false, used: false } : t)),
        roles: v.roles.map((r) => (r.id === 'code_review' ? { ...r, effective: { runner: 'claude', model: null, effort: null, source: 'flow' } }
          : r.id === 'second_look' ? { ...r, effective: null, recommended: null } : r)) }) } }
    })
    // As on a Mac the app sets up (the demo sets up nothing), so Set up is offered.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('setup-auto')
      ipcMain.handle('setup-auto', () => true)
    })
    await page.getByTestId('nav-settings').click()
    const models = page.getByTestId('models')
    await expect(models.getByTestId('models-tool')).toHaveText(['Claude Code'])
    await expect(models.getByTestId('models-role').locator('span.font-medium')).toHaveText(['Default', 'Building', 'Testing', 'Plan review', 'Code review', 'Write-ups'])
    const lanes = page.getByTestId('lanes')
    const second = lanes.locator('[data-testid=lane][data-lane=review-bugs-codex]')
    // Without opening anything: Standard runs Bugs, second look, and it says, under the presets, that it won't run here.
    await expect(lanes.getByTestId('lanes-one-by-one')).toHaveAttribute('aria-expanded', 'false')
    const skipped = lanes.getByTestId('lanes-presets').getByTestId('lanes-skipped')
    await expect(skipped.locator('span').first()).toHaveText('Bugs, second look needs a second AI tool: a review skips it until one is set up')
    await lanes.getByTestId('lanes-one-by-one').click()
    await expect(second.getByTestId('lane-needs-second')).toHaveText('Needs a second AI tool: a review skips it until one is set up')
    // One Set up for the section, under the presets: each lane's own line is words only.
    await expect(lanes.getByTestId('lane-set-up')).toHaveCount(1)
    await expect(skipped.getByTestId('lane-set-up')).toHaveText('Set up Codex')
    // It stays a choice: its checkbox is never disabled for it.
    await expect(second.getByTestId('lane-toggle')).toBeEnabled()
    await expect(lanes.getByTestId('lane-runs-on')).toHaveCount(0)
    // A lane of one's own set to the Second look says the same, in the form and in the list.
    await lanes.getByTestId('lanes-add').click()
    await lanes.getByTestId('lane-name').fill('Feature flags')
    await lanes.getByTestId('lane-look-for').fill('New behaviour sits behind a flag.')
    await expect(lanes.getByTestId('lane-form').getByTestId('lane-runs-on')).toHaveText("On Claude Code, with Flow's own lanes")
    await lanes.locator('[data-testid=lane-runs-on-pick][data-runs-on=second]').click()
    await expect(lanes.getByTestId('lane-form').getByTestId('lane-needs-second')).toBeVisible()
    await lanes.getByTestId('lane-keep').click()
    const own = lanes.locator('[data-testid=lane][data-lane=review-lane-feature-flags]')
    await expect(own.getByTestId('lane-needs-second')).toHaveText('Needs a second AI tool: a review skips it until one is set up')
    await expect(skipped.locator('span').first()).toHaveText('Bugs, second look and 1 more lane need a second AI tool: a review skips them until one is set up')
    await expect(lanes.getByTestId('lane-set-up')).toHaveCount(1)
    // Quick runs neither: nothing is skipped, and the line goes.
    await lanes.locator('[data-testid=lanes-preset][data-preset=quick]').click()
    await expect(lanes.getByTestId('lanes-skipped')).toHaveCount(0)
    await lanes.locator('[data-testid=lanes-preset][data-preset=standard]').click()
    await expect(lanes.getByTestId('lanes-skipped')).toBeVisible()
    await shot(app, page, 'one-tool', 'lanes')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

// Settings shows what was last read at once (design.md section 42): Models and Review lanes are held from the session's
// first read, so opening Settings never waits on a read, however slow it is (the engine starts a `flow` command per
// read, and Models asks each AI tool whether it is signed in). Each open reads again behind them, and what that read
// brings shows in place, moving nothing.
test('Settings shows Models and Review lanes at once while a slow read catches up behind them', async () => {
  const { app, page, userData } = await launch()
  type Hook = { delay?: number; change?: string }
  const net = (method: string, hook: Hook | null) => app.evaluate((_e, [m, h]) => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    if (!h) return void delete g.__flowNet[m as string]
    const { change, ...rest } = h as Hook
    g.__flowNet[m as string] = { ...rest, ...(change ? { change: new Function(`return (${change})`)() } : {}) }
  }, [method, hook] as const)
  const calls = (method: string) => app.evaluate((_e, m) => (globalThis as { __flowNetCalls?: Record<string, number> }).__flowNetCalls?.[m] ?? 0, method)
  // Far below the slow read: shown from what is held, never from the read.
  const SLOW = 5000
  const AT_ONCE = { timeout: 1500 }
  try {
    await expect(page.getByTestId('nav-build')).toBeVisible()
    // The session's first reads go out once Flow answers, before Settings is ever opened.
    for (const m of ['models', 'lanes', 'testing']) await expect.poll(() => calls(m)).toBeGreaterThan(0)
    await page.waitForTimeout(500)
    // From now on every read of them takes seconds, and the lanes' next answer renames one.
    await net('models', { delay: SLOW })
    await net('testing', { delay: SLOW })
    await net('lanes', { delay: SLOW, change: "(v) => ({ ...v, lanes: v.lanes.map((l) => l.id === 'review-security' ? { ...l, name: 'Security and secrets' } : l) })" })
    const before = { models: await calls('models'), lanes: await calls('lanes') }

    await page.getByTestId('nav-settings').click()
    const models = page.getByTestId('models')
    const lanes = page.getByTestId('lanes')
    const security = lanes.locator('[data-testid=lane][data-lane=review-security]')
    await expect(models.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codex'], AT_ONCE)
    await expect(models.getByTestId('models-role')).toHaveCount(7, AT_ONCE)
    await expect(lanes.getByTestId('lanes-scope')).toHaveValue('default', AT_ONCE)
    await expect(lanes.locator('[data-testid=lanes-preset][aria-checked=true]')).toHaveText('Standard', AT_ONCE)
    // The lanes one by one are a click away, from what was read.
    await lanes.getByTestId('lanes-one-by-one').click()
    await expect(lanes.getByTestId('lane')).toHaveCount(12, AT_ONCE)
    await expect(page.getByTestId('testing-auto-setup')).toBeVisible(AT_ONCE)
    // A read went out behind them; while it runs, what was read shows.
    await expect.poll(() => calls('models')).toBeGreaterThan(before.models)
    await expect.poll(() => calls('lanes')).toBeGreaterThan(before.lanes)
    await expect(security).toContainText('Security')
    await expect(security).not.toContainText('Security and secrets')
    const boxes = async () => Promise.all([models.boundingBox(), lanes.boundingBox()])
    const shown = await boxes()
    // It lands in place: its answer shows, and nothing moved.
    await expect(security).toContainText('Security and secrets', { timeout: SLOW + 5000 })
    expect(await boxes()).toEqual(shown)

    // Away and back: at once again, from what the last read brought.
    await net('lanes', { delay: SLOW })
    await page.getByTestId('nav-build').click()
    await expect(page.getByTestId('settings')).toHaveCount(0)
    await page.getByTestId('nav-settings').click()
    await expect(models.getByTestId('models-role')).toHaveCount(7, AT_ONCE)
    await lanes.getByTestId('lanes-one-by-one').click()
    await expect(security).toContainText('Security and secrets', AT_ONCE)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
