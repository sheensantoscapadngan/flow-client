// Reads what the Behaviour view needs from a task folder, through the data source (the service or the fixtures):
// flow's walkthrough data, and plan.md when status does not carry the plan's criteria yet. The renderer maps it
// (src/shared/behaviour.ts); this file only fetches.
import { plain, toWalkthrough, type BehaviourRead, type BehaviourWant, type CommentAbout, type CommentDraft, type FileAt } from '../shared/behaviour'
import type { OwnFinding } from '../shared/types'
import type { DataSource } from './datasource'
import { apiError } from '../shared/errors'
import { drop } from './http'
import { staleDemo } from './fixtures-autodoc'
import { stoppedDemo } from './fixtures-docstopped'
import { demoFile } from './fixtures-diff'

declare global {
  /** The demo's walkthrough runs, in order: which card, and whether it was to write every part again (`flow doc
   * --force`, Update now) or only what changed (the automatic update). Read by the e2e tests. */
  var __flowDocRuns: { name: string; force: boolean }[] | undefined
}

/** A page file of the card as text; null when the card has no such file. A read that fails any other way throws:
 * the card says so instead of showing nothing. */
async function text(ds: DataSource, name: string, path: string): Promise<string | null> {
  const r = await ds.file(name, path, null)
  if (r.ok) return await r.text()
  if (r.status !== 404) throw new Error(apiError(r.status, await r.text()))
  drop(r)
  return null
}

/** Flow's status says the walkthrough is written and the read brought none back: said, never shown as not written. */
export const WALKTHROUGH_GONE = 'Flow wrote it, but it did not come back when the card asked for it'

/** The walkthrough comes from its own route (ds.walkthrough), never the files route, which serves pages only
 * (shared/taskfiles.ts). A failed read rejects, and the view shows why. */
export async function readBehaviour(ds: DataSource, name: string, want: BehaviourWant): Promise<BehaviourRead> {
  const out: BehaviourRead = { walkthrough: null, plan: null }
  if (want.walkthrough) {
    out.walkthrough = stoppedDemo(name, await ds.walkthrough(name), Boolean(standIn.docs.get(name)?.done))
    if (want.written && out.walkthrough == null) throw new Error(WALKTHROUGH_GONE)
  }
  if (want.plan) out.plan = await text(ds, name, 'plan.md')
  return out
}

// ------------------------------------------------------------------------------------------------ the view's actions

/** Update: flow doc, detached (POST …/doc); the demo data stands in with a short rewrite. */
export async function behaviourDoc(ds: DataSource, name: string, force: boolean): Promise<void> {
  if (ds.doc) return ds.doc(name, force)
  standIn.doc(name, force)
}

/** Comment on this: flow comment-draft (POST …/comment-drafts). Reviews only. */
export async function commentDraft(ds: DataSource, name: string, about: CommentAbout, text: string | null): Promise<CommentDraft> {
  if (ds.commentDraft) return ds.commentDraft(name, about, text)
  return standIn.commentDraft(ds, name, about, text)
}

/** Comment on this screen (the browser pane): a review comment draft with the page's screenshot (POST …/comment-drafts
 * {screenshot, path, text}); flow anchors it to the line that draws the page, else the PR as a whole. */
/** A finding of the reviewer's own (Add a finding, a highlight, the pane): POST …/comment-drafts {own: true}. */
export async function ownFinding(ds: DataSource, name: string, f: OwnFinding): Promise<CommentDraft> {
  if (!f.text.trim()) throw new Error('Say what is wrong, in a line.')
  if (!ds.ownFinding) throw new Error('This Flow cannot take findings of your own yet. Update Flow.')
  return ds.ownFinding(name, f)
}

/** The code a reference names when the diff leaves it out (GET …/file). */
export async function fileAt(ds: DataSource, name: string, path: string, repo: string, rev: string): Promise<FileAt> {
  if (ds.fileAt) return ds.fileAt(name, path, repo, rev)
  return standIn.fileAt(path, repo, rev)
}

/** The demo data's stand-ins for the three routes, so the view can be driven without flow. */
const standIn = {
  docs: new Map<string, { until: number; done: string | null }>(),
  points: 0,
  doc(name: string, force: boolean) {
    ;(globalThis.__flowDocRuns ??= []).push({ name, force })
    const speed = Number(process.env.FLOW_APP_SPEED) || 1
    const until = Date.now() + Math.max(3000 / speed, 600)
    this.docs.set(name, { until, done: null })
    setTimeout(() => this.docs.set(name, { until, done: new Date().toISOString().slice(0, 16).replace('T', ' ') }), until - Date.now())
  },

  async commentDraft(ds: DataSource, name: string, about: CommentAbout, text: string | null): Promise<CommentDraft> {
    const s = await ds.task(name)
    if (s.task?.kind !== 'review') throw new Error("Comment drafts are for reviews of someone else's PR.")
    const read = await readBehaviour(ds, name, { walkthrough: true })
    const w = read.walkthrough ? toWalkthrough(read.walkthrough) : null
    const key = typeof about === 'string' ? about : 'id' in about ? `${about.part}:${about.id}` : null
    let title = typeof about === 'object' && 'quote' in about ? plain(about.quote).slice(0, 80) : key ?? ''
    // flow's own listing names the item (walkthrough.json's `items`), as its route resolves the key.
    const item = key && /^(raise|disputed):/.test(key) ? w?.items?.find((i) => i.key === key) : null
    if (key && /^(raise|disputed):/.test(key) && !item) throw new Error(`The walkthrough has no item ${key}`)
    if (item) title = plain(item.title).replace(/[:.]$/, '')
    // As flowitems.by_quote: a quote is found on the page Flow wrote, ignoring spacing and Markdown, or not at all.
    if (typeof about === 'object' && 'quote' in about) {
      const flat = (t: string) => t.replace(/\\n/g, ' ').replace(/[\s*_`>#|]+/g, ' ').trim().toLowerCase()
      if (!flat(JSON.stringify(read.walkthrough ?? '')).includes(flat(plain(about.quote)))) throw new Error('the quote is not on the walkthrough page')
    }
    const said = item?.quote ?? (typeof about === 'object' && 'quote' in about ? about.quote : '')
    const refs = [...said.matchAll(/`?([\w.@/-]+\.\w+):(\d+)/g)].map((m) => `${m[1]}:${m[2]}`)
    const ref = refs[0] ? /^(.*):(\d+)/.exec(refs[0]) : null
    // Without a reference, flow asks an agent where the point belongs: a few seconds.
    if (!ref) await new Promise((ok) => setTimeout(ok, 1200 / (Number(process.env.FLOW_APP_SPEED) || 1) + 300))
    const anchor: CommentDraft['anchor'] = ref ? { file: ref[1], line: Number(ref[2]), exact: true, how: 'reference' } : { file: null, line: null, exact: false, how: 'agent' }
    // flow keeps the point in the review's notes, where the Findings tab finds it as yours; the demo's cards keep it too.
    const note = text ?? title
    const kept = { decision: 'comment', status: 'recorded', note, summary: note.split(/(?<=[.!?])\s/)[0].slice(0, 120), source: key ? 'item' : 'quote',
      about: key ?? (typeof about === 'object' && 'quote' in about ? { quote: about.quote, part: about.part ?? null } : null),
      ...(anchor.file ? { file: anchor.file, line: anchor.line ?? 1 } : {}) }
    const id = ds.keepPoint ? await ds.keepPoint(name, kept) : `D${++this.points}`
    return {
      point: { id, note },
      // The demo keeps the point, not a draft: Flow drafts it with the others, as the Findings tab says.
      draft: text && !ds.keepPoint ? { ids: [id], file: anchor.file, line: anchor.line, body: text, n: this.points } : null,
      anchor,
      item: { key, kind: item?.kind ?? (key ? 'item' : 'quote'), part: item?.part ?? key?.split(':')[0] ?? null, id: item?.id ?? key?.split(':').pop() ?? null, title }
    }
  },

  fileAt(path: string, repo: string, rev: string): FileAt {
    const whole = repo ? null : demoFile(path)
    if (whole != null) return { repo, path, rev, commit: '5d1f0c2a9e8b7d6c5b4a39281706f5e4d3c2b1a0', size: whole.length, binary: false, truncated: false, text: whole }
    const lines = [`// ${repo ? repo + ': ' : ''}${path} at ${rev}`, '// Demo data: the stand-in has no source files, so this is a placeholder of the right length.', '']
    for (let n = lines.length + 1; n <= 60; n++) lines.push(n % 7 === 0 ? '' : `const line${n} = ${n} // unchanged on this branch`)
    const text = lines.join('\n')
    return { repo, path, rev, commit: '0000000000000000000000000000000000000000', size: text.length, binary: false, truncated: false, text }
  }
}

/** The demo card's status while the stand-in Update runs, and after: running, then fresh. */
export function standInStatus<S extends { running?: { lock: string; command: string; pid: number }[] }>(name: string, s: S): S {
  // A card out of date by design (FLOW_APP_DEMO_STALE), written again by itself once its window passes.
  const before = standIn.docs.get(name)
  s = staleDemo(name, s, { writing: Boolean(before && !before.done), written: Boolean(before?.done) }, (n) => standIn.doc(n, false))
  const d = standIn.docs.get(name)
  if (!d) return s
  const was = (s as { walkthrough?: Record<string, unknown> | null }).walkthrough ?? {}
  if (!d.done) return { ...s, running: [...(s.running ?? []), { lock: 'doc', command: 'flow doc', pid: 0 }] }
  return { ...s, walkthrough: { ...was, fresh: true, generated: d.done } }
}
