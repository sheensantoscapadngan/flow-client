// Calls to a flow home (this Mac's, or a machine's through its SSH forward) over node:http rather than fetch.
//
// flow home is Python's http.server: it answers HTTP/1.0 and closes the connection after every answer. Electron's
// fetch (undici 7.30.2 in Electron 45) asserts `!this.paused` in Parser.finish when that close lands while a body is
// held back by backpressure: a video the page has stopped reading, or a large status read a moment late. The
// assertion is thrown from a socket event, so it reaches the main process as an uncaught exception, which Electron
// shows as "A JavaScript error occurred in the main process". node:http's own parser has no such path: a held-back
// answer stays paused until it is read or cancelled.
import { request } from 'node:http'
import { Readable } from 'node:stream'

export interface HttpInit {
  method?: string
  headers?: HeadersInit
  body?: string | Uint8Array | null
  /** Aborting it ends the request, and a body still being read errors. */
  signal?: AbortSignal
}

/** Statuses whose answer has no body (the Response constructor refuses one). */
const NO_BODY = new Set([101, 204, 205, 304])

/** An http:// request as a web Response, its body streamed; read it, or cancel it, as with fetch. */
export function httpFetch(url: string, init: HttpInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers))
    const body = init.body ?? null
    // flow home reads Content-Length; it does not take a chunked request body.
    if (body != null) headers['content-length'] = String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength)
    const req = request(url, { method: init.method ?? 'GET', headers, signal: init.signal }, (res) => {
      const status = res.statusCode ?? 502
      const out = new Headers()
      for (const [k, v] of Object.entries(res.headers)) for (const one of [v ?? []].flat()) out.append(k, one)
      if (NO_BODY.has(status) || init.method === 'HEAD') {
        res.resume()
        return resolve(new Response(null, { status, statusText: res.statusMessage, headers: out }))
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, statusText: res.statusMessage, headers: out }))
    })
    req.on('error', reject)
    req.end(body ?? undefined)
  })
}

/** Lets go of an answer whose body is not needed, so its connection closes now. */
export function drop(r: Response | null | undefined): void {
  if (r?.body && !r.bodyUsed) void r.body.cancel().catch(() => {})
}

/** Whether a call failed because nothing listens at its address: through a forward to another machine, that the
 * forward is gone (ssh.ts). A service that is down at the forward's far end breaks the call off instead. */
export function refused(e: unknown): boolean {
  return (e as NodeJS.ErrnoException | null)?.code === 'ECONNREFUSED'
}
