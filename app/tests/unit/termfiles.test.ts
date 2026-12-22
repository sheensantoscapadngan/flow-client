// Files in a terminal (design.md, "Terminals"): whether a paste is text or files, how a path is typed at the prompt,
// the words while files go and when one can't, how a file kept on this computer is named (as lib/flowattach.py store
// names one on a card's machine), and where a terminal's file is kept: a card's on the card (its Flow saying where, or
// saying it needs an update), the others' in the app's own folder.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { keepHere, placeFile } from '../../src/main/terminals'
import type { Upload } from '../../src/main/datasource'
import {
  FILE_MAX, imageType, keptName, namesFiles, needsUpdate, pasteKind, PICTURE_MAX, safeName, sendingLine, shellPath, sizeRefusal, typedPaths
} from '../../src/shared/termfiles'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const shot = { name: 'image.png' }

describe('a paste: text or files', () => {
  it('text alone pastes as text, exactly as before; nothing at all is nothing', () => {
    expect(pasteKind({ text: 'git status', files: [] })).toBe('text')
    expect(pasteKind({ text: '', files: [] })).toBe('none')
  })

  it('a picture with no text is the picture', () => {
    expect(pasteKind({ text: '', files: [shot] })).toBe('files')
    expect(pasteKind({ text: '  \n', files: [shot] })).toBe('files')
  })

  it('a picture whose text only names it (its address, its path, its name) is the picture', () => {
    expect(pasteKind({ text: 'https://example.com/shop/banner.png', files: [shot] })).toBe('files')
    expect(pasteKind({ text: '/Users/tester/Desktop/banner.png', files: [{ name: 'banner.png' }] })).toBe('files')
    expect(pasteKind({ text: '"~/Desktop/order 42.png"', files: [{ name: 'order 42.png' }] })).toBe('files')
    expect(pasteKind({ text: 'banner.png', files: [{ name: 'banner.png' }] })).toBe('files')
    expect(pasteKind({ text: 'a.png\rb.pdf', files: [{ name: 'a.png' }, { name: 'b.pdf' }] })).toBe('files')
    expect(pasteKind({ text: 'file:///tmp/a.png', files: [shot] })).toBe('files')
  })

  it('a picture beside real text (an office app copying cells, a paragraph) pastes the text', () => {
    expect(pasteKind({ text: 'Revenue\t42\nOrders\t7', files: [shot] })).toBe('text')
    expect(pasteKind({ text: 'Fix the checkout for ABC-123', files: [shot] })).toBe('text')
    expect(pasteKind({ text: 'notes.txt and more words', files: [{ name: 'notes.txt' }] })).toBe('text')
    expect(namesFiles('see https://example.com/a.png', [shot])).toBe(false)
  })
})

describe('the typed path', () => {
  it('a plain path is typed as it is, then a space', () => {
    expect(typedPaths(['/home/tester/.flow/work/acme/attachments/20261223-101500-ab12-image.png']))
      .toBe('/home/tester/.flow/work/acme/attachments/20261223-101500-ab12-image.png ')
  })

  it('what a shell treats as special is escaped with a backslash, as a terminal types a dropped file', () => {
    expect(shellPath('/Users/tester/Library/Application Support/Flow/terminal-files/a.png'))
      .toBe('/Users/tester/Library/Application\\ Support/Flow/terminal-files/a.png')
    expect(shellPath("/tmp/it's (1) $HOME & `x` [a] {b} *?!;|<>#~^\"")).toBe(
      "/tmp/it\\'s\\ \\(1\\)\\ \\$HOME\\ \\&\\ \\`x\\`\\ \\[a\\]\\ \\{b\\}\\ \\*\\?\\!\\;\\|\\<\\>\\#\\~\\^\\\"")
    expect(shellPath('/tmp/a\\b')).toBe('/tmp/a\\\\b')
    // Letters of any language, dots, dashes, @, + and = are words to a shell.
    expect(shellPath('/tmp/über-ß_x@1+2=3,4:5%.png')).toBe('/tmp/über-ß_x@1+2=3,4:5%.png')
  })

  it('several paths are typed one after another; Enter never is', () => {
    expect(typedPaths(['/tmp/a.png', '/tmp/b c.txt'])).toBe('/tmp/a.png /tmp/b\\ c.txt ')
    expect(typedPaths([])).toBe('')
    expect(() => shellPath('/tmp/a\nrm -rf x')).toThrow(/line break/)
  })
})

describe('the words', () => {
  it('while files go: what they are, and the machine for a card elsewhere', () => {
    expect(sendingLine(['image'], null)).toBe('Sending picture…')
    expect(sendingLine(['image', 'image'], 'build-box')).toBe('Sending 2 pictures to build-box…')
    expect(sendingLine(['file'], null)).toBe('Sending file…')
    expect(sendingLine(['image', 'file'], 'build-box')).toBe('Sending 2 files to build-box…')
  })

  it('a file over the limit for its kind says so plainly, before it is sent', () => {
    expect(sizeRefusal({ name: 'screen.png', size: PICTURE_MAX + 2 ** 20, kind: 'image' })).toBe('screen.png is 6.0 MB; a picture can be up to 5 MB.')
    expect(sizeRefusal({ name: 'orders.log', size: FILE_MAX + 1, kind: 'file' })).toBe('orders.log is 10.0 MB; a file can be up to 10 MB.')
    expect(sizeRefusal({ name: 'a.png', size: PICTURE_MAX, kind: 'image' })).toBeNull()
    expect(sizeRefusal({ name: 'a.txt', size: 0, kind: 'file' })).toBe('a.txt is empty.')
  })
})

describe('a file kept on this computer, named as flowattach.store names one', () => {
  const at = new Date(2026, 11, 23, 10, 15, 0)

  it('a safe name, the time and four hex digits before it', () => {
    expect(safeName('Screenshot 2026-12-23 at 10.15.00.png')).toBe('Screenshot_2026-12-23_at_10.15.00.png')
    expect(safeName('../../etc/passwd')).toBe('passwd')
    expect(safeName('C:\\Users\\x\\.hidden.')).toBe('hidden')
    expect(safeName('')).toBe('file')
    expect(safeName(`${'a'.repeat(100)}.${'b'.repeat(20)}`)).toBe(`${'a'.repeat(80)}.${'b'.repeat(12)}`)
    expect(keptName('order 42.png', PNG, at, 'ab12')).toEqual({ name: '20261223-101500-ab12-order_42.png', kind: 'image' })
  })

  it('a picture is known by its bytes: one named without an image’s suffix gets its own; one named like a picture that isn’t one is refused', () => {
    expect(imageType(PNG)).toBe('png')
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(imageType(new TextEncoder().encode('GIF89a...'))).toBe('gif')
    expect(imageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp')
    expect(keptName('screen', PNG, at, '0f0f')).toEqual({ name: '20261223-101500-0f0f-screen.png', kind: 'image' })
    expect(keptName('fake.png', new TextEncoder().encode('words'), at, '0f0f')).toEqual({ refused: 'fake.png is named like a picture but is not a PNG, JPEG, GIF or WebP.' })
  })

  it('any other kind is kept, up to the limit', () => {
    expect(keptName('logs.zip', new Uint8Array([0x50, 0x4b, 3, 4]), at, '0001')).toEqual({ name: '20261223-101500-0001-logs.zip', kind: 'file' })
    expect(keptName('big.bin', new Uint8Array(FILE_MAX + 1), at, '0001')).toEqual({ refused: 'big.bin is 10.0 MB; a file can be up to 10 MB.' })
  })
})

describe('where a terminal’s file is kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-termfiles-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const file: Upload = { name: 'image.png', type: 'image/png', bytes: PNG }

  it('a home or repository terminal: in the app’s own folder, never through a card', async () => {
    const asked: string[] = []
    const upload = async (card: string) => (asked.push(card), { path: '/nowhere' })
    for (const where of [{ kind: 'home' as const }, { kind: 'repo' as const, repo: '/fixture/repo' }]) {
      const path = await placeFile(where, file, { dir, upload, here: 'this Mac' })
      expect(path.startsWith(join(dir, ''))).toBe(true)
      expect(readFileSync(path)).toEqual(Buffer.from(PNG))
    }
    expect(asked).toEqual([])
  })

  it('a card’s terminal: sent to the card as a file of any kind, at the path its Flow gives', async () => {
    const sent: { card: string; file: Upload }[] = []
    const path = await placeFile({ kind: 'card', card: 'build-box:orders-csv' }, file, {
      dir, here: 'this Mac', upload: async (card, f) => (sent.push({ card, file: f }), { path: '/home/tester/.flow/work/orders-csv/attachments/x-image.png' })
    })
    expect(path).toBe('/home/tester/.flow/work/orders-csv/attachments/x-image.png')
    expect(sent).toEqual([{ card: 'build-box:orders-csv', file: { ...file, anyKind: true } }])
  })

  it('a card whose Flow is older (no path in its answer): it says that Flow needs an update, and nothing is typed', async () => {
    const upload = async () => ({})
    await expect(placeFile({ kind: 'card', card: 'build-box:orders-csv' }, file, { dir, here: 'this Mac', upload }))
      .rejects.toThrow(needsUpdate('build-box'))
    await expect(placeFile({ kind: 'card', card: 'orders-csv' }, file, { dir, here: 'this Mac', upload }))
      .rejects.toThrow('Flow on this Mac needs an update to take files pasted into its terminal.')
  })

  it('kept files older than two weeks go as a new one comes; a refused one is never written', () => {
    const old = join(dir, '20261101-000000-0000-old.png')
    writeFileSync(old, PNG)
    const weeksAgo = (Date.now() - 15 * 24 * 3600 * 1000) / 1000
    utimesSync(old, weeksAgo, weeksAgo)
    const before = readdirSync(dir).length
    expect(() => keepHere(dir, { name: 'fake.png', bytes: new TextEncoder().encode('words') })).toThrow(/named like a picture/)
    expect(readdirSync(dir).length).toBe(before)
    keepHere(dir, { name: 'new.png', bytes: PNG })
    expect(existsSync(old)).toBe(false)
  })
})
