// The test pass's address bar (bin/flow test_browser_args passes this file to the Playwright MCP as --init-page, which
// runs it on every tab the MCP drives). While a test video records, a strip in the page's bottom-left corner shows the
// page's address, updated on every navigation, so a reviewer sees which page each step is on. When opening an address
// lands somewhere else, through the server's redirect or the app's own, the strip shows both: `<opened> -> <landed>`.
//
// The strip is one of the recorder's own overlays (Playwright's page.screencast, which draws the video's cursor), so it
// lives in Playwright's glass pane: never in the app's DOM or its accessibility tree, and it takes no clicks. It shows
// only while a video records, and it is hidden for each screenshot, so the screenshots stay the app as it is.
//
// A video opens on the app, never on a title card: the recorder's chapter cards, which blur the page behind a title
// Flow already shows beside the video, draw nothing. Nothing here may fail a tab: anything it cannot do, it leaves
// undone.

// How long after the page opened has loaded a change of address still counts as where opening it led (the app's own
// redirect), in milliseconds. The MCP's browser_navigate returns only after the load event, and the agent's next step
// takes longer than this to arrive, so a link it follows is not taken for a redirect.
const REDIRECT_GRACE_MS = 2000

// Each page's screenshot wrapper, for the locators' shared screenshot method.
const strips = new WeakMap()
const PATCHED = Symbol('flow-strip')

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** The opened address, shortened to its path when it is on the same site as the one it led to. */
function shortFrom(from, url) {
  try {
    const a = new URL(from)
    const b = new URL(url)
    if (a.origin === b.origin) return a.pathname + a.search + a.hash
  } catch {
    // not a URL (about:blank): shown whole
  }
  return from
}

/** The strip's HTML: the address, and where it was opened from when that differs. */
function stripHtml(url, from) {
  const text = 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'
  const opened = from
    ? `<span style="${text} flex: 0 1 auto; max-width: 45%; color: rgba(255,255,255,0.6);">${escape(shortFrom(from, url))}</span>` +
      '<span style="flex: none; color: rgba(255,255,255,0.6);">&rarr;</span>'
    : ''
  // A pill sized to the address rather than a full-width bar, so it covers as little of the page as it can.
  return (
    '<div style="position: absolute; left: 8px; bottom: 8px; max-width: calc(100% - 16px); box-sizing: border-box; ' +
    'display: flex; gap: 8px; align-items: center; padding: 4px 10px; border-radius: 6px; ' +
    'background: rgba(20,20,20,0.8); color: #fff; ' +
    'font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; pointer-events: none;">' +
    opened +
    `<span style="${text} flex: 1 1 auto;">${escape(url)}</span></div>`
  )
}

/** The first address of the request chain that `request` ends, before any server redirect. */
function firstUrl(request) {
  let r = request
  while (r.redirectedFrom && r.redirectedFrom()) r = r.redirectedFrom()
  return r.url()
}

const withoutHash = (url) => String(url).split('#')[0]

function install(page) {
  const screencast = page.screencast
  if (screencast && typeof screencast.showChapter === 'function') screencast.showChapter = async () => {}
  if (!screencast || typeof screencast.start !== 'function' || typeof screencast.stop !== 'function' ||
      typeof screencast.showOverlay !== 'function') return
  // A tab opened while a video records starts recording before this runs.
  const state = { recording: screencast._started === true, overlay: null, shown: null, from: null, opened: null,
    requested: null, queue: Promise.resolve() }

  // One change to the strip at a time, each from the state as it is when its turn comes, so two navigations in quick
  // succession never leave two strips on the page.
  const later = (change) => (state.queue = state.queue.then(change).catch(() => {}))

  const show = () => later(async () => {
    if (!state.recording) return
    const url = page.url()
    const key = (state.from || '') + '\n' + url
    if (state.shown === key) return
    const before = state.overlay
    state.overlay = await screencast.showOverlay(stripHtml(url, state.from)).catch(() => null)
    state.shown = state.overlay ? key : null
    if (before) await before.dispose().catch(() => {})
  })

  const hide = () => later(async () => {
    const before = state.overlay
    state.overlay = null
    state.shown = null
    if (before) await before.dispose().catch(() => {})
  })

  page.on('request', (request) => {
    try {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        state.requested = { first: firstUrl(request), last: request.url() }
    } catch {
      // a request of a closing page
    }
  })

  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return
    const url = page.url()
    const opened = state.opened && Date.now() <= state.opened.until ? state.opened.url : null
    // A server redirect: the request for this document started at another address. The app's own redirect: the address
    // changed while the page the agent opened was still loading, or just after.
    const requested = state.requested && withoutHash(state.requested.last) === withoutHash(url) ? state.requested.first : null
    state.requested = null
    state.from = [requested, opened].find((u) => u && u !== url) || null
    show()
  })

  const goto = page.goto
  page.goto = async function (url, ...rest) {
    let target = url
    try {
      target = new URL(url, page.url()).href
    } catch {
      // the MCP's own error says what is wrong with it
    }
    const opened = (state.opened = { url: target, until: Infinity })
    try {
      return await goto.call(this, url, ...rest)
    } finally {
      // goto returns at the opened page's DOMContentLoaded; its app may still redirect until it has loaded.
      page.waitForLoadState('load', { timeout: 5000 }).catch(() => {}).then(() => {
        opened.until = Date.now() + REDIRECT_GRACE_MS
      })
    }
  }

  const start = screencast.start
  screencast.start = async function (...args) {
    const result = await start.apply(this, args)
    state.recording = true
    await show()
    return result
  }

  const stop = screencast.stop
  screencast.stop = async function (...args) {
    state.recording = false
    try {
      return await stop.apply(this, args)
    } finally {
      await hide()
    }
  }

  // Screenshots show the app as it is: the strip steps aside for each one.
  async function withoutStrip(shoot) {
    if (!state.overlay || typeof screencast.hideOverlays !== 'function' || typeof screencast.showOverlays !== 'function')
      return await shoot()
    await screencast.hideOverlays().catch(() => {})
    try {
      return await shoot()
    } finally {
      await screencast.showOverlays().catch(() => {})
    }
  }
  strips.set(page, withoutStrip)
  const screenshot = page.screenshot
  page.screenshot = function (...args) {
    return withoutStrip(() => screenshot.apply(this, args))
  }
  // The MCP screenshots an element through a locator on the page; every page's locators share one prototype.
  try {
    const proto = Object.getPrototypeOf(page.locator('html'))
    if (typeof proto.screenshot === 'function' && !proto.screenshot[PATCHED]) {
      const original = proto.screenshot
      proto.screenshot = function (...args) {
        const around = strips.get(this.page())
        return around ? around(() => original.apply(this, args)) : original.apply(this, args)
      }
      proto.screenshot[PATCHED] = true
    }
  } catch {
    // no locators to patch: element screenshots keep the strip
  }

  if (state.recording) show()
}

module.exports = async function ({ page }) {
  try {
    install(page)
  } catch {
    // An older or newer Playwright without what this needs: the videos keep no address bar.
  }
}
module.exports.default = module.exports
module.exports.stripHtml = stripHtml
