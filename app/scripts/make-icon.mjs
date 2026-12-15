#!/usr/bin/env node
// Renders build/icon/icon.svg into build/icon.icns (the packaged app's icon, electron-builder's default path) and
// resources/icon.png (the Dock icon when the app runs unpackaged), with Google Chrome (through the e2e tests' Playwright) and
// macOS's sips and iconutil. Run it again after changing the SVG: `node scripts/make-icon.mjs`.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(join(app, 'build/icon/icon.svg'), 'utf8')
const work = mkdtempSync(join(tmpdir(), 'flow-icon-'))
const master = join(work, 'icon-1024.png')

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } })
await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)
await page.locator('svg').screenshot({ path: master, omitBackground: true })
await browser.close()

const set = join(work, 'icon.iconset')
execFileSync('mkdir', ['-p', set])
for (const size of [16, 32, 128, 256, 512]) {
  execFileSync('sips', ['-z', String(size), String(size), master, '--out', join(set, `icon_${size}x${size}.png`)], { stdio: 'ignore' })
  execFileSync('sips', ['-z', String(size * 2), String(size * 2), master, '--out', join(set, `icon_${size}x${size}@2x.png`)], { stdio: 'ignore' })
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', join(app, 'build/icon.icns')])
execFileSync('sips', ['-z', '512', '512', master, '--out', join(app, 'resources/icon.png')], { stdio: 'ignore' })
rmSync(work, { recursive: true, force: true })
console.log('make-icon: build/icon.icns, resources/icon.png')
