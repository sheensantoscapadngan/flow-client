// Files the person adds to a message: images are scaled down to 1568px on the long edge before they leave the app
// (larger ones cost time and tokens and Claude scales them down anyway), then uploaded to the task.
import { useCallback, useRef, useState } from 'react'
import { added, failedWith, held, patched, refusal, uploaded, without, type AttachedFile, type AttachRule } from '../../shared/attachments'
import { fitWithin, type Attachment } from '../../shared/chat'

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export interface Prepared {
  name: string
  type: string
  bytes: ArrayBuffer
  kind: 'image' | 'file'
  /** A data: URL of the image as sent, for its thumbnail. */
  preview?: string
}

export const dataUrl = (blob: Blob) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })

/** A pasted screenshot arrives as "image.png"; give it a name that says when. */
function nameOf(f: File): string {
  if (f.name && f.name !== 'image.png') return f.name
  const t = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return `Screenshot ${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} at ${two(t.getHours())}.${two(t.getMinutes())}.${two(t.getSeconds())}.png`
}

export async function prepare(f: File): Promise<Prepared> {
  const name = nameOf(f)
  if (!IMAGES.includes(f.type)) return { name, type: f.type, bytes: await f.arrayBuffer(), kind: 'file' }
  let blob: Blob = f
  try {
    const bitmap = await createImageBitmap(f)
    const size = fitWithin(bitmap.width, bitmap.height)
    if (size) {
      const canvas = new OffscreenCanvas(size.width, size.height)
      const ctx = canvas.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, size.width, size.height)
      // A GIF loses its animation either way; it goes as a PNG.
      const type = f.type === 'image/gif' ? 'image/png' : f.type
      blob = await canvas.convertToBlob({ type, quality: 0.9 })
    }
    bitmap.close()
  } catch {
    // Not an image the browser can read: send it as it is and let the engine say.
  }
  const type = blob.type || f.type
  const finalName = type === 'image/png' && f.type === 'image/gif' ? name.replace(/\.gif$/i, '.png') : name
  return { name: finalName, type, bytes: await blob.arrayBuffer(), kind: 'image', preview: await dataUrl(blob) }
}

/** A picture Flow has as bytes: one it took is the size to send already, one of the person's (`fit`) is made to fit as
 * any image they add. */
export async function preparePicture(bytes: Uint8Array<ArrayBuffer>, name: string, fit: boolean): Promise<Prepared> {
  const type = bytes[0] === 0xff ? 'image/jpeg' : 'image/png'
  const file = new File([bytes], `${name}.${type === 'image/png' ? 'png' : 'jpg'}`, { type })
  return fit ? prepare(file) : { name: file.name, type, bytes: await file.arrayBuffer(), kind: 'image', preview: await dataUrl(file) }
}

/** What uploads one prepared file: to the card, a repository chat, or flow's own keep for a card not made yet. */
export type Upload = (file: { name: string; type: string; bytes: ArrayBuffer }) => Promise<{ ok: boolean; error?: string; value?: Attachment }>

/** A file that is not there yet (a picture still being taken): it shows, and holds the message, from now on. */
export interface Coming {
  name: string
  type: string
  file: Promise<File>
}

// What each file is that has not uploaded, by its key in its box.
const sources = new Map<string, Coming>()
/** The files of a box still on their way, or that could not go: another box takes them from here. */
export const notUp = (files: AttachedFile[]): Coming[] => files.flatMap((f) => (f.state === 'ready' ? [] : sources.get(f.key) ?? []))

let fileKeys = 0
/** A key for a file in a box's list. */
export const fileKey = (): string => `f${fileKeys++}`

/**
 * The files of one box (shared/attachments.ts): `add` takes what was pasted, dropped or picked, shows each at once,
 * and uploads it; a file the box's rule refuses shows as failed with why and is never uploaded. Every box that takes
 * files uses this, with the composer's own pieces (ai-elements/prompt-input.tsx) to show them.
 */
export function useAttachments(upload: Upload, initial: AttachedFile[] = [], rule?: AttachRule) {
  const [files, setFiles] = useState<AttachedFile[]>(initial)
  const doing = useRef({ upload, rule, files })
  doing.current = { upload, rule, files }
  const add = useCallback((list: (File | Coming)[]) => {
    let count = held(doing.current.files)
    for (const f of list) {
      const key = fileKey()
      const refused = refusal(f, count, doing.current.rule)
      setFiles((fs) => added(fs, key, f, refused))
      if (refused) continue
      count += 1
      sources.set(key, 'file' in f ? f : { name: f.name, type: f.type, file: Promise.resolve(f) })
      void (async () => {
        try {
          const p = await prepare('file' in f ? await f.file : f)
          setFiles((fs) => patched(fs, key, { name: p.name, kind: p.kind, preview: p.preview }))
          const r = await doing.current.upload({ name: p.name, type: p.type, bytes: p.bytes })
          if (!r.ok || !r.value) throw new Error(r.error ?? `${p.name} was not accepted.`)
          const a = r.value
          sources.delete(key)
          setFiles((fs) => uploaded(fs, key, a))
        } catch (e) {
          setFiles((fs) => failedWith(fs, key, e))
        }
      })()
    }
  }, [])
  const remove = useCallback((key: string) => (sources.delete(key), setFiles((fs) => without(fs, key))), [])
  const removeLast = useCallback(() => setFiles((fs) => (sources.delete(fs.at(-1)?.key ?? ''), fs.slice(0, -1))), [])
  return { files, setFiles, add, remove, removeLast }
}
