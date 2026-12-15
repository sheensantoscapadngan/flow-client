// An Electron main for tests/e2e/remote-pane.spec.mts: the real SshManager and SshResolver, a real webview session
// with its proxy, and Chromium loading a card's app that exists only on the "machine" (the fake ssh's port map).
// It prints one JSON line with what each page showed, then quits.
import { app, BrowserWindow, session } from 'electron'
import { SshManager } from '../../src/main/ssh'
import { SshResolver } from '../../src/main/preview-ssh'

const env = process.env
// Windows open and close one at a time here: closing the last must not quit the app (Electron's default).
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const out: Record<string, unknown> = {}
  const ssh = new SshManager({
    controlPath: env.REMOTE_CONTROL_PATH!,
    env: () => ({ ...process.env, PATH: `${env.FAKE_SSH_BIN}:${process.env.PATH}` }),
    backoff: { first: 100, max: 400 },
    // A busy Mac starts the stand-in ssh slowly: the connection is up when its socket answers, however long that takes
    // (the spec's own limit ends the run), not counted as failed after the usual 15 s.
    connectTimeout: 90_000
  })
  // Each step as it starts, so a run that ends without a result says where it was.
  const step = (name: string) => process.stdout.write(`STEP ${name}\n`)
  const resolver = new SshResolver('box', ssh)
  const load = async (partition: string, url: string) => {
    const w = new BrowserWindow({ show: false, webPreferences: { partition } })
    try {
      await w.loadURL(url)
      return { title: w.webContents.getTitle(), text: await w.webContents.executeJavaScript('document.body.innerText') }
    } catch (e) {
      return { error: String((e as Error).message).slice(0, 80) }
    } finally {
      w.destroy()
    }
  }
  try {
    const slot = { state: 'running', url: `http://slot1.localhost:${env.REMOTE_WEB}`, api: `http://localhost:${env.REMOTE_API}`, stack: 'acme', slot: 1 }
    step('resolve')
    const r = await resolver.resolve(slot)
    out.partition = r?.partition
    step('page')
    out.page = await load(r!.partition, `${r!.url}/settings/members`)
    // The page's own call to its API, as the app's code makes it.
    step('api')
    const w = new BrowserWindow({ show: false, webPreferences: { partition: r!.partition } })
    await w.loadURL(r!.url)
    out.api = await w.webContents.executeJavaScript(`fetch('http://localhost:${env.REMOTE_API}/v1/me').then((r) => r.text()).catch((e) => 'ERR ' + e.message)`)
    w.destroy()
    // Another session pointed at the same proxy: the login event gives it no credential.
    const proxy = await session.fromPartition(r!.partition).resolveProxy(slot.url)
    out.proxy = proxy
    step('stranger')
    await session.fromPartition('persist:slot-stranger-1').setProxy({ mode: 'fixed_servers', proxyRules: `http=${proxy.replace(/^PROXY /, '')}`, proxyBypassRules: '<-loopback>' })
    out.stranger = await load('persist:slot-stranger-1', `${slot.url}/settings/members`)
    // The same URL in a session without the proxy (this Mac's cards): nothing here answers on that port.
    step('direct')
    out.direct = await load('persist:slot-local-acme-1', `${slot.url}/settings/members`)
  } catch (e) {
    out.error = String((e as Error)?.stack ?? e)
  }
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`)
  resolver.dispose()
  ssh.dispose()
  app.quit()
})
