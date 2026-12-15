// Noticing that this app was replaced on disk while it runs. On macOS closing the window does not quit the app, so a
// `npm run package` (or a copy of a new Flow.app) lands under a process that keeps showing the old build. The main
// process polls the files that change with every build and tells the window, which offers a restart.
import { statSync } from 'node:fs'
import { join } from 'node:path'

/** What changes when the file is replaced or rewritten: inode, size and modification time. Null when it is missing. */
export type Stamp = string | null

/** A file's stamp. `.asar` archives are read as plain files, not as the folders Electron's fs makes of them. */
export function stamp(file: string): Stamp {
  const p = process as NodeJS.Process & { noAsar?: boolean }
  const was = p.noAsar
  p.noAsar = true
  try {
    const s = statSync(file)
    return `${s.ino}:${s.size}:${s.mtimeMs}`
  } catch {
    return null
  } finally {
    p.noAsar = was
  }
}

/** The files to watch: the packaged app's archive and its Info.plist; FLOW_APP_WATCH_FILE in tests; none in dev. */
export function filesToWatch(packaged: boolean, resourcesPath: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.FLOW_APP_WATCH_FILE) return [env.FLOW_APP_WATCH_FILE]
  if (!packaged) return []
  return [join(resourcesPath, 'app.asar'), join(resourcesPath, '..', 'Info.plist')]
}

/** Calls `onChange` once, the first time any of `files` differs from how it was at the start. Returns a stop. */
export function watchForUpdate(files: string[], onChange: (file: string) => void, everyMs = 3000, read = stamp): () => void {
  if (!files.length) return () => {}
  const first = new Map(files.map((f) => [f, read(f)]))
  const timer = setInterval(() => {
    for (const f of files) {
      const now = read(f)
      // Missing for a moment is the copy in progress; wait for the new file to be there.
      if (now !== null && now !== first.get(f)) {
        clearInterval(timer)
        onChange(f)
        return
      }
    }
  }, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
