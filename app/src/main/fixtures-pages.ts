// The demo stack's other pages (design.md section 16), for the browser pane's tabs on demo data: an admin and a mail
// inbox with a couple of emails, served by one little server under their own names (admin.slot1.localhost,
// mail.slot1.localhost), as a stack's own services answer on ports of their own. Everything here is invented.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { StackPage } from '../shared/pane-tabs'

const EMAILS = [
  { id: 1, from: 'Acme <no-reply@example.com>', to: 'tester@example.com', subject: 'Your export is ready', at: '10:42',
    body: 'Hi Tester,<br><br>The members export you asked for is ready. <a href="/download">Download members.csv</a>.<br><br>The Acme team' },
  { id: 2, from: 'Acme <no-reply@example.com>', to: 'ada@example.com', subject: 'You were invited to Acme', at: '10:38',
    body: 'Hi Ada,<br><br>Tester invited you to the Shop project on Acme. <a href="/accept">Accept the invitation</a>.' }
]

const STYLE = `body{font:14px -apple-system,system-ui,sans-serif;margin:0;background:#fafafa;color:#1d1d1f}
header{padding:12px 20px;border-bottom:1px solid #e6e6e3;background:#fff;font-weight:600}main{padding:16px 20px;max-width:820px}
.row{display:flex;gap:12px;padding:10px 12px;border-bottom:1px solid #eee;background:#fff;text-decoration:none;color:inherit}
.row:hover{background:#f3f3f1}.from{width:220px;color:#555}.subject{flex:1;font-weight:500}.at{color:#888}
table{border-collapse:collapse;background:#fff;width:100%}td,th{padding:8px 12px;border-bottom:1px solid #eee;text-align:left}
.mail{background:#fff;border:1px solid #e6e6e3;border-radius:8px;padding:16px 18px}.meta{color:#666;margin-bottom:12px}`

function html(title: string, head: string, body: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${STYLE}</style></head><body><header>${head}</header><main>${body}</main></body></html>`
}

function mailPage(path: string): { status: number; body: string } {
  const one = /^\/messages\/(\d+)$/.exec(path)
  if (one) {
    const m = EMAILS.find((e) => e.id === Number(one[1]))
    if (!m) return { status: 404, body: html('Not found', 'Mail', '<p>No such email.</p>') }
    return { status: 200, body: html(m.subject, 'Mail', `<p><a href="/">← Inbox</a></p><div class=mail><h2>${m.subject}</h2>
<div class=meta>From ${m.from.replace(/</g, '&lt;')} · To ${m.to}</div>${m.body}</div>`) }
  }
  const rows = EMAILS.map((m) => `<a class=row href="/messages/${m.id}" data-mail="${m.id}"><span class=from>${m.to}</span><span class=subject>${m.subject}</span><span class=at>${m.at}</span></a>`)
  return { status: 200, body: html('Inbox', 'Mail', `<h2>Inbox</h2>${rows.join('')}`) }
}

function adminPage(): { status: number; body: string } {
  return { status: 200, body: html('Admin', 'Acme admin', `<h2>Accounts</h2><table><tr><th>Account</th><th>Plan</th><th>Members</th></tr>
<tr><td>Shop</td><td>Team</td><td>3</td></tr><tr><td>Acme Labs</td><td>Free</td><td>1</td></tr></table>`) }
}

/** The demo stack's pages, served once on a free port. */
export class DemoPages {
  private server: Server | null = null
  private port = 0

  async pages(): Promise<StackPage[]> {
    if (!this.server) {
      const server = createServer((req, res) => {
        const host = (req.headers.host ?? '').split(':')[0]
        const path = (req.url ?? '/').split('?')[0]
        const page = host.startsWith('mail.') ? mailPage(path) : host.startsWith('admin.') ? adminPage() : { status: 404, body: 'Not found' }
        res.writeHead(page.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(page.body)
      })
      this.server = server
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
      server.unref()
      this.port = (server.address() as AddressInfo).port
    }
    return [
      { id: 'admin', name: 'Admin', kind: 'tool', url: `http://admin.slot1.localhost:${this.port}/` },
      { id: 'mail', name: 'Mail inbox', kind: 'mail', url: `http://mail.slot1.localhost:${this.port}/`, count: EMAILS.length }
    ]
  }

  dispose() {
    this.server?.close()
  }
}
