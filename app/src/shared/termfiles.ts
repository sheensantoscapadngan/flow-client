// Files in a terminal (design.md, "Terminals"): a picture or any file pasted or dropped onto a terminal goes to the
// machine where that terminal's shell runs, and its path there is typed at the prompt, so Claude Code (which reads a
// pasted image path as the image) or any program can read it. This is the pure part, kept free of Node, Electron and
// React so it is unit-tested: whether a paste is text or files, how a path is typed, the words while files go and when
// one does not, and how a file kept on this computer is named (as lib/flowattach.py `store` names one on a card's
// machine). The window's side is components/Terminal.tsx; the main process's, main/terminals.ts `Terminals.place`.

/** The most a picture and another file can be (lib/flowattach.py IMAGE_MAX and FILE_MAX). */
export const PICTURE_MAX = 5 * 1024 * 1024
export const FILE_MAX = 10 * 1024 * 1024

/** What a paste or a drop holds: its plain text, and the files in it (a copied picture shows as one). */
export interface Clip {
  text: string
  files: readonly { name: string }[]
}

/** A line that only names a place: a web or file address, or an absolute path. */
const PLACE = /^(?:(?:https?|file):\/\/\S+|data:image\/\S+|~?\/\S.*)$/i

/**
 * Whether a clip's text only names its files: each line an address, an absolute path, or a file's own name. Apps put
 * that beside a picture or file they copy (a browser the picture's address, a file manager the file's name or path).
 */
export function namesFiles(text: string, files: Clip['files']): boolean {
  const names = new Set(files.map((f) => f.name).filter(Boolean))
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean)
  return lines.length > 0 && lines.every((l) => PLACE.test(l) || names.has(l) || names.has(l.split('/').pop() ?? ''))
}

/**
 * What a paste or a drop puts in the terminal. Text, exactly as before, whenever there is text, unless that text
 * only names the files beside it (a copied picture's address, a copied file's name or path): then the files. Files
 * with no text: the files. An app that puts a picture of what was copied beside its text (an office app copying
 * cells or a paragraph) pastes the text.
 */
export function pasteKind(c: Clip): 'text' | 'files' | 'none' {
  if (!c.files.length) return c.text ? 'text' : 'none'
  if (!c.text.trim() || namesFiles(c.text, c.files)) return 'files'
  return 'text'
}

/**
 * A path as typed at a shell's prompt: each character a shell treats as special escaped with a backslash, as a
 * terminal types a file dropped on it, so the shell and Claude Code read the path as it is. Throws on a control
 * character (a line break would press Enter); no path Flow makes has one.
 */
export function shellPath(path: string): string {
  if (/[\x00-\x1f\x7f]/.test(path)) throw new Error('A path with a line break in it can’t be typed into a terminal.')
  return path.replace(/[\s!"#$&'()*;<>?[\\\]^`{|}~]/g, '\\$&')
}

/** What is typed for the files once they are where the shell runs: their paths, then a space; never Enter. */
export function typedPaths(paths: readonly string[]): string {
  return paths.length ? `${paths.map(shellPath).join(' ')} ` : ''
}

type Kind = 'image' | 'file'

const count = (n: number, kind: Kind) => (kind === 'image' ? (n === 1 ? 'picture' : `${n} pictures`) : n === 1 ? 'file' : `${n} files`)

/** The note while files go: "Sending picture…", "Sending 2 files to build-box…". */
export function sendingLine(kinds: readonly Kind[], machine: string | null): string {
  const what = kinds.every((k) => k === 'image') ? count(kinds.length, 'image') : count(kinds.length, 'file')
  return `Sending ${what}${machine ? ` to ${machine}` : ''}…`
}

const mb = (n: number) => `${(n / 2 ** 20).toFixed(1)} MB`

/** Why a file can't go, before it is sent: too large for its kind (the engine's limits), or empty. Null when it can. */
export function sizeRefusal(f: { name: string; size: number; kind: Kind }): string | null {
  const name = f.name || 'The file'
  if (!f.size) return `${name} is empty.`
  if (f.kind === 'image' && f.size > PICTURE_MAX) return `${name} is ${mb(f.size)}; a picture can be up to ${PICTURE_MAX / 2 ** 20} MB.`
  if (f.kind === 'file' && f.size > FILE_MAX) return `${name} is ${mb(f.size)}; a file can be up to ${FILE_MAX / 2 ** 20} MB.`
  return null
}

/** What a card's machine says when its Flow is older than files in a terminal (no `path` in the upload's answer). */
export const needsUpdate = (machine: string) => `Flow on ${machine} needs an update to take files pasted into its terminal.`

// ------------------------------------------------------------------------------------------------ kept on this computer

/** png, jpeg, gif or webp from a file's first bytes, else null (lib/flowattach.py image_type). */
export function imageType(b: Uint8Array): 'png' | 'jpeg' | 'gif' | 'webp' | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg'
  const head = String.fromCharCode(...b.subarray(0, 12))
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp'
  return null
}

/** A file's name made safe to keep (lib/flowattach.py safe_name). */
export function safeName(name: string): string {
  const base = (name || '').replace(/\\/g, '/').split('/').pop()!.trim()
  const n = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'file'
  const dot = n.lastIndexOf('.')
  return dot > 0 ? `${n.slice(0, dot).slice(0, 80)}.${n.slice(dot + 1).slice(0, 12)}` : n.slice(0, 90)
}

const IMAGE_SUFFIX = /\.(png|jpe?g|gif|webp)$/i

/**
 * The name a file is kept under, or why it is not kept, by lib/flowattach.py store's rules for a terminal's paste:
 * `<date>-<time>-<4 hex>-<safe name>`; a picture known by its bytes, named without an image's suffix, gets its own;
 * a file named like a picture that is not one is refused; any other kind is kept.
 */
export function keptName(name: string, bytes: Uint8Array, at: Date, hex: string): { name: string; kind: Kind } | { refused: string } {
  let safe = safeName(name)
  const type = imageType(bytes)
  const kind: Kind = type ? 'image' : 'file'
  const refused = sizeRefusal({ name: safe, size: bytes.length, kind })
  if (refused) return { refused }
  if (!type && IMAGE_SUFFIX.test(safe)) return { refused: `${safe} is named like a picture but is not a PNG, JPEG, GIF or WebP.` }
  if (type && !IMAGE_SUFFIX.test(safe)) safe += `.${type}`
  const two = (n: number) => String(n).padStart(2, '0')
  const stamp = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
  return { name: `${stamp}-${hex}-${safe}`, kind }
}
