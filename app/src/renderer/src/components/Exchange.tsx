// What an API or command-line test sent and what came back (a scenario's `exchanges`, lib/flowscenarios.py): the proof
// a person looks at where there is no screen to take a picture of, shown as the contract cards show a route
// (behaviour/Parts.tsx ContractView): the method and path on the card's head, then the request and its response.
import { useState } from 'react'
import type { Exchange } from '../../../shared/types'
import { CodeBlock } from '../ai-elements/code-block'
import { Badge, type Tone } from '../ui/badge'
import { cn } from '../ui/cn'

/** How many lines of a request or response show before "Show all". */
const LINES = 12

const statusTone = (x: Exchange): Tone =>
  x.status == null ? 'neutral' : x.kind === 'cli' ? (x.status === 0 ? 'ready' : 'failed') : x.status < 300 ? 'ready' : x.status < 400 ? 'neutral' : x.status < 500 ? 'needs' : 'failed'

function Part({ label, text, lang }: { label: string; text: string; lang: 'http' | null }) {
  const [all, setAll] = useState(false)
  const lines = text.split('\n')
  const long = lines.length > LINES
  return (
    <div className="min-w-0">
      <div className="mb-1 text-[11px] font-medium text-muted">{label}</div>
      <CodeBlock code={long && !all ? lines.slice(0, LINES).join('\n') + '\n…' : text} language={lang}
        className="max-w-full rounded-[10px] border border-border bg-surface-2/50 px-3 py-2.5" />
      {long && (
        <button type="button" className="mt-1 cursor-pointer text-[12px] text-muted outline-none hover:text-text focus-visible:text-text" onClick={() => setAll((v) => !v)}>
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  )
}

/** One exchange: its request line on the head (a method and path, or the command), the status at its end, then the
 * rest of the request beside the response, stacked when narrow. */
function One({ x }: { x: Exchange }) {
  const cli = x.kind === 'cli'
  const [first, ...rest] = x.request.split('\n')
  const line = cli ? null : /^([A-Z]+)\s+(\S.*)$/.exec(first.trim())
  // The head carries the request line; what is under it (headers, a body) is the Request part, when there is any.
  const head = cli || line ? first.trim() : null
  const more = head ? rest.join('\n').replace(/^\n+/, '') : x.request
  return (
    <div className="min-w-0 overflow-hidden rounded-[10px] border border-border" data-testid="exchange" data-kind={x.kind}>
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2" title={cli ? 'The command Flow ran' : 'The request Flow sent'}>
        {line && <span className="flex-none rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium">{line[1]}</span>}
        {cli && <span className="flex-none font-mono text-[12px] text-muted" aria-hidden>$</span>}
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]" data-testid="exchange-line">{line ? line[2] : head ?? (cli ? 'Command' : 'Request')}</span>
        {x.status != null && (
          <Badge tone={statusTone(x)} className="flex-none font-mono" data-testid="exchange-status" title={cli ? 'Exit code' : 'Status'}>{x.status}</Badge>
        )}
      </div>
      {(more.trim() || x.response) && (
        <div className={cn('grid min-w-0 grid-cols-1 gap-3 px-3 py-2.5', more.trim() && x.response && 'grid-cols-2 narrow:grid-cols-1')}>
          {more.trim() && <Part label={cli ? 'Input' : 'Request'} text={more} lang={cli ? null : 'http'} />}
          {x.response && <Part label={cli ? 'Output' : 'Response'} text={x.response} lang={cli ? null : 'http'} />}
        </div>
      )}
    </div>
  )
}

/**
 * Each exchange a test made: a request and its response (a command and what it printed), with the status where there
 * is one. `max`: how many show before "Show N more".
 */
export function Exchanges({ items, max, className }: { items: Exchange[]; max?: number; className?: string }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all || max === undefined ? items : items.slice(0, max)
  const hidden = items.length - shown.length
  const kinds = new Set(items.slice(shown.length).map((x) => x.kind))
  const what = kinds.size > 1 ? '' : kinds.has('cli') ? (hidden === 1 ? ' command' : ' commands') : hidden === 1 ? ' request' : ' requests'
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)} data-testid="exchanges">
      {shown.map((x, i) => <One key={i} x={x} />)}
      {hidden > 0 && (
        <button type="button" className="self-start cursor-pointer text-[12px] text-muted outline-none hover:text-text focus-visible:text-text" onClick={() => setAll(true)} data-testid="exchanges-more">
          Show {hidden} more{what}
        </button>
      )}
    </div>
  )
}
