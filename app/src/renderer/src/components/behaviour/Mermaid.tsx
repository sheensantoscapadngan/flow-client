// A Mermaid diagram in the app's theme (design.md section 17): Mermaid's "base" theme with the app's tokens, light or
// dark as the window is, redrawn when that changes. Drawn when it mounts, so a diagram in a closed fold costs nothing
// until the fold opens (the page drew diagrams lazily the same way). A click (or Expand) opens it full size, where any
// part of it can be asked about, or on a review raised as a finding (DiagramView).
import { createMermaidPlugin } from '@streamdown/mermaid'
import { Maximize2 } from 'lucide-react'
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react'
import { diagramKind, diagramWhere, placeName, type Part } from '../../../../shared/diagram'
import { cn } from '../../ui/cn'
import { useInlineAsk } from '../InlineAsk'
import { useBehaviourIfAny, type Quote } from './context'
import { DiagramView } from './DiagramView'

const plugin = createMermaidPlugin()

function tokens() {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string) => css.getPropertyValue(name).trim()
  const dark = matchMedia('(prefers-color-scheme: dark)').matches
  return { dark, text: v('--text'), muted: v('--muted'), surface: v('--surface'), surface2: v('--surface-2'), border: v('--border-strong'), bg: v('--bg'), running: v('--running') }
}

function config() {
  const t = tokens()
  return {
    theme: 'base',
    darkMode: t.dark,
    fontFamily: 'Geist, -apple-system, BlinkMacSystemFont, sans-serif',
    fontSize: 13,
    securityLevel: 'strict',
    themeVariables: {
      darkMode: t.dark,
      background: 'transparent',
      fontFamily: 'Geist, -apple-system, BlinkMacSystemFont, sans-serif',
      fontSize: '13px',
      primaryColor: t.surface2,
      primaryTextColor: t.text,
      primaryBorderColor: t.border,
      secondaryColor: t.surface,
      tertiaryColor: t.surface,
      lineColor: t.muted,
      textColor: t.text,
      mainBkg: t.surface2,
      nodeBorder: t.border,
      clusterBkg: t.surface,
      clusterBorder: t.border,
      edgeLabelBackground: t.bg,
      actorBkg: t.surface2,
      actorBorder: t.border,
      actorTextColor: t.text,
      actorLineColor: t.border,
      signalColor: t.text,
      signalTextColor: t.text,
      labelBoxBkgColor: t.surface2,
      labelBoxBorderColor: t.border,
      labelTextColor: t.text,
      loopTextColor: t.text,
      noteBkgColor: t.surface,
      noteBorderColor: t.border,
      noteTextColor: t.text,
      sequenceNumberColor: t.bg,
      activationBkgColor: t.surface2,
      activationBorderColor: t.border,
      stateBkg: t.surface2,
      stateLabelColor: t.text,
      compositeBackground: t.surface,
      transitionColor: t.muted,
      transitionLabelColor: t.text,
      altBackground: t.surface,
      attributeBackgroundColorOdd: t.surface,
      attributeBackgroundColorEven: t.surface2
    }
  }
}

function useScheme() {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)')
    const on = () => setDark(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return dark
}

// One render at a time: Mermaid keeps global state while it lays a diagram out.
let queue: Promise<unknown> = Promise.resolve()

/** `where`: the part of the page it is in, which a part asked about from its full-size view names with the diagram.
 * `zoomOnly`: its full-size view is only looked at (a change's offer, answered as a whole where it is), over the panel
 * the diagram is in. */
export const Mermaid = memo(function Mermaid({ code, where, zoomOnly = false, className }: { code: string; where?: string; zoomOnly?: boolean; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const dark = useScheme()
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [full, setFull] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const inline = useInlineAsk()
  const view = useBehaviourIfAny()
  const kind = diagramKind(code)
  // A part clicked in the full-size view is asked about as though its words were highlighted on the page and Ask
  // pressed, quoted with which diagram it is from; the view stays open under the panel. Where the page has no panel
  // of its own, the view closes for the page's slide-over.
  const about = useCallback((p: Part<Element>, at: Element, change: boolean) => {
    const from = diagramWhere(kind, where)
    if (host.current && inline?.askAbout(host.current, p.label, { where: from, at, source: `From ${from}`, change })) return
    setFull(false)
    view?.ask({ text: p.label, where: from }, change ? 'change' : 'ask')
  }, [kind, where, inline, view])
  const ask = useCallback((p: Part<Element>, at: Element) => about(p, at, false), [about])
  // On the person's own change, a part can be changed too, in the same conversation.
  const change = inline?.change ? (p: Part<Element>, at: Element) => about(p, at, true) : undefined
  // On a review, a part can also be raised as a finding, in the sheet a highlight's Raise as finding opens (the card's,
  // else the view's); the full-size view stays open under it.
  const toSheet = inline?.raise ?? (view?.kind === 'review' ? (q: Quote) => view.ask(q, 'comment') : undefined)
  // The sheet shows `where` as a line of its own, so it starts with a capital ("The flow diagram in …").
  const raise = toSheet && ((p: Part<Element>) => {
    const from = diagramWhere(kind, where)
    toSheet({ text: p.label, where: from.charAt(0).toUpperCase() + from.slice(1) })
  })
  useEffect(() => {
    let live = true
    // A sequence diagram ends a statement at ";", so a semicolon in a message would break the whole diagram.
    const source = /^\s*sequenceDiagram/.test(code) ? code.replace(/;/g, '#59;') : code
    const job = queue.then(async () => {
      const m = plugin.getMermaid(config() as never)
      const out = await m.render(`mmd-${id}-${dark ? 'd' : 'l'}`, source)
      if (live) (setSvg(out.svg), setFailed(false))
    }).catch(() => live && setFailed(true))
    queue = job
    return () => {
      live = false
    }
  }, [code, dark, id])
  if (failed)
    return (
      <div className={cn('rounded-[10px] border border-border bg-surface p-3', className)} data-testid="diagram-failed">
        <p className="m-0 mb-2 text-xs text-muted">This diagram could not be drawn; here is its text.</p>
        <pre className="m-0 overflow-x-auto font-mono text-[12px] leading-[1.55]">{code}</pre>
      </div>
    )
  const title = kind[0].toUpperCase() + kind.slice(1)
  return (
    <div className={cn('group/diagram relative', className)}>
      <div ref={host} className={cn('diagram overflow-x-auto rounded-[10px] border border-border bg-surface px-4 py-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full', svg && 'cursor-zoom-in')}
        data-testid="diagram" role="img" aria-label={title} aria-busy={!svg}
        // A click opens it full size; one that ends a highlight leaves the highlight to be asked about.
        onClick={() => svg && !window.getSelection()?.toString().trim() && setFull(true)}
        // Mermaid's own output with securityLevel strict (its labels sanitised); nothing else is put here.
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}>
        {svg ? undefined : <div className="h-24 animate-pulse rounded-md bg-surface-2" />}
      </div>
      {svg && (
        <button type="button" onClick={() => setFull(true)} aria-label="Open the diagram full size" title={zoomOnly ? 'Open full size: zoom and move' : 'Open full size: zoom, move, and ask about any part'}
          data-testid="diagram-expand"
          className="absolute right-2 bottom-2 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-surface-raised px-1.5 text-[12px] text-muted opacity-55 shadow-sm outline-none transition-[opacity,color] duration-150 group-hover/diagram:opacity-100 hover:text-text focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5 [&_svg]:flex-none">
          <Maximize2 aria-hidden />Expand
        </button>
      )}
      {full && svg && <DiagramView svg={svg} title={title} where={placeName(where) || undefined} from={host} onAsk={zoomOnly ? undefined : ask} onChange={zoomOnly ? undefined : change} onRaise={zoomOnly ? undefined : raise} onClose={() => setFull(false)} />}
    </div>
  )
})
