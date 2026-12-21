// What a card's files route serves (GET /api/tasks/<card>/files/<path>, lib/flowhome.py task_file): only what a
// card's pages read, never the rest of its folder (its state, its data files, prompts). The demo data serves by this
// same rule (src/main/fixtures.ts), so a read that works on the demo works on a real Flow; tests/unit/taskfiles.test.ts
// holds this rule to the engine's own, and tests/unit/engine-reads.test.ts runs the app's reads against a real engine.
// Anything else a card keeps is read through its own route (the walkthrough: GET /api/tasks/<card>/walkthrough).

/** lib/flowhome.py PAGE_SUFFIXES. */
export const PAGE_SUFFIXES = ['.html', '.md', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.cast'] as const

/** lib/flowhome.py PAGE_DATA: the one data file a page reads as it is (the card's test record, for Test logins), only
 * at the top of the card's folder. */
export const PAGE_DATA = ['test-record.json'] as const

/** The base branch's checkout a recording runs in (lib/flowhome.py BASE_CHECKOUT): the repository's code, not a page's. */
const BASE_CHECKOUT = 'base-checkout'

/** Whether the files route serves `path` (inside the card's folder, `/`-separated) when the file is there. */
export function servedTaskFile(path: string): boolean {
  const parts = path.split('/')
  if (!path || parts.some((p) => !p || p === '.' || p === '..') || parts[0] === BASE_CHECKOUT) return false
  const name = parts[parts.length - 1]
  const dot = name.lastIndexOf('.')
  const suffix = dot > 0 ? name.slice(dot).toLowerCase() : ''
  // A turn's log, for Show log on a failed turn: only straight from the card's logs folder.
  if (suffix === '.log') return parts.length === 2 && parts[0] === 'logs'
  if (parts.length === 1 && (PAGE_DATA as readonly string[]).includes(name)) return true
  return (PAGE_SUFFIXES as readonly string[]).includes(suffix)
}
