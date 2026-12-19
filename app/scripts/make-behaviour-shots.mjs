// Screenshots for the Behaviour view's demo fixtures (app/fixtures/behaviour/<card>/test-shots/): a made-up product's
// screens, drawn from HTML in a hidden Electron window, so the Behaviour view has real-looking screens before and after.
// Run: node scripts/make-behaviour-shots.mjs [card]
import { _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const out = (card) => join(root, 'fixtures', 'behaviour', card, 'test-shots')

const css = `
*{box-sizing:border-box}body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,'Helvetica Neue',sans-serif;color:#1f2328;background:#f6f7f9}
.app{display:flex;height:100vh}.side{width:200px;background:#fff;border-right:1px solid #e5e7eb;padding:16px 12px}
.logo{font-weight:700;font-size:15px;margin:0 8px 18px;color:#4f46e5}.nav{padding:7px 10px;border-radius:6px;color:#57606a;margin-bottom:2px}
.nav.on{background:#eef2ff;color:#3730a3;font-weight:600}.main{flex:1;padding:28px 36px;position:relative}
.head{display:flex;align-items:center;gap:10px;margin-bottom:18px}.head h1{font-size:20px;margin:0;flex:1}
.btn{border:1px solid #d0d7de;background:#fff;border-radius:6px;padding:7px 12px;font:inherit;font-weight:500;color:#1f2328}
.btn.primary{background:#4f46e5;border-color:#4f46e5;color:#fff}.btn[disabled]{opacity:.45}
.new{outline:2px solid #f59e0b;outline-offset:2px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden}
th{font-size:12px;text-align:left;color:#57606a;font-weight:600;background:#f9fafb;padding:9px 14px;border-bottom:1px solid #e5e7eb}
td{padding:10px 14px;border-bottom:1px solid #f0f1f3}.muted{color:#6e7781}.pill{font-size:12px;padding:2px 8px;border-radius:99px;background:#f0f1f3}
.overlay{position:absolute;inset:0;background:rgba(15,23,42,.35);display:flex;align-items:center;justify-content:center}
.dialog{background:#fff;border-radius:12px;width:420px;padding:22px;box-shadow:0 12px 32px rgba(0,0,0,.18)}
.dialog h2{margin:0 0 6px;font-size:17px}.row{display:flex;gap:8px;justify-content:flex-end;margin-top:18px}
.check{display:flex;gap:8px;align-items:center;margin-top:14px}.toast{position:absolute;right:28px;bottom:28px;background:#111827;color:#fff;border-radius:8px;padding:12px 16px;display:flex;gap:10px;align-items:center}
.spin{width:14px;height:14px;border:2px solid #6b7280;border-top-color:#fff;border-radius:50%}
.banner{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:10px 14px;margin-bottom:14px;display:flex;align-items:center;gap:10px}
.empty{background:#fff;border:1px dashed #d0d7de;border-radius:10px;padding:56px;text-align:center}.empty h3{margin:0 0 4px}
.tip{position:absolute;background:#111827;color:#fff;font-size:12px;border-radius:6px;padding:6px 9px;top:62px;right:36px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;margin-bottom:10px;display:flex;gap:14px;align-items:center}
.day{width:56px;font-size:12px;color:#57606a}.subj{font-weight:600}.grow{flex:1}`

const people = [['Ada Lovelace', 'ada@acme.dev', 'Owner', '2 min ago'], ['Grace Hopper', 'grace@acme.dev', 'Admin', '1 h ago'],
  ['Alan Turing', 'alan@acme.dev', 'Member', 'yesterday'], ['Katherine Johnson', 'kj@acme.dev', 'Member', '3 days ago'],
  ['Edsger Dijkstra', 'edsger@acme.dev', 'Member', '1 week ago'], ['Barbara Liskov', 'barbara@acme.dev', 'Admin', '2 weeks ago']]
const shell = (active, body) => `<style>${css}</style><div class="app"><div class="side"><div class="logo">Acme</div>${['Overview', 'Projects', 'Members', 'Billing', 'Settings']
  .map((n) => `<div class="nav ${n === active ? 'on' : ''}">${n}</div>`).join('')}</div><div class="main">${body}</div></div>`
const members = (actions, extra = '', rows = people) => shell('Members', `<div class="head"><h1>Members <span class="muted" style="font-size:14px;font-weight:400">${rows.length ? '2,400' : '0'}</span></h1>${actions}</div>${extra}
${rows.length ? `<table><tr><th>Name</th><th>Email</th><th>Role</th><th>Last active</th></tr>${rows.map((p) => `<tr><td>${p[0]}</td><td class="muted">${p[1]}</td><td><span class="pill">${p[2]}</span></td><td class="muted">${p[3]}</td></tr>`).join('')}</table>` : ''}`)
const invite = '<button class="btn primary">Invite member</button>'
const exportBtn = (cls = '', dis = '') => `<button class="btn ${cls}" ${dis}>Export CSV</button>`

const emails = (list, note = '') => shell('Settings', `<div class="head"><h1>Onboarding emails</h1><button class="btn">Send me a test</button><button class="btn primary">Save</button></div>${note}
${list.map(([d, s, p]) => `<div class="card"><div class="day">${d}</div><div class="grow"><div class="subj">${s}</div><div class="muted">${p}</div></div><button class="btn">Edit</button></div>`).join('')}`)

// Acme's shop, a shopper's orders and the new search over them (review-shop-orders, the Behaviour page's demo).
const orders = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => from - i)
  .map((n) => [n, `${n} Dec`, n % 3 ? 'Blue mug, set of 2' : 'Mug and saucer', `$${(12 + (n % 7) * 3).toFixed(2)}`])
const shop = (body) => `<style>${css}</style><div class="app"><div class="side"><div class="logo">Acme Shop</div>${['Home', 'Orders', 'Addresses', 'Account']
  .map((n) => `<div class="nav ${n === 'Orders' ? 'on' : ''}">${n}</div>`).join('')}</div><div class="main">${body}</div></div>`
const searchBox = (q) => `<input class="btn" style="width:320px;font-weight:400" value="${q}" placeholder="Search your orders">`
const orderTable = (rows) => `<table><tr><th>Order</th><th>Date</th><th>Items</th><th>Total</th></tr>${rows.map((o) => `<tr><td>#${o[0]}</td><td class="muted">${o[1]}</td><td>${o[2]}</td><td>${o[3]}</td></tr>`).join('')}</table>`
const pager = (newer, older) => `<div class="row" style="justify-content:space-between">${newer ? '<button class="btn">← Newer</button>' : '<span></span>'}${older ? '<button class="btn">Older →</button>' : ''}</div>`
const results = (q, rows, { newer = false, older = true, extra = '' } = {}) =>
  shop(`<div class="head"><h1>Orders</h1>${searchBox(q)}</div>${extra}<div class="muted" style="margin-bottom:10px">Results for ${q}</div>${orderTable(rows)}${pager(newer, older)}`)

const SHOTS = {
  'review-shop-orders': {
    'T1-1-results.png': results('mug', orders(28, 19)),
    'T1-2-row.png': results('mug', orders(28, 25), { extra: '<div class="tip" style="top:150px">Number, date and total on every result</div>' }),
    'T1-3-waiting.png': shop(`<div class="head"><h1>Orders</h1>${searchBox('mug')}</div><div class="toast" style="position:static;width:260px"><div class="spin"></div>Searching 2,400 orders…</div>`),
    'T2-1-older.png': results('mug', orders(18, 9), { newer: true }),
    'T2-2-empty.png': shop(`<div class="head"><h1>Orders</h1>${searchBox('mug')}</div><div class="empty"><h3>No more orders</h3><div class="muted">Page 3 of a search with 20 results</div></div>${pager(true, false)}`),
    'T3-1-newer.png': results('mug', orders(27, 18), { extra: '<div class="banner" style="background:#fffbeb;border-color:#fde68a;color:#92400e">Order #28 is missing from page 1</div>' }),
    'you-back.png': results('mug', orders(28, 21), { extra: '<div class="muted" style="margin-bottom:6px">← Back from order #24</div>' }),
    'X1-1-order.png': shop('<div class="head"><h1>Order #24</h1><button class="btn">Reorder</button></div><div class="card"><div class="grow"><div class="subj">Blue mug, set of 2</div><div class="muted">Delivered 26 Dec</div></div><div>$21.00</div></div>'),
    'X2-1-list.png': shop(`<div class="head"><h1>Orders</h1>${searchBox('')}</div>${orderTable(orders(28, 21))}`)
  },
  'members-csv': {
    'T1-1-before.png': members(invite),
    'T1-2-after.png': members(exportBtn('new') + invite),
    'T1-3-dialog.png': members(exportBtn() + invite, `<div class="overlay"><div class="dialog"><h2>Export 2,400 members</h2><div class="muted">A CSV with name, email, role and last active. We'll email you a link when it's ready.</div><label class="check"><input type="checkbox"> Include deactivated members</label><div class="row"><button class="btn">Cancel</button><button class="btn primary">Export</button></div></div></div>`),
    'T2-1-loading.png': members(exportBtn('', 'disabled') + invite, '<div class="toast"><div class="spin"></div>Preparing your export… You can leave this page.</div>'),
    'T3-1-empty.png': members(exportBtn('', 'disabled') + invite, '<div class="empty"><h3>No members to export</h3><div class="muted">Invite people first; they show up here.</div></div>', []),
    'T4-1-forbidden.png': members(exportBtn('', 'disabled') + invite, '<div class="tip">Only owners and admins can export members</div>'),
    'T2-2-error.png': members(exportBtn() + invite, '<div class="banner">The export failed. Nothing was sent. <b>Try again</b></div>')
  },
  'review-onboarding-copy': {
    'T1-1-before.png': emails([['Day 0', 'Welcome to Acme', 'Thanks for signing up! Here is everything Acme can do…'], ['Day 2', 'Tips and tricks', '12 things power users love about Acme']]),
    'T1-2-after.png': emails([['Day 0', 'Welcome, {first_name}', 'Your workspace is ready. One thing to do first: invite your team.'], ['Day 1', 'Set up your first project', 'Projects keep your work in one place. It takes two minutes.'], ['Day 3', 'Invite your team', 'Acme works best with the people you work with.']],
      '<div class="banner" style="background:#eef2ff;border-color:#c7d2fe;color:#3730a3">New: emails stop once someone has done what the email asks.</div>')
  }
}

const dir = mkdtempSync(join(tmpdir(), 'flow-shots-'))
writeFileSync(join(dir, 'main.js'), `const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => new BrowserWindow({ width: 1200, height: 720, show: false }).loadURL('about:blank'))`)
const app = await electron.launch({ args: [join(dir, 'main.js')] })
const page = await app.firstWindow()
await page.setViewportSize({ width: 1200, height: 720 })
// `node scripts/make-behaviour-shots.mjs <card>` draws one card's screens only, leaving the others' files as they are.
const only = process.argv[2]
for (const [card, shots] of Object.entries(SHOTS).filter(([c]) => !only || c === only)) {
  mkdirSync(out(card), { recursive: true })
  for (const [name, html] of Object.entries(shots)) {
    await page.setContent(html)
    await page.screenshot({ path: join(out(card), name) })
    console.log(card, name)
  }
}
await app.close()
