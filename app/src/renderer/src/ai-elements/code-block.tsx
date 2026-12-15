// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/code-block.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: highlights through the Streamdown
// code plugin's Shiki (one highlighter for the whole app) and shows plain text until it is ready; no language
// picker, line numbers or copy button.
import { code as shiki } from '@streamdown/code'
import { memo, useEffect, useState, type CSSProperties } from 'react'
import type { BundledLanguage, ThemedToken } from 'shiki'
import { cn } from '../ui/cn'

const THEMES: ['github-light', 'github-dark'] = ['github-light', 'github-dark']

const LANGS: Record<string, BundledLanguage> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', mts: 'typescript', tsx: 'tsx', py: 'python',
  rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', css: 'css', scss: 'scss', html: 'html', json: 'json',
  md: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'toml', sh: 'bash', sql: 'sql', php: 'php', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp'
}

/** The language for a file name, or null to show it plain. */
export const languageOf = (path: string): BundledLanguage | null => LANGS[path.split('.').pop()?.toLowerCase() ?? ''] ?? null

export const CodeBlock = memo(({ code, language, className }: { code: string; language: BundledLanguage | null; className?: string }) => {
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null)
  useEffect(() => {
    if (!language || !shiki.supportsLanguage(language)) return setTokens(null)
    let live = true
    const done = (r: { tokens: ThemedToken[][] }) => live && setTokens(r.tokens)
    const now = shiki.highlight({ code, language, themes: THEMES }, done)
    if (now) done(now)
    return () => {
      live = false
    }
  }, [code, language])
  return (
    <pre className={cn('code-block m-0 overflow-x-auto font-mono text-[12px] leading-[1.55]', className)}>
      <code>
        {tokens
          ? tokens.map((line, i) => (
              <span key={i} className="block min-h-[1lh]">
                {line.map((t, j) => (
                  <span key={j} style={{ color: t.color, ...(t.htmlStyle as CSSProperties) }}>{t.content}</span>
                ))}
              </span>
            ))
          : code}
      </code>
    </pre>
  )
})
CodeBlock.displayName = 'CodeBlock'
