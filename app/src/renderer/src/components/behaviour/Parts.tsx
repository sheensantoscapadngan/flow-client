// The Behaviour view's parts (design.md sections 17 and 18), each a component over src/shared/behaviour.ts's model:
// the status strip, the proof, screens, outputs, how it feels, who can do what and the contracts, risks and what is
// worth raising. Visual rules: design.md section 10 (11/12/13/15 type, 4..32
// spacing, radii 6/10/12, colour only for state).
import { Check, ChevronRight, CircleDashed, CircleX, ExternalLink, ShieldCheck } from 'lucide-react'
import { useMemo, useState, type HTMLAttributes, type ReactNode } from 'react'
import { beforeAfter, type DiffLine, type Seg } from '../../../../shared/worddiff'
import {
  behaviourRef,
  CRITERION_LABEL,
  feelOutcome,
  seconds,
  STATES,
  toQuestion,
  type ChangeKind,
  type ContractCard,
  type Criterion,
  type Facet,
  type Feel,
  type Glance,
  type InventoryRow,
  type Output,
  type ProofScenario,
  type RiskRow,
  type Rules,
  type Screen
} from '../../../../shared/behaviour'
import { appsOf } from '../../../../shared/multi'
import { displayText, nameOf } from '../../../../shared/display'
import { fileUrl } from '../../api'
import { Badge, Dot, type Tone } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Askable, rowAttrs, useBehaviour } from './context'
import { Trailing } from './slots'
import { facetRank, facetSummary, RowFacets } from './Facets'
import { WhyNot } from './WhyNot'
import { Code, Figure, Inline, Md } from './Md'
import { openInPane } from '../BrowserPane'
import { RanAgainst } from '../RepoChips'
import { Shot } from '../../ui/shot'
import { VideoTile } from '../Media'
import { Replay } from '../Replay'
import { Exchanges } from '../Exchange'
import { ShowRow, ShowRows, useMore } from './More'

// ------------------------------------------------------------------------------------------------ layout

/** One of the four questions (or Risks, Worth raising): its title, its one-line answer, then its parts. */
export function Question({ id, title, meta, answer, children, testid, className }: { id: string; title: string; meta?: ReactNode; answer?: ReactNode; children: ReactNode; testid?: string; className?: string }) {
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

const LEVEL_TONE: Record<string, Tone> = { high: 'failed', medium: 'needs', attention: 'needs', low: 'neutral', none: 'neutral' }

/** The status strip: stakes, client surface, platform risk, database. */
export function GlanceStrip({ items }: { items: Glance[] }) {
  if (!items.length) return null
  return (
    // Four across only when the column is wide enough (the browser pane narrows it), whatever the window's width.
    <div className="@container mt-4">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-border bg-border @xl:grid-cols-4" data-testid="glance">
        {items.map((g) => (
          <div key={g.label} className="bg-surface px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
              {g.level && <Dot tone={LEVEL_TONE[g.level] ?? 'neutral'} />}
              {g.label}
            </div>
            <div className="mt-0.5 text-[12px] leading-[1.45]"><Inline text={g.text.replace(/^\p{Ll}/u, (c) => c.toUpperCase())} /></div>
          </div>
        ))}
      </div>
    </div>
  )
}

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
      <Askable about={b} quote={() => ({ text: c.text, where: 'Behaviours' })} attrs={{ 'data-testid': 'criterion', 'data-status': c.status }}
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
            <Askable key={f.ref.id} about={f.ref} quote={() => ({ text: f.ref.statement, where: 'Behaviours' })} attrs={{ 'data-testid': 'facet', 'data-kind': f.kind }}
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

/** One question's behaviours, ticked off by the test pass: the first three, then the rest when asked. */
export function Behaviours({ items }: { items: Criterion[] }) {
  const { shown, more } = useMore(items)
  if (!items.length) return null
  return (
    <div className="mb-4" data-testid="behaviours">
      <div>{shown.map((c, i) => <CriterionRow key={c.id ?? i} c={c} />)}</div>
      {more}
    </div>
  )
}

export function Criteria({ items }: { items: Criterion[] }) {
  return <div>{items.map((c, i) => <CriterionRow key={c.id ?? i} c={c} />)}</div>
}

const RESULT_TONE: Record<string, Tone> = { pass: 'ready', fail: 'failed', 'needs-you': 'needs', untestable: 'neutral' }
const RESULT_LABEL: Record<string, string> = { pass: 'Passed', fail: 'Failed', 'needs-you': 'Needs you', untestable: 'Not testable' }

/** The test pass: one row per scenario with its result; what was done and seen, with the screenshots and video, opens
 * under it (the record's proof, where there is one, is the row's own instead). The first three show. */
export function Proof({ tests }: { tests: ProofScenario[] }) {
  const { shown, more } = useMore(tests)
  return (
    <div data-testid="proof">
      <ShowRows>
        {shown.map((t) => {
          // One result on the row, the test's own (Passed); the chevron and the row open what was done (QA 2026-12-13).
          const b = { ...behaviourRef('scenario', toQuestion(t.question) ?? 'behaves', nameOf(t.name, 'A test'), t.id), ownResult: true }
          return (
            <ShowRow key={t.id} className="scenario" label={<><span className="font-medium">{displayText(t.name ?? 'A test')}</span><RanAgainst apps={appsOf(t.apps)} className="ml-2" /></>} verb={null} attrs={rowAttrs(b)}
              right={<><Trailing b={b} /><Badge tone={RESULT_TONE[t.result ?? ''] ?? 'neutral'} className="flex-none">{RESULT_LABEL[t.result ?? ''] ?? t.result ?? 'Not run'}</Badge></>}>
              <Askable about={b} quote={() => ({ text: `${t.name ?? 'A test'}: did ${t.did ?? ''}; observed ${t.actual ?? ''}`, where: 'Proof' })} className="pl-5">
                {t.expected && <p className="m-0 pr-[var(--ask-gutter,4rem)] text-[12px] text-muted">Proves: {displayText(t.expected)}</p>}
                {(t.did || t.actual) && (
                  <div className="mt-2.5 grid grid-cols-2 gap-3 text-[12px] narrow:grid-cols-1">
                    {t.did && <div><div className="mb-0.5 font-medium text-muted">Done</div>{displayText(t.did)}</div>}
                    {t.actual && <div><div className="mb-0.5 font-medium text-muted">Observed</div>{displayText(t.actual)}</div>}
                  </div>
                )}
                {t.note && <p className="m-0 mt-2 text-[12px] text-muted">{displayText(t.note)}</p>}
                {(t.screenshots.length > 0 || t.video) && <TestMedia t={t} height="h-[120px]" className="mt-3" />}
                {t.exchanges && t.exchanges.length > 0 && <Exchanges items={t.exchanges} className="mt-3" />}
              </Askable>
            </ShowRow>
          )
        })}
      </ShowRows>
      {more}
    </div>
  )
}

/**
 * A test's recording and screenshots, the same state on the base commit first, labelled, then what the change shows:
 * the recording a poster with a play mark, and each opening the viewer, where ←/→ go through the rest of them.
 * `max`: how many screenshots of each kind show inline (all are in the viewer); `height`, theirs.
 */
export function TestMedia({ t, max, height = 'h-[96px]', className }: { t: ProofScenario; max?: number; height?: string; className?: string }) {
  const c = useBehaviour()
  const name = t.name ?? ''
  const before = (t.before_screenshots ?? []).map((p) => ({ src: fileUrl(c.task, p), caption: `Before the change: ${name}`, was: true }))
  const after = t.screenshots.map((p) => ({ src: fileUrl(c.task, p), caption: name, was: false }))
  const items = [...(t.video ? [{ src: fileUrl(c.task, t.video), caption: name, video: true }] : []), ...before, ...after]
  const shown = [...before.slice(0, max === undefined ? undefined : Math.min(1, max)), ...after.slice(0, max)]
  return (
    <div className={cn('flex flex-wrap items-start gap-2', className)} data-testid="behaviour-media">
      {t.video && <VideoTile src={fileUrl(c.task, t.video)} label={name} onOpen={() => c.zoom(fileUrl(c.task, t.video!), name, items)} />}
      {/* Play it again in Flow's browser (design.md section 41). */}
      <Replay task={c.task} scenario={t.id} />
      {shown.map((x) => (
        <Shot key={x.src} src={x.src} alt={x.was ? `${name}, before the change` : name} className={cn('block w-auto', height)} before={x.was}
          onOpen={() => c.zoom(x.src, x.caption, items)}>
          {x.was && <span className="absolute left-1 top-1 rounded bg-surface px-1 text-[10px] font-medium text-muted">Before</span>}
        </Shot>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ how it looks

/** "Open in the app": the screen in the card's browser pane, which starts the app first when it is not running. */
function OpenInApp({ path }: { path: string | null }) {
  const c = useBehaviour()
  // A done card's stack is gone: there is no app to open.
  if (c.ended) return null
  return (
    <Button variant="outline" size="sm" onClick={() => openInPane(c.task, path ?? '/')} data-testid="open-in-app"
      title={`Open ${path ?? 'the page'} in the browser pane`}>
      <ExternalLink />Open in the app
    </Button>
  )
}

/** The screens as one row of thumbnails (the after shot); a click enlarges one. */
export function ScreenStrip({ screens, small = false }: { screens: Screen[]; small?: boolean }) {
  const c = useBehaviour()
  const shots = screens.map((s) => ({ s, x: s.shots.find((x) => x.phase === 'after') ?? s.shots[0] })).filter((t) => t.x)
  if (!shots.length) return null
  const urlOf = (src: string) => (/^https?:/.test(src) ? src : fileUrl(c.task, decodeURI(src)))
  // ←/→ in the viewer go along the strip.
  const items = shots.map(({ x }) => ({ src: urlOf(x.src), caption: x.caption }))
  // One or two screens are the whole answer to "how it looks": big enough to read, with their captions whole. Under an
  // opened behaviour (`small`), thumbnails that enlarge on a click.
  const big = shots.length <= 2 && !small
  return (
    <div className={cn('mb-3 pb-1', big ? 'grid grid-cols-2 gap-4 narrow:grid-cols-1' : 'flex gap-3 overflow-x-auto')} data-testid="screen-strip" data-big={big ? '' : undefined}>
      {shots.map(({ s, x }, i) => {
        const url = urlOf(x.src)
        return (
        <button key={i} type="button" className={cn('cursor-zoom-in p-0 text-left', big ? 'min-w-0' : 'w-[160px] flex-none')} onClick={() => c.zoom(url, x.caption, items)}
          {...rowAttrs(behaviourRef('screen', 'looks', s.text || x.caption, s.id))}>
          <img src={url} alt={x.caption} loading="lazy" className={cn('block w-full rounded-md border border-border', big ? 'aspect-[16/10] bg-surface-2 object-contain' : 'h-[96px] object-cover object-top')} />
          <span className={cn('mt-1 block text-muted', big ? 'text-[12px] leading-[18px]' : 'line-clamp-1 text-[11px]')}>{x.caption.replace(/^\s*(before|after|now)\s*:\s*/i, '').replace(/^./, (l) => l.toUpperCase())}</span>
        </button>
        )
      })}
    </div>
  )
}

/** Screens by journey, large, before and after side by side. */
export function Screens({ screens }: { screens: Screen[] }) {
  const groups: { journey: string | null; items: Screen[] }[] = []
  for (const s of screens) {
    const last = groups[groups.length - 1]
    if (last && last.journey === s.journey) last.items.push(s)
    else groups.push({ journey: s.journey, items: [s] })
  }
  return (
    <div data-testid="screens">
      {groups.map((g, gi) => (
        <div key={gi} className="mt-6 first:mt-0">
          {g.journey && <div className="mb-2 text-[13px] font-semibold">{g.journey}</div>}
          {g.items.map((s, i) => <ScreenView key={i} s={s} where={g.journey ?? 'Screens'} />)}
        </div>
      ))}
    </div>
  )
}

function ScreenView({ s, where }: { s: Screen; where: string }) {
  const before = s.shots.find((x) => x.phase === 'before')
  const after = s.shots.find((x) => x.phase === 'after')
  const pair = before && after
  const rest = pair ? s.shots.filter((x) => x !== before && x !== after) : s.shots
  const b = behaviourRef('screen', 'looks', s.text || s.shots[0]?.caption || where, s.id)
  return (
    <Askable about={b} quote={() => ({ text: (s.text || '') + s.shots.map((x) => `\n[screenshot: ${x.caption}]`).join(''), where })} className="screen mb-5">
      {s.text && <div className="pr-[var(--ask-gutter,4rem)]"><Md text={s.text} where={where} /></div>}
      {pair && (
        <div className="mt-2 grid grid-cols-2 gap-3 narrow:grid-cols-1" data-testid="before-after">
          {[before, after].map((x, i) => (
            <div key={i}>
              <div className="mb-1 text-[11px] font-medium text-muted">{i ? 'After' : 'Before'}</div>
              <Figure src={x.src} caption={x.caption.replace(/^\s*(before|after|now)\s*:\s*/i, '')} className="my-0" />
            </div>
          ))}
        </div>
      )}
      {rest.map((x, i) => <Figure key={i} src={x.src} caption={x.caption} />)}
      {(s.shots.length > 0 || s.states.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {s.states.map((st) => <span key={st} className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">{st}</span>)}
          <span className="flex-1" />
          <Trailing b={b} />
          {s.shots.length > 0 && <OpenInApp path={s.path} />}
        </div>
      )}
    </Askable>
  )
}

/** Emails, notifications and payloads, as they will appear. */
export function Outputs({ items }: { items: Output[] }) {
  return (
    <div data-testid="outputs">
      {items.map((o, i) => {
        const b = behaviourRef('output', 'looks', o.label ?? o.code.slice(0, 80), o.id)
        return (
          <ShowRow key={i} label={displayText(o.label ?? 'An output')} verb="Show it" attrs={rowAttrs(b)} right={<Trailing b={b} />}>
            <Askable about={b} quote={() => ({ text: o.code, where: o.label ?? 'Outputs' })}>
              <Panel className="overflow-hidden">
                <pre className={cn('m-0 overflow-x-auto px-4 py-3 pr-[var(--ask-gutter,4rem)] text-[13px] leading-[1.6] whitespace-pre-wrap', o.lang === 'text' || !o.lang ? 'font-sans' : 'font-mono text-[12px]')}>{o.code}</pre>
              </Panel>
            </Askable>
          </ShowRow>
        )
      })}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ how it feels

/** "2, with videos" */
function journeysLine(js: Feel['journeys']): string {
  const videos = js.filter((j) => j.video).length
  return `${js.length}${videos ? `, ${videos === js.length ? 'each' : videos} with a video` : ''}`
}

/** "3 steps, the slowest 3.6 s", and how many came from a test that did not pass or was staged ("1 failed in testing"). */
function waitsLine(waits: Feel['waits']): string {
  // The slowest of the steps that worked: a failed step's time says nothing about how it feels.
  const slowest = Math.max(0, ...waits.filter((w) => !w.result).map((w) => w.ms ?? 0))
  const off = waits.filter((w) => w.result).length
  const staged = waits.filter((w) => !w.result && w.standsIn).length
  return `${waits.length} step${waits.length === 1 ? '' : 's'}${slowest ? `, the slowest ${seconds(slowest)}` : ''}` +
    (off ? `, ${off} from a test that did not pass` : '') + (staged ? `, ${staged} staged` : '')
}

/** A Feel row's test outcome, when it did not pass or was staged: a badge, and the condition its setup stood in for. */
function OutcomeBadge({ o }: { o: NonNullable<ReturnType<typeof feelOutcome>> }) {
  return <Badge tone={o.tone} className="flex-none" data-testid="feel-outcome">{o.label}</Badge>
}

function StandsIn({ o }: { o: ReturnType<typeof feelOutcome> }) {
  return o?.standsIn ? <div className="text-[12px] text-muted" data-testid="feel-stands-in">Set up to stand in for {displayText(o.standsIn)}</div> : null
}

/** The test scenario's name, for a scenario id the walkthrough names ("T2"); null when there is none. */
const scenarioName = (tests: ProofScenario[], id: string | null | undefined) => (id ? tests.find((t) => t.id === id)?.name ?? null : null)

/** One line above a kind of capture: what it holds ("7 steps, the slowest 3.6 s"). */
function Lead({ children }: { children: ReactNode }) {
  return <p className="m-0 mb-2 text-[12px] text-muted" data-testid="captured-lead">{children}</p>
}

/** How long things take: each step a person or client waited on, the slow ones marked. */
export function Waits({ f, tests }: { f: Feel; tests: ProofScenario[] }) {
  return (
    <div data-testid="waits">
      <Lead>{waitsLine(f.waits)}</Lead>
      <Panel className="divide-y divide-border">
        {f.waits.map((w, i) => {
          // A step whose test failed, waits on the person or was staged never reads as one that worked.
          const o = feelOutcome(w)
          return (
            <div key={i} className="flex items-start gap-3 px-4 py-2.5 text-[13px]" {...rowAttrs(behaviourRef('wait', 'feels', w.step, w.id))}
              data-outcome={o ? w.result ?? 'staged' : undefined}
              title={scenarioName(tests, w.scenario) ? `Timed in “${scenarioName(tests, w.scenario)}”` : undefined}>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{displayText(w.step)}</div>
                {w.shows && <div className="text-[12px] text-muted">{w.result ? 'The test saw: ' : ''}{displayText(w.shows)}</div>}
                <StandsIn o={o} />
              </div>
              <Trailing b={behaviourRef('wait', 'feels', w.step, w.id)} />
              {o && <OutcomeBadge o={o} />}
              {w.slow && !w.result && <Badge tone="needs" className="flex-none">Noticeable</Badge>}
              <div className={cn('w-16 flex-none text-right tabular-nums', w.result && 'text-muted')}>{seconds(w.ms)}</div>
            </div>
          )
        })}
      </Panel>
    </div>
  )
}

/** The states it was met in (waiting, failing, empty, not allowed, and any other), and the ones testing never met. */
function statesOf(f: Feel) {
  const met = new Map<string, Feel['states'][number]>()
  for (const s of f.states) if (!met.has(s.state) || (!met.get(s.state)!.scenario && s.scenario)) met.set(s.state, s)
  const extra = [...met.keys()].filter((s) => !(STATES as readonly string[]).includes(s))
  const states = [...STATES, ...extra]
  return { met, states, seen: states.filter((st) => met.get(st)?.scenario).length }
}

/** How many states the walkthrough names, for the switch's count. */
export const statesMet = (f: Feel) => statesOf(f).met.size

/** What the user sees when it waits, fails, is empty, or is not allowed: each one met in testing, or not. */
export function States({ f, tests }: { f: Feel; tests: ProofScenario[] }) {
  const { met, states, seen } = statesOf(f)
  return (
    <div data-testid="states">
      <Lead>When it waits, fails, is empty, or is not allowed: {seen} of {states.length} seen in testing</Lead>
      <div className="grid grid-cols-2 gap-2 narrow:grid-cols-1">
        {states.map((st) => {
          const s = met.get(st)
          const where = scenarioName(tests, s?.scenario)
          const b = behaviourRef('feel-state', 'feels', st, s?.id)
          const o = s ? feelOutcome(s) : null
          return (
            <Askable key={st} about={b} quote={() => ({ text: `${st}: ${s?.shows ?? 'not met in the test pass'}${s?.where ? ` (${s.where})` : ''}`, where: 'States' })}>
              <Panel className={cn('h-full px-3 py-2.5', !s?.scenario && 'border-dashed')}>
                <div className="flex items-center gap-2 pr-14 text-[12px] font-medium">
                  <Dot tone={o && s?.result ? o.tone : s?.scenario ? 'ready' : 'neutral'} />
                  <span className="first-letter:uppercase">{st}</span>
                  <span className="flex-1" />
                  {o ? <OutcomeBadge o={o} /> : <span className="truncate font-normal text-muted" title={where ?? undefined}>{s?.scenario ? 'Seen in testing' : 'Not met in testing'}</span>}
                  <Trailing b={b} />
                </div>
                {s?.shows && <div className="mt-1 text-[13px]">“{s.shows}”</div>}
                {s?.where && <div className="mt-0.5 text-[11px] text-muted">{s.where}</div>}
                <StandsIn o={o} />
                <RowFacets b={b} className="mt-1.5" />
              </Panel>
            </Askable>
          )
        })}
      </div>
    </div>
  )
}

/** The journeys the tests took, each with its recording and how long each step took. */
export function Journeys({ f, tests }: { f: Feel; tests: ProofScenario[] }) {
  const c = useBehaviour()
  return (
    <div data-testid="journeys">
      <Lead>{journeysLine(f.journeys)}</Lead>
      <div className="flex flex-col gap-4">
        {f.journeys.map((j) => {
          const t = tests.find((x) => x.id === j.id)
          const total = j.total ?? 0
          const b = behaviourRef('journey', 'feels', j.name, j.id)
          return (
            <Panel key={j.id} className="overflow-hidden" attrs={rowAttrs(b)}>
              {j.video && (
                <div className="flex flex-wrap items-center gap-3 px-4 pt-3">
                  <VideoTile size="large" src={fileUrl(c.task, j.video)} label={j.name} onOpen={() => c.zoom(fileUrl(c.task, j.video!), j.name, [{ src: fileUrl(c.task, j.video!), caption: j.name, video: true }])} />
                  <Replay task={c.task} scenario={j.id} />
                </div>
              )}
              <div className="px-4 py-3">
                <div className="flex items-center gap-2 text-[13px] font-medium">
                  <span className="min-w-0 flex-1">{displayText(j.name)}</span>
                  {j.total != null && <span className="text-[12px] font-normal text-muted tabular-nums">{seconds(j.total)} in all</span>}
                  <Trailing b={b} />
                </div>
                {j.steps.length > 0 && total > 0 && (
                  <div className="mt-3" data-testid="timeline">
                    <div className="flex h-1.5 gap-px overflow-hidden rounded-full">
                      {j.steps.map((s, i) => <div key={i} className={cn('h-full', i % 2 ? 'bg-border-strong' : 'bg-muted/60')} style={{ flexGrow: Math.max(s.ms ?? 0, total / 60) }} title={`${s.name}: ${seconds(s.ms)}`} />)}
                    </div>
                    <ol className="m-0 mt-2 list-none p-0 text-[12px]">
                      {j.steps.map((s, i) => (
                        <li key={i} className="flex gap-2 py-0.5">
                          <span className="w-4 flex-none text-right text-faint tabular-nums">{i + 1}</span>
                          <span className="min-w-0 flex-1">{displayText(s.name)}</span>
                          <span className="flex-none text-muted tabular-nums">{seconds(s.ms)}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {!j.steps.length && <p className="m-0 mt-1 text-[12px] text-muted">{displayText(t?.expected ?? 'No step timings in this test pass.')}</p>}
                <RowFacets b={b} className="mt-2" />
              </div>
            </Panel>
          )
        })}
      </div>
    </div>
  )
}

/** The words as shown: each message, where it shows. */
export function Words({ f }: { f: Feel }) {
  return (
    <Panel className="divide-y divide-border" testid="copy">
      {f.copy.map((x, i) => {
        const b = behaviourRef('copy', 'feels', `${x.where}: ${x.text}`, x.id)
        return (
          <div key={x.id ?? i} className="grid grid-cols-[160px_1fr_auto] gap-3 px-4 py-2 text-[13px]" {...rowAttrs(b)}>
            <span className="text-[12px] text-muted">{x.where}</span>
            <span>“{x.text}”</span>
            <Trailing b={b} />
          </div>
        )
      })}
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ rules

/** Who can do what, one column per role; a cell that changed says what it was. */
export function PermissionTable({ p }: { p: NonNullable<Rules['permissions']> }) {
  return (
    <Askable quote={() => ({ text: ['| Action | ' + p.roles.join(' | ') + ' |', ...p.rows.map((r) => `| ${r.action} | ${r.cells.join(' | ')} |`)].join('\n'), where: 'Who can do what' })}>
      <div className="overflow-x-auto rounded-[10px] border border-border" data-testid="permissions">
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="bg-surface-2/60">
              <th className="px-3 py-2 text-left font-medium text-muted">Action</th>
              {p.roles.map((r) => <th key={r} className="px-3 py-2 text-left font-medium text-muted">{r}</th>)}
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r, i) => (
              <tr key={i} className="border-t border-border" {...rowAttrs(behaviourRef('permission', 'rules', r.action))}>
                <td className="px-3 py-2 text-[13px] font-medium">
                  <span className="flex items-center gap-2"><span className="min-w-0 flex-1">{r.action}</span><Trailing b={behaviourRef('permission', 'rules', r.action)} /></span>
                </td>
                {r.cells.map((cell, j) => {
                  const was = /\(was\b/i.test(cell)
                  return (
                    <td key={j} className={cn('px-3 py-2 text-[13px]', was && 'bg-needs-soft')}>
                      <span className={cn(/^no\b/i.test(cell) && 'text-muted')}>{cell.replace(/\s*\(was [^)]*\)/i, '')}</span>
                      {was && <span className="ml-1 text-[11px] text-needs">{/\((was [^)]*)\)/i.exec(cell)?.[1]}</span>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Askable>
  )
}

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
export const SIBLING_LABEL = 'Compared with the most similar one that already exists'

/** One contract: method and path, who can call it, request and response (or before and after), errors, and its nearest
 * sibling with every difference marked. */
export function ContractView({ c }: { c: ContractCard }) {
  const b = behaviourRef('contract', 'rules', c.title, c.id)
  return (
    <Askable about={b} quote={() => ({ text: [c.title, ...c.parts.map((p) => `${p.label ?? ''}\n${p.code}`), c.before && `Before:\n${c.before}`, c.after && `After:\n${c.after}`].filter(Boolean).join('\n\n'), where: 'Contracts' })}>
      <Panel className="contract overflow-hidden" testid="contract">
        {/* Its chips end where Ask (and Raise, on a review) begin: the card's gutter, never a fixed one under Raise. */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 pr-[var(--ask-gutter,5rem)]">
          <KindBadge kind={c.kind} />
          {c.method && <span className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium">{c.method}</span>}
          <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{c.path ?? c.title.replace(/^(new|changed|removed)\s*:\s*/i, '').replace(/`/g, '')}</span>
          <Trailing b={b} />
        </div>
        <div className="px-4 py-3">
          {c.who && <p className="m-0 mb-3 flex items-start gap-1.5 text-[12px]"><ShieldCheck className="mt-0.5 size-3.5 flex-none text-muted" aria-hidden /><span><Inline text={c.who.replace(/^who can call it:\s*/i, '')} /></span></p>}
          {c.before && c.after ? <BeforeAfter before={c.before} after={c.after} /> : (
            c.parts.map((p, i) => (
              <div key={i} className="mt-2 first:mt-0">
                {p.label && <div className="mb-1 text-[11px] font-medium text-muted">{p.label}</div>}
                <Code code={p.code} lang={p.lang} where={c.title} className="my-0" />
              </div>
            ))
          )}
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
        </div>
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

/** A part Codex could not check: say so where it is read. */
export function Unchecked() {
  return <p className="m-0 mb-2 text-[12px] text-needs" data-testid="unchecked">This part could not be checked against the code. Treat its claims with care.</p>
}
