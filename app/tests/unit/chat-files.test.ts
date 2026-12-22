import { describe, expect, it } from 'vitest'
import { toChat } from '../../src/shared/chat'
import {
  CHAT_FILE_PREFIX, chatFileOf, chatKey, chatMarkdown, cleanPath, imageSource, inChatFolder, paneKey, parseChat, turnFiles, webImageUrl
} from '../../src/shared/chat-files'
import { chatHost, chatOfHost } from '../../src/shared/pane-tabs'
import { fileUrl as fileAt, READ_EACH_TIME } from '../../src/renderer/src/api'

/** A chat's own file, as every place that shows one addresses it. */
const fileUrl = (chat: string, path: string) => fileAt({ chat }, path, READ_EACH_TIME)
import { chatFileRequest, chatFileResponse, MARKDOWN_CSP, markdownPage, mimeOf, PAGE_CSP, refusedInFiles } from '../../src/main/chat-files'
import type { StreamLine } from '../../src/shared/types'

const CARD = 'add-search'
const FOLDER = `/Users/tester/work/${CARD}/chat-files/c2`
const REPO_FOLDER = '/Users/tester/work/.chats/rc-1a2b3c4d/files'

describe("a chat's key", () => {
  it('names the chat a session is on, and none for a conversation without a folder', () => {
    expect(chatKey(CARD, 'chat:c2')).toBe(`${CARD}/chat:c2`)
    expect(chatKey(CARD, 'plan')).toBe(`${CARD}/chat:main`)
    expect(chatKey(CARD, 'discuss')).toBe(`${CARD}/chat:main`)
    expect(chatKey('build-box:add-search', 'chat:c1')).toBe('build-box:add-search/chat:c1')
    expect(chatKey('rc-1a2b3c4d', 'repo')).toBe('repo-chat:rc-1a2b3c4d')
    for (const s of ['thread:F1', 'stack-init', 'repair', 'chat:../x', 'chat:c0']) expect(chatKey(CARD, s)).toBeNull()
    expect(chatKey('', 'plan')).toBeNull()
    expect(chatKey('../etc', 'repo')).toBeNull()
  })

  it('reads back where a chat is and which pane it opens things in', () => {
    expect(parseChat('build-box:add-search/chat:main')).toEqual({ kind: 'card', card: 'build-box:add-search', id: 'main' })
    expect(parseChat('repo-chat:rc-1a2b3c4d')).toEqual({ kind: 'repo', id: 'rc-1a2b3c4d' })
    for (const bad of ['add-search', 'a/b/chat:c1', 'repo-chat:../x', 'add-search/chat:other']) expect(parseChat(bad)).toBeNull()
    expect(paneKey(`${CARD}/chat:c2`)).toBe(CARD)
    expect(paneKey('repo-chat:rc-1a2b3c4d')).toBe('repo-chat:rc-1a2b3c4d')
  })

  it("puts the chat in the address's host as hex labels a browser accepts, one origin per chat", () => {
    const key = 'build-box:a-rather-long-card-name-for-a-search-page/chat:c12'
    const host = chatHost(key)
    expect(host).toMatch(/^[0-9a-f.]+$/)
    expect(host.split('.').every((l) => l.length <= 60)).toBe(true)
    expect(chatOfHost(host)).toBe(key)
    expect(chatOfHost(host.toUpperCase())).toBe(key)
    expect(new URL(fileUrl(key, 'pages/a b.html')).hostname).toBe(host)
    expect(fileUrl(`${CARD}/chat:c2`, '/demo.html')).toBe(`flow-file://${chatHost(`${CARD}/chat:c2`)}/demo.html`)
    expect(chatHost(`${CARD}/chat:c1`)).not.toBe(chatHost(`${CARD}/chat:c2`))
    for (const other of ['task', 'avatar', 'favicon', 'record', 'image', 'abc', '']) expect(chatOfHost(other)).toBeNull()
  })
})

describe("paths in a chat's folder", () => {
  const chat = `${CARD}/chat:c2`
  it('finds an absolute path into the folder, on whichever machine', () => {
    expect(inChatFolder(chat, `${FOLDER}/demo.html`)).toBe('demo.html')
    expect(inChatFolder(chat, `/home/tester/work/${CARD}/chat-files/c2/pages/a%20b.html`)).toBe('pages/a b.html')
    expect(inChatFolder(chat, `file://${FOLDER}/chart.png`)).toBe('chart.png')
    expect(inChatFolder('repo-chat:rc-1a2b3c4d', `${REPO_FOLDER}/chart.png`)).toBe('chart.png')
  })

  it("refuses a path out of the folder, another chat's, the repository's, or a relative one unless asked", () => {
    for (const p of [`${FOLDER}/../../plan.md`, `${FOLDER}/a/../../x.html`, `/Users/tester/work/${CARD}/chat-files/c1/demo.html`,
      `/Users/tester/work/other-card/chat-files/c2/demo.html`, '/Users/tester/code/app/src/index.html', 'demo.html', `${FOLDER}/`])
      expect(inChatFolder(chat, p)).toBeNull()
    expect(inChatFolder(chat, 'chart.png', true)).toBe('chart.png')
    expect(inChatFolder(chat, './img/chart.png', true)).toBe('img/chart.png')
    for (const p of ['../chart.png', 'img/../../x.png', '~/x.png', 'https://example.com/x.png', 'data:image/png;base64,x'])
      expect(inChatFolder(chat, p, true)).toBeNull()
    for (const p of ['', '/x', 'a//b', 'a/./b', 'a\\b', 'a\0b']) expect(cleanPath(p)).toBeNull()
  })

  it("points a reply's images and links into the folder at an address its renderer keeps, leaving code alone", () => {
    const text = [
      `![Chart](${FOLDER}/chart.png) and ![rel](chart%202.png "Totals")`,
      `[the page](${FOLDER}/demo.html), [a repo file](src/app.ts), [web](https://example.com/a.png)`,
      '`![code](chart.png)`'
    ].join('\n')
    const out = chatMarkdown(text, chat)
    expect(out).toContain(`![Chart](${CHAT_FILE_PREFIX}chart.png)`)
    expect(out).toContain(`![rel](${CHAT_FILE_PREFIX}chart%202.png "Totals")`)
    expect(out).toContain(`[the page](${CHAT_FILE_PREFIX}demo.html)`)
    expect(out).toContain('[a repo file](src/app.ts)')
    expect(out).toContain('[web](https://example.com/a.png)')
    expect(out).toContain('`![code](chart.png)`')
    expect(chatMarkdown(text, null)).toBe(text)
    expect(chatFileOf(`${CHAT_FILE_PREFIX}chart%202.png`)).toBe('chart 2.png')
    expect(chatFileOf(`${CHAT_FILE_PREFIX}..%2Fplan.md`)).toBeNull()
    expect(chatFileOf('https://example.com/x')).toBeNull()
  })

  it("names a path of the chat's folder written out in a reply by its file name, as a link that opens it", () => {
    const text = [
      `I made a page: ${FOLDER}/demo.html. Open it.`,
      `The chart is \`${FOLDER}/img/chart.png\`, and (${FOLDER}/notes.md) too`,
      `Not these: /srv/acme/app.ts, \`src/app.ts\`, [the page](${FOLDER}/demo.html)`,
      '```',
      `${FOLDER}/demo.html`,
      '```'
    ].join('\n')
    const out = chatMarkdown(text, chat)
    expect(out).toContain(`I made a page: [demo.html](${CHAT_FILE_PREFIX}demo.html). Open it.`)
    expect(out).toContain(`The chart is [chart.png](${CHAT_FILE_PREFIX}img/chart.png), and`)
    expect(out).toContain('/srv/acme/app.ts, `src/app.ts`')
    expect(out).toContain(`[the page](${CHAT_FILE_PREFIX}demo.html)`)
    expect(out).toContain(`\`\`\`\n${FOLDER}/demo.html\n\`\`\``)
    expect(chatFileOf(`${CHAT_FILE_PREFIX}img/chart.png`)).toBe('img/chart.png')
  })

  it("resolves an image: the chat's file through its address, the web's waiting to be asked for, anything else nothing", () => {
    expect(imageSource(chat, `${CHAT_FILE_PREFIX}chart.png`)).toEqual({ kind: 'file', chat, path: 'chart.png' })
    expect(imageSource(chat, `${FOLDER}/img/chart.png`)).toEqual({ kind: 'file', chat, path: 'img/chart.png' })
    expect(imageSource(chat, 'https://example.com/a.png')).toEqual({ kind: 'web', url: 'https://example.com/a.png' })
    expect(imageSource(null, 'chart.png')).toBeNull()
    expect(imageSource(chat, '../x.png')).toBeNull()
    expect(imageSource(chat, `${CHAT_FILE_PREFIX}..%2Fx.png`)).toBeNull()
    expect(webImageUrl('https://example.com/a b.png')).toBe('flow-file://image/?u=https%3A%2F%2Fexample.com%2Fa+b.png')
  })
})

describe('the files a turn offers', () => {
  const chat = `${CARD}/chat:c2`
  const tool = (id: string, name: string, input: unknown, error = false): StreamLine[] => [
    { type: 'assistant', message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: error }] } }
  ]
  const turn = (lines: StreamLine[], text: string) => toChat([
    { type: 'flow', event: 'turn_start', text: 'Show me' },
    ...lines,
    { type: 'assistant', message: { id: 'm_a', content: [{ type: 'text', text }] } },
    { type: 'flow', event: 'turn_end', code: 0 }
  ])[0]

  it('lists what it wrote and named in its folder, of a kind that opens, once each, in order', () => {
    const t = turn([
      ...tool('t1', 'Write', { file_path: `${FOLDER}/demo.html`, content: '<p>' }),
      ...tool('t2', 'Write', { file_path: `${FOLDER}/data.json`, content: '{}' }),
      ...tool('t3', 'Edit', { file_path: '/Users/tester/code/app/src/a.ts', old_string: 'a', new_string: 'b' }),
      ...tool('t4', 'Write', { file_path: `${FOLDER}/failed.svg`, content: '' }, true)
    ], `The chart: ![Chart](${FOLDER}/chart.png). The page is ${FOLDER}/demo.html, notes in \`${FOLDER}/notes.md\`, and ${FOLDER}/report.pdf.`)
    expect(turnFiles(chat, t)).toEqual([
      { path: 'demo.html', name: 'demo.html', kind: 'page' },
      { path: 'chart.png', name: 'chart.png', kind: 'image' },
      { path: 'notes.md', name: 'notes.md', kind: 'markdown' },
      { path: 'report.pdf', name: 'report.pdf', kind: 'pdf' }
    ])
  })

  it('offers nothing while the turn runs, or without a chat', () => {
    const t = turn([], `${FOLDER}/demo.html`)
    expect(turnFiles(null, t)).toEqual([])
    expect(turnFiles(chat, { ...t, state: 'running' })).toEqual([])
  })
})

describe('the files profile (main process)', () => {
  const chat = 'repo-chat:rc-1a2b3c4d'
  it("reads a file's address, refusing one that climbs out or names no chat", () => {
    expect(chatFileRequest(fileUrl(chat, 'pages/a b.html'))).toEqual({ chat, place: { kind: 'repo', id: 'rc-1a2b3c4d' }, path: 'pages/a b.html', seen: null })
    expect(chatFileRequest(fileAt({ chat }, 'chart.png', '1765364400000.2'))?.seen).toBe('1765364400000.2')
    const host = chatHost(chat)
    for (const u of [`flow-file://${host}/..%2F..%2Fchat.json`, `flow-file://${host}/`,
      'flow-file://task/add-search/plan.md', `flow-file://${chatHost('not a chat')}/x.html`, `https://${host}/x.html`, 'nonsense'])
      expect(chatFileRequest(u)).toBeNull()
    // The browser folds a plain `..` away before the handler sees it: what is left is still inside the folder.
    expect(chatFileRequest(`flow-file://${host}/a/../b.html`)?.path).toBe('b.html')
  })

  it('gives each file its type', () => {
    expect(mimeOf('a.HTML')).toBe('text/html; charset=utf-8')
    expect(mimeOf('a.svg')).toBe('image/svg+xml')
    expect(mimeOf('a.pdf')).toBe('application/pdf')
    expect(mimeOf('a.mjs')).toBe('text/javascript; charset=utf-8')
    expect(mimeOf('a.md')).toBe('text/html; charset=utf-8')
    expect(mimeOf('a.exe')).toBe('application/octet-stream')
  })

  it("serves from the chat's machine: pages under the page policy, Markdown as a page, a PDF as itself, images to the window", async () => {
    const asked: unknown[] = []
    const files = {
      chatFile: async (name: string, id: string, path: string, range: string | null) => {
        asked.push([name, id, path, range])
        return path === 'missing.html' ? new Response('no', { status: 404 }) : new Response(path.endsWith('.md') ? '# Notes\n\n<script>x</script>' : 'bytes', { headers: { 'Content-Type': 'text/plain' } })
      }
    }
    const req = (c: string, p: string) => chatFileRequest(fileUrl(c, p))!
    const page = await chatFileResponse(files, req('build-box:add-search/chat:c2', 'demo.html'), 'bytes=0-')
    expect(asked[0]).toEqual(['build-box:add-search', 'c2', 'demo.html', 'bytes=0-'])
    expect(page.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(page.headers.get('Content-Security-Policy')).toBe(PAGE_CSP)
    expect(page.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const md = await chatFileResponse(files, req(chat, 'notes.md'), null)
    expect(asked[1]).toEqual(['rc-1a2b3c4d', 'repo', 'notes.md', null])
    expect(md.headers.get('Content-Security-Policy')).toBe(MARKDOWN_CSP)
    const html = await md.text()
    expect(html).toContain('<h1>Notes</h1>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('prefers-color-scheme: dark')
    const pdf = await chatFileResponse(files, req(chat, 'report.pdf'), null)
    expect(pdf.headers.get('Content-Type')).toBe('application/pdf')
    expect(pdf.headers.get('Content-Security-Policy')).toBeNull()
    expect((await chatFileResponse(files, req(chat, 'missing.html'), null)).status).toBe(404)
    expect((await chatFileResponse(files, req(chat, 'demo.html'), null, { images: true })).status).toBe(404)
    const img = await chatFileResponse(files, req(chat, 'chart.png'), null, { images: true })
    expect(img.status).toBe(200)
    expect(img.headers.get('Content-Type')).toBe('image/png')
    // An address with no version is read each time; one naming the version its chat knows is kept.
    expect(img.headers.get('Cache-Control')).toBe('no-store')
    const kept = await chatFileResponse(files, chatFileRequest(fileAt({ chat }, 'chart.png', '1765364400000.2'))!, null, { images: true })
    expect(kept.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable')
    expect((await chatFileResponse({}, req(chat, 'chart.png'), null)).status).toBe(404)
  })

  it("keeps a page to its own folder and the CDNs: nothing on this machine, the network, or another chat's", () => {
    expect(PAGE_CSP).toContain("default-src 'self'")
    expect(PAGE_CSP).toContain("connect-src 'self' https://cdn.jsdelivr.net")
    expect(PAGE_CSP).not.toMatch(/https: |http:|localhost|\*/)
    for (const u of ['http://localhost:3000/', 'https://127.0.0.1:8090/api', 'http://192.168.1.4/', 'ws://localhost:9222', 'http://app.localhost/',
      'https://[::1]/', 'file:///etc/hosts', 'flow-file://task/add-search/plan.md', 'flow-file://avatar/?u=x'])
      expect(refusedInFiles(u), u).toBe(true)
    for (const u of [fileUrl(chat, 'demo.html'), 'https://cdn.jsdelivr.net/npm/x', 'data:image/png;base64,x', 'about:blank'])
      expect(refusedInFiles(u), u).toBe(false)
  })

  it('renders Markdown with its tables, and escapes the title', () => {
    const html = markdownPage('| a | b |\n|---|---|\n| 1 | 2 |\n\n[x](javascript:alert(1))', '<b>.md')
    expect(html).toContain('<table>')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('<title>&#60;b&#62;.md</title>')
  })
})
