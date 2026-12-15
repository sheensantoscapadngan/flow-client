// Files the person adds to a message: images are scaled down to 1568px on the long edge before they leave the app
// (larger ones cost time and tokens and Claude scales them down anyway), then uploaded to the task.
import { fitWithin } from '../../shared/chat'

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export interface Prepared {
  name: string
  type: string
  bytes: ArrayBuffer
  kind: 'image' | 'file'
  /** A data: URL of the image as sent, for its thumbnail. */
  preview?: string
}

const dataUrl = (blob: Blob) =>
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
