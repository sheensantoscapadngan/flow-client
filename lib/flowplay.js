#!/usr/bin/env node
// Flow's replay player (app/docs/design.md section 41): plays one recorded browser test (lib/flowreplay.py) again in
// Flow's own browser, over CDP, in a tab of its own, so a person can watch it and take over. bin/flow cmd_replay runs
// it as `npx -y -p <the pinned Playwright MCP> node flowplay.js <plan>`, so it uses the Playwright that MCP brings,
// from the same npx install the test pass uses.
//
// It takes only data: the plan file (lib/flowplay.py player_plan) holds the recording's validated actions, and each
// one maps to a Playwright call. Nothing in it is evaluated as code. It reads the plan once, says `ready` (Flow then
// removes the file, which can hold the login password), and reports on stdout, one JSON object a line:
//   {"ev": "ready"} {"ev": "tab", "target": <CDP target id>} {"ev": "lead_in"} {"ev": "started"}
//   {"ev": "step", "n": 1, "of": 3, "name": "fill in the team"} {"ev": "done"}
//   {"ev": "broke", "phase": "lead_in" | "start" | "step", "n"?, "name"?, "reason": <plain words>}
//   {"ev": "error", "reason": <plain words>}   (it never reached the browser)
// It leaves the page as it is when it ends, and never closes the tab: Flow stops it by killing it, and the person
// carries on in that tab.
'use strict'

const fs = require('fs')
const path = require('path')
const { createRequire } = require('module')

function say(o) {
  process.stdout.write(JSON.stringify(o) + '\n')
}

/** Playwright from the Playwright MCP's own install: npx -p puts its node_modules/.bin on PATH. */
function playwright() {
  if (process.env.FLOW_PLAYWRIGHT_CORE) return require(process.env.FLOW_PLAYWRIGHT_CORE)
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const pkg = path.join(dir, '..', '@playwright', 'mcp', 'package.json')
    if (path.basename(dir) === '.bin' && fs.existsSync(pkg)) return createRequire(pkg)('playwright-core')
  }
  throw new Error('playwright-core was not found beside the Playwright MCP')
}

/** A step that can't be done, with why in plain words. */
class Broke extends Error {}

function matcher(v) {
  return v && typeof v === 'object' ? new RegExp(v.regex, v.flags) : v
}

function shown(v) {
  return v && typeof v === 'object' ? v.regex : String(v)
}

const ROLE_WORDS = {
  textbox: 'field', searchbox: 'search field', combobox: 'list', listbox: 'list', checkbox: 'checkbox', radio: 'option',
  button: 'button', link: 'link', heading: 'heading', tab: 'tab', menuitem: 'menu item', option: 'option', row: 'row',
  cell: 'cell', listitem: 'item', img: 'image', dialog: 'dialog', switch: 'switch', slider: 'slider', spinbutton: 'field',
}

/** What a target is, in a few words ("Save button", "text “Team created”"), from its last link that names something. */
function what(target) {
  for (const seg of [...(target || [])].reverse()) {
    if (seg.by === 'role') {
      const word = ROLE_WORDS[seg.role] || seg.role
      return seg.name !== undefined ? `${shown(seg.name)} ${word}` : word
    }
    if (seg.by === 'text') return `text “${shown(seg.text)}”`
    if (seg.by === 'label') return `field labelled “${shown(seg.text)}”`
    if (seg.by === 'placeholder') return `field showing “${shown(seg.text)}”`
  }
  return 'element it used'
}

function locate(page, target) {
  let loc = page
  for (const seg of target) {
    const exact = seg.exact !== undefined ? { exact: seg.exact } : undefined
    switch (seg.by) {
      case 'role': {
        const opts = {}
        for (const k of ['exact', 'checked', 'disabled', 'expanded', 'includeHidden', 'pressed', 'selected', 'level']) {
          if (seg[k] !== undefined) opts[k] = seg[k]
        }
        if (seg.name !== undefined) opts.name = matcher(seg.name)
        loc = loc.getByRole(seg.role, opts)
        break
      }
      case 'text': loc = loc.getByText(matcher(seg.text), exact); break
      case 'label': loc = loc.getByLabel(matcher(seg.text), exact); break
      case 'placeholder': loc = loc.getByPlaceholder(matcher(seg.text), exact); break
      case 'testid': loc = loc.getByTestId(matcher(seg.id)); break
      case 'css': {
        const opts = {}
        if (seg.has_text !== undefined) opts.hasText = matcher(seg.has_text)
        if (seg.has_not_text !== undefined) opts.hasNotText = matcher(seg.has_not_text)
        loc = loc.locator(seg.selector, opts)
        break
      }
      case 'frame': loc = loc.contentFrame(); break
      case 'first': loc = loc.first(); break
      case 'last': loc = loc.last(); break
      case 'nth': loc = loc.nth(seg.index); break
      case 'filter': loc = loc.filter(seg.has_text !== undefined ? { hasText: matcher(seg.has_text) }
        : { hasNotText: matcher(seg.has_not_text) }); break
      default: throw new Broke('its recording names something Flow can’t find on a page')
    }
  }
  return loc
}

/** Why an action failed, in plain words, from Playwright's error. */
function reason(err, action) {
  if (err instanceof Broke) return err.message
  const msg = String((err && err.message) || err)
  const thing = what(action.target)
  if (/strict mode violation/.test(msg)) return `more than one ${thing} on the page`
  if (/net::ERR_|NS_ERROR_|Could not connect/.test(msg)) return 'the page didn’t open: the app isn’t answering'
  if (/Target page, context or browser has been closed|Target closed|has been closed/.test(msg)) return 'the page was closed'
  if (action.do === 'select' && /did not find some options|options? .*not found/i.test(msg)) {
    return `the ${thing} has no ${action.values.map((v) => `“${v}”`).join(' or ')}`
  }
  if (/Timeout \d+ms exceeded|TimeoutError/.test(msg)) {
    if (action.do === 'goto') return 'the page didn’t open in time'
    if (action.do === 'wait' && (action.state === 'hidden' || action.state === 'detached')) return `the ${thing} stayed on the page`
    if (/not enabled|is disabled/.test(msg)) return `the ${thing} can’t be used: it’s disabled`
    if (/not editable/.test(msg)) return `the ${thing} can’t be typed in`
    if (/locator resolved to|element is not visible|not stable|intercepts pointer events/.test(msg)) {
      return `the ${thing} is there but can’t be used`
    }
    return `no ${thing} on the page`
  }
  return 'the page didn’t respond as it did when the test ran'
}

async function act(page, plan, a, next, ctx) {
  const loc = a.target ? locate(page, a.target) : null
  const text = () => {
    if (a.secret === undefined) return a.text
    const value = plan.secrets[a.secret]
    if (typeof value !== 'string') throw new Broke('the stack’s login file has no password to type')
    return value
  }
  switch (a.do) {
    case 'goto':
      await page.goto(a.url)
      return
    case 'click':
    case 'dblclick': {
      const opts = {}
      if (a.button) opts.button = a.button
      if (a.modifiers) opts.modifiers = a.modifiers
      if (a.count) opts.clickCount = a.count
      if (a.position) opts.position = a.position
      if (next && next.do === 'upload' && !next.target) {
        // The click opens a file chooser; the upload after it sets its files.
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), loc[a.do](opts)])
        ctx.chooser = chooser
      } else {
        await loc[a.do](opts)
      }
      return
    }
    case 'hover':
      await loc.hover(a.position ? { position: a.position } : {})
      return
    case 'fill':
      await loc.fill(text())
      return
    case 'type':
      if (loc) await loc.pressSequentially(text())
      else await page.keyboard.type(text())
      return
    case 'press':
      if (loc) await loc.press(a.key)
      else await page.keyboard.press(a.key)
      return
    case 'check':
      await loc.check()
      return
    case 'uncheck':
      await loc.uncheck()
      return
    case 'select':
      await loc.selectOption(a.values)
      return
    case 'upload': {
      const files = a.files.map((f) => path.join(plan.files, f))
      const missing = files.find((f) => !fs.existsSync(f))
      if (missing) throw new Broke(`the file it uploads, ${path.basename(missing)}, isn’t there any more`)
      if (loc) await loc.setInputFiles(files)
      else if (ctx.chooser) await ctx.chooser.setFiles(files)
      else throw new Broke('the file chooser didn’t open')
      ctx.chooser = null
      return
    }
    case 'scroll':
      if (loc) await loc.scrollIntoViewIfNeeded()
      // Flow's own scroll, given numbers only; the page's is as smooth as its style says, so it is told to jump.
      else await page.locator('html').first().evaluate((el, to) => window.scrollTo({ left: to.x, top: to.end ? Math.max(el.scrollHeight, document.body ? document.body.scrollHeight : 0) : to.y, behavior: 'instant' }),
        { x: a.x || 0, y: a.y || 0, end: a.to === 'end' })
      return
    case 'wait':
      if (a.seconds !== undefined) await page.waitForTimeout(a.seconds * 1000)
      else await loc.waitFor({ state: a.state })
      return
    default:
      throw new Broke('its recording has an action Flow can’t play')
  }
}

/**
 * Runs one action and lets the page settle after it, as the Playwright MCP did after each action while the test was
 * recorded (its waitForCompletion): a short pause, then the page load when the action navigated, or else the requests
 * the action started (up to 5 s). Without it, a sign-in's request is cut off by the address the lead-in opens next.
 */
async function settled(page, plan, fn) {
  const started = []
  const seen = (r) => started.push(r)
  page.on('request', seen)
  try {
    await fn()
    await sleep(plan.settle_ms)
  } finally {
    page.off('request', seen)
  }
  if (started.some((r) => r.isNavigationRequest())) {
    await page.mainFrame().waitForLoadState('load', { timeout: plan.navigation_timeout_ms }).catch(() => {})
    return
  }
  const done = started.map((r) =>
    ['document', 'stylesheet', 'script', 'xhr', 'fetch'].includes(r.resourceType())
      ? r.response().then((res) => res && res.finished()).catch(() => {})
      : r.response().catch(() => {}))
  await Promise.race([Promise.all(done), sleep(5000)])
  if (started.length) await sleep(plan.settle_ms)
}

/** Plays `actions` in order; returns null, or why the first one that failed did. */
async function play(page, plan, actions) {
  const ctx = { chooser: null }
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i]
    try {
      if (a.do === 'wait') await act(page, plan, a, actions[i + 1], ctx)
      else await settled(page, plan, () => act(page, plan, a, actions[i + 1], ctx))
    } catch (err) {
      return hide(reason(err, actions[i]), plan)
    }
  }
  return null
}

// How long the page a test's sign-in is on gets to show what it did next, before the replay looks into why it doesn't.
const SHOWS_MS = 3000

/** Which of `targets` is on the page, the first of them that is; -1 when none is within SHOWS_MS. */
async function onPage(page, targets) {
  const until = Date.now() + SHOWS_MS
  for (;;) {
    for (let i = 0; i < targets.length; i++) {
      if (await locate(page, targets[i]).first().isVisible().catch(() => false)) return i
    }
    if (Date.now() > until) return -1
    await sleep(100)
  }
}

/** Takes the cookies `origins` get in this browser; whether there were any. */
async function forgetCookies(context, page, origins) {
  const hosts = origins.map((o) => new URL(o).hostname)
  const session = await context.newCDPSession(page)
  const theirs = (await context.cookies()).filter((c) => {
    const domain = c.domain.replace(/^\./, '')
    return hosts.some((h) => h === domain || (c.domain !== domain && h.endsWith('.' + domain)))
  })
  for (const c of theirs) await session.send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path })
  await session.detach().catch(() => {})
  return theirs.length > 0
}

/** Takes what the pages of `origins` stored in this browser. */
async function forgetStored(context, page, origins) {
  const session = await context.newCDPSession(page)
  for (const origin of origins) await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,indexeddb' })
  await session.detach().catch(() => {})
}

/**
 * Gets the page to where the test's steps start: its lead-in, then its start page. Returns null, or {phase, reason}.
 *
 * A test that signs in was recorded with the browser signed out, or as someone else, and Flow's browser may be either
 * by now: the last replay, a test pass or the person left it so. So up to its sign-in form (`plan.signin`) it does what
 * the test did where that is there to do, goes straight to the form where that is what the page shows, and where
 * neither is there (someone is signed in) signs the app out and starts over.
 */
async function reach(context, page, plan) {
  const { lead_in: lead, signin: form, start } = plan
  // Where its pages came from, the sites they were sent through too. Only the app's own host and this machine's (the
  // stack's own sign-in site) are ever signed out, never a site the person may be signed in to.
  const seen = new Set()
  const own = (h) => h === form.host || h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]'
  if (form) {
    page.on('request', (r) => {
      if (r.isNavigationRequest() && /^https?:/.test(r.url()) && own(new URL(r.url()).hostname)) seen.add(new URL(r.url()).origin)
    })
  }
  // Its cookies first, all of them again when starting over led through a site it hadn't been to, which signed it back in;
  // what its pages stored only when that wasn't enough.
  let known = 0
  let stored = !form
  const signedOut = async () => {
    const more = seen.size > known
    known = seen.size
    if (more && (await forgetCookies(context, page, [...seen]))) return true
    if (stored || !seen.size) return false
    stored = true
    await forgetStored(context, page, [...seen])
    return true
  }
  for (;;) {
    let i = 0
    let again = false
    while (form && i <= form.at && i < lead.length) {
      const a = lead[i]
      if (a.target && !(a.do === 'wait' && a.state !== 'visible')) {
        const there = await onPage(page, i < form.at ? [a.target, form.field] : [a.target])
        if (there === 1) i = form.at
        else if (there < 0) again = await signedOut()
        if (there === 1 || again) break
      }
      if (i === form.at) break
      const why = await play(page, plan, [a])
      if (why) return { phase: 'lead_in', reason: why }
      i++
    }
    if (again) continue
    let why = await play(page, plan, lead.slice(i))
    if (why) return { phase: 'lead_in', reason: why }
    if (!start) return null
    why = await play(page, plan, [{ do: 'goto', url: start }])
    if (why) return { phase: 'start', reason: why }
    // Signing in is part of the test itself: its first step has to be there to do.
    const first = form && form.in_steps && plan.steps[0] && plan.steps[0].actions && plan.steps[0].actions[0].target
    if (!first || (await onPage(page, [first])) === 0 || !(await signedOut())) return null
  }
}

/** A reason with no secret in it (a name or text the page showed can't be one, but never let it through). */
function hide(text, plan) {
  let out = text
  for (const s of Object.values(plan.secrets || {})) if (s) out = out.split(s).join('•••')
  return out
}

/** The CDP target id of a page: how Flow and the app name a tab. */
async function target(context, page) {
  const session = await context.newCDPSession(page)
  const { targetInfo } = await session.send('Target.getTargetInfo')
  await session.detach().catch(() => {})
  return targetInfo.targetId
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Connecting ends by itself when the browser isn't there; this only bounds a browser that never answers. Connecting
// also looks into every tab that is open, and one that doesn't answer (its page is busy, or the machine is short of
// memory) must not hold up a replay in another: after OTHER_TABS_MS it goes on without those.
const CONNECT_MS = 60000
const OTHER_TABS_MS = 3000

/** Tab `id` as a page, once it answers; undefined when it is closed, or doesn't answer in `ms`. */
async function openTab(context, endpoint, id, ms) {
  const until = Date.now() + ms
  const looked = new Set()
  for (;;) {
    for (const p of context.pages()) {
      if (looked.has(p)) continue
      looked.add(p)
      if ((await target(context, p).catch(() => null)) === id) return p
    }
    const open = await fetch(`${endpoint}/json/list`).then((r) => r.json()).catch(() => null)
    if ((open && !open.some((t) => t.id === id)) || Date.now() > until) return undefined
    await sleep(100)
  }
}

async function main() {
  const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  say({ ev: 'ready' })
  let pw
  try {
    pw = playwright()
  } catch (e) {
    say({ ev: 'error', reason: 'Flow’s browser tools aren’t installed on this machine' })
    console.error(String(e && e.stack))
    process.exit(3)
  }
  let page, context
  try {
    const browser = await pw.chromium.connectOverCDP(plan.endpoint, { timeout: CONNECT_MS, maxPageAttachTime: OTHER_TABS_MS })
    context = browser.contexts()[0] || (await browser.newContext())
    // The rest of a test whose earlier steps left their page (commands ran between them) goes on in that tab.
    if (plan.tab) page = await openTab(context, plan.endpoint, plan.tab, plan.navigation_timeout_ms)
    if (plan.tab && !page) return say({ ev: 'broke', phase: 'step', n: plan.first, name: plan.steps[0].name, reason: 'the page was closed' })
    if (!page) page = await context.newPage()
    say({ ev: 'tab', target: await target(context, page) })
    await page.bringToFront().catch(() => {})
  } catch (e) {
    say({ ev: 'error', reason: 'Flow’s browser didn’t answer' })
    console.error(String(e && e.stack))
    process.exit(3)
  }
  page.setDefaultTimeout(plan.action_timeout_ms)
  page.setDefaultNavigationTimeout(plan.navigation_timeout_ms)

  say({ ev: 'lead_in' })
  const stuck = await reach(context, page, plan)
  if (stuck) return say({ ev: 'broke', ...stuck })
  say({ ev: 'started' })
  // A test that only looked at a page: opened, at the place it looked at, where that is still there.
  if (plan.place) await locate(page, plan.place).scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {})
  const steps = plan.steps
  const first = plan.first || 1
  const of = plan.of || steps.length
  for (let i = 0; i < steps.length; i++) {
    if (i > 0 && plan.pace_ms > 0) await sleep(plan.pace_ms)
    say({ ev: 'step', n: first + i, of, name: steps[i].name })
    const why = await play(page, plan, steps[i].actions)
    if (why) return say({ ev: 'broke', phase: 'step', n: first + i, name: steps[i].name, reason: why })
  }
  say({ ev: 'done' })
}

// Stopped (Pause and take over, Stop): at once, leaving the tab and its page as they are.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))

main().then(
  () => process.exit(0),
  (e) => {
    say({ ev: 'error', reason: 'the replay stopped on an error of its own' })
    console.error(String(e && e.stack))
    process.exit(1)
  }
)
