// Demo mocks for the fixture source (FLOW_APP_DEMO_MOCKS=1), in GET /api/tasks/<id>/app/mocks's shape: Mailpit with
// two emails and an inbox served on a local port (mailpit.localhost, as the real one answers), an HTTP mock of a
// payments API and LocalStack. Unset, the demo cards have no mocks and the pane shows nothing new.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const EMAILS = [
  { id: 'm1', at: '2026-12-12T09:41:07Z', from: 'hello@acme.test', to: ['tess@acme.test'], subject: 'Welcome to Acme',
    snippet: 'Your workspace is ready. Invite your team to get started.' },
  { id: 'm2', at: '2026-12-12T09:42:31Z', from: 'hello@acme.test', to: ['sam@acme.test'], subject: 'Tess invited you to Acme',
    snippet: 'Tess added you as a member of Acme. Accept the invite to join.' }
]

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:0;background:#f7f7f8;color:#1d1d1f}
header{background:#2c3e50;color:#fff;padding:10px 18px;font-weight:600}main{padding:16px 18px}
a.row{display:block;background:#fff;border:1px solid #e3e3e6;border-radius:8px;padding:10px 14px;margin-bottom:8px;color:inherit;text-decoration:none}
.sub{font-weight:600}.meta{color:#6b6b70;font-size:12px;margin-top:2px}.mail{background:#fff;border:1px solid #e3e3e6;border-radius:8px;padding:22px 26px;max-width:560px}
.btn{display:inline-block;background:#2b59c3;color:#fff;border-radius:6px;padding:8px 14px;text-decoration:none;margin-top:12px}</style>
<header>Mailpit</header><main>${body}</main>`

const inbox = () => page('Inbox', EMAILS.map((e) =>
  `<a class="row" href="/view/${e.id}.html"><div class="sub">${e.subject}</div><div class="meta">To ${e.to.join(', ')} · ${e.snippet}</div></a>`).join(''))

const view = (id: string) => {
  const e = EMAILS.find((x) => x.id === id)
  return e ? page(e.subject, `<div class="mail"><div class="meta">From ${e.from} · To ${e.to.join(', ')}</div>
<h2>${e.subject}</h2><p>${e.snippet}</p><a class="btn" href="#">Open Acme</a></div>`) : null
}

export class DemoMocks {
  private server: Server | null = null
  private base = ''

  static on() {
    return process.env.FLOW_APP_DEMO_MOCKS === '1'
  }

  private async serve() {
    if (this.base) return this.base
    const server = createServer((q, r) => {
      const m = /^\/view\/(\w+)\.html$/.exec(q.url ?? '')
      const html = m ? view(m[1]) : inbox()
      if (!html) return r.writeHead(404).end()
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
    })
    this.server = server
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    server.unref()
    this.base = `http://mailpit.localhost:${(server.address() as AddressInfo).port}`
    return this.base
  }

  async report(repo: string) {
    if (!DemoMocks.on()) return { mocks: [], errors: [] }
    const url = await this.serve()
    return {
      errors: [],
      mocks: [
        { repo, slot: 1, stack: 'demo', name: 'mailpit', recipe: 'mailpit', url, running: true, inbox: url, count: EMAILS.length,
          received: EMAILS.map((e) => ({ ...e, view: `${url}/view/${e.id}.html` })) },
        { repo, slot: 1, stack: 'demo', name: 'payments', recipe: 'http', url: 'http://payments.localhost:8321', running: true, count: 2,
          received: [
            { at: '2026-12-12T09:41:05Z', method: 'POST', path: '/v1/customers', query: '', status: 200 },
            { at: '2026-12-12T09:41:06Z', method: 'POST', path: '/v1/subscriptions', query: '', status: 201 }
          ] },
        { repo, slot: 1, stack: 'demo', name: 'aws', recipe: 'localstack', url: 'http://aws.localhost:8331', running: true, count: 2,
          received: [
            { at: '2026-12-12T09:41:06Z', service: 's3', operation: 'PutObject', status: 200 },
            { at: '2026-12-12T09:42:30Z', service: 'sqs', operation: 'SendMessage', status: 200 }
          ] }
      ]
    }
  }

  dispose() {
    this.server?.close()
  }
}
