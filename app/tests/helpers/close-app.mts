// Closing the app at the end of an e2e. A real quit takes milliseconds (measured outside Playwright, with the window
// shown or hidden). Under Playwright, on a busy machine, Electron can take from 2 s to over a minute to exit after its
// window has closed: it waits on the renderer's shutdown and on Playwright's inspector session, not on anything the
// app holds open. So the spec waits a few seconds for a clean quit, then ends the process.
import type { ElectronApplication } from '@playwright/test'

export async function closeApp(app: ElectronApplication | undefined, wait = 5000) {
  if (!app) return
  const proc = app.process()
  await Promise.race([app.close().catch(() => {}), new Promise((done) => setTimeout(done, wait))])
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
}
