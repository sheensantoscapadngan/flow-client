// GitHub text (PR descriptions, comments, review threads, tickets) is Markdown with HTML mixed in: bots such as
// review bots and linked trackers write `<!-- markers -->`, `<details>`, `<summary>`, badges in `<picture>`/`<img>`,
// `<a href>` and `<h2>`. The app's Markdown renderer builds React elements and never injects HTML, so this turns that
// HTML into the Markdown it means (or drops it, for markers and badges) before rendering. Code, fenced or inline, is
// left exactly as written.

const TAGS = 'details|summary|sub|sup|div|span|p|picture|source|img|a|br|hr|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|strong|b|em|i|code|h[1-6]|blockquote|kbd|g-emoji|del|s|ins|small|center'
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'" }

/** Prose without code: HTML becomes Markdown. */
function prose(text: string): string {
  const inner = (s: string) => s.replace(/\s+/g, ' ').trim()
  let t = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<picture\b[\s\S]*?<\/picture>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n\n')
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, s: string) => (inner(s) ? `**${inner(s)}**` : ''))
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, s: string) => (inner(s) ? `*${inner(s)}*` : ''))
    .replace(/<(code|kbd)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, s: string) => (inner(s) ? `\`${inner(s)}\`` : ''))
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, s: string) => {
      const label = inner(s.replace(/<[^>]+>/g, ''))
      return !label ? '' : /^https?:/.test(href) ? `[${label}](${href.replace(/\s/g, '')})` : label
    })
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, s: string) => (inner(s) ? `\n\n${'#'.repeat(Number(n))} ${inner(s)}\n\n` : ''))
    .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, (_, s: string) => {
      const label = inner(s)
      return !label ? '' : label.startsWith('#') || label.startsWith('**') ? `\n\n${label}\n\n` : `\n\n**${label}**\n\n`
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(td|th)>/gi, ' · ')
    .replace(new RegExp(`</?(?:${TAGS})\\b[^>]*>`, 'gi'), (tag) => (/^<\/?(p|div|details|ul|ol|tr|table|blockquote|center)\b/i.test(tag) ? '\n\n' : ''))
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e.toLowerCase()] ?? m)
  t = t.replace(/ · (\n|$)/g, '$1')
  return t
}

/** GitHub text with its HTML turned into Markdown, ready for the Markdown renderer. */
export function githubMarkdown(text: string): string {
  if (!/[<&]/.test(text)) return text
  const out: string[] = []
  // Fenced blocks stay as written; outside them, inline code spans do too.
  const parts = text.replace(/\r/g, '').split(/(^```[\s\S]*?(?:^```.*$|(?![\s\S])))/m)
  for (const part of parts) {
    if (part.startsWith('```')) {
      out.push(part)
      continue
    }
    out.push(part.split(/(`[^`\n]+`)/).map((s) => (s.startsWith('`') && s.endsWith('`') && s.length > 1 ? s : prose(s))).join(''))
  }
  return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
