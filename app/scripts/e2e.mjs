#!/usr/bin/env node
// `npm run test:e2e [-- playwright args]`: one end-to-end run with nothing shared with any other run in this folder,
// so several agents (or people) can run the suite at once without breaking each other's runs.
//
// Each run gets its own folder, .e2e/<run>/:
//   out/          the app built for this run (electron-vite --outDir), so another run's build never swaps the code
//                 under a running app;
//   package.json  the app's, pointing at that build, and fixtures/ and resources/ linked back to the app's, so the
//                 run's app finds them as the app's own (app.getAppPath());
//   results/      Playwright's output (traces, error context), which Playwright empties when a run starts;
//   release/      with FLOW_APP_E2E_PACKAGE=1 only: Flow.app packaged from this run's build for this Mac's
//                 architecture, with the engine at HEAD in build/engine and a copy of flow-link and the Mac
//                 helpers in build/link (scripts/build-link.mjs), for packaged.spec (FLOW_APP_PACKAGED), so the
//                 package someone may be running in app/release/ is never rebuilt or touched.
// The specs launch FLOW_APP_E2E_APP (this folder) instead of the app folder, and each makes its own temp user data;
// the demo app and previews listen on free ports. Screenshots still go to test-results/shots and docs/ux.
// The build is removed when the run ends; results/ is kept when something failed, and runs older than a day are
// cleared at the start of the next.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { arch } from 'node:os'
import { join } from 'node:path'

const app = join(import.meta.dirname, '..')
const runs = join(app, '.e2e')
const id = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}-${process.pid}`
const run = join(runs, id)

mkdirSync(run, { recursive: true })
for (const old of existsSync(runs) ? readdirSync(runs) : []) {
  const p = join(runs, old)
  if (old !== id && Date.now() - statSync(p).mtimeMs > 24 * 3600_000) rmSync(p, { recursive: true, force: true })
}

const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
writeFileSync(join(run, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, private: true, main: 'out/main/index.js' }, null, 2))
for (const dir of ['fixtures', 'resources']) symlinkSync(join(app, dir), join(run, dir))

const sh = (cmd, args, env = process.env) => spawnSync(cmd, args, { cwd: app, stdio: 'inherit', env }).status ?? 1
console.log(`e2e run ${id}: building into .e2e/${id}/out`)
let status = sh('npx', ['electron-vite', 'build', '--outDir', join(run, 'out')])
const env = { ...process.env, FLOW_APP_E2E_APP: run, FLOW_APP_E2E_RESULTS: join(run, 'results') }
if (status === 0 && process.env.FLOW_APP_E2E_PACKAGE === '1') {
  // electron-builder on the run's folder: its package.json, out/, resources/ and the engine bundled at HEAD.
  console.log(`e2e run ${id}: packaging into .e2e/${id}/release`)
  const electron = JSON.parse(readFileSync(join(app, 'node_modules', 'electron', 'package.json'), 'utf8')).version
  // electron-builder does not follow the linked folders, so the package gets copies (the same files).
  for (const dir of ['fixtures', 'resources']) {
    rmSync(join(run, dir))
    cpSync(join(app, dir), join(run, dir), { recursive: true })
  }
  status = sh('node', ['scripts/bundle-engine.mjs', '--committed', join(run, 'build', 'engine')])
  // flow-link and the helpers: built in the app's own build/link (nothing changes there when it is up to date), and
  // this run packages its own copy of it, without cargo's folder.
  if (status === 0) status = sh('node', ['scripts/build-link.mjs', '--all'])
  if (status === 0) cpSync(join(app, 'build', 'link'), join(run, 'build', 'link'), { recursive: true, filter: (src) => src !== join(app, 'build', 'link', 'target') })
  if (status === 0)
    status = sh('npx', ['electron-builder', '--mac', 'dir', arch() === 'arm64' ? '--arm64' : '--x64', '--projectDir', run,
      '--config', join(app, 'electron-builder.yml'), `-c.directories.output=${join(run, 'release')}`,
      `-c.electronVersion=${electron}`, '--publish', 'never'])
  env.FLOW_APP_PACKAGED = join(run, 'release')
}
// overlay-real.spec presses the shortcut for real, and the app looks for what reads the app in front in its own folder.
if (status === 0 && process.platform === 'darwin' && process.env.FLOW_APP_OVERLAY === 'real') {
  const helper = join('build', 'link', arch() === 'arm64' ? 'mac-arm64' : 'mac-x64', 'flow-select')
  status = sh('node', ['scripts/build-link.mjs', '--mac'])
  if (status === 0) cpSync(join(app, helper), join(run, helper))
}
if (status === 0) status = sh('npx', ['playwright', 'test', ...process.argv.slice(2)], env)

for (const built of ['out', 'release', 'build']) rmSync(join(run, built), { recursive: true, force: true })
if (status === 0) rmSync(run, { recursive: true, force: true })
else if (existsSync(join(run, 'results'))) console.log(`e2e run ${id}: what failed is in .e2e/${id}/results`)
process.exit(status)
