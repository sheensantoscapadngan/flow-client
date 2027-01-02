// Ask from anywhere (design.md section 59), a Mac's: the shortcut that works in every app, the text highlighted in the
// one in front or a picture of its window (link/select/flow-select.swift), and the small window over it. The window is a
// panel, so the app under it stays the one in use and has the keyboard back the moment the panel goes.
import { app, BrowserWindow, globalShortcut, ipcMain, screen, shell, systemPreferences } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { asksOfWindow, cleanShortcut, NOTHING, overlaySettings, shortcutLabel, type Brought, type OverlayNeeds, type OverlayOpen, type OverlaySettings, type OverlayView } from '../shared/overlay'
import { linkPaths } from './link'
import { Screenshots } from './screenshots'
import { SelectionReader } from './select'
import { ShotCard } from './shotcard'

/** macOS's pages of the apps that may do what reading highlighted text takes, and taking a picture of a window. */
const PRIVACY: Record<OverlayNeeds, string> = {
  text: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  pictures: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
}
const SIZE = { width: 600, height: 560 }
/** How long after a screenshot the shortcut still brings it (ms): past that the person is at something else. */
const SHOT_FOR = 60_000
/** Reading highlighted text may copy it, and the clipboard is put back up to this long after (ms): a screenshot that
 * was on it is back then, and is no new one. */
const SETTLES = 1_500
/** The window shows once its page says the box can be typed in, so no key is lost and nothing old is seen; this long
 * after a press it shows whatever the page says (ms). The first one waits for the page to load too. */
const READY = { first: 4000, next: 600 }

export interface OverlayWire {
  /** A test run: no shortcut is taken from the person's Mac, nothing of theirs is read, and no window is shown. */
  test: boolean
  settings: { read: () => unknown; write: (s: OverlaySettings) => void }
  /** Opens the app's page in the window, as in the main one; `hash` says it is this one. */
  openPage: (win: BrowserWindow, hash: string) => void
  preload: string
  color: () => string
  /** Flow's other windows. */
  windows: () => BrowserWindow[]
  /** Flow's own window, at this chat, with one of its files beside it. */
  openChat: (id: string, file?: string) => void
  log: (line: string) => void
}

export type WiredOverlay = ReturnType<typeof wireOverlay>

export function wireOverlay(o: OverlayWire) {
  let win: BrowserWindow | null = null
  /** macOS gave Flow the shortcut. */
  let working = false
  /** The chat the window shows, as it says. */
  let chat: string | null = null
  /** What a press brought, until the page takes it: a page still loading asks once it is there. */
  let waiting: OverlayOpen | null = null
  /** Shows the window when its page doesn't say it is ready. */
  let late: ReturnType<typeof setTimeout> | null = null
  let size = SIZE
  /** It has been put on a screen; from then on it is where the person leaves it. */
  let placed = false
  /** A press is being answered. */
  let reading = false
  /** When the window was last hidden. */
  let hidden: number | null = null
  /** Flow's windows a press found hidden with the app (⌘H), until the person is back in Flow. */
  let aside: BrowserWindow[] = []
  /** The windows presses were made at, which the page may ask for a picture of: one taken at the press, or null for one
   * to take when it is asked for. */
  const seen = new Map<number, Promise<Uint8Array | null> | null>()

  const selection = new SelectionReader(o.log)

  /** The screenshot just taken, until it is asked about or too old; each has a number of its own, below any window's. */
  let shot: { id: number; png: Uint8Array; old: ReturnType<typeof setTimeout> } | null = null
  let shots = 0
  let last: Uint8Array | null = null
  let settled = 0
  const letGo = () => {
    if (shot) clearTimeout(shot.old)
    shot = null
  }
  const card = new ShotCard({
    test: o.test, preload: o.preload, color: o.color, openPage: o.openPage, keys: () => (working ? shortcutLabel(settings().shortcut) : ''),
    ask: () => shot && open(NOTHING)
  }, o.test ? 1_500 : undefined)
  const taken = (png: Uint8Array) => {
    if (reading || (Date.now() < settled && last && Buffer.from(last).equals(png))) return
    letGo()
    last = png
    setTimeout(() => last === png && (last = null), SHOT_FOR)
    shot = { id: --shots, png, old: setTimeout(letGo, SHOT_FOR) }
    card.offer(png)
  }
  const screenshots = new Screenshots(() => helper(), taken, o.log)

  const settings = () => overlaySettings(o.settings.read())
  const allowed = () => o.test || systemPreferences.isTrustedAccessibilityClient(false)
  const view = async (): Promise<OverlayView> => {
    const h = o.test ? null : helper()
    return { ...settings(), working, allowed: allowed(), pictures: o.test || (h !== null && (await selection.pictures(h))) }
  }

  /** The program that reads the app in front; null, and logged, when this copy of the app has none. */
  const helper = (): string | null => {
    const { link } = linkPaths({ appPath: app.getAppPath(), resourcesPath: process.resourcesPath, packaged: app.isPackaged })
    const at = join(dirname(link), 'flow-select')
    return existsSync(at) ? at : (o.log('this copy of the app has no flow-select in it'), null)
  }
  /** What is highlighted in the app in front. It goes to the window only, never to a log; a picture does too. */
  const highlighted = async (): Promise<Brought> => {
    const h = o.test ? null : helper()
    return h ? selection.read(h) : NOTHING
  }
  let picture = async (window: number): Promise<Uint8Array | null> => {
    const h = o.test ? null : helper()
    return h ? selection.picture(h, window) : null
  }

  const make = () => {
    const w = new BrowserWindow({
      ...size, minWidth: 420, minHeight: 320, show: false, frame: false, type: 'panel', title: 'Ask Flow', backgroundColor: o.color(),
      alwaysOnTop: true, fullscreenable: false, minimizable: false, maximizable: false,
      webPreferences: { preload: o.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !o.test }
    })
    w.excludedFromShownWindowsMenu = true
    // The page is Flow's own, and would name the window as the main one is.
    w.on('page-title-updated', (e) => e.preventDefault())
    // Over whatever is on the screen, another app's full screen too. Flow stays an app with a Dock icon.
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    // ⌘W hides it, as Esc does: closed, what is typed and waits to be sent would go with it.
    w.webContents.on('before-input-event', (e, k) => {
      const key = k.type === 'keyDown' && k.meta && !k.shift && !k.alt && !k.control ? k.key.toLowerCase() : ''
      if (key === 'c' || key === 'x') selection.end()
      if (key !== 'w') return
      e.preventDefault()
      hide()
    })
    // With its page gone nothing in it answers, its close button included: the next press makes another.
    w.webContents.on('render-process-gone', () => w.destroy())
    w.on('resized', () => {
      const { width, height } = w.getBounds()
      size = { width, height }
    })
    w.on('closed', () => {
      if (win !== w) return
      if (late) clearTimeout(late)
      win = waiting = chat = late = null
      placed = false
    })
    o.openPage(w, 'overlay')
    return w
  }

  /** On the screen the person is at: where they left it there, else a little above its middle. */
  const place = (w: BrowserWindow) => {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const b = w.getBounds()
    const here = b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height
    if (placed && here) return
    placed = true
    const width = Math.min(size.width, area.width)
    const height = Math.min(size.height, area.height)
    w.setBounds({ width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 3) })
  }

  const show = () => {
    if (!late || !win) return
    clearTimeout(late)
    late = null
    place(win)
    if (o.test) return
    setAside()
    win.show()
    win.focus()
  }
  /** A hidden app shows all its windows when one is shown: the others stay out of the person's way. */
  const setAside = () => {
    if (!app.isHidden()) return
    aside = o.windows().filter((w) => !w.isMinimized())
    for (const w of aside) w.hide()
  }
  const back = () => {
    for (const w of aside) if (!w.isDestroyed()) w.showInactive()
    aside = []
  }
  /** Opens the window with what a press brought, once its page has it. */
  const open = (brought: Brought) => {
    const first = !win
    seen.clear()
    const of = shot
    if (of) seen.set(of.id, Promise.resolve(of.png))
    letGo()
    card.hide()
    // Taken now, as the person saw it; with text highlighted, only when they ask for it.
    if (brought.window && brought.pictures) seen.set(brought.window.id, asksOfWindow(brought) && !of ? picture(brought.window.id) : null)
    waiting = { ...brought, shot: of?.id ?? null, fresh: !win?.isVisible(), hidden }
    win ??= make()
    if (late) clearTimeout(late)
    late = setTimeout(show, first ? READY.first : READY.next)
    win.webContents.send('overlay-open')
  }
  const hide = () => {
    if (late) clearTimeout(late)
    late = null
    selection.end()
    hidden = Date.now()
    win?.hide()
  }
  /** The shortcut: opens the window with what the person is at; pressed in the window, hides it. */
  const press = async () => {
    if (win?.isVisible() && win.isFocused() && !shot) return hide()
    if (reading) return
    reading = true
    try {
      // Read before the window takes the keyboard: the copy goes to the app in front.
      open(await highlighted())
    } finally {
      reading = false
      settled = Date.now() + SETTLES
    }
  }

  const release = () => {
    if (!o.test) globalShortcut.unregisterAll()
  }
  /** Takes the shortcut the settings name, or none when it is off. */
  const take = () => {
    release()
    const s = settings()
    working = false
    const offers = s.on && s.screenshots
    if (!o.test) screenshots.set(offers)
    if (!offers) (letGo(), card.hide())
    if (!s.on) return
    try {
      working = o.test || globalShortcut.register(s.shortcut, () => void press())
    } catch (e) {
      o.log(`the shortcut was not taken: ${String((e as Error).message ?? e)}`)
    }
  }

  const mine = (e: { sender: Electron.WebContents }) => win !== null && e.sender.id === win.webContents.id
  ipcMain.handle('overlay', () => view())
  ipcMain.handle('overlay-set', (_e, patch: unknown) => {
    const p = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
    const s = settings()
    o.settings.write({
      on: typeof p.on === 'boolean' ? p.on : s.on, shortcut: cleanShortcut(p.shortcut) ?? s.shortcut,
      screenshots: typeof p.screenshots === 'boolean' ? p.screenshots : s.screenshots
    })
    take()
    if (!settings().on) hide()
    return view()
  })
  // While Settings waits for new keys the shortcut is let go, so pressing it there is heard there.
  ipcMain.handle('overlay-recording', (_e, on: unknown) => {
    if (on) release()
    else take()
  })
  ipcMain.handle('overlay-allow', async (_e, needs: unknown) => {
    if (o.test) return
    const what: OverlayNeeds = needs === 'pictures' ? 'pictures' : 'text'
    // Puts Flow in macOS's list, which asks the first time only; the list itself is opened too.
    if (what === 'text') systemPreferences.isTrustedAccessibilityClient(true)
    else {
      const h = helper()
      if (h) await selection.askPictures(h)
    }
    void shell.openExternal(PRIVACY[what])
  })
  ipcMain.handle('overlay-picture', (e, window: unknown) => {
    if (!mine(e) || typeof window !== 'number' || !seen.has(window)) return null
    const taken = seen.get(window) ?? picture(window)
    seen.set(window, null)
    return taken
  })
  ipcMain.handle('overlay-take', (e) => {
    if (!mine(e)) return null
    const brought = waiting
    waiting = null
    return brought
  })
  ipcMain.on('overlay-ready', (e) => {
    if (mine(e)) show()
  })
  ipcMain.on('overlay-chat', (e, id: unknown) => {
    if (mine(e)) chat = typeof id === 'string' ? id : null
  })
  ipcMain.handle('overlay-hide', (e) => {
    if (mine(e)) hide()
  })
  // Without the keyboard: the person is at something else by now.
  ipcMain.handle('overlay-back', (e) => {
    if (!mine(e) || !win || win.isVisible()) return false
    setAside()
    win.showInactive()
    return true
  })
  ipcMain.handle('overlay-open-chat', (e, id: unknown, file: unknown) => {
    if (!mine(e) || typeof id !== 'string') return
    hide()
    o.openChat(id, typeof file === 'string' ? file : undefined)
  })
  app.on('will-quit', () => (release(), screenshots.set(false)))
  app.on('did-become-active', back)
  take()
  // The tests press it with text of their own.
  if (o.test) (globalThis as { __flowOverlay?: unknown }).__flowOverlay = { open, press, taken, pictures: (take: typeof picture) => void (picture = take) }

  return {
    /** Whether a window is this one, or a screenshot's card: neither is ever Flow's main window. */
    is: (w: BrowserWindow) => w === win || card.is(w),
    /** Whether the person has this chat in front of them here. */
    shows: (id: string) => Boolean(win?.isVisible()) && chat === id
  }
}
