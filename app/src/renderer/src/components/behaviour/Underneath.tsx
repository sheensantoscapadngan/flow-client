// What it touches underneath, on How it's built (skills/walkthrough-doc "What changed underneath"): the database, the
// API routes, and the rest under the screens, each said explicitly when the diff changes none of it, so a reviewer can trust it is absent.
// Every row is a behaviour row (its id is the part's D/M/B/K/P/X id), asked about like any other.
import { CircleCheck, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  behaviourRef,
  touchesDatabase,
  underneathFiles,
  type BehaviourRef,
  type OtherChange,
  type RouteChange,
  type Underneath,
  type UnderneathArea
} from '../../../../shared/behaviour'
import { alsoKey, DB_KEY, NO_ALSO, NO_ALSO_KEY, NO_ROUTES, NO_ROUTES_KEY, routeKey, UNDERNEATH_KEY } from '../../../../shared/builtread'
import type { ReadRow } from '../record/ReadMark'
import { builtRowAttrs, showRowRead, useBuiltRow } from './BuiltRead'
import { Badge } from '../../ui/badge'
import { Askable, PartChanges, rowAttrs } from './context'
import { useDisplay } from '../../names'
import { ShowRow, ShowRows } from './More'
import { Inline, Md } from './Md'
import { RowFacets } from './Facets'
import { contractRef, ContractView, KindBadge, Part } from './Parts'
import { Trailing } from './slots'

const AREA: Record<UnderneathArea, string> = {
  config: 'Config', permissions: 'Permissions', jobs: 'Jobs', services: 'Outside services', dependencies: 'Dependencies', other: 'Other'
}

const ref = (statement: string, id: string | null) => behaviourRef('underneath', 'rules', statement, id)

function Rows({ children, testid }: { children: ReactNode; testid: string }) {
  return <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid={testid}>{children}</div>
}

/** One row: what it is on the left, then what changed; the record's chips, its read mark where it has one (`read`:
 * folded to its line once read, with what changed under it), then Ask (and Raise), all on its first line at its end,
 * in that order and in the flow, so none is ever drawn over another, read or not, with a line under it or not. The
 * lines under it (`basis-full` children, what changed, its facets) come after that line; in a narrow column the end of
 * the first line wraps under the name, lined up with it. */
function Row({ b, quote, where, children, testid, read }: { b: BehaviourRef; quote: string; where: string; children: ReactNode; testid: string; read?: ReadRow }) {
  return (
    <Askable about={b} quote={() => ({ text: quote, where })} attrs={{ 'data-testid': testid, ...(read ? builtRowAttrs(read, 'row') : {}) }}
      className="flex flex-wrap items-start gap-x-2.5 gap-y-1 px-4 py-2.5 text-[13px] [&>.basis-full]:order-2"
      actions="static order-1 -my-0.5 flex-none">
      {children}
      <span className="order-1 -my-0.5 ml-auto flex min-h-6 max-w-full flex-none flex-wrap items-center gap-x-2.5 gap-y-1" data-testid="row-status">
        <Trailing b={b} />
        {read?.mark}
      </span>
      {read?.changes && <div className="basis-full" data-read-changes="">{read.changes}</div>}
      <RowFacets b={b} className="basis-full" />
    </Askable>
  )
}

const Mono = ({ children }: { children: ReactNode }) => <span className="min-w-0 break-all font-mono text-[12px]">{children}</span>

/** "No database change": said, with a tick, so its absence reads as checked rather than forgotten. */
function None({ children, testid, files }: { children: ReactNode; testid: string; files?: string[] }) {
  return (
    <div data-testid={testid}>
      <p className="m-0 flex items-center gap-1.5 text-[13px] text-muted"><CircleCheck className="size-3.5 flex-none" aria-hidden />{children}</p>
      {files && files.length > 0 && <Unlisted files={files} />}
    </div>
  )
}

/** Changed files that look like what the part says is not there: the diff says otherwise, so a reviewer checks them. */
function Unlisted({ files }: { files: string[] }) {
  return (
    <div className="mt-1.5 flex items-start gap-1.5 text-[12px] text-needs" data-testid="underneath-unlisted">
      <TriangleAlert className="mt-px size-3.5 flex-none" aria-hidden />
      <span>The diff changes {files.length === 1 ? 'a file that looks like one' : `${files.length} files that look like one`}: {files.map((f, i) => <span key={f}>{i ? ', ' : ''}<Mono>{f}</Mono></span>)}</span>
    </div>
  )
}

function Before({ before, after }: { before: string | null; after: string | null }) {
  return (
    <span className="flex basis-full flex-wrap items-baseline gap-x-2 text-[12px]">
      {before && <span className="text-muted line-through decoration-faint"><Inline text={before} /></span>}
      {before && after && <span className="text-faint" aria-label="then">→</span>}
      {after ? <span><Inline text={after} /></span> : <span className="text-muted">gone</span>}
    </span>
  )
}

/** The database, read as one: its mark beside the part's label, and folded to that label once read. */
function DatabasePart({ u, files }: { u: Underneath; files: string[] }) {
  const r = useBuiltRow(DB_KEY)
  return (
    <Part label="Database" testid="underneath-database" right={r.mark} attrs={builtRowAttrs(r, 'part')}>
      {r.changes}
      <Database u={u} files={files} />
    </Part>
  )
}

function Database({ u, files }: { u: Underneath; files: string[] }) {
  if (!touchesDatabase(u)) return <None testid="underneath-none-database" files={files}>No database change</None>
  return (
    <div className="flex flex-col gap-3">
      {u.schema.length > 0 && (
        <Rows testid="underneath-schema">
          {u.schema.map((x, i) => {
            const b = ref(`${x.object} ${x.name}`, x.id)
            return (
              <Row key={x.id ?? i} b={b} where="Database" testid="underneath-row" quote={`${x.kind} ${x.object} ${x.name}: before ${x.before ?? 'none'}; after ${x.after ?? 'removed'}`}>
                <KindBadge kind={x.kind} />
                <span className="w-20 flex-none text-[12px] text-muted">{x.object.replace(/^./, (c) => c.toUpperCase())}</span>
                <Mono>{x.name}</Mono>
                <Before before={x.before} after={x.after} />
              </Row>
            )
          })}
        </Rows>
      )}
      {(u.migrations.length > 0 || u.backfills.length > 0 || u.jsonKeys.length > 0) && (
        <Rows testid="underneath-migrations">
          {u.migrations.map((x, i) => {
            const reverse = x.reversible === true ? 'Reversible' : x.reversible === false ? 'Not reversible' : 'No way back'
            return (
              <Row key={x.id ?? `m${i}`} b={ref(`Migration ${x.name}`, x.id)} where="Migrations" testid="underneath-migration"
                quote={`Migration ${x.name}: ${reverse.toLowerCase()}${x.down ? `; rolling back ${x.down}` : ''}`}>
                <span className="w-20 flex-none text-[12px] text-muted">Migration</span>
                <Mono>{x.name}</Mono>
                <Badge tone={x.reversible === true ? 'neutral' : 'needs'} className="flex-none" data-testid="reversible">{reverse}</Badge>
                {x.down && <span className="basis-full text-[12px] text-muted">Rolling back <Inline text={x.down} /></span>}
              </Row>
            )
          })}
          {u.backfills.map((x, i) => (
            <Row key={x.id ?? `b${i}`} b={ref(`Backfill: ${x.what}`, x.id)} where="Backfills" testid="underneath-backfill"
              quote={`Backfill: ${x.what}${x.rows ? ` (${x.rows})` : ''}${x.locks ? '; locks the table' : ''}`}>
              <span className="w-20 flex-none text-[12px] text-muted">Backfill</span>
              <span className="min-w-0 flex-1"><Inline text={x.what} /></span>
              {(x.rows || x.locks != null) && (
                <span className="basis-full text-[12px] text-muted">{[x.rows, x.locks === true ? 'locks the table' : x.locks === false ? 'no lock' : null].filter(Boolean).join(' · ')}</span>
              )}
            </Row>
          ))}
          {u.jsonKeys.map((x, i) => (
            <Row key={x.id ?? `k${i}`} b={ref(`${x.key} in ${x.column}`, x.id)} where="JSON keys" testid="underneath-json-key" quote={`${x.kind} key ${x.key} in ${x.column}: ${x.what}`}>
              <span className="w-20 flex-none text-[12px] text-muted">JSON key</span>
              <Mono>{x.column}.{x.key}</Mono>
              <KindBadge kind={x.kind} />
              {x.what && <span className="basis-full text-[12px] text-muted"><Inline text={x.what} /></span>}
            </Row>
          ))}
        </Rows>
      )}
    </div>
  )
}

/** An area with rows of its own (API routes, Also underneath): each row is read on its own; with none, the area's one
 * line saying so is read as one, its mark beside the area's label, as the database's is. */
function AreaPart({ label, testid, none, children }: { label: string; testid: string; none: typeof NO_ROUTES_KEY | typeof NO_ALSO_KEY; children: ReactNode }) {
  const r = useBuiltRow(none)
  return (
    <Part label={label} testid={testid} right={r.mark} attrs={builtRowAttrs(r, 'part')}>
      {r.changes}
      {children}
    </Part>
  )
}

function Routes({ u, files }: { u: Underneath; files: string[] }) {
  if (!u.routes.length) return <None testid="underneath-none-routes" files={files}>{NO_ROUTES}</None>
  return (
    <ShowRows testid="underneath-routes">
      {u.routes.map((r, i) => <Route key={r.id ?? i} r={r} />)}
    </ShowRows>
  )
}

/** One API route: its method and path, what it does, its request and response on opening; its read mark at its end. */
function Route({ r }: { r: RouteChange }) {
  const { displayText } = useDisplay()
  const read = useBuiltRow(routeKey(r))
  const title = [r.method, r.path].filter(Boolean).join(' ')
  const b = ref(title, r.id)
  const label = (
    <span className="inline-flex min-w-0 items-center gap-2">
      <KindBadge kind={r.kind} />
      <span className="truncate font-mono text-[12px]">{title}</span>
    </span>
  )
  // Folded, it says what becomes of a change asked of what is inside it: its request and response, or what it does.
  const inside = r.contract ? contractRef(r.contract) : b
  const detail = [displayText(r.what), r.kind === 'new' && r.sibling ? `nearest: ${r.sibling}` : null].filter(Boolean).join(' · ')
  return (
    <ShowRow label={label} detail={detail || undefined} verb={r.contract ? 'Show request and response' : 'Show'}
      right={<><Trailing b={b} />{read.mark}</>} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
      closed={<PartChanges q={{ text: title, where: 'API routes', about: inside, item: null }} className="mt-0 pb-2 pl-5" />}
      {...showRowRead(read, { 'data-testid': 'underneath-route', ...rowAttrs(b), ...(r.contract ? { 'data-entity': `touch:${r.contract.id ?? r.contract.title}` } : {}) })}>
      {r.contract ? <ContractView c={r.contract} inRow /> : (
        <Askable about={b} quote={() => ({ text: `${title}: ${r.what}`, where: 'API routes' })} className="pr-[var(--ask-gutter,5rem)] text-[13px]">
          <Inline text={r.what} />
          {r.sibling && <p className="m-0 mt-1 text-[12px] text-muted">Nearest existing route: <Mono>{r.sibling}</Mono></p>}
        </Askable>
      )}
    </ShowRow>
  )
}

function Also({ u }: { u: Underneath }) {
  if (!u.also.length) return <None testid="underneath-none-also">{NO_ALSO}</None>
  return (
    <Rows testid="underneath-also">
      {u.also.map((x, i) => <AlsoRow key={x.id ?? i} x={x} />)}
    </Rows>
  )
}

function AlsoRow({ x }: { x: OtherChange }) {
  const read = useBuiltRow(alsoKey(x))
  return (
    <Row b={ref(`${AREA[x.area]}: ${x.name}`, x.id)} where="Also underneath" testid="underneath-other" quote={`${AREA[x.area]}: ${x.name} (${x.kind}): ${x.what}`} read={read}>
      <span className="w-28 flex-none text-[12px] text-muted">{AREA[x.area]}</span>
      <Mono>{x.name}</Mono>
      <KindBadge kind={x.kind} />
      {x.what && <span className="basis-full text-[12px] text-muted"><Inline text={x.what} /></span>}
    </Row>
  )
}

/** What it touches as the walkthrough wrote it before the part had its block: read as a whole. */
function AsWritten({ md }: { md: string }) {
  const r = useBuiltRow(UNDERNEATH_KEY)
  return (
    <Part label={r.mark ? 'As written' : undefined} right={r.mark} testid="underneath-md" attrs={builtRowAttrs(r, 'part')}>
      {r.changes}
      <Md text={md} where="What changed underneath" />
    </Part>
  )
}

/** The section's body: Database, API routes, then the rest; a walkthrough from before the part names the files to look at. */
export function UnderneathView({ u, files }: { u: Underneath | null; files: string[] }) {
  const hint = underneathFiles(files)
  if (!u) {
    const listed = [...hint.database, ...hint.routes]
    return listed.length ? (
      <div className="text-[12px] text-muted" data-testid="underneath-missing">
        Changed files that look like a migration or an API route: {listed.map((f, i) => <span key={f}>{i ? ', ' : ''}<Mono>{f}</Mono></span>)}
      </div>
    ) : <p className="m-0 text-[12px] text-muted" data-testid="underneath-missing">No changed file looks like a migration or an API route.</p>
  }
  if (u.md) return <AsWritten md={u.md} />
  return (
    <div data-testid="underneath">
      <DatabasePart u={u} files={hint.database} />
      <AreaPart label="API routes" testid="underneath-api" none={NO_ROUTES_KEY}><Routes u={u} files={hint.routes} /></AreaPart>
      <AreaPart label="Also underneath" testid="underneath-also-part" none={NO_ALSO_KEY}><Also u={u} /></AreaPart>
    </div>
  )
}
