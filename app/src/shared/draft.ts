// The record drafted from a conversation (design.md section 19, skills/draft-record): POST
// /api/tasks/<task>/record/draft reads one of the card's conversations and proposes what it settled - a decision, a
// finding on a review card, evidence that a behaviour holds - each quoting the person's own words. The person confirms
// one in a click; it is then recorded through the record's own routes (POST /api/decisions, /api/evidence), so it is
// checked for conflicts as ever. A finding joins the review's findings as the person's own (POST …/comment-drafts, own).
import { conversationName, decisionRequest, type DecisionRequest, type EvidenceRequest, type EvidenceResult, type Question } from './record'
import type { OwnFinding } from './types'

export interface ProposalFrom {
  /** The transcript it came from (thread-<session>), or null for words typed into Record a decision. */
  conversation: string | null
  turn: number | null
  quote: string | null
}

export interface DecisionProposal {
  id: string
  kind: 'decision'
  question: string
  chosen: string
  why: string
  alternatives: string[]
  about: string[]
  settles: Question | null
  supersedes: string | null
  quote: string | null
  from: ProposalFrom
  /** Alike something the person already decided on the card, adding to it (lib/flowcarry.py draft_standing): that
   * answer, said beside it ("You decided this already: …"). A plain repeat is never shown. */
  decided?: string | null
}

export interface FindingProposal {
  id: string
  kind: 'finding'
  title: string
  detail: string
  where: string | null
  severity: 'high' | 'medium' | 'low'
  quote: string | null
  from: ProposalFrom
  decided?: string | null
}

export interface EvidenceProposal {
  id: string
  kind: 'evidence'
  about: string[]
  shows: string
  source: string | null
  result: EvidenceResult
}

/** Something in the chat worth putting on the pull request, drafted for the person to edit and Add (design.md section
 * 25). Nothing goes to GitHub until Flow opens the PR or pushes to it. */
export interface PullRequestProposal {
  id: string
  kind: 'pull_request'
  where: 'comment' | 'description'
  body: string
  why: string
}

/** A message in the discussion that changes the approved plan: Reopen the plan, or Just discuss. */
export interface PlanChangeProposal {
  id: string
  kind: 'plan_change'
  summary: string
  /** The person's own words that change it, sent to the plan's conversation when it is reopened. */
  quote: string | null
}

/** The person asked to bring the change up to date with its base branch ("update this against main"): Flow's own
 * step, offered in one click (design.md section 36). */
export interface UpdateBaseProposal {
  id: string
  kind: 'update_base'
  /** The person's own words that asked for it. */
  quote: string | null
}

export type Proposal = DecisionProposal | FindingProposal | EvidenceProposal | PullRequestProposal | PlanChangeProposal | UpdateBaseProposal
/** The proposals the change's chat shows itself, never in the record's views. */
export type ChatProposal = PullRequestProposal | PlanChangeProposal | UpdateBaseProposal
export const isChatProposal = (p: Proposal): p is ChatProposal => p.kind === 'pull_request' || p.kind === 'plan_change' || p.kind === 'update_base'

export interface Draft {
  proposals: Proposal[]
  /** The newest turn the draft read: after Not now, the next suggestion waits for a newer one. */
  fromTurn: number
  conversation: string | null
}

/** What to draft from: a conversation, the person's own words, a change to a proposal, or something they saw. */
export interface DraftAsk {
  session: string
  /** Words typed into Record a decision ("Say what was decided"). */
  said?: string
  /** A one-line change to `proposal` ("make it 30 days"). */
  hint?: string
  proposal?: Proposal
  /** Add as evidence: the thing seen, in words, and where it came from (mock:<name>, screenshot). */
  item?: { observed: string; source: string | null }
  /** What was proposed in this conversation and not answered yet: kept by flow, so it survives leaving the change. */
  pending?: boolean
  /** The person answered a kept proposal (its id): it is not proposed again. */
  answered?: string
  answer?: 'accepted' | 'dismissed'
}

type Raw = Record<string, unknown>
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const texts = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : typeof v === 'string' && v.trim() ? [v.trim()] : [])
const QUESTIONS: Question[] = ['behaves', 'looks', 'feels', 'rules']

function fromOf(p: Raw): ProposalFrom {
  const f = (p.from ?? {}) as Raw
  const turn = typeof f.turn === 'number' ? f.turn : typeof p.turn === 'number' ? p.turn : null
  return { conversation: text(f.conversation) || null, turn, quote: text(f.quote) || text(p.quote) || null }
}

/** The engine's `decided` ({answer, question}) as the words beside a proposal, when there is one. */
function decidedOf(p: Raw): { decided?: string } {
  const d = (p.decided ?? null) as Raw | null
  const answer = d && typeof d === 'object' ? text(d.answer) : ''
  return answer ? { decided: answer } : {}
}

/** "You decided this already: Only admins can download exports." */
export const decidedLine = (answer: string): string => `You decided this already: ${answer.replace(/\.?\s*$/, '.')}`

/** One proposal as the engine answers it, or null when it is not one the app can show. */
export function toProposal(v: unknown, n = 1): Proposal | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Raw
  const id = text(p.id) || `p${n}`
  if (p.kind === 'decision') {
    const question = text(p.question)
    const chosen = text(p.chosen)
    if (!question || !chosen) return null
    return { id, kind: 'decision', question, chosen, why: text(p.why), alternatives: texts(p.alternatives), about: texts(p.about),
      settles: QUESTIONS.includes(p.settles as Question) ? (p.settles as Question) : null, supersedes: text(p.supersedes) || null,
      quote: fromOf(p).quote, from: fromOf(p), ...decidedOf(p) }
  }
  if (p.kind === 'finding') {
    const title = text(p.title)
    if (!title) return null
    const severity = p.severity === 'high' || p.severity === 'low' ? p.severity : 'medium'
    return { id, kind: 'finding', title, detail: text(p.detail), where: text(p.where) || null, severity, quote: fromOf(p).quote, from: fromOf(p), ...decidedOf(p) }
  }
  if (p.kind === 'evidence') {
    const about = texts(p.about)
    const shows = text(p.shows)
    if (!about.length || !shows) return null
    const result: EvidenceResult = p.result === 'holds' || p.result === 'fails' || p.result === 'unsure' ? p.result
      : p.holds === true ? 'holds' : p.holds === false ? 'fails' : 'unsure'
    return { id, kind: 'evidence', about, shows, source: text(p.source) || null, result }
  }
  if (p.kind === 'pull_request') {
    const body = typeof p.body === 'string' ? p.body.trim() : ''
    if (!body) return null
    return { id, kind: 'pull_request', where: p.where === 'description' ? 'description' : 'comment', body, why: text(p.why) }
  }
  if (p.kind === 'plan_change') {
    const summary = text(p.summary)
    if (!summary) return null
    return { id, kind: 'plan_change', summary, quote: fromOf(p).quote }
  }
  if (p.kind === 'update_base') return { id, kind: 'update_base', quote: fromOf(p).quote }
  return null
}

/** The engine's answer ({proposals, from_turn, conversation}) as the app shows it. */
export function toDraft(v: unknown): Draft {
  const r = (v && typeof v === 'object' ? v : {}) as Raw
  const list = Array.isArray(r.proposals) ? r.proposals : []
  return {
    proposals: list.map((p, i) => toProposal(p, i + 1)).filter((p): p is Proposal => p !== null),
    fromTurn: typeof r.from_turn === 'number' ? r.from_turn : 0,
    conversation: text(r.conversation) || null
  }
}

/**
 * A decision proposal as POST /api/decisions takes it: what the person confirmed, with the behaviours the
 * conversation was about (`about`), and the decision it settles when it settles a conflict (`supersedes`).
 */
export function proposalDecision(task: string, session: string, p: DecisionProposal, extra: { about?: string[]; settles?: Question | null; supersedes?: string | null } = {}): DecisionRequest | { error: string } {
  const req = decisionRequest({
    task, question: p.question, chosen: p.chosen, why: p.why, options: p.alternatives, settles: p.settles ?? extra.settles ?? null,
    about: [...p.about, ...(extra.about ?? [])], conversation: p.from.conversation ?? conversationName(session), turn: p.from.turn,
    quote: p.from.quote, supersedes: extra.supersedes ?? p.supersedes
  })
  return req
}

/** An evidence proposal as POST /api/evidence takes it. */
export function proposalEvidence(task: string, p: EvidenceProposal, screenshot: string | null = null): EvidenceRequest {
  return { task, proves: [...new Set(p.about)], result: p.result, observed: p.shows, screenshot }
}

/** A finding proposal as a finding of the person's own: its words, and the file and line when it names them. */
export function proposalOwn(p: FindingProposal): OwnFinding {
  const m = p.where ? /^`?([\w./-]+\.[a-z]\w*)(?::(\d+))?`?$/i.exec(p.where.trim()) : null
  const text = `${p.title.replace(/\.$/, '')}.${p.detail ? ` ${p.detail}` : ''}`
  return { text, ...(m ? { file: m[1], line: m[2] ? Number(m[2]) : null } : {}) }
}

/** The suggestion's words: what to record, the thing itself, and why. */
export function proposalLine(p: Proposal, statement: (id: string) => string | null = () => null): { ask: string; main: string; because: string | null } {
  if (p.kind === 'decision') return { ask: p.supersedes ? 'Record this instead?' : 'Record this decision?', main: p.chosen, because: p.why || null }
  if (p.kind === 'finding') return { ask: 'Add this to your findings?', main: p.title, because: p.detail || null }
  if (p.kind === 'pull_request') return { ask: 'Add this to the pull request?', main: p.body, because: p.why || null }
  if (p.kind === 'plan_change') return { ask: 'This changes the plan:', main: p.summary, because: null }
  if (p.kind === 'update_base') return { ask: 'Bring this change up to date with its base branch?', main: p.quote ?? '', because: null }
  const about = p.about.map(statement).find(Boolean)
  const verdict = p.result === 'holds' ? 'holds' : p.result === 'fails' ? 'does not hold' : 'may not hold'
  return { ask: 'Add as evidence?', main: about ? `${about.replace(/\.$/, '')} ${verdict}` : p.shows, because: about ? p.shows : null }
}

/** Not now, per conversation: the turn it was said at, so only a newer turn suggests again. */
export function dismissedKey(task: string, session: string): string {
  return `flow.draftNotNow.${task}.${session}`
}
