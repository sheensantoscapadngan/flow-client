import { describe, expect, it } from 'vitest'
import { describe as words } from '@shared/checks'
import { forTerminalCheckout, onlyStopped, parseLogin, setupState, signedIn, type SetupProbe } from '@shared/setup'
import type { DoctorAction, DoctorItem } from '@shared/types'

const probe = (p: Partial<SetupProbe> = {}): SetupProbe => ({
  clt: true, engine: '/Users/x/Library/Application Support/Flow/engine/abc', doctor: [], brew: true, containerApp: 'OrbStack', ...p
})
const status = (s: ReturnType<typeof setupState>) => Object.fromEntries(s.steps.map((x) => [x.id, x.status]))
const install = (step: string): DoctorAction => ({ kind: 'install', step, argv: ['/Users/x/flow/scripts/setup-machine.sh', '--only', step, '--json'] })
const S1 = (level: DoctorItem['level'], area: string, message: string, id: string, required: boolean, action: DoctorAction | null = null, fix: string | null = null): DoctorItem =>
  ({ level, area, message, fix, id, required, action: level === 'ok' ? null : action })
const link: DoctorAction = { kind: 'command', argv: ['/Users/x/flow/install.sh'] }

// `flow doctor --json --offline` (S1) on a Mac with nothing but Flow, as the engine writes it.
const bare: DoctorItem[] = [
  S1('ok', 'tools', 'git found', 'tool.git', true),
  S1('fail', 'tools', 'claude is not installed (Claude Code)', 'tool.claude', true, install('claude')),
  S1('fail', 'tools', 'codex is not installed (the Codex CLI)', 'tool.codex', true, install('codex')),
  S1('fail', 'tools', 'gh is not installed (the GitHub CLI)', 'tool.gh', true, install('gh')),
  S1('ok', 'tools', 'python3 found', 'tool.python3', true),
  S1('warn', 'tools', 'docker is not installed; needed for `flow stack`', 'tool.docker', true, install('orbstack')),
  S1('warn', 'tools', 'rsync is not installed; needed for `flow sync`', 'tool.rsync', false, install('rsync')),
  S1('warn', 'tools', 'npx is not installed; needed for the Playwright MCP', 'tool.npx', true, install('node')),
  S1('fail', 'tools', 'git has no user.name or user.email, so commits on this machine fail', 'git.identity', true,
    { kind: 'form', step: 'git-identity', fields: ['user.name', 'user.email'] }, 'git config --global user.name "Your Name"'),
  S1('warn', 'install', '`flow` is not on PATH', 'install.link', true, link, 'run /Users/x/flow/install.sh and add ~/bin to PATH'),
  S1('warn', 'install', '24 skills not linked into /Users/x/.claude/skills', 'install.skills.claude', true, link),
  S1('warn', 'settings', 'no private folder at /Users/x/.config/flow; flow runs on its defaults', 'settings.folder', false, { kind: 'form', step: 'settings-folder' }),
  S1('warn', 'test video', 'the Playwright MCP has no ffmpeg', 'testvideo.ffmpeg', false, install('playwright-ffmpeg'))
]

// The same Mac at the end: every required item green; optional ones may stay as they are.
const ready: DoctorItem[] = [
  S1('ok', 'tools', 'git found', 'tool.git', true),
  S1('ok', 'tools', 'gh is signed in', 'signin.gh', true),
  S1('ok', 'tools', 'claude is signed in', 'signin.claude', true),
  S1('ok', 'tools', 'codex is signed in', 'signin.codex', true),
  S1('ok', 'tools', 'git commits as T <t@t>', 'git.identity', true),
  { ...S1('ok', 'docker', 'OrbStack, 8.0 GB memory', 'docker.running', true), runtime: 'OrbStack' },
  S1('ok', 'install', '`flow` on PATH is this checkout', 'install.link', true),
  S1('warn', 'settings', 'no private folder at ~/.config/flow', 'settings.folder', false, { kind: 'form', step: 'settings-folder' }),
  S1('warn', 'security', 'the firewall is off', 'security.firewall', false)
]

describe('setting up this Mac', () => {
  it('starts with the Command Line Tools on a bare Mac; nothing else can run yet (python3 is a stub until then)', () => {
    const s = setupState(probe({ clt: false, doctor: null }))
    expect(s.current).toBe('clt')
    expect(s.done).toBe(false)
    expect(s.steps.map((x) => x.id)).toEqual(['clt', 'agents', 'tools', 'link', 'containers', 'github', 'codex', 'claude', 'identity', 'rest'])
    expect(status(s)).toMatchObject({ clt: 'todo', agents: 'blocked', tools: 'blocked', github: 'blocked' })
    expect(s.steps.find((x) => x.id === 'agents')!.note).toBe('Needs the Command Line Tools first.')
    // Said once, on the first step that waits for them, not on every one after it.
    expect(s.steps.filter((x) => x.note === 'Needs the Command Line Tools first.').map((x) => x.id)).toEqual(['agents'])
    expect(s.steps.find((x) => x.id === 'link')!.note).toBeUndefined()
  })
  it("an account setup doesn't need, signed out, doesn't hold setup back (This Mac's checks offer its sign-in)", () => {
    const out = ready.map((d) => (d.id === 'signin.codex' ? { ...d, level: 'fail' as const, required: false } : d))
    const s = setupState(probe({ doctor: out }))
    expect(status(s).codex).toBe('optional')
    expect(s.done).toBe(true)
    const needed = ready.map((d) => (d.id === 'signin.codex' ? { ...d, level: 'fail' as const } : d))
    expect(status(setupState(probe({ doctor: needed }))).codex).toBe('todo')
  })
  it('has no step for Flow itself: it came with the app (only a broken build has none, and says why)', () => {
    const s = setupState(probe({ engine: null, engineError: 'This copy of the app has no Flow in it.', doctor: null }))
    expect(s.steps.find((x) => x.id === 'agents')!.note).toBe('This copy of the app has no Flow in it.')
    expect(setupState(probe({ doctor: null })).steps.find((x) => x.id === 'link')!.title).toBe('Flow skills for Claude and Codex')
  })
  it("leaves a developer's own checkout on ~/bin/flow alone and says so, in ~ terms", () => {
    // Doctor from the app's copy counts that checkout and its skills as fine (flowops.own_copy), as placement does.
    const doctor = bare.filter((d) => !['install.link', 'install.skills.claude'].includes(d.id!)).concat(
      S1('ok', 'install', '`flow` on PATH is your own copy of Flow at /Users/x/src/flow; the app uses the one it came with', 'install.link', true, link),
      S1('ok', 'install', 'skills linked into /Users/x/.claude/skills', 'install.skills.claude', true, link))
    const s = setupState(probe({ doctor, terminalCheckout: '/Users/x/src/flow' }))
    const step = s.steps.find((x) => x.id === 'link')!
    expect(step.status).toBe('done')
    expect(step.note).toBe('Your terminal uses your own copy of Flow at ~/src/flow; the app uses the one it came with.')
    expect(step.items.map((d) => [d.id, d.level])).toEqual([['install.own', 'ok']])
    // This Mac gets the same single green line in place of doctor's two warnings.
    const mac = forTerminalCheckout(doctor, '/private/var/t/home/src/flow', '/private/var/t/home')
    expect(mac.filter((d) => d.area === 'install').map((d) => [d.id, d.level, d.message])).toEqual(
      [['install.own', 'ok', 'Your terminal uses your own copy of Flow at ~/src/flow; the app uses the one it came with.']])
    expect(words(mac.find((d) => d.id === 'install.own')!)).toMatchObject({ title: 'Flow in Terminal', group: 'Flow' })
    expect(forTerminalCheckout(doctor, null)).toBe(doctor)
  })
  it("says the developer's checkout's own problem as doctor does, and its link step runs doctor's fix", () => {
    // The checkout's skills aren't linked: placement holds This Mac back on it, so the checklist and the page show it.
    const own: DoctorAction = { kind: 'command', argv: ['/Users/x/src/flow/install.sh'] }
    const doctor = ready.filter((d) => d.id !== 'install.link').concat(
      S1('ok', 'install', '`flow` on PATH is your own copy of Flow at /Users/x/src/flow', 'install.link', true, link),
      S1('warn', 'install', '24 skills not linked into /Users/x/.claude/skills', 'install.skills.claude', true, own))
    const s = setupState(probe({ doctor, terminalCheckout: '/Users/x/src/flow' }))
    const step = s.steps.find((x) => x.id === 'link')!
    expect(step.status).toBe('todo')
    expect(step.items.map((d) => [d.id, d.level])).toEqual([['install.link', 'ok'], ['install.skills.claude', 'warn']])
    expect(forTerminalCheckout(doctor, '/Users/x/src/flow')).toBe(doctor)
  })
  it('reads doctor: the required tools to install with setup-machine.sh, Homebrew first', () => {
    const s = setupState(probe({ doctor: bare, brew: false }))
    expect(s.current).toBe('tools')
    const tools = s.steps.find((x) => x.id === 'tools')!
    expect(tools.items.filter((d) => d.level !== 'ok').map((d) => d.id)).toEqual(['tool.claude', 'tool.codex', 'tool.gh', 'tool.npx'])
    expect(tools.items.find((d) => d.id === 'tool.gh')!.action).toEqual(install('gh'))
    expect(tools.note).toMatch(/Homebrew comes first/)
    // No sign-in until its tool is here; docker belongs to Containers; anything not required is "everything else".
    expect(status(s)).toMatchObject({ github: 'blocked', codex: 'blocked', claude: 'blocked', containers: 'todo', link: 'todo', identity: 'todo', rest: 'optional' })
    expect(s.steps.find((x) => x.id === 'containers')!.items.map((d) => d.id)).toEqual(['tool.docker'])
    expect(s.steps.find((x) => x.id === 'link')!.items.map((d) => d.id)).toEqual(['install.link', 'install.skills.claude'])
    expect(s.steps.find((x) => x.id === 'rest')!.items.map((d) => d.id)).toEqual(['tool.rsync', 'settings.folder', 'testvideo.ffmpeg'])
  })
  it('holds setup back on required items only, wherever they sit', () => {
    expect(setupState(probe({ doctor: ready })).done).toBe(true)
    const extra = S1('fail', 'flow', 'something new and needed', 'flow.future', true)
    const s = setupState(probe({ doctor: [...ready, extra] }))
    expect(s.done).toBe(false)
    expect(status(s).rest).toBe('todo')
    const optional = setupState(probe({ doctor: [...ready, { ...extra, required: false }] }))
    expect(optional.done).toBe(true)
  })
  it('treats Docker Desktop and OrbStack alike, and says which one is in use once containers run', () => {
    const containers = (doctor: DoctorItem[], p: Partial<SetupProbe> = {}) => setupState(probe({ doctor, ...p })).steps.find((x) => x.id === 'containers')!
    expect(containers(ready).why).toBe('Each change runs its own copy of your software in containers.')
    // doctor names the runtime on docker.running.
    expect(containers(ready).note).toBe('Using OrbStack.')
    const desktop = { ...S1('ok', 'docker', 'Docker Desktop, 7.7 GB memory', 'docker.running', true), runtime: 'Docker Desktop' }
    expect(containers([...ready.filter((d) => d.id !== 'docker.running'), desktop]).note).toBe('Using Docker Desktop.')
    // Not named: done, without guessing from the message.
    expect(containers([...ready.filter((d) => d.id !== 'docker.running'), { ...desktop, runtime: undefined }]).note).toBeUndefined()
    expect(words(desktop).text).toBe('Running in Docker Desktop.')
    // Not running: the app it would start is the one installed, by its own name; OrbStack is installed only when neither is.
    const stopped = [...ready.filter((d) => d.id !== 'docker.running'), S1('warn', 'docker', 'Docker is installed but not answering', 'docker.running', true, { kind: 'open', argv: ['open', '-a', 'Docker'] })]
    expect(containers(stopped, { containerApp: 'Docker' }).note).toBe('Starts Docker Desktop.')
    expect(containers(stopped, { containerApp: 'OrbStack' }).note).toBe('Starts OrbStack.')
    expect(containers(bare, { containerApp: null }).note).toBe('Installs OrbStack, then starts it.')
    expect(words(S1('warn', 'tools', 'docker is not installed', 'tool.docker', true)).title).toBe('Docker Desktop or OrbStack')
  })
  it('a Mac set up but with its containers stopped is set up: the boards show, with a line that starts them', () => {
    const stopped = [...ready.filter((d) => d.id !== 'docker.running'), S1('warn', 'docker', 'Docker is installed but not answering', 'docker.running', true, { kind: 'open', argv: ['open', '-a', 'Docker'] })]
    expect(setupState(probe({ doctor: stopped, containerApp: 'Docker' })).done).toBe(false)
    expect(onlyStopped(setupState(probe({ doctor: stopped, containerApp: 'Docker' })))).toBe('Docker')
    // Ready: nothing is stopped. No container app at all, or something else missing too: that is setting up.
    expect(onlyStopped(setupState(probe({ doctor: ready })))).toBeNull()
    expect(onlyStopped(setupState(probe({ doctor: stopped, containerApp: null })))).toBeNull()
    expect(onlyStopped(setupState(probe({ doctor: stopped.filter((d) => d.id !== 'signin.gh'), containerApp: 'Docker' })))).toBeNull()
    expect(onlyStopped(setupState(probe({ doctor: bare })))).toBeNull()
  })
  it('treats an item without an id (an older flow) as optional', () => {
    const s = setupState(probe({ doctor: [...ready, { level: 'fail', area: 'tools', message: 'odd', fix: null }] }))
    expect(s.done).toBe(true)
    expect(s.steps.find((x) => x.id === 'rest')!.items.map((d) => d.id)).toContain('tools.other')
  })
  it("is done when every required item is green; the rest stays optional with doctor's own actions", () => {
    const s = setupState(probe({ doctor: ready }))
    expect(s.done).toBe(true)
    expect(s.current).toBeNull()
    const rest = s.steps.find((x) => x.id === 'rest')!
    expect(rest.status).toBe('optional')
    expect(rest.items.map((d) => d.id)).toEqual(['settings.folder', 'security.firewall'])
  })
  it('asks for a sign-in once its tool is in, and for the identity last', () => {
    const doctor = ready.map((d) => (d.id === 'signin.gh' ? { ...d, level: 'fail' as const, message: 'gh is not signed in' } : d))
    const s = setupState(probe({ doctor }))
    expect(s.current).toBe('github')
    expect(s.done).toBe(false)
  })
  it('says why when flow cannot check the Mac', () => {
    const s = setupState(probe({ doctor: null, doctorError: 'python3: command not found' }))
    expect(s.steps.find((x) => x.id === 'agents')!.note).toMatch(/python3: command not found/)
  })
})

describe('which AI tools a person uses (design.md section 33)', () => {
  const chosen = (level: DoctorItem['level'], used: string[], tools: DoctorItem['tools'] = {}): DoctorItem =>
    ({ ...S1(level, 'tools', level === 'ok' ? `you use ${used.join(', ')}` : 'choose the AI tools you use', 'agents.chosen', true,
      { kind: 'form', step: 'agent-tools' }), used, tools })
  it('asks first on a machine without them; the tools and the sign-ins wait for the answer, the rest does not', () => {
    const s = setupState(probe({ doctor: [chosen('fail', ['claude', 'codex']), ...bare] }))
    expect(s.current).toBe('agents')
    expect(status(s)).toMatchObject({ agents: 'todo', tools: 'blocked', codex: 'blocked', claude: 'blocked', identity: 'todo' })
    expect(s.steps.find((x) => x.id === 'tools')!.note).toBe('Needs your AI tools first.')
  })
  it('lists only the chosen tools: Codex alone has no Claude step, Gemini has its own', () => {
    const codex = setupState(probe({ doctor: [chosen('ok', ['codex']), ...ready.filter((d) => d.id !== 'signin.claude')] }))
    expect(codex.steps.map((x) => x.id)).not.toContain('claude')
    expect(codex.steps.find((x) => x.id === 'agents')).toMatchObject({ status: 'done', note: 'You use Codex.' })
    expect(codex.done).toBe(true)
    const gemini = setupState(probe({ doctor: [chosen('ok', ['claude', 'gemini']), ...ready.filter((d) => d.id !== 'signin.codex'),
      S1('fail', 'tools', 'gemini is not signed in', 'signin.gemini', true, { kind: 'signin', step: 'gemini', argv: ['gemini'] })] }))
    expect(gemini.steps.map((x) => x.id)).toEqual(['clt', 'agents', 'tools', 'link', 'containers', 'github', 'claude', 'gemini', 'identity', 'rest'])
    expect(gemini.current).toBe('gemini')
    expect(gemini.steps.find((x) => x.id === 'agents')!.note).toBe('You use Claude Code and Gemini CLI.')
  })
  it('a Gemini that is not installed waits for Developer tools, as Claude and Codex do', () => {
    const s = setupState(probe({ doctor: [chosen('ok', ['gemini']), S1('fail', 'tools', 'gemini is not installed', 'tool.gemini', true, install('gemini'))] }))
    expect(s.steps.find((x) => x.id === 'gemini')).toMatchObject({ status: 'blocked', note: 'Needs the Gemini CLI first (Developer tools).' })
  })
  it('Antigravity has its own step after Claude and Codex, and waits for its install as they do', () => {
    const s = setupState(probe({ doctor: [chosen('ok', ['claude', 'antigravity', 'gemini']), ...ready.filter((d) => d.id !== 'signin.codex'),
      S1('fail', 'tools', 'antigravity is not signed in', 'signin.antigravity', true, { kind: 'signin', step: 'antigravity', argv: ['agy', 'login'] })] }))
    expect(s.steps.map((x) => x.id).slice(5, 9)).toEqual(['github', 'claude', 'antigravity', 'gemini'])
    expect(s.current).toBe('antigravity')
    expect(s.steps.find((x) => x.id === 'agents')!.note).toBe('You use Claude Code, Antigravity and Gemini CLI.')
    const bareMac = setupState(probe({ doctor: [chosen('ok', ['antigravity']), S1('fail', 'tools', 'antigravity is not installed', 'tool.antigravity', true, install('antigravity'))] }))
    expect(bareMac.steps.find((x) => x.id === 'antigravity')).toMatchObject({ status: 'blocked', note: 'Needs Antigravity first (Developer tools).' })
    expect(words(S1('fail', 'tools', 'antigravity is not installed', 'tool.antigravity', true))).toMatchObject({ title: 'Antigravity', text: 'Not installed yet.' })
  })
  it('an older Flow, with no such item, keeps its usual pair of tools and asks nothing', () => {
    const s = setupState(probe({ doctor: ready }))
    expect(s.steps.map((x) => x.id)).toEqual(['clt', 'agents', 'tools', 'link', 'containers', 'github', 'codex', 'claude', 'identity', 'rest'])
    expect(s.done).toBe(true)
    // And its sign-ins claim nothing about what each tool does: only the account.
    expect(s.steps.find((x) => x.id === 'codex')!.why).toBe('Codex works with your OpenAI account.')
  })
  it("each sign-in says what that tool does, by the person's settings (doctor's roles), never a fixed mix", () => {
    const why = (roles: DoctorItem['roles'], used = Object.keys(roles ?? {})) => {
      const s = setupState(probe({ doctor: [{ ...chosen('ok', used), roles }, ...ready] }))
      return Object.fromEntries(s.steps.filter((x) => ['claude', 'codex', 'gemini'].includes(x.id)).map((x) => [x.id, x.why]))
    }
    const all = ['default', 'build', 'testing', 'chat', 'setup', 'writeups']
    const checks = ['code_review', 'plan_review', 'review_lanes', 'walkthrough_check']
    expect(why({ claude: [...all, 'second_look'], codex: checks })).toEqual({
      claude: 'Claude Code plans, builds and gives every change a second look at bugs, with your Anthropic account.',
      codex: 'Codex checks every plan and change, with your OpenAI account.'
    })
    // The checks set to Claude Code: Codex is the second look.
    expect(why({ claude: [...all, ...checks], codex: ['second_look'] })).toEqual({
      claude: 'Claude Code plans, builds and checks every plan and change, with your Anthropic account.',
      codex: 'Codex gives every change a second look at bugs, with your OpenAI account.'
    })
    // One tool, with no second look claimed; and one from before the groups, where the plan review was the builder's.
    expect(why({ codex: [...all, ...checks] }).codex).toBe('Codex plans, builds and checks every plan and change, with your OpenAI account.')
    expect(why({ claude: ['default', 'build', 'plan_review'], codex: ['code_review'] }).codex).toBe('Codex reviews every change, with your OpenAI account.')
    expect(why({ claude: [...all, 'second_look'], codex: checks, gemini: [] }).gemini)
      .toBe('Nothing runs on Gemini CLI until you pick it in Settings, under Models. It signs in with your Gemini API key.')
  })
  it('the question asks which tools, and makes no point of how many', () => {
    const s = setupState(probe({ doctor: [chosen('fail', ['claude']), ...bare] }))
    expect(s.steps.find((x) => x.id === 'agents')!.why).toBe('Which AI tools do you use? Flow sets up only those, and runs everything on them.')
  })
})

describe('checks in plain words', () => {
  it("says each known check in the app's words, never doctor's", () => {
    const by = Object.fromEntries(bare.map((d) => [d.id, words(d)]))
    expect(by['install.link']).toEqual({ title: 'Flow in Terminal', text: 'Not set up yet.', group: 'Flow', own: true })
    expect(by['tool.gh']).toMatchObject({ title: 'GitHub command-line tool', text: 'Not installed yet.', group: 'Developer tools' })
    expect(by['tool.rsync'].text).toBe('Not installed. Optional, for copying your settings to another Mac.')
    expect(by['git.identity'].title).toBe('Git identity')
    for (const d of [...bare, ...ready]) {
      const w = words(d)
      if (d.id === 'security.firewall' || d.id === 'install.own') continue
      expect(w.own, d.id).toBe(true)
      expect(`${w.title} ${w.text}`, d.id).not.toMatch(/PATH|`|checkout|flow (?:doctor|stack)|~\/|\/Users/)
    }
    // A title and its status never say the same thing twice.
    for (const d of [...bare, ...ready, ...bare.map((x) => ({ ...x, level: 'ok' as const }))]) {
      const w = words(d)
      if (!w.own) continue
      const said = new Set(w.text.toLowerCase().match(/[a-z]{4,}/g) ?? [])
      expect((w.title.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((x) => said.has(x)), `${w.title}: ${w.text}`).toEqual([])
    }
    expect(words(ready.find((d) => d.id === 'signin.gh')!)).toMatchObject({ title: 'GitHub account', text: 'Signed in.', group: 'Accounts' })
  })
  it("falls back to doctor's message for an id it does not know, or a problem only doctor can name", () => {
    expect(words(S1('warn', 'gizmo', 'the gizmo is loose', 'gizmo.loose', false))).toEqual({ title: 'the gizmo is loose', text: '', group: 'Gizmo', own: false })
    expect(words(ready.find((d) => d.id === 'security.firewall')!)).toEqual({ title: 'Firewall', text: 'Off', group: 'Security', own: true,
      detail: 'Turn it on in System Settings → Network → Firewall.' })
  })
})

describe("a settings file's problem", () => {
  it("is said in the app's words, not the JSON parser's, with the line to look at", () => {
    expect(words(S1('fail', 'settings', "config.json does not read: Expecting ',' delimiter at line 4", 'settings.config', true, null, 'flow fix')))
      .toEqual({ title: 'Settings', text: "Has a mistake, so Flow can't read it.", group: 'Settings', own: true, detail: 'The mistake is on line 4.' })
    expect(words(S1('warn', 'repos', 'app/repo.json has keys flow does not use: colour, sizes', 'repos.app', false)))
      .toEqual({ title: 'Settings for app', text: "Has keys Flow doesn't use: colour, sizes.", group: 'Repositories', own: true })
    expect(words(S1('ok', 'settings', 'machine.json is valid', 'settings.machine', true)).text).toBe('Readable.')
  })
})

describe('whether a sign-in holds', () => {
  it("reads Claude's sign-in on a Linux server: the page inside a terminal link, then the code asked for", () => {
    const u = 'https://claude.ai/oauth/authorize?code=true&state=abc'
    const out = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;${u}\x07${u}\x1b]8;;\x07\r\nPaste code here if prompted > `
    expect(parseLogin(out, 'claude')).toEqual({ url: u, code: undefined, asksCode: true })
  })
  it("reads Gemini's company sign-in: Google's page, then the code asked for; no other page counts", () => {
    const u = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=x'
    expect(parseLogin(`Please visit the following URL to authorize the application:\n\n${u}\n\nEnter the authorization code: `, 'gemini'))
      .toEqual({ url: u, code: undefined, asksCode: true })
    // Nothing until it asks, so half a page's address is never opened; a wrong code gets a new page.
    expect(parseLogin(`Please visit the following URL to authorize the application:\n\n${u.slice(0, 60)}`, 'gemini')).toEqual({ url: undefined, code: undefined, asksCode: false })
    expect(parseLogin(`${u}\nEnter the authorization code: 4/x\nFailed to authenticate\n${u}2\nEnter the authorization code: `, 'gemini'))
      .toEqual({ url: `${u}2`, code: undefined, asksCode: true, again: true })
    expect(parseLogin('Read https://geminicli.com/docs/get-started/authentication/', 'gemini')).toEqual({ url: undefined, code: undefined, asksCode: false })
  })
  it("reads Antigravity's sign-in: Google's page once it asks for the code, and never before", () => {
    const u = 'https://accounts.google.com/o/oauth2/auth?client_id=abc&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=x'
    const asks = `Open this address in your browser to sign in:\n\n${u}\n\nPaste the authorization code (or full callback URL) and press Enter: `
    expect(parseLogin(asks, 'antigravity')).toEqual({ url: u, code: undefined, asksCode: true })
    expect(parseLogin(asks.slice(0, 90), 'antigravity')).toEqual({ url: undefined, code: undefined, asksCode: false })
    expect(parseLogin('Read https://antigravity.google/docs/cli\nPaste the authorization code', 'antigravity')).toMatchObject({ url: undefined, asksCode: false })
  })
  it('reads each status command as flow doctor does', () => {
    expect(signedIn('github', 0, 'github.com\n  ✓ Logged in to github.com account tess (keyring)')).toBe(true)
    expect(signedIn('github', 1, 'You are not logged into any GitHub hosts.')).toBe(false)
    expect(signedIn('codex', 0, 'Logged in using ChatGPT')).toBe(true)
    expect(signedIn('codex', 1, 'Not logged in')).toBe(false)
    expect(signedIn('codex', 0, 'Not logged in')).toBe(false)
    expect(signedIn('claude', 0, '{"loggedIn": true, "authMethod": "claude.ai"}')).toBe(true)
    expect(signedIn('claude', 0, '{"loggedIn": false}')).toBe(false)
    expect(signedIn('antigravity', 0, '{"signed_in": true, "method": "google"}')).toBe(true)
    expect(signedIn('antigravity', 0, '{"signed_in": false, "method": null}')).toBe(false)
    expect(signedIn('gemini', 0, '{"signed_in": true, "method": "api-key"}')).toBe(true)
    expect(signedIn('gemini', 0, '{"signed_in": false, "method": null}')).toBe(false)
  })
})

describe('sign-in output', () => {
  const DEVICE = 'https://github.com/login/device'
  it("finds gh's one-time code and page", () => {
    const out = '\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[1mAB12-CD34\x1b[0m\r\nPress Enter to open https://github.com/login/device in your browser...'
    expect(parseLogin(out, 'github')).toEqual({ url: DEVICE, code: 'AB12-CD34', asksCode: false })
  })
  it('gh 2.107: the changelog notice before the device line is never the page', () => {
    const notice =
      '\x1b[0;33m!\x1b[0m GitHub CLI can now use expiring, auto-refreshing OAuth tokens. To opt in, run \x1b[1mgh auth login --expiring-tokens\x1b[0m.\r\n' +
      '  Learn more: https://github.blog/changelog/2026-10-21-github-cli-opt-in-to-expiring-auto-refreshing-oauth-tokens/\r\n\r\n'
    // Only the notice so far: no page yet, so nothing opens on it.
    expect(parseLogin(notice, 'github')).toEqual({ url: undefined, code: undefined, asksCode: false })
    const out = notice + '\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[1m9F3K-QW7P\x1b[0m\r\nPress Enter to open https://github.com/login/device in your browser... '
    expect(parseLogin(out, 'github')).toEqual({ url: DEVICE, code: '9F3K-QW7P', asksCode: false })
  })
  it('older gh, which names only github.com: the device page all the same', () => {
    const out = '! First copy your one-time code: 1A2B-3C4D\n- Press Enter to open github.com in your browser... '
    expect(parseLogin(out, 'github')).toEqual({ url: DEVICE, code: '1A2B-3C4D', asksCode: false })
  })
  it('a GitHub URL that is not the device page is not taken', () => {
    const out = 'See https://github.com/cli/cli/releases/tag/v2.107.0\n! First copy your one-time code: 1A2B-3C4D\n'
    expect(parseLogin(out, 'github').url).toBe(DEVICE)
    expect(parseLogin('https://github.com.evil.example/login/device', 'github').url).toBeUndefined()
  })
  it("codex login: OpenAI's authorize page, not the docs or the local callback", () => {
    const out =
      'Read more at https://developers.openai.com/codex/auth.\n' +
      'Starting local login server on http://localhost:1455.\n' +
      'If your browser did not open, navigate to this URL to authenticate:\n\n' +
      'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&state=s1\n'
    expect(parseLogin(out, 'codex')).toEqual({
      url: 'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_test&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&scope=openid%20profile%20email%20offline_access&state=s1',
      code: undefined, asksCode: false
    })
  })
  it('codex login --device-auth: the device page and its code', () => {
    const out = 'Follow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code (expires in 15 minutes)\n   ZX9Q-LM42K\n'
    expect(parseLogin(out, 'codex')).toMatchObject({ url: 'https://auth.openai.com/codex/device', code: 'ZX9Q-LM42K' })
  })
  it('claude auth login: the claude.ai authorize page, not the docs, and it wants a code back', () => {
    const out =
      'Claude Code can be used with your Claude subscription. Learn more: https://docs.claude.com/en/docs/claude-code/setup\n' +
      "Opening browser to sign in…\nBrowser didn't open? Use the url below to sign in:\n\n" +
      'https://claude.ai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s2\n\n' +
      'Paste code here if prompted >'
    expect(parseLogin(out, 'claude')).toEqual({
      url: 'https://claude.ai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s2',
      code: undefined, asksCode: true
    })
  })
  it('a changelog or blog link on the provider is not a sign-in page', () => {
    expect(parseLogin('New: https://claude.com/blog/login-changes', 'claude').url).toBeUndefined()
    expect(parseLogin('https://chatgpt.com/changelog/auth', 'codex').url).toBeUndefined()
  })
})
