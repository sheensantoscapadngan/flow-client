// Screenshots for the Behaviour view's demo fixtures (app/fixtures/behaviour/<card>/test-shots/ and before-shots/, and the shared task
// folders' test-shots/ that every demo card on the average change reads): a made-up product's screens, drawn from HTML
// in a hidden Electron window, so the Behaviour view has real-looking screens before and after.
// Run: node scripts/make-behaviour-shots.mjs [card]
import { _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = join(import.meta.dirname, '..')
// The shared task folders (src/main/fixtures.ts): a build card's and a review card's, for the cards with none of their own.
const SHARED = { 'shared-build': 'task', 'shared-review': join('review', 'task') }
const out = (card) => (SHARED[card] ? join(root, 'fixtures', SHARED[card], 'test-shots') : join(root, 'fixtures', 'behaviour', card, 'test-shots'))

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
.overlay{position:fixed;inset:0;z-index:1;background:rgba(15,23,42,.35);display:flex;align-items:center;justify-content:center}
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

// The weekly orders report (report-timezones): each run's time as the viewer's zone shows it, the zone named above.
const report = (zone, action, times) => shell('Overview', `<div class="head"><h1>Weekly orders report</h1>${action}</div><div class="muted" style="margin-bottom:10px">${zone}</div>
<table><tr><th>Day</th><th>Run at</th><th>Orders</th><th>Total</th></tr>${['Mon 14 Dec', 'Tue 15 Dec', 'Wed 16 Dec', 'Thu 17 Dec', 'Fri 18 Dec']
  .map((d, i) => `<tr><td>${d}</td><td>${times[i]}</td><td>${120 + i * 7}</td><td>$${(2400 + i * 135).toLocaleString('en-US')}.00</td></tr>`).join('')}</table>`)
const emails = (list, note = '') => shell('Settings', `<div class="head"><h1>Onboarding emails</h1><button class="btn">Send me a test</button><button class="btn primary">Save</button></div>${note}
${list.map(([d, s, p]) => `<div class="card"><div class="day">${d}</div><div class="grow"><div class="subj">${s}</div><div class="muted">${p}</div></div><button class="btn">Edit</button></div>`).join('')}`)

// Acme's shop, a shopper's orders and the new search over them (review-shop-orders, "Search your orders": the engine's
// page fixture, tests/fixtures/page/shop-orders, whose test report names these screenshots).
const NOTES = ['Desk lamp, brass', 'Blue mug, set of 2', 'Lamp shade, linen', 'Mug and saucer', 'Reading lamp', 'Tea towel']
const orders = (from, to, word) => Array.from({ length: from - to + 1 }, (_, i) => from - i)
  .map((n) => [n, n <= 30 ? `${n} Nov` : `${n - 30} Dec`, word === 'lamp' ? NOTES[[0, 2, 4][n % 3]] : word === 'mug' ? NOTES[[1, 3][n % 2]] : NOTES[n % NOTES.length], `$${(12 + (n % 7) * 3).toFixed(2)}`])
const shop = (body, width = '') => `<style>${css}</style><div class="app"${width}><div class="side"><div class="logo">Acme Shop</div>${['Home', 'Orders', 'Addresses', 'Account']
  .map((n) => `<div class="nav ${n === 'Orders' ? 'on' : ''}">${n}</div>`).join('')}</div><div class="main">${body}</div></div>`
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const searchBox = (q) => `<input class="btn" style="width:320px;font-weight:400" value="${esc(q)}" placeholder="Search your orders">`
const orderTable = (rows) => `<table><tr><th>Order</th><th>Date</th><th>Note</th><th>Total</th></tr>${rows.map((o) => `<tr><td>#${o[0]}</td><td class="muted">${o[1]}</td><td>${o[2]}</td><td>${o[3]}</td></tr>`).join('')}</table>`
const pager = (newer, older, mark = '') => `<div class="row" style="justify-content:space-between">${newer ? '<button class="btn">← Newer</button>' : '<span></span>'}${older ? `<button class="btn ${mark}">Older →</button>` : ''}</div>`
const results = (q, rows, { newer = false, older = true, extra = '', mark = '', heading = `Results for ${esc(q)}` } = {}) =>
  shop(`<div class="head"><h1>Your orders</h1>${searchBox(q)}</div>${extra}<div class="muted" style="margin-bottom:10px">${heading}</div>${orderTable(rows)}${pager(newer, older, mark)}`)
const orderPage = (extra = '', print = '') => shop(`<div class="head"><h1>Order #42</h1><button class="btn ${print}">Print</button><button class="btn">Reorder</button></div>${extra}<div class="card"><div class="grow"><div class="subj">Desk lamp, brass</div><div class="muted">2 items · Delivered 14 Dec</div></div><div>$48.00</div></div><div class="card"><div class="grow"><div class="subj">Deliver to</div><div class="muted">Tess Tester, 1 Example Street, Springfield</div></div></div>`)

// The average page (the shared demo change, "Make average handle empty lists"): numbers in, their mean out, rounded half
// up, and an empty list's average is 0.
const average = shell('Overview', `<div class="head"><h1>Average</h1><button class="btn">Clear</button></div>
<div class="card" style="flex-direction:column;align-items:stretch;gap:10px"><div class="muted">Numbers, separated by commas</div>
<input class="btn" style="font-weight:400" value="4, 8, 15, 16, 23, 42"><div class="row" style="justify-content:flex-start;margin-top:4px"><button class="btn primary">Work it out</button></div></div>
<div class="card"><div class="grow"><div class="muted">Average of 6 numbers</div><div style="font-size:28px;font-weight:700">18</div></div><span class="pill">Rounded half up</span></div>
<div class="muted">An empty list averages to 0.</div>`)

// The shop's back office (orders-csv, "Export orders as CSV"): its orders, with Export CSV beside the filters.
const store = (body) => `<style>${css}</style><div class="app"><div class="side"><div class="logo">Acme Shop admin</div>${['Orders', 'Products', 'Customers', 'Settings']
  .map((n) => `<div class="nav ${n === 'Orders' ? 'on' : ''}">${n}</div>`).join('')}</div><div class="main">${body}</div></div>`
const storeOrders = Array.from({ length: 8 }, (_, i) => [312 - i, `${18 - Math.floor(i / 2)} Dec`, ['shipped', 'open', 'shipped', 'cancelled'][i % 4], `$${(12 + (i % 5) * 9).toFixed(2)}`])
// Billing (review-billing-retries, "Retry failed card payments"): this month's invoice after a declined card.
const invoices = (extra) => shell('Billing', `<div class="head"><h1>Billing</h1><button class="btn">Update card</button></div>${extra}
<table><tr><th>Invoice</th><th>Amount</th><th>Status</th><th></th></tr>${[['December', '$49.00', '<span class="pill" style="background:#fef2f2;color:#991b1b">Payment failed</span>', '<span class="muted">Next try 23 Dec</span>'],
  ['November', '$49.00', '<span class="pill">Paid</span>', ''], ['October', '$49.00', '<span class="pill">Paid</span>', '']].map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`)
// The dashboard (review-dark-mode, "Dark mode for the dashboard"): light, and dark.
const dark = `body{background:#0f1115;color:#e6e8eb}.side{background:#151820;border-color:#262a33}.nav{color:#9aa3ae}.nav.on{background:#1f2533;color:#c7d2fe}
.card{background:#171a21;border-color:#262a33}.muted{color:#9aa3ae}.btn{background:#1b1f27;border-color:#323844;color:#e6e8eb}.pill{background:#232833;color:#c9d1d9}`
const dashboard = (theme = '') => shell('Overview', `<style>${theme}</style><div class="head"><h1>Overview</h1><button class="btn">This week</button></div>
${[['Active projects', '24', '+3 this week'], ['Members', '2,400', '+18 this week'], ['Open invoices', '$1,240.00', '2 due']].map(([k, v, d]) => `<div class="card"><div class="grow"><div class="muted">${k}</div><div style="font-size:26px;font-weight:700">${v}</div></div><span class="pill">${d}</span></div>`).join('')}`)
const appearance = shell('Settings', `<div class="head"><h1>Settings</h1></div><div class="card" style="flex-direction:column;align-items:stretch;gap:10px"><div class="subj">Appearance</div>
${[['Light', ''], ['Dark', ''], ['Match system', 'checked']].map(([n, c]) => `<label class="check" style="margin-top:0"><input type="radio" name="t" ${c}> ${n}</label>`).join('')}<div class="muted">Match system follows your computer's setting.</div></div>`)

// Removing a member (members-remove, "Let admins remove a member"): the members list, the dialog that says what they own,
// and the reports that carry on. The replay of its main test shows the same pages (REPLAY, src/main/fixtures-remove.ts).
const team = [['Ada Example', 'ada@example.com', 'Owner', '2 min ago'], ['Sam Example', 'sam@example.com', 'Admin', 'just now'], ['Noor Example', 'noor@example.com', 'Admin', '1 h ago'],
  ['Kim Example', 'kim@example.com', 'Member', '3 weeks ago'], ['Lee Example', 'lee@example.com', 'Member', 'yesterday']]
const acme = (active, body) => `<style>${css}</style><div class="app"><div class="side"><div class="logo">Acme</div>${['Overview', 'Reports', 'Members', 'Billing', 'Settings']
  .map((n) => `<div class="nav ${n === active ? 'on' : ''}">${n}</div>`).join('')}</div><div class="main">${body}</div></div>`
const teamPage = (rows, { remove = true, mark = '', extra = '', action = invite } = {}) => acme('Members', `<div class="head"><h1>Members</h1>${action}</div>
<table><tr><th>Name</th><th>Email</th><th>Role</th><th>Last active</th>${remove ? '<th></th>' : ''}</tr>${rows.map((p) => `<tr style="height:54px"><td>${p[0]}</td><td class="muted">${p[1]}</td><td><span class="pill">${p[2]}</span></td><td class="muted">${p[3]}</td>${
  remove ? `<td style="text-align:right">${p[2] === 'Member' ? `<button class="btn ${mark === p[0] ? 'new' : ''}">Remove</button>` : ''}</td>` : ''}</tr>`).join('')}</table>${extra}`)
const withoutKim = team.filter((p) => p[0] !== 'Kim Example')
const removeDialog = `<div class="overlay"><div class="dialog"><h2>Remove Kim Example?</h2><div class="muted">They are signed out at once and can't open Acme any more.</div>
<div style="margin-top:14px;padding:12px 14px;border-radius:8px;background:#eef2ff;color:#3730a3"><b>Kim owns 3 scheduled reports.</b><br>They move to you and keep going out on time.</div>
<div class="row"><button class="btn">Cancel</button><button class="btn primary">Remove</button></div></div></div>`
const reportsPage = (mine) => acme('Reports', `<div class="head"><h1>Reports</h1><button class="btn primary">New report</button></div>
<table><tr><th>Report</th><th>Owner</th><th>Goes out</th><th>Sent to</th></tr>${[['Weekly orders', mine, 'Mondays, 9:00', '2 people'], ['Refunds', mine, 'Daily, 7:00', '4 people'], ['Low stock', mine, 'Fridays, 16:00', '3 people'],
  ['Monthly revenue', 'Ada Example', 'The 1st, 8:00', '6 people']].map((r) => `<tr style="height:50px"><td><b>${r[0]}</b></td><td>${r[1] === mine ? `<span class="pill" style="background:#eef2ff;color:#3730a3">${r[1]}</span>` : r[1]}</td><td class="muted">${r[2]}</td><td class="muted">${r[3]}</td></tr>`).join('')}</table>`)
const removed = teamPage(withoutKim, { extra: '<div class="toast">Kim was removed. Their 3 reports are now yours.</div>' })
const signIn = (note = '', who = note ? 'kim' : 'sam') => `<style>${css}</style><div style="height:100vh;display:flex;align-items:center;justify-content:center"><div class="dialog" style="box-shadow:none;border:1px solid #e5e7eb"><div class="logo" style="margin:0 0 14px">Acme</div>${note}<h2>Sign in</h2>
<div class="muted" style="margin:12px 0 4px">Email</div><input class="btn" style="width:100%;font-weight:400" value="${who}@example.com"><div class="muted" style="margin:12px 0 4px">Password</div><input class="btn" type="password" style="width:100%">
<div class="row"><button class="btn primary">Sign in</button></div></div></div>`
/** The replay of the main test: its sign-in, then the page once each step is done. */
const REPLAY = [['/login', signIn()], ['/members', teamPage(team)], ['/members', teamPage(team, { extra: removeDialog })], ['/members', teamPage(team, { extra: removeDialog })], ['/members', removed], ['/reports', reportsPage('Sam Example')]]

const SHOTS = {
  'members-remove': {
    'T1-1-dialog.png': teamPage(team, { extra: removeDialog }),
    'T1-2-removed.png': removed,
    'T1-3-reports.png': reportsPage('Sam Example'),
    'T2-1-mail.png': `<style>${css}</style><div style="padding:32px 40px"><div class="head"><h1>Mail inbox</h1></div>
<div class="card" style="display:block;padding:20px 22px"><div class="subj" style="font-size:16px">Weekly orders</div><div class="muted" style="margin:4px 0 16px">Monday 9:00 · To lee@example.com, noor@example.com</div>
<table><tr><th>Day</th><th>Orders</th><th>Total</th></tr>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d, i) => `<tr><td>${d}</td><td>${120 + i * 7}</td><td>$${(2400 + i * 135).toLocaleString('en-US')}.00</td></tr>`).join('')}</table></div></div>`,
    'T3-1-signed-out.png': signIn('<div class="banner">You no longer have access to Acme.</div>'),
    'T4-1-member.png': teamPage(team, { remove: false, action: '' }),
    'T6-1-invited.png': teamPage([...team, ['Robin Example', 'robin@example.com', 'Member', 'invited just now']])
  },
  // "Rate limit the login endpoint" while its reviews run: what its first tests saw (FIRST, src/main/fixtures-reviewing.ts),
  // where the first tests keep their pictures.
  'login-rate-limit': {
    '../early/test-shots/T1-1-wrong.png': signIn('<div class="banner">Wrong email or password.</div>', 'tester'),
    '../early/test-shots/T1-2-wait.png': signIn('<div class="banner">Too many tries. Try again in 12 minutes.</div>', 'tester'),
    '../early/test-shots/T2-1-signed-in.png': dashboard(),
    '../early/test-shots/T3-1-second-browser.png': dashboard()
  },
  'shared-build': { 'T1-1-end.png': average },
  'shared-review': { 'T1-1-end.png': average },
  'review-shop-orders': {
    'T1-1-orders.png': shop(`<div class="head"><h1>Your orders</h1>${searchBox('')}</div>${orderTable(orders(48, 41))}${pager(false, true)}`),
    'T1-2-results.png': results('lamp', orders(42, 33, 'lamp')),
    'T2-1-page1.png': results('mug', orders(24, 15, 'mug')),
    'T2-2-page2.png': results('mug', orders(14, 5, 'mug'), { newer: true }),
    'T3-1-heading.png': results('<b>lamp</b>', [], { older: false, heading: 'Results for &lt;b&gt;lamp&lt;/b&gt;' }),
    'T4-1-page2.png': results('lamp', orders(32, 23, 'lamp'), { newer: true, mark: 'new' }),
    'T4-2-empty.png': shop(`<div class="head"><h1>Your orders</h1>${searchBox('lamp')}</div><div class="empty"><h3>No more orders</h3><div class="muted">Page 3 of a search with 20 results</div></div>${pager(true, true)}`),
    'X1-1-details.png': orderPage(),
    'X1-2-print.png': orderPage('', 'new'),
    'X2-1-list.png': shop(`<div class="head"><h1>Your orders</h1>${searchBox('')}</div>${orderTable(orders(48, 39))}${pager(false, true)}`),
    '../attachments/phone-search.png': results('lamp', orders(42, 37, 'lamp')).replace('<div class="app"', '<div class="app" style="width:390px;overflow:hidden"')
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
    // The same screen as the Before pass saw it on the app before the change (before-report.md's B1).
    '../before-shots/B1-1-emails.png': emails([['Day 0', 'Welcome to Acme', 'Thanks for signing up! Here is everything Acme can do…'], ['Day 2', 'Tips and tricks', '12 things power users love about Acme']]),
    'T1-2-after.png': emails([['Day 0', 'Welcome, {first_name}', 'Your workspace is ready. One thing to do first: invite your team.'], ['Day 1', 'Set up your first project', 'Projects keep your work in one place. It takes two minutes.'], ['Day 3', 'Invite your team', 'Acme works best with the people you work with.']],
      '<div class="banner" style="background:#eef2ff;border-color:#c7d2fe;color:#3730a3">New: emails stop once someone has done what the email asks.</div>')
  },
  'orders-csv': {
    'T1-1-export.png': store(`<div class="head"><h1>Orders</h1><button class="btn">All dates</button><button class="btn">Any status</button><button class="btn new">Export CSV</button></div>
<table><tr><th>Order</th><th>Date</th><th>Status</th><th>Total</th></tr>${storeOrders.map((o) => `<tr><td>#${o[0]}</td><td class="muted">${o[1]}</td><td><span class="pill">${o[2]}</span></td><td>${o[3]}</td></tr>`).join('')}</table><div class="toast">The CSV of 312 orders has downloaded</div>`)
  },
  'review-billing-retries': {
    'T1-1-invoice.png': invoices('<div class="banner">The card ending 4242 was declined. We\'ll try it again on 23 Dec, and email you if that fails too.</div>')
  },
  'review-csv-import': {
    'T1-1-imported.png': members('<button class="btn new">Import CSV</button>' + invite, `<div class="overlay"><div class="dialog"><h2>Import members</h2><div class="muted">people.csv · 4 rows</div><div style="margin-top:12px"><b>3 members added.</b></div><div class="muted" style="margin-top:4px">Row 4 was skipped: it has no email.</div><div class="row"><button class="btn primary">Done</button></div></div></div>`)
  },
  'review-dark-mode': {
    'T1-1-appearance.png': appearance,
    'T1-2-dark.png': dashboard(dark),
    'T2-1-follows.png': dashboard(dark)
  },
  // "Show reports in the viewer's timezone": the weekly orders report for a viewer in New York, and one with no timezone.
  'report-timezones': {
    'T1-1-new-york.png': report('Times in New York time', '', ['9:00 AM', '9:00 AM', '9:00 AM', '9:00 AM', '9:00 AM']),
    'T2-1-utc.png': report('Times in UTC', '<button class="btn">Set your timezone</button>', ['14:00', '14:00', '14:00', '14:00', '14:00'])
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
  for (const [name, html] of Object.entries(shots)) {
    await page.setContent(html)
    mkdirSync(dirname(join(out(card), name)), { recursive: true })
    await page.screenshot({ path: join(out(card), name) })
    console.log(card, name)
  }
}
if (!only || only === 'members-remove') writeFileSync(join(root, 'fixtures', 'behaviour', 'members-remove', 'replay.json'), JSON.stringify(REPLAY.map(([path, html]) => ({ url: `http://acme.example${path}`, html })), null, 1) + '\n')
await app.close()
