// Calls to flow home over node:http (src/main/http.ts). flow home answers HTTP/1.0 and closes the connection after each
// answer; Electron's fetch crashed the main process when that close landed while a body was held back unread.
import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { drop, httpFetch } from '../../src/main/http'

let server: Server
let base: string
const closed: string[] = []
const bodies: string[] = []

/** As Python's http.server answers: HTTP/1.0, the whole answer, then the connection closes. */
function answer(sock: Socket, status: string, headers: Record<string, string>, body: Buffer | string) {
  const head = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')
  sock.end(Buffer.concat([Buffer.from(`HTTP/1.0 ${status}\r\n${head}\r\n`), Buffer.from(body)]))
}

beforeAll(async () => {
  server = createServer((sock) => {
    let raw = Buffer.alloc(0)
    // The client hanging up (a dropped body, an aborted wait) resets the connection: expected here.
    sock.on('error', () => {})
    sock.on('data', (c: Buffer) => {
      raw = Buffer.concat([raw, c])
      const end = raw.indexOf('\r\n\r\n')
      if (end < 0) return
      const head = raw.subarray(0, end).toString()
      const [method, path] = head.split(' ')
      const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)
      if (raw.length < end + 4 + length) return
      sock.removeAllListeners('data')
      const url = new URL(path, 'http://x')
      sock.on('close', () => closed.push(url.pathname))
      if (url.pathname === '/big') {
        const size = Number(url.searchParams.get('size'))
        return answer(sock, '200 OK', { 'Content-Length': String(size) }, Buffer.alloc(size, 97))
      }
      // A body with no length: it ends when the connection does.
      if (url.pathname === '/until-close') return answer(sock, '200 OK', {}, Buffer.alloc(Number(url.searchParams.get('size')), 98))
      if (url.pathname === '/echo') {
        bodies.push(raw.subarray(end + 4).toString())
        return answer(sock, '201 Created', { 'Content-Type': 'application/json', 'X-Got': method }, '{"ok":true}')
      }
      if (url.pathname === '/empty') return answer(sock, '204 No Content', {}, '')
      if (url.pathname === '/wait') return // a long-poll that has nothing to say yet
      answer(sock, '404 Not Found', {}, '{"error":"no such endpoint"}')
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

describe('httpFetch', () => {
  it('keeps every answer whole when it is read late, whatever its size, and nothing is thrown', async () => {
    const thrown: unknown[] = []
    const onError = (e: unknown) => thrown.push(e)
    process.on('uncaughtException', onError)
    try {
      // Sizes around the stream's buffer, so some answers stop on their very last bytes while no one reads them.
      const sizes = Array.from({ length: 40 }, (_, i) => 1024 + i * 8 * 1024)
      const answers = []
      for (const size of sizes) {
        answers.push(await httpFetch(`${base}/big?size=${size}`))
        answers.push(await httpFetch(`${base}/until-close?size=${size}`))
      }
      // The server has closed every connection by now.
      await new Promise((ok) => setTimeout(ok, 200))
      for (const [i, r] of answers.entries()) expect((await r.arrayBuffer()).byteLength).toBe(sizes[i >> 1])
    } finally {
      process.off('uncaughtException', onError)
    }
    expect(thrown).toEqual([])
  })

  it('sends a body with its length, and gives back the status and headers', async () => {
    const r = await httpFetch(`${base}/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"é":1}' })
    expect(r.status).toBe(201)
    expect(r.headers.get('x-got')).toBe('POST')
    expect(await r.json()).toEqual({ ok: true })
    expect(bodies.at(-1)).toBe('{"é":1}')
    const bytes = new Uint8Array([1, 2, 3])
    await (await httpFetch(`${base}/echo`, { method: 'POST', body: bytes })).text()
    expect(bodies.at(-1)).toBe('\x01\x02\x03')
  })

  it('answers 404 as fetch does, and a 204 with no body', async () => {
    const r = await httpFetch(`${base}/nope`)
    expect(r.ok).toBe(false)
    expect(await r.text()).toContain('no such endpoint')
    const e = await httpFetch(`${base}/empty`)
    expect(e.status).toBe(204)
    expect(e.body).toBeNull()
  })

  it('ends a waiting request when its signal aborts, and the server sees it go', async () => {
    const ctl = new AbortController()
    const pending = httpFetch(`${base}/wait`, { signal: ctl.signal })
    await new Promise((ok) => setTimeout(ok, 100))
    ctl.abort()
    await expect(pending).rejects.toThrow(/abort/i)
    await expect.poll(() => closed.includes('/wait')).toBe(true)
  })

  it('refuses when nothing listens, so the caller can start flow home again', async () => {
    const dead = createServer()
    await new Promise<void>((done) => dead.listen(0, '127.0.0.1', done))
    const port = (dead.address() as AddressInfo).port
    dead.close()
    await expect(httpFetch(`http://127.0.0.1:${port}/`)).rejects.toThrow(/ECONNREFUSED/)
  })
})

describe('drop', () => {
  it('lets go of an unread body, and leaves a read one alone', async () => {
    const r = await httpFetch(`${base}/big?size=300000`)
    drop(r)
    await expect.poll(() => r.bodyUsed || r.body?.locked === false).toBe(true)
    const read = await httpFetch(`${base}/echo`, { method: 'POST', body: '{}' })
    await read.text()
    expect(() => drop(read)).not.toThrow()
    expect(() => drop(null)).not.toThrow()
  })
})
