// The demo's stand-in for the card's owner starting the work that is due (lib/flowintent.py DUE, lib/flowowner.py
// check_due): on its own clock, whether or not the card is open, each set of due work once. A review's comments are
// drafted once every finding is decided (and drafted again once a decision or a thread touched one); Comment on all
// clear defects is a request kept here, saved at the click, that posts the comments together once they are all
// drafted; a build card's decided fixes are made once nothing serious is left to decide.
import { newChangeFixes } from '../shared/change'
import { isDone } from '../shared/done'
import type { IntentAnswer, IntentBody } from '../shared/intent'
import { runs, summarize } from '../shared/logic'
import { drafting, draftsDueKey, reviewView, togetherReady } from '../shared/review'
import type { TaskStatus } from '../shared/types'

/** How often the stand-in looks (the owner ticks every 0.15 s; the demo's statuses are cheap). */
export const DUE_MS = 250

export interface DueCalls {
  /** The demo's cards, by name, with their kind. */
  cards: () => { name: string; kind: 'build' | 'review' }[]
  status: (name: string) => TaskStatus
  draft: (name: string) => Promise<unknown>
  fix: (name: string) => Promise<unknown>
  post: (name: string, drafts: string[][]) => Promise<unknown>
}

interface Together {
  id: string
  ids: string[]
}

export class DemoDue {
  private started = new Map<string, Set<string>>()
  private together = new Map<string, Together>()
  private fixing = new Map<string, string>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private calls: DueCalls) {}

  /** Starts looking, once. */
  watch() {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), DUE_MS)
    this.timer.unref?.()
  }

  /** Comment on all clear defects: saved, waiting for its comments to be drafted. */
  intent(card: string, body: IntentBody): IntentAnswer | null {
    const ids = body.args?.together
    if (body.kind !== 'post.comments' || !Array.isArray(ids)) return null
    this.together.set(card, { id: body.id, ids: ids.map(String) })
    this.watch()
    return { id: body.id, state: 'saved', waits: { res: 'entry', behind: null, what: { code: 'running.comments' } },
      reason: { code: 'wait.entry', fields: { what: 'running.comments' } } }
  }

  cancel(card: string, id: string): IntentAnswer | null {
    if (this.together.get(card)?.id !== id) return null
    this.together.delete(card)
    return { id, state: 'cancelled' }
  }

  /** The card's requests as the owner lists them: the post together while it waits, the fixes while they are made. */
  over(card: string, s: TaskStatus): TaskStatus {
    const t = this.together.get(card)
    const fix = this.fixing.get(card)
    if (!t && !fix) return s
    return { ...s, intents: [...(s.intents ?? []),
      ...(t ? [{ id: t.id, kind: 'post.comments', args: { together: t.ids }, by: 'you', state: 'saved' as const,
        waits: { res: 'entry', behind: null, what: { code: 'running.comments' } }, reason: { code: 'wait.entry', fields: { what: 'running.comments' } } }] : []),
      ...(fix ? [{ id: fix, kind: 'fix.make', args: {}, by: 'you', state: 'running' as const }] : [])] }
  }

  private once(card: string, key: string): boolean {
    const seen = this.started.get(card) ?? new Set<string>()
    this.started.set(card, seen)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }

  tick() {
    for (const c of this.calls.cards()) {
      try {
        this.on(c.name, c.kind)
      } catch {
        // A card being made or deleted: looked at again next time.
      }
    }
  }

  /** One look at a card, as the owner's after each status it builds. */
  check(card: string, kind: 'build' | 'review') {
    try {
      this.on(card, kind)
    } catch {
      // Looked at again next time.
    }
  }

  private on(card: string, kind: 'build' | 'review') {
    const s = this.calls.status(card)
    const t = summarize(s)
    if (t && isDone(t)) return
    if (kind === 'review') {
      const v = reviewView(s)
      // Whatever else runs on the PR: only another drafting holds it (lib/flowintent.py _drafts_due).
      const key = ['comments', 'round'].includes(v.stage) && !runs(s).some((r) => r.command === 'comments') ? draftsDueKey(v) : ''
      if (key && this.once(card, `draft:${key}`)) void this.calls.draft(card).catch(() => {})
      const pick = this.together.get(card)
      if (pick && !drafting(s, v)) {
        const ready = togetherReady(v, pick.ids)
        if (ready) {
          this.together.delete(card)
          if (ready.length) void this.calls.post(card, ready.map((d) => d.ids)).catch(() => {})
        }
      }
      return
    }
    if (!s.findings?.fixes_due || this.fixing.has(card)) return
    const waiting = [...(s.findings.open ?? []).filter((f) => f.pending_fix).map((f) => f.key), ...newChangeFixes(s, null)]
    const key = waiting.sort().join(' ') || 'fixes'
    if (!this.once(card, `fix:${key}`)) return
    const id = `due-fixes-${this.started.get(card)!.size}`
    this.fixing.set(card, id)
    void this.calls.fix(card).catch(() => {}).finally(() => this.fixing.delete(card))
  }
}
