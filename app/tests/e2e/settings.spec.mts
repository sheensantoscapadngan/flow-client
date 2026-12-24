// Settings (design.md sections 33 and 34): one setup for every machine. AI tools (what Flow works with here, set up in
// place), Models (which of them does what: three kinds of work, from the engine's one table) and Review lanes (which reviews run, for every repository or one, and lanes of one's
// own). Demo data with the demo machines (FLOW_APP_DEMO_MACHINES=1): This Mac has Claude Code and Codex; mini has Gemini
// CLI too, and a step there was set to Codex, whose sign-in there has gone. A machine's page keeps only its AI tools and
// what isn't set up there. Views go to docs/ux/models-*.png and docs/ux/lanes-*.png in light and dark.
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

async function launch(speed = '20', demo: Record<string, string> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-models-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: speed,
      FLOW_APP_DEMO_DOCTOR: 'fine', FLOW_APP_DEMO_MACHINES: '1', ...demo } as Record<string, string>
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

/** The whole window in light and dark, as it is scrolled, with what is open in it. */
async function shotOpen(app: ElectronApplication, page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `models-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** One AI tool's row, and what it says. */
function toolsOf(page: Page) {
  const tools = page.getByTestId('ai-tools')
  const tool = (id: string) => tools.locator(`[data-testid=ai-tool][data-tool=${id}]`)
  return { tools, tool, line: (id: string) => tool(id).getByTestId('ai-tool-line'), use: (id: string) => tool(id).getByTestId('ai-tool-use') }
}

/** The Models section's parts: one group's or step's row, what it says, its open list, and picking from it. */
function modelsOf(page: Page) {
  const models = page.getByTestId('models')
  const row = (id: string) => models.locator(`[data-testid=models-role][data-role=${id}]`)
  const words = (id: string) => row(id).getByTestId('models-words')
  const open = async (id: string) => {
    await row(id).getByTestId('models-pick-button').click()
    return row(id).getByTestId('models-pick-list')
  }
  const pick = async (id: string, key: string) => (await open(id)).locator(`[data-testid=models-pick-option][data-key="${key}"]`).click()
  const type = async (id: string, text: string) => {
    await open(id)
    await row(id).getByTestId('models-pick-search').fill(text)
  }
  return { models, row, words, open, pick, type }
}

test("Settings' Models: one field for each kind of work, and a single step on its own; a choice reaches nothing else, every machine gets it, and a machine's page says what isn't set up there", async () => {
  const { app, page, userData } = await launch()
  try {
    // ⌘, opens Settings, as in any Mac app; it says the setup is every machine's.
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.getByTestId('settings')).toBeVisible()
    await expect(page.getByTestId('nav-settings')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('settings-where')).toHaveText(`The same on every machine. Changes save at once and apply to ${THIS_MACHINE}, inference-2 and mini.`)
    const { models, row, words, open, pick } = modelsOf(page)
    await expect(models).toBeVisible()
    // Three rows, each with what runs and its effort. The steps are behind one line.
    await expect(models.getByTestId('models-role').locator('span.font-medium')).toHaveText(['Does the work', 'Checks the work', 'Small jobs'])
    await expect(models.getByTestId('models-words')).toHaveText(['Claude Code (default)', 'Codex (default)', 'Claude Code · Sonnet'])
    const effort = (id: string) => row(id).getByTestId('models-effort')
    await expect(models.getByTestId('models-effort')).toHaveCount(3)
    for (const id of ['default', 'code_review', 'writeups']) await expect(effort(id).locator('option').first()).toHaveText('Auto effort')
    await expect(effort('default').locator('option')).toHaveText(['Auto effort', 'low', 'medium', 'high', 'xhigh', 'max'])
    const steps = models.getByTestId('models-steps')
    await expect(steps).toHaveAttribute('aria-expanded', 'false')
    await expect(steps).toHaveText('Change a single stepShow')
    await shot(app, page, 'this-mac')

    // The list: each tool's own models by name, what runs ticked, and the tool that isn't set up here.
    let list = await open('default')
    await expect(list.getByTestId('models-pick-section').locator('> div:first-child')).toHaveText(['Claude Code', 'Codex', 'Antigravity'])
    await expect(list.getByTestId('models-pick-option')).toHaveText(['Claude Code (default)The model Claude Code is set to',
      'OpusFollows the newest, now Opus 5.5', 'SonnetFollows the newest, now Sonnet 5.5', 'HaikuFollows the newest, now Haiku 5.5', 'FableFollows the newest, now Fable 5.2',
      'Opus 5claude-opus-5', 'Sonnet 5claude-sonnet-5', 'Codex (default)The model Codex is set to', 'GPT-5.5gpt-5.5', 'GPT-5.5 minigpt-5.5-mini'])
    await expect(list.getByLabel('Chosen')).toHaveCount(1)
    await expect(list.getByTestId('models-pick-option').first().getByLabel('Chosen')).toBeVisible()
    await expect(list.getByTestId('models-pick-note')).toHaveText('Not set upSet up')
    await shotOpen(app, page, 'model-list')
    await page.keyboard.press('Escape')

    // The work on Opus: at once, and nothing else moves.
    await pick('default', 'claude:opus')
    await expect(words('default')).toHaveText('Claude Code · Opus')
    await expect(row('default')).toHaveAttribute('data-set', 'true')
    await expect(words('code_review')).toHaveText('Codex (default)')
    await expect(words('writeups')).toHaveText('Claude Code · Sonnet')
    // Its effort, beside it: the model stays, and an effort set alone leaves the model as it was.
    await effort('default').selectOption('high')
    await expect(words('default')).toHaveText('Claude Code · Opus')
    await effort('code_review').selectOption('high')
    await expect(words('code_review')).toHaveText('Codex (default)')
    await expect(row('code_review')).toHaveAttribute('data-set', 'true')
    await shot(app, page, 'this-mac-effort')
    await effort('code_review').selectOption('')
    await expect(row('code_review')).not.toHaveAttribute('data-set')

    // Every step under its kind of work, each saying what it runs on. Nothing is set on its own yet.
    await steps.click()
    await expect(models.getByTestId('models-group').locator('span.font-medium').first()).toHaveText('Does the work')
    await expect(models.getByTestId('models-group').getByTestId('models-role').locator('span.font-medium')).toHaveText([
      'Planning and building', 'Testing', 'Chats', 'Setup and repairs', 'Plan review', 'Code review', 'Write-up check', 'Second look at bugs',
      'Walkthrough', 'Comment drafts', 'Wording and small checks'])
    for (const id of ['build', 'testing', 'chat', 'setup']) await expect(words(id)).toHaveText('Claude Code · Opus')
    for (const id of ['plan_review', 'review_lanes', 'walkthrough_check']) await expect(words(id)).toHaveText('Codex (default)')
    await expect(models.getByTestId('models-back')).toHaveCount(0)
    // A group's effort is its steps' too, testing's at medium at the most.
    await expect(effort('build').locator('option').first()).toHaveText('Auto effort · high')
    await expect(effort('testing')).toHaveValue('')
    await expect(effort('testing').locator('option')).toHaveText(['Auto effort · medium', 'low', 'medium', 'high', 'xhigh', 'max'])
    await expect(effort('plan_review').locator('option')).toHaveText(['Auto effort', 'low', 'medium', 'high', 'xhigh'])
    await expect(row('walkthrough').getByTestId('models-ran')).toHaveText('Last ran on claude-sonnet-5-5')

    // The plan review on Fable, and every other check stays where it was; one click puts it back.
    await pick('plan_review', 'claude:fable')
    await expect(words('plan_review')).toHaveText('Claude Code · Fable')
    await expect(words('code_review')).toHaveText('Codex (default)')
    await expect(words('review_lanes')).toHaveText('Codex (default)')
    await expect(row('plan_review').getByTestId('models-back')).toHaveText('Same as Checks the work')
    // What checks the work moves: the steps that follow it move too, not the one set on its own.
    await pick('code_review', 'codex:gpt-5.5')
    await expect(words('review_lanes')).toHaveText('Codex · GPT-5.5')
    await expect(words('plan_review')).toHaveText('Claude Code · Fable')
    // A step's own effort, on the model it follows: set on its own, and one click puts it back.
    await effort('testing').selectOption('high')
    await expect(row('testing')).toHaveAttribute('data-set', 'true')
    await expect(effort('testing')).toHaveValue('high')
    await shot(app, page, 'steps')
    await row('testing').getByTestId('models-back').click()
    await expect(row('testing')).not.toHaveAttribute('data-set')
    await expect(effort('testing')).toHaveValue('')

    // The second look can be off, and only it.
    list = await open('second_look')
    await expect(list.getByTestId('models-pick-option').first()).toHaveText('OffBugs get one look')
    await list.getByTestId('models-pick-option').first().click()
    await expect(words('second_look')).toHaveText('Off')
    await expect(effort('second_look')).toHaveCount(0)
    const lanes = page.getByTestId('lanes')
    await lanes.getByTestId('lanes-one-by-one').click()
    await expect(lanes.locator('[data-testid=lane][data-lane=review-bugs-codex]').getByTestId('lane-runs-on')).toHaveText('Turned off, under Models')
    await expect(row('second_look').getByTestId('models-back')).toHaveCount(0)
    // By itself it runs on what does the work, now Opus: picking that is no setting of its own.
    await pick('second_look', 'claude:opus')
    await expect(row('second_look')).not.toHaveAttribute('data-set')
    await expect(words('second_look')).toHaveText('Claude Code · Opus')
    await expect(lanes.locator('[data-testid=lane][data-lane=review-bugs-codex]').getByTestId('lane-runs-on')).toHaveText('Runs on the second look: Claude Code · Opus')

    // The closed line says one step is on its own.
    await steps.click()
    await expect(steps).toHaveText('Change a single step · 1 set on its ownShow')
    await expect(models.getByTestId('models-group')).toHaveCount(0)

    // The small jobs on Codex: they write files, outside Flow's command checks, so the row says so. A check only reads.
    await pick('writeups', 'codex')
    await expect(row('writeups').getByTestId('models-warning')).toHaveText([/^Codex runs without Flow's command checks .*; its sandbox keeps its edits inside the change's folders\.$/])
    await expect(row('code_review').getByTestId('models-warning')).toHaveCount(0)
    await shot(app, page, 'this-mac-set')

    // Every row's list shows whole, the last row's too, at the bottom of its card and of the window; and every field's
    // text has its whole line.
    await steps.click()
    for (const id of ['default', 'writeups', 'build', 'second_look', 'small_checks']) {
      for (const at of ['end', 'start'] as const) {
        await row(id).evaluate((el, block) => el.scrollIntoView({ block }), at)
        await expectWhole(await open(id))
        await page.keyboard.press('Escape')
        await expect(row(id).getByTestId('models-pick-list')).toHaveCount(0)
      }
    }
    for (const id of ['default', 'writeups', 'build', 'testing', 'small_checks']) await expectLineWhole(effort(id))
    await expectLineWhole(page.getByTestId('lanes-scope'))
    await row('small_checks').evaluate((el) => el.scrollIntoView({ block: 'end' }))
    await open('small_checks')
    await shotOpen(app, page, 'model-list-last')
    await page.keyboard.press('Escape')

    // Picking what it runs on by itself puts it back.
    await pick('code_review', 'codex')
    await expect(words('code_review')).toHaveText('Codex (default)')
    await expect(row('code_review')).not.toHaveAttribute('data-set')
    await expect(page.getByTestId('settings-not-everywhere')).toHaveCount(0)

    // This Mac's page: only its AI tools, and the way to Settings. Nothing to choose there.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    const here = page.getByTestId('models')
    await expect(here.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codex'])
    await expect(here.getByTestId('models-pick')).toHaveCount(0)
    await here.getByTestId('models-open-settings').click()
    await expect(page.getByTestId('settings')).toBeVisible()

    // mini took This Mac's choices: the small jobs name Codex, whose sign-in there is gone, so its page says so, once,
    // with Set up.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=mini]').getByTestId('machine-name').click()
    const there = page.getByTestId('machine-detail').getByTestId('models')
    await expect(there.getByTestId('models-tool')).toHaveText(['Claude Code', 'Codexnot signed in· not used', 'Gemini CLI'])
    await expect(there.getByTestId('models-role')).toHaveText([/^Small jobs\s*·\s*Codex isn't set up on mini\s*·\s*Set up$/])
    await shot(app, page, 'remote')
    // Set up opens that machine's setup.
    await there.getByTestId('models-set-up').click()
    await expect(page.getByTestId('machine-setup')).toBeVisible()
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test("Settings' AI tools: what each one does, any of them set up right there, and one stopped moves its work to the others", async () => {
  // At its real pace: each wait shows, as it does for a person.
  const { app, page, userData } = await launch('1')
  try {
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}
    })
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.getByTestId('nav-settings').click()
    const { tools, tool, line, use } = toolsOf(page)
    const { words, open, row } = modelsOf(page)
    // Every tool Flow works with, on this computer or not, and what it does now in the words of the rows under it. Gemini
    // CLI isn't here, so nobody is sent to it.
    await expect(tools.getByTestId('ai-tool').locator('span.font-medium')).toHaveText(['Claude Code', 'Codex', 'Antigravity'])
    await expect(line('claude')).toHaveText('Does the work · Second look at bugs · Small jobs')
    await expect(line('codex')).toHaveText('Checks the work')
    await expect(line('antigravity')).toHaveText('Not set up. Uses your Google account')
    await expect(tools.getByTestId('ai-tool-ready')).toHaveCount(2)
    for (const id of ['claude', 'codex']) await expect(use(id)).toBeChecked()
    await expect(use('antigravity')).not.toBeChecked()
    await shot(app, page, 'start', 'ai-tools')

    // Set up: said at once, installed, then straight to Google's sign-in, whose page shows a code to paste here. Cancel
    // leaves it unused, installed.
    const agy = tool('antigravity')
    await agy.getByTestId('ai-tool-set-up').click()
    await expect(agy.getByTestId('ai-tool-doing')).toHaveText('Installing Antigravity…')
    await expect(use('antigravity')).toBeChecked()
    await expect(agy.getByTestId('login-line')).toContainText('Sign in in your browser, then paste the code it shows here.')
    await shot(app, page, 'antigravity-code', 'ai-tools')
    await agy.getByTestId('ai-tool-cancel').click()
    await expect(line('antigravity')).toHaveText('Not signed in. Uses your Google account')
    await expect(use('antigravity')).not.toBeChecked()

    // A code Google refuses: said in words, with both ways to go on.
    await use('antigravity').click()
    await agy.getByTestId('login-paste').fill('wrong-code')
    await agy.getByRole('button', { name: 'Send' }).click()
    await expect(agy.getByTestId('ai-tool-error')).toHaveText("Google didn't accept that code. Start the sign-in again, and paste the whole code it shows.Try againUse an API key instead")
    // An API key instead: one Google refuses is said in words, with the field still there, and there is a way back.
    await agy.getByTestId('antigravity-use-key').click()
    const key = agy.getByTestId('antigravity-key-field')
    await expect(agy.getByTestId('ai-tool-error')).toHaveCount(0)
    await expect(agy.getByTestId('antigravity-key')).not.toContainText('Google Cloud')
    await shot(app, page, 'antigravity-key', 'ai-tools')
    await key.fill('wrong-key')
    await key.press('Enter')
    await expect(agy.getByTestId('ai-tool-doing')).toHaveText('Checking the key with Google…')
    await expect(agy.getByTestId('ai-tool-error')).toHaveText("Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API.")
    await shot(app, page, 'antigravity-refused', 'ai-tools')
    await agy.getByTestId('antigravity-google').click()
    await expect(agy.getByTestId('login-paste')).toBeVisible()
    await expect(key).toHaveCount(0)
    // While Google's page waits too; one it takes: the tool is in use.
    await agy.getByTestId('antigravity-use-key').click()
    await expect(agy.getByTestId('login')).toHaveCount(0)
    await key.fill('demo-key')
    await agy.getByTestId('antigravity-key-save').click()
    await expect(agy.getByTestId('ai-tool-ready')).toBeVisible()
    await expect(use('antigravity')).toBeChecked()
    await expect(line('antigravity')).toHaveText('Nothing runs on it yet: pick it below, under Models')
    // Its models are in every list now, by name.
    const list = await open('writeups')
    await expect(list.locator('[data-testid=models-pick-option][data-key=antigravity]')).toHaveText('Antigravity (default)The model Antigravity is set to')
    await list.locator('[data-testid=models-pick-option][data-key="antigravity:gemini-4-neon"]').click()
    await expect(words('writeups')).toHaveText('Antigravity · Gemini 4 Neon')
    await expect(line('antigravity')).toHaveText('Small jobs')
    await expect(line('claude')).toHaveText('Does the work · Second look at bugs')
    await expect(row('writeups').getByTestId('models-effort').locator('option')).toHaveText(['Auto effort', 'low', 'medium', 'high', 'xhigh', 'max'])
    await shot(app, page, 'three', 'ai-tools')

    // One stopped: its box goes at once, and its work moves to the tools still used.
    await use('codex').click()
    await expect(use('codex')).not.toBeChecked()
    await expect(line('codex')).toHaveText('Set up, not used')
    await expect(words('code_review')).toHaveText('Antigravity (default)')
    await expect(line('antigravity')).toHaveText('Checks the work · Small jobs')
    await use('antigravity').click()
    await expect(words('writeups')).toHaveText('Claude Code · Sonnet')
    await expect(line('claude')).toHaveText('Does the work · Checks the work · Small jobs')
    // The last one stays, and says why; the box is never greyed out.
    await use('claude').click()
    await expect(use('claude')).toBeChecked()
    await expect(tool('claude').getByTestId('ai-tool-refused')).toHaveText('Flow needs at least one AI tool. Tick another one first.')
    await expect(tools.locator('input[type=checkbox]:disabled')).toHaveCount(0)
    // One that is ready is used with one click.
    await use('codex').click()
    await expect(line('codex')).toHaveText('Checks the work')
    await expect(tool('claude').getByTestId('ai-tool-refused')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test("Settings' AI tools: a setup begun from a list of models goes on while another page shows, and waits there for its code", async () => {
  const { app, page, userData } = await launch('1')
  try {
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}
    })
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.getByTestId('nav-settings').click()
    const { tool, line } = toolsOf(page)
    const { open } = modelsOf(page)
    // From the list of a model: the same setup, in the tool's own row.
    await (await open('writeups')).getByTestId('models-pick-set-up').click()
    await expect(tool('antigravity')).toHaveAttribute('data-setup', 'install')
    await page.getByTestId('nav-build').click()
    await expect(page.getByTestId('settings')).toHaveCount(0)
    await page.waitForTimeout(2200)
    await page.getByTestId('nav-settings').click()
    await tool('antigravity').getByTestId('login-paste').fill('demo-code')
    await tool('antigravity').getByRole('button', { name: 'Send' }).click()
    await expect(tool('antigravity').getByTestId('ai-tool-ready')).toBeVisible()
    await expect(line('antigravity')).toHaveText('Nothing runs on it yet: pick it below, under Models')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test("Settings' AI tools: Gemini CLI keeps its row where it is installed, with its key and its company sign-in", async () => {
  const { app, page, userData } = await launch('1', { FLOW_APP_DEMO_GEMINI: '1' })
  try {
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}
    })
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.getByTestId('nav-settings').click()
    const { tools, tool, line, use } = toolsOf(page)
    const { open, words, row } = modelsOf(page)
    await expect(tools.getByTestId('ai-tool').locator('span.font-medium')).toHaveText(['Claude Code', 'Codex', 'Antigravity', 'Gemini CLI'])
    await expect(line('gemini')).toHaveText('Not signed in. Uses your Gemini API key')
    await expect((await open('writeups')).getByTestId('models-pick-section').locator('> div:first-child')).toHaveText(['Claude Code', 'Codex', 'Antigravity', 'Gemini CLI'])
    await page.keyboard.press('Escape')

    // It asks how first: a key, or a company account with its project, whose page shows a code.
    await tool('gemini').getByTestId('ai-tool-set-up').click()
    await shot(app, page, 'gemini-key', 'ai-tools')
    await tool('gemini').getByTestId('gemini-cancel').click()
    await expect(use('gemini')).not.toBeChecked()
    await use('gemini').click()
    await tool('gemini').getByTestId('gemini-key-field').fill('wrong-key')
    await tool('gemini').getByTestId('gemini-key-field').press('Enter')
    await expect(tool('gemini').getByTestId('ai-tool-error')).toHaveText("Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API.")
    await tool('gemini').getByTestId('gemini-company').click()
    await shot(app, page, 'gemini-company', 'ai-tools')
    await tool('gemini').getByTestId('gemini-project-field').fill('acme-tools-123')
    await tool('gemini').getByTestId('gemini-sign-in').click()
    await expect(tool('gemini').getByTestId('login-line')).toContainText('Sign in in your browser, then paste the code it shows here.')
    await expect(tool('gemini').getByTestId('antigravity-use-key')).toHaveCount(0)
    await tool('gemini').getByTestId('login-paste').fill('demo-code')
    await tool('gemini').getByRole('button', { name: 'Send' }).click()
    await expect(tool('gemini').getByTestId('ai-tool-ready')).toBeVisible()
    await expect(line('gemini')).toHaveText('Nothing runs on it yet: pick it below, under Models')
    // It takes no effort, so its row offers none.
    await (await open('writeups')).locator('[data-testid=models-pick-option][data-key=gemini]').click()
    await expect(words('writeups')).toHaveText('Gemini CLI (default)')
    await expect(row('writeups').getByTestId('models-effort')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test("Settings' Models follow the tool: a typed model is checked with it and saved only when accepted, and an exact model says when the tool has another", async () => {
  const { app, page, userData } = await launch()
  try {
    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    const { models, row, words, pick, type } = modelsOf(page)
    await expect(words('default')).toHaveText('Claude Code (default)')
    await expect(models.getByTestId('models-newer')).toHaveCount(0)
    const check = row('default').getByTestId('models-check')
    const attempt = async (model: string) => {
      await type('default', model)
      // No tool offers it: the list says so, with one way to try it on each tool set up here.
      const options = row('default').getByTestId('models-pick-option')
      await expect(options).toHaveText([`Try ${model} on Claude CodeChecked with Claude Code first`, `Try ${model} on CodexChecked with Codex first`])
      await page.keyboard.press('Enter')
    }

    // Typing narrows the list to what matches, and Enter picks it.
    await type('default', 'fab')
    await expect(row('default').getByTestId('models-pick-option').first()).toHaveText('FableFollows the newest, now Fable 5.2')
    await page.keyboard.press('Escape')

    // A typed model the tool doesn't offer: said in plain words, and not saved (nothing is set on the row).
    await attempt('claude-typo-9')
    await expect(check).toHaveAttribute('data-state', 'unknown')
    await expect(check).toHaveText("Claude Code doesn't offer a model named claude-typo-9 to this account. Check the spelling, or pick one it offers. Not saved.")
    await expect(row('default')).not.toHaveAttribute('data-set')
    await expect(words('default')).toHaveText('Claude Code (default)')
    await shot(app, page, 'check-unknown')
    // One the tool knows but the plan doesn't include: not saved either.
    await attempt('claude-opus-lab')
    await expect(check).toHaveText("Claude Code knows claude-opus-lab, but it isn't available on your plan. Not saved.")
    await expect(row('default')).not.toHaveAttribute('data-set')
    // Any model the tool accepts can be typed: accepted, it is saved, and offered from then on.
    await attempt('claude-opus-4-9')
    await expect(check).toHaveText('Claude Code accepted claude-opus-4-9.')
    await expect(words('default')).toHaveText('Claude Code · claude-opus-4-9')
    // An exact model in a family the tool has moved on in: one quiet line, and nothing changes until Switch to it.
    await expect(row('default').getByTestId('models-newer')).toHaveText('Claude Code now offers Opus 5.5.Switch to it')
    await shot(app, page, 'newer')
    await row('default').getByTestId('models-newer-switch').click()
    await expect(words('default')).toHaveText('Claude Code · Opus')
    await expect(row('default').getByTestId('models-newer')).toHaveCount(0)
    await pick('default', 'claude:claude-opus-4-9')
    await expect(words('default')).toHaveText('Claude Code · claude-opus-4-9')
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
    // Bugs, second look runs on the second look's model, and says which; the other lanes on the main reviewer.
    await expect(lane('review-bugs-codex').getByTestId('lane-runs-on')).toHaveText('Runs on the second look: Claude Code')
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
    // It runs on the main reviewer unless set to the second look.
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
    await expect(lane('review-lane-rate-limits').getByTestId('lane-runs-on')).toHaveText('Runs on the second look: Claude Code')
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

// Codex alone names no other model for the second look (design.md sections 33 and 34): its step says what it needs, and
// every lane that runs on it says, in words, that it needs a second AI tool and that a review skips it until then.
test('Settings with one AI tool that has no other model to look with: the second look and the lanes that need it say so', async () => {
  const { app, page, userData } = await launch()
  try {
    await expect(page.getByTestId('nav-build')).toBeVisible()
    // This Mac with Codex alone, as the engine answers then: everything on Codex, nothing for the second look.
    await app.evaluate(() => {
      const g = globalThis as { __flowNet?: Record<string, unknown> }
      const codex = { runner: 'codex', model: null, effort: null, source: 'flow' }
      g.__flowNet = { ...g.__flowNet, models: { change: (v: { used: string[]; tools: { id: string }[]; roles: { id: string }[] }) => ({ ...v, used: ['codex'],
        tools: v.tools.map((t) => (t.id === 'claude' ? { ...t, installed: false, signed_in: false, used: false } : t)),
        roles: v.roles.map((r) => (r.id === 'second_look' ? { ...r, effective: null, pick: null } : { ...r, effective: codex, pick: codex })) }) } }
    })
    await page.getByTestId('nav-settings').click()
    const models = page.getByTestId('models')
    const { line } = toolsOf(page)
    await expect(line('claude')).toHaveText('Not set up. Uses your Anthropic account')
    await expect(line('codex')).toHaveText('Does the work · Checks the work · Small jobs')
    await expect(models.getByTestId('models-words')).toHaveText(['Codex (default)', 'Codex (default)', 'Codex (default)'])
    await models.getByTestId('models-steps').click()
    await expect(models.locator('[data-testid=models-role][data-role=second_look]').getByTestId('models-words')).toHaveText('Needs a second AI tool')
    await models.getByTestId('models-steps').click()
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
    await expect(skipped.getByTestId('lane-set-up')).toHaveText('Set up Claude Code')
    // It stays a choice: its checkbox is never disabled for it.
    await expect(second.getByTestId('lane-toggle')).toBeEnabled()
    await expect(lanes.getByTestId('lane-runs-on')).toHaveCount(0)
    // A lane of one's own set to the second look says the same, in the form and in the list.
    await lanes.getByTestId('lanes-add').click()
    await lanes.getByTestId('lane-name').fill('Feature flags')
    await lanes.getByTestId('lane-look-for').fill('New behaviour sits behind a flag.')
    await expect(lanes.getByTestId('lane-form').getByTestId('lane-runs-on')).toHaveText("On Codex, with Flow's own lanes")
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
    await expect(page.getByTestId('ai-tools').getByTestId('ai-tool')).toHaveCount(3, AT_ONCE)
    await expect(models.getByTestId('models-role')).toHaveCount(3, AT_ONCE)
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
    await expect(models.getByTestId('models-role')).toHaveCount(3, AT_ONCE)
    await lanes.getByTestId('lanes-one-by-one').click()
    await expect(security).toContainText('Security and secrets', AT_ONCE)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
