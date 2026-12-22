// Files in a terminal (design.md, "Terminals"): a picture or any file pasted (⌘V on a Mac, Ctrl+Shift+V or Ctrl+V on
// Linux, the paste event) or dropped onto a terminal goes to the machine where its shell runs, and its path there is
// typed at the prompt, followed by a space and never Enter. Claude Code reads a pasted image path as the image; any
// program can read the file. One way for every terminal: a file already on this computer, for a terminal whose shell
// runs here, is typed as its own path; anything else is kept where the shell runs by the main process (a card's by the
// card's upload, on its machine; the others' in the app's own folder) and that path is typed. Text pastes exactly as
// before (shared/termfiles.ts pasteKind says which a paste is). The note says at once that files are on their way, and
// why one didn't go, with Try again; nothing of it is ever written into the shell.
import type { Terminal as XTerm } from '@xterm/xterm'
import { Loader2, RotateCw, X } from 'lucide-react'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { plainError } from '../../../shared/errors'
import { pasteKind, sendingLine, sizeRefusal, typedPaths, type Clip } from '../../../shared/termfiles'
import { flow } from '../api'
import { prepare } from '../attach'
import { Button } from '../ui/button'

type Note = { sending: string } | { failed: string; retry: (() => void) | null }
type Files = Clip & { files: File[] }

/** A reason that sending again would not change (too large, not readable): said without Try again. */
class Refused extends Error {}

const kindOf = (f: File) => (f.type.startsWith('image/') ? 'image' : 'file') as 'image' | 'file'

/** A paste's or a drop's text and files. */
const clipOf = (dt: DataTransfer | null): Files => ({ text: dt?.getData('text/plain') ?? '', files: dt ? [...dt.files] : [] })

/** What the clipboard holds now, for the keys that paste on Linux: its text and its pictures. */
async function readClipboard(): Promise<Files> {
  const out: Files = { text: '', files: [] }
  try {
    for (const item of await navigator.clipboard.read()) {
      for (const type of item.types) {
        if (type === 'text/plain' && !out.text) out.text = await (await item.getType(type)).text()
        else if (type.startsWith('image/')) out.files.push(new File([await item.getType(type)], `image.${type.slice(6)}`, { type }))
      }
    }
  } catch {
    // Nothing the clipboard API gives as items: its text, as before.
    out.text = await navigator.clipboard.readText().catch(() => '')
  }
  return out
}

/**
 * A terminal's files. `attach` gives an xterm (and the box it is drawn in) its paste and drop, once, when it is made;
 * `paste` is the keys' paste (on Linux Ctrl+Shift+V pastes text as before; Ctrl+V, on a Mac too for a shell on another
 * machine, sends the clipboard's picture, and stays the shell's Ctrl+V when there is none); `remote` says the shell runs
 * on another machine; `note` is drawn by the terminal.
 */
export function useTermFiles(id: string, machine: string | null, running: boolean) {
  const [note, setNote] = useState<Note | null>(null)
  const at = useRef({ machine, running })
  at.current = { machine, running }
  // One paste after another, so paths are typed in the order they were pasted.
  const queue = useRef<Promise<void>>(Promise.resolve())

  const send = useCallback((term: XTerm, files: File[]) => {
    if (!files.length || !at.current.running) return
    // At once, before anything is read or sent.
    setNote({ sending: sendingLine(files.map(kindOf), at.current.machine) })
    const one = async (f: File): Promise<string> => {
      const here = at.current.machine ? '' : flow().terminal.pathOf(f)
      if (here) return here
      const early = kindOf(f) === 'file' ? sizeRefusal({ name: f.name, size: f.size, kind: 'file' }) : null
      if (early) throw new Refused(early)
      const p = await prepare(f).catch(() => {
        throw new Refused(`${f.name || 'That'} couldn’t be read. Flow sends files, not folders.`)
      })
      const big = sizeRefusal({ name: p.name, size: p.bytes.byteLength, kind: p.kind })
      if (big) throw new Refused(big)
      const r = await flow().terminal.place(id, { name: p.name, type: p.type, bytes: p.bytes })
      if (!r.ok || !r.value) throw new Error(r.error ?? `${p.name} wasn’t kept.`)
      return r.value
    }
    const run = async () => {
      const paths: string[] = []
      for (const f of files) paths.push(await one(f))
      // A terminal closed meanwhile has nothing to type into.
      try {
        term.paste(typedPaths(paths))
      } catch {
        // disposed
      }
    }
    queue.current = queue.current.then(run).then(() => setNote(null), (e: unknown) =>
      setNote({ failed: plainError(e), retry: e instanceof Refused ? null : () => send(term, files) }))
  }, [id])

  const attach = useCallback((term: XTerm, box: HTMLElement) => {
    const onPaste = (e: ClipboardEvent) => {
      const clip = clipOf(e.clipboardData)
      // Text is xterm's own paste, as ever.
      if (pasteKind(clip) !== 'files') return
      e.preventDefault()
      e.stopPropagation()
      send(term, clip.files)
    }
    const onOver = (e: DragEvent) => {
      const types = e.dataTransfer?.types ?? []
      if (!types.includes('Files') && !types.includes('text/plain')) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
    }
    const onDrop = (e: DragEvent) => {
      const clip = clipOf(e.dataTransfer)
      const kind = pasteKind(clip)
      if (kind === 'none') return
      e.preventDefault()
      term.focus()
      if (kind === 'files') send(term, clip.files)
      else term.paste(clip.text)
    }
    // Before xterm's own listener on its textarea, inside this box.
    box.addEventListener('paste', onPaste, true)
    box.addEventListener('dragover', onOver)
    box.addEventListener('drop', onDrop)
    return () => {
      box.removeEventListener('paste', onPaste, true)
      box.removeEventListener('dragover', onOver)
      box.removeEventListener('drop', onDrop)
    }
  }, [send])

  const paste = useCallback(async (term: XTerm, ctrlV: boolean) => {
    const clip = await readClipboard()
    const kind = pasteKind(clip)
    if (kind === 'files') return send(term, clip.files)
    if (ctrlV) return flow().terminal.input(id, '\x16')
    if (kind === 'text') term.paste(clip.text)
  }, [id, send])

  const shown: ReactNode = note && (
    'sending' in note ? (
      <div className="pointer-events-none absolute top-2 right-3 z-10 flex items-center gap-1.5 rounded-md bg-surface-2/90 px-2 py-1 text-xs text-muted"
        role="status" data-testid="terminal-sending">
        <Loader2 className="size-3.5 animate-spin" />{note.sending}
      </div>
    ) : (
      <div className="absolute top-2 right-3 z-10 flex max-w-[70%] items-center gap-2 rounded-md border border-border bg-surface-2 py-1 pr-1 pl-2.5 text-xs text-failed shadow-[var(--shadow-raised)]"
        role="status" data-testid="terminal-send-failed">
        <span className="min-w-0 flex-1">{note.failed}</span>
        {note.retry && (
          <Button variant="outline" size="sm" onClick={note.retry} data-testid="terminal-send-again"><RotateCw />Try again</Button>
        )}
        <button type="button" onClick={() => setNote(null)} aria-label="Dismiss"
          className="inline-flex size-6 flex-none items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5">
          <X strokeWidth={1.75} />
        </button>
      </div>
    )
  )
  // On another machine, Claude Code's own Ctrl+V reads that machine's clipboard, which never has the picture: there Flow
  // takes Ctrl+V on a Mac too (paste, with ctrlV). Here it is left to the program, which reads this Mac's clipboard itself.
  const remote = useCallback(() => Boolean(at.current.machine), [])

  return { attach, paste, remote, note: shown }
}
