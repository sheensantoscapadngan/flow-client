// Setting up an AI tool on This Mac from Settings (design.md section 33): installed when it isn't there, signed in to,
// then used. Held here, not by the row that shows it, so it goes on while another page shows, and anything on the page
// that needs a tool (a model to pick, a lane's second look) starts the same one.
//
// What Flow uses stays as it is until the tool is ready: with no tools chosen Flow uses every one installed, so the
// ones used now are kept as the choice first, and the new one joins them last. A step never lands on a tool that
// can't run it yet.
import { useSyncExternalStore } from 'react'
import { ready, type ModelsView, type ToolId } from '../../shared/models'
import { flow } from './api'
import { models, THIS_MAC } from './settings-data'
import { runStep, type GoogleWay, type Run } from './views/Setup'

export interface AiSetup {
  tool: ToolId
  /** `wait`: another tool is being installed first (npm takes one at a time). `sign-in`: one that asks for a key does until
   * its step runs. */
  phase: 'wait' | 'install' | 'sign-in' | 'save'
  /** Its sign-in asks for an API key: Gemini CLI's from the start (or a company account), Antigravity's when chosen. */
  asks: boolean
  run: Run | null
  /** What stopped it, outside a step (a step's own error is on its run). */
  error: string | null
}

let going: ReadonlyMap<ToolId, AiSetup> = new Map()
/** Which start each tool is on: one cancelled or started over never carries on. */
const turns = new Map<ToolId, number>()
const subs = new Set<() => void>()
const done = new Set<(view: ModelsView) => void>()
let installs: Promise<unknown> = Promise.resolve()

function put(tool: ToolId, patch: Partial<AiSetup> | null) {
  const next = new Map(going)
  if (patch) next.set(tool, { ...(going.get(tool) ?? { tool, phase: 'install', asks: false, run: null, error: null }), ...patch })
  else next.delete(tool)
  going = next
  subs.forEach((l) => l())
}

const subscribe = (l: () => void) => {
  subs.add(l)
  return () => void subs.delete(l)
}

const now = () => going
export const useAiSetups = (): ReadonlyMap<ToolId, AiSetup> => useSyncExternalStore(subscribe, now, now)

/** An install or a sign-in that stopped (a step's own error, on its run) is said while the tool still needs it. Once
 * This Mac's tools say that is done, however it came about (installed by hand, signed in from a terminal), it is over
 * for good: the row says how the tool stands, as any other's does, and whether Flow uses it stays the person's tick.
 * What stopped outside a step stays until Try again or Cancel: a choice that was not saved is still not saved. */
function settle() {
  const view = models.base(THIS_MAC)
  for (const [tool, s] of going) {
    if (s.error || !s.run?.error || s.run.busy) continue
    const t = view?.tools.find((x) => x.id === tool)
    if (!(s.phase === 'install' ? t?.installed : s.phase === 'sign-in' && ready(t))) continue
    begin(tool)
    put(tool, null)
  }
}
models.listenBase(THIS_MAC, settle)

/** Told each time a tool joins the ones used, with This Mac's whole choice, for the other machines. */
export function onAiToolAdded(l: (view: ModelsView) => void): () => void {
  done.add(l)
  return () => void done.delete(l)
}

async function read(): Promise<ModelsView> {
  const r = await flow().models(null)
  if (!r.ok || !r.value) throw new Error(r.error ?? 'Flow did not answer.')
  models.seed(THIS_MAC, r.value, { own: true })
  return r.value
}

async function use(tools: ToolId[]): Promise<ModelsView> {
  const r = await flow().setModels(null, { tools })
  if (!r.ok || !r.value) throw new Error(r.error ?? 'That was not saved.')
  models.seed(THIS_MAC, r.value, { own: true })
  return r.value
}

/** Sets a tool up, or takes the person to the one already going. */
export function setUpTool(tool: ToolId) {
  requestAnimationFrame(() => document.querySelector(`[data-testid=ai-tool][data-tool=${tool}]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
  const now = going.get(tool)
  if (now && !now.error && !now.run?.error) return
  void go(tool)
}

const begin = (tool: ToolId) => {
  const mine = (turns.get(tool) ?? 0) + 1
  turns.set(tool, mine)
  return () => turns.get(tool) === mine
}

async function go(tool: ToolId) {
  const live = begin(tool)
  put(tool, { phase: 'install', asks: tool === 'gemini', run: null, error: null })
  try {
    let view = models.get(THIS_MAC).value ?? await read()
    const has = (what: 'installed' | 'signed_in') => Boolean(view.tools.find((t) => t.id === tool)?.[what])
    if (!has('installed')) {
      if (!view.used_set) view = await use(view.used)
      if (!live()) return
      const before = installs
      let free = () => {}
      installs = new Promise<void>((ok) => (free = ok))
      try {
        put(tool, { phase: 'wait' })
        await before
        if (!live()) return
        put(tool, { phase: 'install' })
        if (!(await step(tool, 'install-ai', { tool }, live))) return
      } finally {
        free()
      }
      view = await read()
      if (!live()) return
    }
    if (has('signed_in')) return await finish(tool, live)
    put(tool, { phase: 'sign-in', run: null })
    // Gemini CLI first asks how: signInTool carries on.
    if (!going.get(tool)?.asks && (await step(tool, tool, {}, live))) await finish(tool, live)
  } catch (e) {
    if (live()) put(tool, { error: String((e as Error)?.message ?? e) })
  }
}

/** A Google tool's sign-in, once the person said how: with an API key, or in the browser. */
export async function signInTool(tool: ToolId, input: GoogleWay | Record<string, never>) {
  const live = begin(tool)
  put(tool, { phase: 'sign-in', asks: tool === 'gemini' || 'key' in input, error: null })
  try {
    if (await step(tool, tool, input, live)) await finish(tool, live)
  } catch (e) {
    if (live()) put(tool, { error: String((e as Error)?.message ?? e) })
  }
}

/** One step, its lines into the row; false when it failed or was cancelled. */
async function step(tool: ToolId, name: ToolId | 'install-ai', input: Record<string, unknown>, live: () => boolean): Promise<boolean> {
  const r = await runStep(name, input, (f) => live() && put(tool, { run: f(going.get(tool)?.run ?? null) }))
  return live() && r.ok
}

async function finish(tool: ToolId, live: () => boolean) {
  put(tool, { phase: 'save', run: null })
  let view = await read()
  if (!live()) return
  if (!view.used.includes(tool)) view = await use([...view.used, tool])
  if (!live()) return
  put(tool, null)
  done.forEach((l) => l(view))
}

/** Antigravity with an API key instead: its sign-in in the browser ends, and its row asks for the key. */
export function askForKey(tool: ToolId) {
  begin(tool)
  const busy = going.get(tool)?.run?.busy
  put(tool, { phase: 'sign-in', asks: true, run: null, error: null })
  if (busy) void flow().setup.stop(tool)
}

/** Stops it where it is: what is installed stays installed, and the tool isn't used. */
export function cancelSetUp(tool: ToolId) {
  const now = going.get(tool)
  begin(tool)
  put(tool, null)
  if (now?.run?.busy) void flow().setup.stop(now.phase === 'install' ? 'install-ai' : tool)
}

/** A sign-in begun again (its page closed, its code run out). */
export async function signInOver(tool: ToolId) {
  begin(tool)
  await flow().setup.stop(tool)
  if (tool === 'gemini') return void signInTool(tool, {})
  void go(tool)
}
