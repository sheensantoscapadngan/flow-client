// A throwaway headless Chrome with a debugging port, and a local test page, for the live pane's tests.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

/** Google Chrome, or Playwright's Chromium if it was installed; null when this Mac has neither. */
export function findChrome(): string | null {
  const candidates = [
    process.env.FLOW_AGENT_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    join(homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  ]
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  if (existsSync(cache))
    for (const d of readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort().reverse())
      for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64'])
        candidates.push(join(cache, d, sub, 'Chromium.app/Contents/MacOS/Chromium'),
          join(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'))
  return candidates.find((c): c is string => Boolean(c && existsSync(c))) ?? null
}

export interface TestChrome {
  endpoint: string
  close: () => void
}

export async function launchChrome(exe: string, url: string): Promise<TestChrome> {
  const profile = mkdtempSync(join(tmpdir(), 'flow-app-chrome-'))
  const proc: ChildProcess = spawn(exe, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1280,800',
    // A throwaway profile: never the macOS keychain or the OS password store (no keychain prompts on screen).
    '--use-mock-keychain', '--password-store=basic', url],
  // A group of its own, so closing it stops its helper processes too.
  { stdio: 'ignore', detached: true })
  const portFile = join(profile, 'DevToolsActivePort')
  const deadline = Date.now() + 20_000
  while (!existsSync(portFile) || !readFileSync(portFile, 'utf8').includes('\n')) {
    if (Date.now() > deadline || proc.exitCode !== null) throw new Error('Chrome did not open its debugging port')
    await new Promise((r) => setTimeout(r, 100))
  }
  const port = Number(readFileSync(portFile, 'utf8').split('\n')[0])
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: () => {
      try {
        process.kill(-proc.pid!, 'SIGTERM')
      } catch {
        proc.kill()
      }
      setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500)
    }
  }
}

export const TEST_PAGE = `<!doctype html><title>start</title>
<style>body{font:20px sans-serif;margin:0;padding:40px;background:#fff}button,input{font-size:24px;position:absolute}
#b{left:40px;top:40px;width:200px;height:60px}#i{left:40px;top:160px;width:300px;height:50px}</style>
<button id="b" onclick="document.title='clicked';this.textContent='Clicked'">Click me</button>
<input id="i" oninput="document.title='typed:'+this.value">`

/** Serves `html` (the test page by default) at every path. */
export async function serveTestPage(html = TEST_PAGE): Promise<{ url: string; close: () => void; server: Server }> {
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(html))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close(), server }
}
