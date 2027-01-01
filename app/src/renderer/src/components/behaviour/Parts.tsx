// The Behaviour view's parts (design.md sections 17 and 18), each a component over src/shared/behaviour.ts's model:
// the status strip, the proof, screens, outputs, how it feels, who can do what and the contracts, risks and what is
// worth raising. Visual rules: design.md section 10 (11/12/13/15 type, 4..32
// spacing, radii 6/10/12, colour only for state).
import { Check, ChevronRight, CircleDashed, CircleX, ShieldCheck } from 'lucide-react'
import { useMemo, useState, type HTMLAttributes, type ReactNode } from 'react'
import { beforeAfter, type DiffLine, type Seg } from '../../../../shared/worddiff'
import {
  behaviourRef,
  CRITERION_LABEL,
  type ChangeKind,
  type ContractCard,
  type ContractPart,
  type Criterion,
  type Facet,
  type InventoryRow,
  type RiskRow
} from '../../../../shared/behaviour'
import { useDisplay } from '../../names'
import { Badge, type Tone } from '../../ui/badge'
import { cn } from '../../ui/cn'
import { Askable, rowAttrs } from './context'
import { Trailing } from './slots'
import { facetRank, facetSummary } from './Facets'
import { WhyNot } from './WhyNot'
import { Inline, langOf, Md } from './Md'
import { Pane, Panes, SideToggle } from '../Exchange'
import type { HttpSide } from '../../../../shared/exchange'

// ------------------------------------------------------------------------------------------------ layout

/** One of the four questions (or Risks, Worth raising): its title, its one-line answer, then its parts. */
export function Question({ id, title, meta, answer, children, testid, className }: { id: string; title: string; meta?: ReactNode; answer?: ReactNode; children: ReactNode; testid?: string; className?: string }) {
  const { displayText } = useDisplay()
  return (
    <section id={`b-${id}`} data-part={title} data-testid={testid ?? `q-${id}`} className={cn('mt-8 scroll-mt-14 first:mt-6', className)}>
      <h2 className="m-0 text-[15px] font-semibold">
        {title}
        {meta && <span className="font-normal text-muted" data-testid="meta"> · {meta}</span>}
      </h2>
      {answer && <p className="m-0 mt-1 text-[13px] text-muted" data-testid="answer">{typeof answer === 'string' ? displayText(answer) : answer}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

/** A labelled part inside a question. */
export function Part({ label, right, children, className, testid, attrs }: { label?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; testid?: string; attrs?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined> }) {
  return (
    <div className={cn('mt-6 first:mt-0', className)} data-testid={testid} {...attrs}>
      {(label || right) && (
        <div className="mb-2 flex min-h-5 items-center gap-2">
          {label && <h3 className="m-0 text-[12px] font-medium text-muted">{label}</h3>}
          <span className="flex-1" />
          {right}
        </div>
      )}
      {children}
    </div>
  )
}

const KIND_TONE: Record<ChangeKind, Tone> = { new: 'ready', changed: 'needs', removed: 'failed', same: 'neutral' }
const KIND_LABEL: Record<ChangeKind, string> = { new: 'New', changed: 'Changed', removed: 'Removed', same: 'Kept' }

export function KindBadge({ kind }: { kind: ChangeKind }) {
  return <Badge tone={KIND_TONE[kind]} className="flex-none" data-testid={`kind-${kind}`}>{KIND_LABEL[kind]}</Badge>
}

function Panel({ children, className, testid, attrs }: { children: ReactNode; className?: string; testid?: string; attrs?: Record<string, string> }) {
  return <div className={cn('rounded-[10px] border border-border bg-surface', className)} data-testid={testid} {...attrs}>{children}</div>
}

// ------------------------------------------------------------------------------------------------ what changes

// ------------------------------------------------------------------------------------------------ proof

const CRIT_ICON: Record<Criterion['status'], ReactNode> = {
  proven: <Check className="size-3.5 text-ready" aria-hidden />,
  partly: <CircleDashed className="size-3.5 text-needs" aria-hidden />,
  stale: <CircleDashed className="size-3.5 text-needs" aria-hidden />,
  failed: <CircleX className="size-3.5 text-failed" aria-hidden />,
  untested: <CircleDashed className="size-3.5 text-faint" aria-hidden />,
  planned: <span className="mt-[5px] inline-block size-1.5 rounded-full bg-faint" aria-hidden />
}

/** A row's chips, wrapping onto more lines rather than squeezing the row's words. */
const WRAP_CHIPS = 'max-w-full flex-wrap [&>*]:max-w-full [&>*]:flex-wrap'

/** The plan's acceptance criteria, ticked off where the test scenarios they name passed. */
function CriterionRow({ c }: { c: Criterion }) {
  const b = behaviourRef('criterion', c.question ?? 'behaves', c.text, c.id)
  return (
    <>
      <Askable about={b} quote={() => ({ text: c.text, where: 'Behaviors' })} attrs={{ 'data-testid': 'criterion', 'data-status': c.status }}
        className="flex min-h-8 flex-wrap items-start gap-x-2.5 gap-y-1 py-1.5 pr-[var(--ask-gutter,4rem)] text-[13px] [&>div.absolute]:top-0.5">
        <span className="mt-[3px] flex size-3.5 flex-none items-start justify-center" title={CRITERION_LABEL[c.status]}>{CRIT_ICON[c.status]}</span>
        {/* The statement keeps 240 px at least; the chips wrap under it when the row is narrower than both. */}
        <span className="min-w-0 flex-1 basis-60" data-statement><Inline text={c.text} /></span>
        {/* The status is the record's chip; the icon's tooltip says it where there is none. */}
        <Trailing b={b} className={cn('ml-auto justify-end', WRAP_CHIPS)} />
      </Askable>
      <WhyNot b={b} className="mb-1.5 pl-6" />
      {c.facets?.length ? <Facets items={c.facets} /> : null}
    </>
  )
}

const FACET_LABEL: Record<string, string> = {
  screens: 'Screen', states: 'State', waits: 'Wait', copy: 'Wording', outputs: 'Output', existing_users: 'Existing users',
  journeys: 'Journey', rules: 'Rule', contracts: 'Contract', routes: 'Route', schema: 'Database', migrations: 'Migration',
  backfills: 'Backfill', json_keys: 'JSON key', also: 'Underneath'
}
/**
 * A criterion's facets (one behaviour per fact): the screens, states, waits and copy that show it, folded under its
 * row rather than listed as behaviours of their own. Each keeps its own chips, only what the criterion's do not say.
 */
function Facets({ items }: { items: Facet[] }) {
  const [open, setOpen] = useState(false)
  const sorted = [...items].sort((a, b) => facetRank(a.kind) - facetRank(b.kind))
  return (
    <div className="mb-1.5 pl-6" data-testid="facets">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="facets-toggle"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        Seen in {facetSummary(items)}
      </button>
      {open && (
        <div className="mt-1 border-l border-border pl-3">
          {sorted.map((f) => (
            <Askable key={f.ref.id} about={f.ref} quote={() => ({ text: f.ref.statement, where: 'Behaviors' })} attrs={{ 'data-testid': 'facet', 'data-kind': f.kind }}
              className="flex min-h-7 flex-wrap items-start gap-x-2.5 gap-y-1 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
              <span className="w-24 flex-none text-muted">{FACET_LABEL[f.kind] ?? f.kind}</span>
              <span className="min-w-0 flex-1 basis-60" data-statement><Inline text={f.ref.statement} /></span>
              <Trailing b={f.ref} className={cn('ml-auto justify-end', WRAP_CHIPS)} />
            </Askable>
          ))}
        </div>
      )}
    </div>
  )
}

export function Criteria({ items }: { items: Criterion[] }) {
  return <div>{items.map((c, i) => <CriterionRow key={c.id ?? i} c={c} />)}</div>
}

// ------------------------------------------------------------------------------------------------ how it looks

// ------------------------------------------------------------------------------------------------ how it feels

// ------------------------------------------------------------------------------------------------ rules

/** Every client-facing thing that is new, changed or removed; public contracts first. */
export function Inventory({ rows }: { rows: InventoryRow[] }) {
  return (
    <Askable quote={() => ({ text: rows.map((r) => `${r.surface}: ${r.change} (why: ${r.why}; who: ${r.who})`).join('\n'), where: 'Inventory' })}>
      <Panel className="divide-y divide-border" testid="inventory">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[72px_1.1fr_1fr] gap-3 px-4 py-2.5 narrow:grid-cols-[72px_1fr]" {...rowAttrs(behaviourRef('inventory', 'rules', r.surface, r.id))}>
            <div className="pt-px"><KindBadge kind={r.kind} /></div>
            <div className="min-w-0">
              <div className="flex items-start gap-2">
                <div className={cn('min-w-0 flex-1 text-[13px] font-medium', r.public && 'font-mono text-[12px]')}><Inline text={r.surface.replace(/`/g, '')} /></div>
                <Trailing b={behaviourRef('inventory', 'rules', r.surface, r.id)} />
              </div>
              <div className="mt-0.5 text-[12px] text-muted"><Inline text={r.change.replace(/^(new|changed values?|changed|removed)\s*:\s*/i, '')} /></div>
            </div>
            <div className="text-[12px] narrow:col-start-2">
              {r.why && <div><span className="text-muted">Why </span><Inline text={r.why} /></div>}
              {r.who && <div className="mt-0.5"><span className="text-muted">Who </span><Inline text={r.who} /></div>}
            </div>
          </div>
        ))}
      </Panel>
    </Askable>
  )
}

/** One side of a before and after: every line wraps (a change at the end of a long line is never behind a sideways
 * scroll), the words that differ are marked, and a comment at a line's end (a condition: "# only with --force") is a
 * line of its own (shared/worddiff.ts). */
function DiffColumn({ label, lines, tone, mono = true, testid }: { label: string; lines: DiffLine[]; tone: 'del' | 'add'; mono?: boolean; testid?: string }) {
  const mark = tone === 'add' ? 'diff-add-word' : 'diff-del-word'
  const runs = (segs: Seg[]) => segs.map((g, i) => (g.on ? <mark key={i} className={mark} data-testid="diff-word">{g.text}</mark> : <span key={i}>{g.text}</span>))
  return (
    <div className="min-w-0" data-testid={testid}>
      <div className="mb-1 text-[11px] font-medium text-muted">{label}</div>
      <div className={cn('m-0 rounded-[10px] border border-border bg-surface-2/50 py-2 leading-5', mono ? 'font-mono text-[12px]' : 'text-[13px]')} data-testid="diff-box">
        {lines.map((l, i) => (
          <div key={i} className={cn('px-3 whitespace-pre-wrap [overflow-wrap:anywhere]', l.changed && (tone === 'add' ? 'diff-add' : 'diff-del'))} data-testid="diff-line" data-changed={l.changed || undefined}>
            {l.code.length ? runs(l.code) : l.comment ? null : ' '}
            {l.comment && <span className="block pl-3 text-muted" data-testid="diff-comment">{runs(l.comment)}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Before and after side by side (stacked when narrow), every difference marked to the word. `mono`: code, a request
 * or a command; otherwise words, as a row's before and now. */
export function BeforeAfter({ before, after, mono = true, labels = ['Before', 'After'], className }: { before: string; after: string; mono?: boolean; labels?: [string, string]; className?: string }) {
  const d = useMemo(() => beforeAfter(before, after), [before, after])
  return (
    <div className={cn('grid grid-cols-2 gap-3 narrow:grid-cols-1', className)} data-testid="contract-diff">
      <DiffColumn label={labels[0]} tone="del" lines={d.before} mono={mono} testid="diff-before" />
      <DiffColumn label={labels[1]} tone="add" lines={d.after} mono={mono} testid="diff-after" />
    </div>
  )
}

/** What "its nearest sibling" is, in plain words: the existing one most like it, with every difference listed. */
const SIBLING_LABEL = 'Compared with the most similar one that already exists'

const REQUEST = /^request\b/i
const RESPONSE = /^(response|returns|output)\b/i
const whole = (code: string): HttpSide => ({ head: '', headers: [], body: code })

/** A contract's request beside its response (stacked when narrow), as an API call's are (Exchange.tsx); with `other`,
 * the other side's parts, the words that differ marked. Its other parts (errors written as code, a block with no
 * label) follow as they are. */
function ContractParts({ parts, other, tone }: { parts: ContractPart[]; other?: ContractPart[] | null; tone?: 'add' | 'del' }) {
  const req = parts.find((p) => p.label && REQUEST.test(p.label))
  const res = parts.find((p) => p.label && RESPONSE.test(p.label))
  const rest = parts.filter((p) => p !== req && p !== res)
  const against = (re: RegExp) => (other ? other.find((o) => o.label && re.test(o.label))?.code ?? '' : null)
  const reqPane = req && <Pane label={req.label} side={whole(req.code)} language={langOf(req.lang)} against={against(REQUEST)} tone={tone} testid="contract-request" />
  const resPane = res && <Pane label={res.label} side={whole(res.code)} language={langOf(res.lang)} against={against(RESPONSE)} tone={tone} testid="contract-response" />
  return (
    <>
      {reqPane && resPane ? <Panes>{reqPane}{resPane}</Panes> : reqPane || resPane}
      {rest.map((p, i) => <div key={i} className="mt-2 first:mt-0"><Pane label={p.label ?? ''} side={whole(p.code)} language={langOf(p.lang)} testid="contract-part" /></div>)}
    </>
  )
}

/** What a contract says when it is open: who can call it, its request beside its response (a changed one's Before or
 * After, the words that differ marked), its errors, the fields by role, its nearest sibling and its notes. */
function ContractBody({ c, side }: { c: ContractCard; side: 'before' | 'after' }) {
  const changed = Boolean(c.before && c.after)
  const then = side === 'before'
  return (
    <>
      {c.who && <p className="m-0 mb-3 flex items-start gap-1.5 text-[12px]"><ShieldCheck className="mt-0.5 size-3.5 flex-none text-muted" aria-hidden /><span><Inline text={c.who.replace(/^who can call it:\s*/i, '')} /></span></p>}
      {changed && c.beforeParts && c.parts.length
        ? <ContractParts parts={then ? c.beforeParts : c.parts} other={then ? c.parts : c.beforeParts} tone={then ? 'del' : 'add'} />
        : changed
          ? <Pane label={then ? 'Before' : 'After'} side={whole(then ? c.before! : c.after!)} against={then ? c.after : c.before} tone={then ? 'del' : 'add'} language={null} testid="contract-shape" />
          : <ContractParts parts={c.parts} />}
      {c.errors.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-medium text-muted">Errors</div>
          {c.errors.map((e, i) => (
            <div key={i} className="flex items-baseline gap-2 py-0.5 text-[12px]">
              <span className="w-10 flex-none font-mono font-medium">{e.status}</span><span>{e.when}</span>
            </div>
          ))}
        </div>
      )}
      {c.byRole.length > 0 && (
        <div className="mt-3 text-[12px]">
          <div className="mb-1 text-[11px] font-medium text-muted">Fields by role</div>
          {c.byRole.map((f, i) => <div key={i}><span className="font-mono">{f.field}</span> <span className="text-muted">only for</span> {f.roles}</div>)}
        </div>
      )}
      {c.nearest && (
        <div className="mt-3 rounded-[10px] bg-surface-2/60 px-3 py-2.5" data-testid="sibling">
          <div className="text-[11px] font-medium text-muted">{SIBLING_LABEL}</div>
          <div className="mt-0.5 font-mono text-[12px]">{c.nearest.name}</div>
          {c.nearest.shape && <div className="mt-0.5 font-mono text-[11px] text-muted">{c.nearest.shape}</div>}
          <ul className="m-0 mt-2 list-none p-0">
            {c.nearest.differences.map((d, i) => (
              <li key={i} className="mt-1 flex items-start gap-2 text-[12px]" data-testid="difference">
                <span className="mt-[6px] size-1.5 flex-none rounded-full bg-needs" aria-hidden /><span><Inline text={d} /></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {c.sibling && (
        <div className="mt-3 overflow-x-auto rounded-[10px] border border-border" data-testid="sibling">
          <div className="bg-surface-2/60 px-3 pt-1.5 text-[11px] font-medium text-muted">{SIBLING_LABEL}</div>
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="bg-surface-2/60"><th className="px-3 py-1.5 text-left font-medium text-muted" />{c.sibling.items.map((x, i) => <th key={i} className="px-3 py-1.5 text-left font-medium text-muted"><Inline text={x} /></th>)}</tr>
            </thead>
            <tbody>
              {c.sibling.aspects.map((a, i) => (
                <tr key={i} className={cn('border-t border-border', a.differs && 'bg-needs-soft')} data-testid={a.differs ? 'difference' : undefined}>
                  <td className="px-3 py-1.5 text-muted">{a.name}</td>
                  {a.values.map((v, j) => <td key={j} className={cn('px-3 py-1.5', a.differs && j === 0 && 'font-medium')}><Inline text={v} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {c.notes && <Md text={c.notes} where={c.title} className="mt-2" />}
    </>
  )
}

/** A contract as the row asked about, wherever it shows: what is asked and changed there is its one conversation's. */
export const contractRef = (c: ContractCard) => behaviourRef('contract', 'rules', c.title, c.id)

/**
 * One contract: a line by default, its method and path and what it has (its errors); opened, its body (ContractBody). A
 * changed contract has Before and After as a toggle over the same view. `inRow`: shown in a row whose own line already
 * says its kind, its name and its chips, and opens and folds it (an API route's, a contract's on How it's built), so it
 * is the body alone, with the toggle over it when it changed: nothing the row says is said twice.
 */
export function ContractView({ c, inRow = false }: { c: ContractCard; inRow?: boolean }) {
  const b = contractRef(c)
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<'before' | 'after'>('after')
  const changed = Boolean(c.before && c.after)
  const meta = [c.errors.length ? `${c.errors.length} ${c.errors.length === 1 ? 'error' : 'errors'}` : '', c.nearest || c.sibling ? 'beside the most similar one' : ''].filter(Boolean).join(' · ')
  const quote = () => ({ text: [c.title, ...c.parts.map((p) => `${p.label ?? ''}\n${p.code}`), c.before && `Before:\n${c.before}`, c.after && `After:\n${c.after}`].filter(Boolean).join('\n\n'), where: 'Contracts' })
  if (inRow) {
    return (
      <Askable about={b} quote={quote} className="pl-5 pr-[var(--ask-gutter,5rem)]" attrs={{ 'data-testid': 'contract', 'data-open': 'true', 'data-side': side, 'data-in-row': 'true' }}>
        {changed && <SideToggle side={side} onSide={setSide} className="mb-2 w-fit" />}
        <div data-testid="contract-body"><ContractBody c={c} side={side} /></div>
      </Askable>
    )
  }
  return (
    <Askable about={b} quote={quote}>
      <Panel className="contract overflow-hidden" testid="contract" attrs={{ 'data-open': open ? 'true' : 'false', 'data-side': side }}>
        {/* Its chips end where Ask (and Raise, on a review) begin: the card's gutter, never a fixed one under Raise. */}
        <div className={cn('flex items-center gap-2 py-1.5 pr-[var(--ask-gutter,5rem)] pl-2', open && 'border-b border-border')}>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="contract-open"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md p-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
            <ChevronRight className={cn('size-3.5 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
            <KindBadge kind={c.kind} />
            {c.method && <span className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium">{c.method}</span>}
            <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{c.path ?? c.title.replace(/^(new|changed|removed)\s*:\s*/i, '').replace(/`/g, '')}</span>
            {meta && <span className="flex-none text-[12px] text-muted" data-testid="contract-meta">{meta}</span>}
          </button>
          {changed && <SideToggle side={side} onSide={setSide} />}
          <Trailing b={b} />
        </div>
        {open && <div className="px-4 py-3" data-testid="contract-body"><ContractBody c={c} side={side} /></div>}
      </Panel>
    </Askable>
  )
}

// ------------------------------------------------------------------------------------------------ risks and raising

export function RiskRows({ rows }: { rows: RiskRow[] }) {
  return (
    <Panel className="divide-y divide-border" testid="risks">
      {rows.map((r, i) => (
        <Askable key={i} quote={() => ({ text: `Risk: ${r.risk} (${r.level}). ${r.what}`, where: 'Risks' })} className="px-4 py-3">
          <div className="flex items-start gap-2 pr-[var(--ask-gutter,4rem)]">
            <Badge tone={r.tone === 'needs' ? 'needs' : 'neutral'} className="flex-none">{r.level.replace(/\*/g, '')}</Badge>
            <div className="min-w-0 flex-1 text-[13px] font-medium"><Inline text={r.risk} /></div>
          </div>
          <div className="mt-1 text-[13px]"><Inline text={r.what} /></div>
        </Askable>
      ))}
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ the page against the code

/** A part the check (on Code review's tool) could not go over: say so where it is read. */
export function Unchecked() {
  return <p className="m-0 mb-2 text-[12px] text-needs" data-testid="unchecked">This part could not be checked against the code. Treat its claims with care.</p>
}
