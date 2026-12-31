// The app's one way to send a click (design.md "Clicks answer at once"): every request is an intent {id, kind, args}
// (shared/intent.ts). A card's Flow with an owner takes it as one (POST /api/tasks/<card>/intents, lib/flowintent.py),
// and answers done, started, saved (with what it waits for) or not needed. For an older Flow and for the demo data the
// same intent is carried out here by the call the app made before intents (`legacyIntent`), and answered the same way,
// so the renderer has one path whatever it talks to.
//
// The outbox: a request made while Flow can't be reached (the machine away, the service restarting) is kept here, in
// memory, and sent again until it gets through, for OUTBOX_MS; then it is answered failed ("Couldn't reach Flow"), and
// the person's Try again sends it once more. Sending again is safe: the owner answers a repeated id with what it did.
import { toAddress } from '../shared/address'
import { onCard, type IntentAnswer, type IntentBody } from '../shared/intent'
import { isReason } from '../shared/reasons'
import { outcomeOf } from '../shared/retest'
import type { ActionName, ActionOptions, BatchDecision, DecisionChoice } from '../shared/types'
import type { DataSource } from './datasource'
import { ServiceUnavailable } from './datasource'

/** How long a request is kept and sent again while Flow can't be reached. */
export const OUTBOX_MS = 60_000
/** Between tries. */
export const OUTBOX_RETRY_MS = 2_000

type Args = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v))
const list = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(String) : undefined)

/** The Next-panel action an intent's `start.<action>` stands for, as the app's older calls name it. */
const ACTION_OF: Record<string, ActionName> = { 'draft-comments': 'draft', 'post-comments': 'post' }

/** A done answer. */
const done = (id: string, result?: unknown): IntentAnswer => (result === undefined ? { id, state: 'done' } : { id, state: 'done', result })

/** A call an older Flow answers false to (it has no such call yet): the request fails with that reason. */
const known = (id: string, ok: boolean, answer: IntentAnswer): IntentAnswer =>
  (ok === false ? { id, state: 'failed', reason: { code: 'failed.unknown_kind' } } : answer)

/**
 * Carries out an intent with the call the app made before intents, on a Flow without an owner (or the demo data), and
 * answers it as the owner would. A kind the app streams (a chat turn, Fix it, Mark done) is never sent this way: its
 * own streamed call is the request (renderer/src/intent.ts `via`).
 */
export async function legacyIntent(ds: DataSource, card: string, body: IntentBody): Promise<IntentAnswer> {
  const { id, kind } = body
  const a: Args = body.args ?? {}
  if (kind.startsWith('start.')) {
    const action = kind.slice('start.'.length)
    if (action === 'doc') {
      if (!ds.doc) throw new Error('This copy of Flow is too old for that. Update Flow, then try again.')
      await ds.doc(card, Boolean(a.force))
      return { id, state: 'started' }
    }
    const opts: ActionOptions = {
      ...(list(a.only)?.length ? { only: list(a.only) } : {}), ...(list(a.show)?.length ? { show: list(a.show) } : {}),
      ...(a.decision ? { decision: str(a.decision) } : {}), ...(Array.isArray(a.hold) ? { hold: a.hold as number[] } : {}),
      // Finish or Open the PR with the plan's changes not approved (the engine's own `args`, as the owner passes them).
      ...(list(a.args)?.includes('--anyway') ? { anyway: true } : {}), ...(list(a.args)?.length ? { args: list(a.args) } : {})
    }
    await ds.action(card, (ACTION_OF[action] ?? action) as ActionName, opts)
    return { id, state: 'started' }
  }
  const need = <K extends keyof DataSource>(k: K): NonNullable<DataSource[K]> => {
    const f = ds[k]
    if (typeof f !== 'function') throw new Error('This copy of Flow is too old for that. Update Flow, then try again.')
    return (f as (...x: unknown[]) => unknown).bind(ds) as NonNullable<DataSource[K]>
  }
  switch (kind) {
    case 'stop':
      await ds.action(card, 'stop')
      return done(id)
    case 'decide':
      if (Array.isArray(a.batch)) return done(id, await ds.decideBatch(card, a.batch as BatchDecision[]))
      return done(id, await ds.decide(card, str(a.key), a.decision as DecisionChoice, str(a.note)))
    case 'plan.answer':
      return done(id, await need('planAnswer')(card, str(a.id), a.answer as 'change' | 'keep' | 'undo', str(a.text)))
    case 'record.decision':
      return done(id, await need('recordDecision')(a as never))
    case 'record.evidence':
      return done(id, await need('addEvidence')(a as never))
    case 'decision.keep':
      await need('keepChoice')(card, str(a.id), a.key ? str(a.key) : null)
      return done(id)
    case 'address.decide': {
      const { key, ...rest } = a
      return done(id, await need('addressDecide')(card, str(key), rest as never))
    }
    case 'address.undo':
      return done(id, await need('addressUndo')(card, str(a.key)))
    case 'address.redraft':
      return done(id, await need('addressRedraft')(card, str(a.key), str(a.hint)))
    case 'address.push_back':
      return done(id, await need('addressPushBack')(card, str(a.key), str(a.reason)))
    case 'draft.edit':
      await ds.editDraft(card, Number(a.n), str(a.body))
      return done(id)
    case 'finding.picture.drop':
      await need('dropFindingPicture')(card, str(a.point), str(a.picture))
      return done(id)
    case 'step.mark': {
      const { case: c, ...mark } = a
      return known(id, await need('markStep')(card, str(c), mark as never), done(id))
    }
    case 'step.remember':
      return known(id, await need('rememberSetup')(card, str(a.case)), done(id))
    case 'step.unblock': {
      const { case: c, ...unblock } = a
      return known(id, await need('unblockStep')(card, str(c), unblock as never), { id, state: 'started' })
    }
    case 'case.keep':
    case 'case.remove':
      return done(id, await need('cases')(card, { op: kind === 'case.keep' ? 'keep' : 'remove', id: str(a.case) }))
    case 'case.draft':
      return done(id, await need('cases')(card, { op: 'draft', words: str(a.words), ...(a.check_of ? { check_of: str(a.check_of) } : {}),
        ...(a.correct ? { correct: str(a.correct) } : {}) }))
    case 'chat.new':
      return done(id, await need('chatNew')(card, a.title ? str(a.title) : undefined))
    case 'chat.rename':
    case 'chat.close':
    case 'chat.reopen':
      return done(id, await need('chatSet')(card, str(a.chat), kind.slice('chat.'.length) as 'rename' | 'close' | 'reopen', a.title ? str(a.title) : undefined))
    case 'chat.stop':
      await ds.stopTurn(card, str(a.session) as never)
      return done(id)
    case 'chat.card_stop':
      await ds.stopTurn(card, `chat:${str(a.chat)}`)
      return done(id)
    case 'pr.addition':
      return done(id, await need('prAdd')(card, { where: a.where === 'description' ? 'description' : 'comment', body: str(a.body) }))
    case 'pr.addition.drop':
      await need('prDrop')(card, str(a.item))
      return done(id)
    case 'card.title':
      await ds.rename(card, str(a.title))
      return done(id)
    case 'stop.dismiss':
      return done(id, await ds.dismissStop(card, str(a.code)))
    case 'line.first':
      return done(id, await need('lineFirst')(card))
    case 'read.mark':
      return done(id, await need('markRead')(card, str(a.key), a.hash == null ? null : str(a.hash), (a.seen as never) ?? null))
    case 'try.stop':
      return done(id, await need('tryStop')(card, Boolean(a.log)))
    case 'replay.start': {
      const r = await need('replayStart')(card, str(a.scenario))
      if (r.started) return { id, state: 'started' }
      return { id, state: 'failed', error: r.message, reason: r.code ? { code: r.code } : r.reason === 'old' ? { code: 'failed.unknown_kind' } : null }
    }
    case 'replay.stop':
      return done(id, await need('replayStop')(card, Boolean(a.take_over), a.scenario ? str(a.scenario) : undefined))
    case 'test.again': {
      const scenarios = list(a.scenarios) ?? null
      const r = ds.retest ? await ds.retest(card, scenarios) : null
      if (!r) {
        await ds.action(card, 'test', scenarios ? { only: scenarios } : {})
        return { id, state: 'started' }
      }
      const o = outcomeOf(r)
      return o === 'queued' ? { id, state: 'saved', result: r } : o === 'running' ? { id, state: 'not_needed', reason: { code: 'not_needed.running', fields: { what: 'running.test' } }, result: r }
        : { id, state: 'started', result: r }
    }
    case 'test.show':
      await ds.action(card, 'test', { show: list(a.show) ?? [], ...(list(a.only)?.length ? { only: list(a.only) } : {}) })
      return { id, state: 'started' }
    case 'post.replies':
      return done(id, await need('addressPost')(card, (a.replies as never) ?? [], Boolean(a.push)))
    case 'post.comments':
      // A Flow with no call for one comment answers null: the app then asks to post every draft together.
      return done(id, ds.postComments ? await ds.postComments(card, (a.drafts as string[][]) ?? []) : null)
    case 'done.reopen':
      await need('reopen')(card)
      return done(id)
    case 'inbox.hide':
      await need('inboxHide')(card)
      return done(id)
    case 'inbox.start':
      return done(id, await need('inboxStart')(card, a.machine ? str(a.machine) : undefined, list(a.related)))
    case 'inbox.cancel':
      return done(id, await need('inboxCancel')(card))
  }
  return { id, state: 'failed', reason: { code: 'failed.unknown_kind' } }
}

/** A records-only kind's result as the renderer reads it: an address view parsed as the older call parses it. */
export function parsedResult(kind: string, result: unknown): unknown {
  if (result && typeof result === 'object' && (kind === 'address.decide' || kind === 'address.undo' || kind === 'address.redraft' || kind === 'address.push_back'))
    return toAddress(result)
  return result
}

/** A failure that means Flow could not be reached at all, so the request is kept and sent again. */
export function unreachable(e: unknown): boolean {
  if (e instanceof ServiceUnavailable) return true
  const m = String((e as Error)?.message ?? e)
  return /can.t reach flow|isn.t answering|ECONNREFUSED|ECONNRESET|socket hang up|Flow is busy/i.test(m)
}

/** The answer for an error: its reason code when it carries one, else its words. */
export function failedAnswer(id: string, e: unknown): IntentAnswer {
  const m = String((e as Error)?.message ?? e)
  const reason = (e as { reason?: unknown })?.reason
  return isReason(reason) ? { id, state: 'failed', reason: { code: reason, fields: ((e as { fields?: Record<string, unknown> }).fields) ?? {} } }
    : { id, state: 'failed', error: m }
}

/**
 * Sends one intent to the card's Flow: as an intent where its Flow has an owner, else by its older call; kept and sent
 * again while Flow can't be reached, for `windowMs`. Never throws: a failure is an answer.
 */
export async function sendIntent(ds: DataSource, card: string, body: IntentBody,
  o: { windowMs?: number; retryMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<IntentAnswer> {
  const windowMs = o.windowMs ?? OUTBOX_MS
  const retryMs = o.retryMs ?? OUTBOX_RETRY_MS
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const until = Date.now() + windowMs
  for (;;) {
    try {
      // The machine's own requests (the inbox, a new card) have no card owner: their call does them (`card` is the
      // PR's key, which no card's routing knows).
      const viaOwner = ds.intent && onCard(body.kind) ? await ds.intent(card, body) : null
      // The owner answers Flow's raw view; the older call's answer is parsed already (parsing twice loses its fields).
      if (!viaOwner) return await legacyIntent(ds, card, body)
      return viaOwner.result !== undefined ? { ...viaOwner, result: parsedResult(body.kind, viaOwner.result) } : viaOwner
    } catch (e) {
      if (!unreachable(e)) return failedAnswer(body.id, e)
      if (Date.now() + retryMs > until) return { id: body.id, state: 'failed', reason: { code: 'failed.offline' } }
      await sleep(retryMs)
    }
  }
}
