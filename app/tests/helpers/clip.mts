// Short looping clips of the app for the README (e2e/readme.spec.mts): frames of one part of the window, each held for
// as long as it is worth reading, with a pointer drawn where the person's would be. Written as an animated WebP, which
// GitHub plays by itself.
import type { Locator, Page } from '@playwright/test'
import sharp from 'sharp'

/** The part of the window a clip shows, in the page's own pixels. */
export interface Frame { x: number; y: number; width: number; height: number }

const POINTER = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="26" viewBox="0 0 22 26"><path d="M2 2 L2 20.5 L6.8 16.2 L9.9 23.4 L13.4 21.9 L10.3 14.9 L16.8 14.6 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`

export class Clip {
  private readonly frames: Buffer[] = []
  private readonly held: number[] = []
  private at = { x: 0, y: 0 }

  constructor(private readonly page: Page, private readonly frame: Frame) {}

  /** The pointer, drawn at a place in the page: a headless window has none in its pictures. */
  async point(x: number, y: number) {
    this.at = { x, y }
    await this.page.mouse.move(x, y)
    await this.page.evaluate(([x, y, svg]) => {
      let el = document.getElementById('readme-pointer')
      if (!el) {
        el = document.createElement('div')
        el.id = 'readme-pointer'
        el.style.cssText = 'position:fixed;z-index:10000;pointer-events:none;filter:drop-shadow(0 1px 2px rgb(0 0 0/.35))'
        el.innerHTML = svg as string
        document.body.append(el)
      }
      el.style.left = `${(x as number) - 2}px`
      el.style.top = `${(y as number) - 2}px`
    }, [x, y, POINTER] as const)
  }

  /** What the window shows now, held for `ms`. */
  async hold(ms: number) {
    this.frames.push(await this.page.screenshot({ clip: this.frame, animations: 'disabled', caret: 'initial' }))
    this.held.push(ms)
  }

  /** The pointer goes to an element, easing in and out. */
  async to(target: Locator, steps = 9) {
    const box = (await target.boundingBox())!
    const from = this.at
    const end = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const e = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2
      await this.point(from.x + (end.x - from.x) * e, from.y + (end.y - from.y) * e)
      await this.hold(40)
    }
  }

  async type(words: string) {
    for (let i = 0; i < words.length; i += 2) {
      await this.page.keyboard.type(words.slice(i, i + 2))
      await this.hold(70)
    }
  }

  /** Written to `path`, `width` pixels wide; a still picture when it has one frame. */
  async save(path: string, width: number) {
    const frames = await Promise.all(this.frames.map((f) => sharp(f).resize({ width }).png().toBuffer()))
    const all = frames.length > 1 ? sharp(frames, { join: { animated: true } }) : sharp(frames[0])
    await all.webp({ quality: 82, effort: 4, loop: 0, delay: this.held, minSize: true }).toFile(path)
  }
}
