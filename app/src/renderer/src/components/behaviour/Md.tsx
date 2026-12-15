// The walkthrough's Markdown in the app's own type (design.md section 17): headings, lists, tables, highlighted code,
// Mermaid diagrams, screenshots from the task folder, Details folds (drawn only when opened), `</>` references that
// open the code in place, and the page's marks: "(not confirmed in the code)" and Disputed claims, each of which
// opens a conversation.
import type { PhrasingContent, RootContent } from 'mdast'
import { ChevronRight, CodeXml } from 'lucide-react'
import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import { codeRef, DISPUTED, displayMarkdown, groupDetails, parseMd, plain, UNCONFIRMED, type CodeRef, type MdNode } from '../../../../shared/behaviour'
import { displayText } from '../../../../shared/display'
import { CodeBlock } from '../../ai-elements/code-block'
import { fileUrl, flow } from '../../api'
import { cn } from '../../ui/cn'
import { RepoTag } from '../RepoChips'
import { Askable, useBehaviour } from './context'
import { Mermaid } from './Mermaid'
import type { BundledLanguage } from 'shiki'

/** Markdown from the walkthrough. `where` names the part, for anything asked about from here. */
export const Md = memo(function Md({ text, where, className }: { text: string; where: string; className?: string }) {
  const nodes = useMemo(() => groupDetails(parseMd(displayMarkdown(text)).children), [text])
  return <div className={cn('bmd text-[13px] leading-[1.6]', className)}>{nodes.map((n, i) => <Block key={i} n={n} where={where} />)}</div>
})

/** Inline Markdown: one line's worth (a table cell, a rule, a title). */
export function Inline({ text }: { text: string }) {
  const kids = useMemo(() => {
    const first = parseMd(displayText(text)).children[0]
    return first && 'children' in first ? (first.children as PhrasingContent[]) : []
  }, [text])
  return <>{kids.map((k, i) => <Phrase key={i} n={k} />)}</>
}

/** A fold: a quiet toggle, its content mounted only once open (so its diagrams draw then). */
export function Fold({ summary, children, defaultOpen = false, className, testid }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string; testid?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={cn('my-2', className)} data-testid={testid}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        {summary}
      </button>
      {open && <div className="mt-2 border-l border-border pl-4">{children}</div>}
    </div>
  )
}

const LANG: Record<string, string> = { js: 'javascript', ts: 'typescript', sh: 'bash', shell: 'bash', yml: 'yaml', tf: 'hcl', terraform: 'hcl', py: 'python' }
export const langOf = (lang: string | null | undefined) => (lang ? ((LANG[lang] ?? lang) as BundledLanguage) : null)

function Block({ n, where }: { n: MdNode; where: string }) {
  const c = useBehaviour()
  switch (n.type) {
    case 'details':
      return (
        <Fold summary={n.summary}>
          {n.children.map((k, i) => <Block key={i} n={k} where={where} />)}
        </Fold>
      )
    case 'paragraph': {
      const first = n.children[0]
      const disputed = first?.type === 'strong' && plain(DISPUTED).startsWith(textOf(first).replace(/:$/, ''))
      if (disputed) {
        const claim = n.children.slice(1).map(textOf).join('').replace(/^[:\s]+/, '')
        const item = c.keys?.disputed(claim) ?? null
        return (
          <div className="my-3 rounded-[10px] border border-border bg-needs-soft px-3 py-2" data-testid="disputed" data-item={item ?? undefined}>
            <div className="mb-1 flex items-center gap-2 text-[11px] font-medium text-needs">
              Disputed
              <span className="font-normal text-muted">The check against the code disagrees; read this one yourself.</span>
              <span className="flex-1" />
              <button type="button" className="cursor-pointer text-[12px] font-medium text-text underline decoration-border-strong underline-offset-3 hover:decoration-text"
                onClick={() => c.ask({ text: claim, where, item }, 'discuss')} data-testid="discuss-disputed">Discuss</button>
              {c.kind === 'review' && (
                <button type="button" className="ml-3 cursor-pointer text-[12px] font-medium text-text underline decoration-border-strong underline-offset-3 hover:decoration-text"
                  onClick={() => c.ask({ text: claim, where, item }, 'comment')} data-testid="comment-disputed">Comment</button>
              )}
            </div>
            <p className="m-0">{n.children.slice(1).map((k, i) => <Phrase key={i} n={k} trim={i === 0} />)}</p>
          </div>
        )
      }
      if (n.children.every((k) => k.type === 'image' || (k.type === 'text' && !k.value.trim())))
        return <>{n.children.filter((k) => k.type === 'image').map((k, i) => <Figure key={i} src={(k as { url: string }).url} caption={(k as { alt?: string | null }).alt ?? ''} />)}</>
      return <p className="my-2">{n.children.map((k, i) => <Phrase key={i} n={k} />)}</p>
    }
    case 'heading': {
      const cls = n.depth <= 3 ? 'mt-5 mb-2 text-[13px] font-semibold' : 'mt-4 mb-1.5 text-[13px] font-medium'
      return <h4 className={cls}>{n.children.map((k, i) => <Phrase key={i} n={k} />)}</h4>
    }
    case 'list': {
      const L = n.ordered ? 'ol' : 'ul'
      return (
        <L className={cn('my-2 pl-5', n.ordered ? 'list-decimal' : 'list-disc', 'marker:text-faint')}>
          {n.children.map((li, i) => (
            <li key={i} className="my-1 pl-0.5">
              {li.checked != null && <span aria-hidden className="mr-1">{li.checked ? '☑' : '☐'}</span>}
              {li.children.map((k, j) => (k.type === 'paragraph' ? <Fragment key={j}>{k.children.map((p, x) => <Phrase key={x} n={p} />)}</Fragment> : <Block key={j} n={k} where={where} />))}
            </li>
          ))}
        </L>
      )
    }
    case 'table':
      return (
        <Askable quote={() => ({ text: tableText(n), where })} className="my-3">
          <div className="overflow-x-auto rounded-[10px] border border-border">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className="bg-surface-2/60">
                  {n.children[0]?.children.map((cell, i) => <th key={i} className="px-3 py-2 text-left font-medium text-muted">{cell.children.map((k, j) => <Phrase key={j} n={k} />)}</th>)}
                </tr>
              </thead>
              <tbody>
                {n.children.slice(1).map((row, i) => (
                  <tr key={i} className="border-t border-border align-top">
                    {row.children.map((cell, j) => <td key={j} className="px-3 py-2">{cell.children.map((k, x) => <Phrase key={x} n={k} />)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Askable>
      )
    case 'code':
      if (n.lang === 'mermaid')
        return (
          <Askable quote={() => ({ text: '```mermaid\n' + n.value + '\n```', where })} className="my-3">
            <Mermaid code={n.value} where={where} />
          </Askable>
        )
      return <Code code={n.value} lang={n.lang} where={where} />
    case 'blockquote':
      return <blockquote className="my-2 border-l-2 border-border-strong pl-3 text-muted">{n.children.map((k, i) => <Block key={i} n={k} where={where} />)}</blockquote>
    case 'thematicBreak':
      return <hr className="my-4 border-border" />
    case 'html':
      return null
    default:
      return null
  }
}

/** A highlighted code block that can be asked about. */
export function Code({ code, lang, where, className }: { code: string; lang?: string | null; where: string; className?: string }) {
  return (
    <Askable quote={() => ({ text: '```' + (lang ?? '') + '\n' + code + '\n```', where })} className={cn('my-3', className)}>
      <CodeBlock code={code} language={langOf(lang)} className="rounded-[10px] border border-border bg-surface-2/50 px-3 py-2.5" />
    </Askable>
  )
}

function tableText(t: Extract<RootContent, { type: 'table' }>): string {
  return t.children.map((r) => '| ' + r.children.map((c) => plain(c.children.map(textOf).join(''))).join(' | ') + ' |').join('\n')
}

function textOf(n: PhrasingContent | RootContent): string {
  if ('value' in n && typeof n.value === 'string') return n.type === 'inlineCode' ? '`' + n.value + '`' : n.value
  if ('children' in n) return (n.children as PhrasingContent[]).map(textOf).join('')
  return ''
}

/** A screenshot from the task folder, full width, opening full size. */
export function Figure({ src, caption, className }: { src: string; caption: string; className?: string }) {
  const c = useBehaviour()
  const url = /^https?:/.test(src) ? src : fileUrl(c.task, decodeURI(src))
  return (
    <figure className={cn('my-3', className)}>
      <button type="button" className="block w-full cursor-zoom-in overflow-hidden rounded-[10px] border border-border bg-surface-2 p-0" onClick={() => c.zoom(url, caption)} aria-label={caption || 'Screenshot'}>
        <img src={url} alt={caption} loading="lazy" className="block h-auto w-full" />
      </button>
      {caption && <figcaption className="mt-1.5 text-[12px] text-muted">{caption}</figcaption>}
    </figure>
  )
}

/** A `</>` reference: opens the code at that line in the slide-over. File names show only in Details by area. */
/** `own`: the card's own repository's name, shown as a linked one's is (a cross-repo contract names both sides). */
export function Ref({ text, own }: { text: string; own?: string | null }) {
  const c = useBehaviour()
  const r = c.w ? codeRef(text, c.w) : null
  if (!r) return <code className="rounded bg-surface-2 px-1 py-px font-mono text-[12px]">{text}</code>
  return <RefChip r={r} own={own} label={c.inChapter ? refName(r) : 'code'} className="mx-0.5 align-[-3px]" />
}

const refLines = (r: CodeRef) => (r.line ? `:${r.line}` + (r.end ? `-${r.end}` : '') : '')

/** A reference as its chip names it: the file and its lines, `SignUpPage.tsx:38-44`. */
export const refName = (r: CodeRef) => r.path.split('/').pop() + refLines(r)

/**
 * The chip that opens a reference's code in the slide-over: the change's diff with the lines marked, or the whole file
 * at the branch's head when the change leaves it alone. `title`: what the code is, said before where it is on hover.
 */
export function RefChip({ r, label, own, title, testid = 'code-ref', className }: {
  r: CodeRef
  label: string
  own?: string | null
  title?: string
  testid?: string
  className?: string
}) {
  const c = useBehaviour()
  const where = `${r.repo ? r.repo + ':' : ''}${r.path}${refLines(r)}`
  // Code in a linked repository (design.md section 20) carries that repository's name as a chip.
  return (
    <button type="button" onClick={() => c.openRef(r)} title={title ? `${title}: ${where}` : where} data-testid={testid}
      data-repo={r.repo || undefined} data-path={r.path}
      className={cn('inline-flex h-5 max-w-full cursor-pointer items-center gap-1 rounded-full border border-border bg-surface px-1.5 font-mono text-[11px] text-muted outline-none transition-colors duration-150 hover:border-border-strong hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
      {(r.repo || own) && <RepoTag name={r.repo || own!} className="-ml-0.5" />}
      <CodeXml className="size-3 flex-none" aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  )
}

function Phrase({ n, trim }: { n: PhrasingContent; trim?: boolean }) {
  const c = useBehaviour()
  switch (n.type) {
    case 'text': {
      const value = trim ? n.value.replace(/^[:\s]+/, '') : n.value
      if (!value.includes(UNCONFIRMED)) return <>{value}</>
      const parts = value.split(UNCONFIRMED)
      return (
        <>
          {parts.map((p, i) => (
            <Fragment key={i}>
              {p}
              {i < parts.length - 1 && (
                <span className="unconfirmed whitespace-nowrap rounded-full bg-needs-soft px-1.5 text-[11px] font-medium text-needs" title="Not confirmed in the code. Take it on trust, or check it.">
                  not confirmed in the code
                </span>
              )}
            </Fragment>
          ))}
        </>
      )
    }
    case 'strong':
      return <strong className="font-semibold">{n.children.map((k, i) => <Phrase key={i} n={k} />)}</strong>
    case 'emphasis':
      return <em>{n.children.map((k, i) => <Phrase key={i} n={k} />)}</em>
    case 'delete':
      return <del>{n.children.map((k, i) => <Phrase key={i} n={k} />)}</del>
    case 'inlineCode':
      return <Ref text={n.value} />
    case 'break':
      return <br />
    case 'image':
      return <Figure src={n.url} caption={n.alt ?? ''} />
    case 'link': {
      const href = n.url
      const anchor = /^#(.+)$/.exec(href)
      return (
        <a href={href} onClick={(e) => {
          e.preventDefault()
          if (anchor) c.openChapter(decodeURIComponent(anchor[1]))
          else if (/^https:\/\/github\.com\//.test(href)) void flow().openGithub(href)
          else if (/^https?:/.test(href)) void flow().openExternal(href)
        }}>
          {n.children.map((k, i) => <Phrase key={i} n={k} />)}
        </a>
      )
    }
    default:
      return 'children' in n ? <>{(n.children as PhrasingContent[]).map((k, i) => <Phrase key={i} n={k} />)}</> : null
  }
}
