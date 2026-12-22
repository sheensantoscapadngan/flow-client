// One attachment mechanism for every box a person writes in (shared/attachments.ts, renderer/src/attach.ts
// useAttachments): the list's changes, what a box refuses before anything is uploaded, why what is written cannot go
// yet, and that no box has upload code of its own.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { added, blocked, failedWith, FINDING_PICTURES, held, patched, PICTURES_MAX, refusal, sentOf, uploaded, without, type AttachedFile } from '../../src/shared/attachments'

const png = { name: 'shot.png', type: 'image/png' }
const ready = (key: string, over: Partial<AttachedFile> = {}): AttachedFile => ({ key, name: `${key}.png`, kind: 'image', state: 'ready', id: `id-${key}`, size: 10, ...over })

describe('a file added to a box', () => {
  it('shows at once as uploading, then ready with the engine’s id', () => {
    let files = added([], 'f1', png)
    expect(files).toEqual([{ key: 'f1', name: 'shot.png', kind: 'image', state: 'uploading' }])
    files = patched(files, 'f1', { name: 'Screenshot.png', preview: 'data:image/png;base64,AA' })
    files = uploaded(files, 'f1', { id: '20261201-ab12-Screenshot.png', kind: 'image', size: 64 })
    expect(files).toEqual([{ key: 'f1', name: 'Screenshot.png', kind: 'image', state: 'ready', preview: 'data:image/png;base64,AA', id: '20261201-ab12-Screenshot.png', size: 64 }])
    expect(sentOf(files)).toEqual([{ id: '20261201-ab12-Screenshot.png', name: 'Screenshot.png', kind: 'image', size: 64, preview: 'data:image/png;base64,AA' }])
  })

  it('that the engine refuses keeps the engine’s words, and is never sent', () => {
    const files = failedWith(added([ready('a')], 'f2', png), 'f2', new Error('shot.png is 6.2 MB; an image can be up to 5 MB'))
    expect(files[1]).toMatchObject({ state: 'failed', error: 'shot.png is 6.2 MB; an image can be up to 5 MB' })
    expect(sentOf(files).map((f) => f.id)).toEqual(['id-a'])
    expect(blocked(files)).toBe('shot.png is 6.2 MB; an image can be up to 5 MB Remove it to send.')
    expect(blocked(without(files, 'f2'))).toBeNull()
  })

  it('a pasted file with no name is named, and a file that is not an image is a file', () => {
    expect(added([], 'f1', { name: '', type: 'text/plain' })[0]).toMatchObject({ name: 'Pasted file', kind: 'file' })
  })
})

describe('why what is written cannot go yet', () => {
  it('waits for an upload, in the box’s own words', () => {
    const files = added([], 'f1', png)
    expect(blocked(files)).toBe('Waiting for the attachments to upload…')
    expect(blocked(files, 'add the finding', 'the picture')).toBe('Waiting for the picture to upload…')
  })

  it('says what to do about a file that was not taken', () => {
    const files = failedWith(added([], 'f1', png), 'f1', 'no')
    expect(blocked(files, 'add the finding')).toBe('no Remove it to add the finding.')
    expect(blocked(patched(files, 'f1', { error: undefined }))).toBe('shot.png was not accepted. Remove it to send.')
  })

  it('nothing, when every file is uploaded or there is none', () => {
    expect(blocked([])).toBeNull()
    expect(blocked([ready('a'), ready('b')])).toBeNull()
  })
})

describe('a finding takes pictures only, and so many', () => {
  it('takes a picture', () => {
    expect(refusal(png, 0, FINDING_PICTURES)).toBeNull()
    expect(refusal({ name: 'a.webp', type: 'image/webp' }, PICTURES_MAX - 1, FINDING_PICTURES)).toBeNull()
  })

  it('refuses a file that is not a picture before it is uploaded, saying why', () => {
    expect(refusal({ name: 'notes.txt', type: 'text/plain' }, 0, FINDING_PICTURES)).toBe('notes.txt is not a picture. A finding takes pictures only: PNG, JPEG, GIF or WebP.')
    const files = added([], 'f1', { name: 'notes.txt', type: 'text/plain' }, refusal({ name: 'notes.txt', type: 'text/plain' }, 0, FINDING_PICTURES))
    expect(files[0]).toMatchObject({ state: 'failed', error: expect.stringContaining('not a picture') })
    expect(sentOf(files)).toEqual([])
  })

  it('refuses one past the most a finding keeps; a refused one does not count toward it', () => {
    const full = Array.from({ length: PICTURES_MAX }, (_, i) => ready(`p${i}`))
    expect(refusal(png, held(full), FINDING_PICTURES)).toBe(`A finding takes up to ${PICTURES_MAX} pictures.`)
    const withRefused = [...full.slice(1), { ...ready('x'), state: 'failed' as const }]
    expect(refusal(png, held(withRefused), FINDING_PICTURES)).toBeNull()
  })

  it('a box with no rule (the chat) takes what the engine takes', () => {
    expect(refusal({ name: 'notes.txt', type: 'text/plain' }, 40)).toBeNull()
  })

  it('keeps as many as the engine does', () => {
    const engine = readFileSync(join(__dirname, '../../../lib/flowattach.py'), 'utf8')
    expect(Number(/^PICTURES_MAX = (\d+)$/m.exec(engine)?.[1])).toBe(PICTURES_MAX)
  })
})

describe('no box has upload code of its own', () => {
  const dir = join(__dirname, '../../src/renderer/src')
  const files = (d: string): string[] =>
    readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : /\.tsx?$/.test(f) ? [join(d, f)] : []))
  const sources = files(dir).map((f) => ({ name: f.slice(dir.length + 1), text: readFileSync(f, 'utf8') }))

  it('only the shared hook prepares a file for upload, and the terminals’ files go through the same prepare', () => {
    expect(sources.filter((s) => /\bprepare\(/.test(s.text)).map((s) => s.name).sort()).toEqual(['attach.ts', 'components/TermFiles.tsx'])
    expect(sources.find((s) => s.name === 'components/TermFiles.tsx')!.text).toContain("import { prepare } from '../attach'")
  })

  it('every box that shows attached files keeps them with the shared hook', () => {
    const boxes = sources.filter((s) => s.text.includes('<PromptInputAttachments')).map((s) => s.name).sort()
    expect(boxes).toEqual(['components/Chat.tsx', 'components/NewCard.tsx', 'components/record/Findings.tsx'])
    for (const s of sources.filter((x) => boxes.includes(x.name))) expect(s.text, s.name).toContain('useAttachments(')
  })
})
