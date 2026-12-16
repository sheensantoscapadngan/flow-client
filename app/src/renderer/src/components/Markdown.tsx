// A small Markdown renderer that builds React elements (never HTML strings): paragraphs, headings, lists, code
// blocks, inline code, bold, italics and links. Enough for Claude's replies and flow's documents. GitHub text's HTML
// (bots' markers, <details>, badges) is turned into Markdown first (shared/githubhtml.ts).
import { Fragment, type ReactNode } from 'react'
import { githubMarkdown } from '../../../shared/githubhtml'
import { flow } from '../api'

function inline(text: string, key = 0): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g
  let last = 0
  let m: RegExpExecArray | null
  let n = key
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    if (m[1]) out.push(<code key={n++}>{t.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={n++}>{t.slice(2, -2)}</strong>)
    else if (m[3]) out.push(<em key={n++}>{t.slice(1, -1)}</em>)
    else if (m[4]) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!
      out.push(
        /^https?:/.test(href) ? (
          <a key={n++} href={href} onClick={(e) => (e.preventDefault(), flow().openExternal(href))}>
            {label}
          </a>
        ) : (
          <span key={n++}>{label}</span>
        )
      )
    }
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Markdown({ text }: { text: string }) {
  const lines = githubMarkdown(text.replace(/\r/g, '')).split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++])
      i++
      blocks.push(
        <pre key={k++}>
          <code>{body.join('\n')}</code>
        </pre>
      )
    } else if (/^#{1,6}\s/.test(line)) {
      const level = line.match(/^#+/)![0].length
      const Tag = (`h${Math.min(level + 1, 4)}`) as 'h2' | 'h3' | 'h4'
      blocks.push(<Tag key={k++}>{inline(line.replace(/^#+\s*/, ''))}</Tag>)
      i++
    } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const items: string[] = []
      while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) {
        let item = lines[i++].replace(/^\s*([-*]|\d+\.)\s/, '')
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s/.test(lines[i])) item += ' ' + lines[i++].trim()
        items.push(item)
      }
      const List = ordered ? 'ol' : 'ul'
      blocks.push(
        <List key={k++} className={ordered ? 'list-decimal' : 'list-disc'}>
          {items.map((t, j) => (
            <li key={j}>{inline(t.replace(/^\[( |x)\]\s*/, (_, x) => (x === 'x' ? '☑ ' : '☐ ')))}</li>
          ))}
        </List>
      )
    } else if (!line.trim() || /^(---+|\|?\s*:?-+)/.test(line.trim()) && line.trim().length > 2 && /^[-|: ]+$/.test(line.trim())) {
      i++
    } else {
      const para: string[] = []
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*]|\d+\.)\s)/.test(lines[i])) para.push(lines[i++])
      blocks.push(
        <p key={k++}>
          {para.map((p, j) => (
            <Fragment key={j}>
              {j > 0 && (p.startsWith('|') ? <br /> : ' ')}
              {inline(p)}
            </Fragment>
          ))}
        </p>
      )
    }
  }
  return <div className="md">{blocks}</div>
}
