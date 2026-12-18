import { useState, type ReactNode } from 'react'

// A screenshot or frame that is one colour all over (a blank page, a solid fill) shows nothing as a thumbnail, so it
// is left out. The image is read through a small canvas; flow-file answers with CORS headers, so an
// <img crossOrigin="anonymous"> can be read. When it cannot be read, it counts as showing something.

const W = 96
const H = 60

/** True when fewer than 0.2% of the pixels differ from the first by more than `tolerance` in any channel. */
export function flatPixels(data: ArrayLike<number>, tolerance = 10): boolean {
  const n = Math.floor(data.length / 4)
  if (!n) return false
  const [r, g, b] = [data[0], data[1], data[2]]
  let off = 0
  for (let i = 0; i < n; i++) {
    const k = i * 4
    if (Math.abs(data[k] - r) > tolerance || Math.abs(data[k + 1] - g) > tolerance || Math.abs(data[k + 2] - b) > tolerance) off++
  }
  return off < Math.max(1, n * 0.002)
}

/** Whether a loaded image or video frame is one colour; false when it cannot be read. */
export function isFlat(el: HTMLImageElement | HTMLVideoElement): boolean {
  try {
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const g = c.getContext('2d', { willReadFrequently: true })
    if (!g) return false
    g.drawImage(el, 0, 0, W, H)
    return flatPixels(g.getImageData(0, 0, W, H).data)
  } catch {
    return false
  }
}

/** A screenshot's thumbnail; one that is a single colour shows nothing, so it is left out. */
export function Shot({ src, alt = '', onOpen, className, before, children }: { src: string; alt?: string; onOpen: () => void; className?: string; before?: boolean; children?: ReactNode }) {
  const [blank, setBlank] = useState(false)
  if (blank) return null
  return (
    <button type="button" className="relative cursor-zoom-in overflow-hidden rounded-md border border-border p-0" onClick={onOpen} aria-label={alt || 'Open the screenshot'} data-testid="shot" data-before={before ? '' : undefined}>
      <img src={src} alt={alt} loading="lazy" crossOrigin="anonymous" className={className ?? 'block h-16 w-auto max-w-[160px] object-cover'}
        onLoad={(e) => isFlat(e.currentTarget) && setBlank(true)} />
      {children}
    </button>
  )
}
