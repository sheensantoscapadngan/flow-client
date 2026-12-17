// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/tool.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: Flow's tokens and the normalised
// ToolCall (src/shared/chat.ts) instead of the AI SDK's parts; one quiet row per call with a kind icon, the call in
// words, and its status; open, it shows the command, the edit as a diff, and the result.
import * as Collapsible from '@radix-ui/react-collapsible'
import { Bot, ChevronRight, FilePen, FileText, Globe, LoaderCircle, MousePointer2, Search, Terminal, Wrench, X } from 'lucide-react'
import { memo } from 'react'
import type { FileDiff, ToolCall, ToolKind } from '../../../shared/chat'
import { cn } from '../ui/cn'
import { CodeBlock, languageOf } from './code-block'

const ICONS: Record<ToolKind, typeof FileText> = { read: FileText, search: Search, edit: FilePen, run: Terminal, web: Globe, agent: Bot, browser: MousePointer2, other: Wrench }
const MAX_OUTPUT = 6000

export const Tool = memo(({ call, className, onImage }: { call: ToolCall; className?: string; onImage?: (src: string) => void }) => {
  const Icon = ICONS[call.kind]
  const hasBody = Boolean(call.diff?.length || call.output || call.image || (call.kind === 'run' && call.target) || call.kind === 'other')
  const row = (
    <>
      <Icon className="text-muted" />
      <span className="min-w-0 truncate">{call.title}</span>
      {call.status === 'running' && <LoaderCircle className="animate-spin text-muted" aria-label="Running" />}
      {call.status === 'error' && <X className="text-failed" aria-label="Failed" />}
      {hasBody && <ChevronRight className="ml-auto text-muted opacity-55 transition-[opacity,transform] duration-150 group-hover/tool:opacity-100 group-data-[state=open]/tool:rotate-90 group-data-[state=open]/tool:opacity-100" />}
    </>
  )
  const rowClass = 'flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[12px] text-muted [&_svg]:size-3.5 [&_svg]:shrink-0'
  if (!hasBody)
    return (
      <div className={cn(rowClass, className)} data-testid="tool" data-status={call.status}>
        {row}
      </div>
    )
  return (
    <Collapsible.Root className={cn('group/tool', className)} data-testid="tool" data-status={call.status}>
      <Collapsible.Trigger className={cn(rowClass, 'cursor-pointer transition-colors duration-150 hover:bg-hover hover:text-text')}>{row}</Collapsible.Trigger>
      <Collapsible.Content className="collapsible-content">
        <div className="ml-[22px] mt-1 mb-2 flex flex-col gap-2">
          {call.kind === 'run' && call.target && <CodeBlock code={call.target} language="bash" className="rounded-md bg-surface-2 px-2.5 py-1.5" />}
          {call.kind === 'other' && call.input != null && (
            <CodeBlock code={JSON.stringify(call.input, null, 2)} language="json" className="max-h-[200px] rounded-md bg-surface-2 px-2.5 py-1.5" />
          )}
          {call.diff?.map((d) => <Diff key={d.path} diff={d} />)}
          {call.image && (
            <button type="button" onClick={() => onImage?.(call.image!)} disabled={!onImage} title="Show it large"
              className="w-fit cursor-zoom-in overflow-hidden rounded-md border border-border bg-surface-2 disabled:cursor-default" data-testid="tool-shot">
              <img src={call.image} alt={call.title} className="block max-h-[160px] max-w-[260px] object-contain object-top" draggable={false} />
            </button>
          )}
          {call.output && (
            <pre className={cn('m-0 max-h-[220px] overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-2 px-2.5 py-1.5 font-mono text-[11.5px] leading-[1.5]',
              call.status === 'error' ? 'text-failed' : 'text-muted')}>
              {call.output.length > MAX_OUTPUT ? call.output.slice(0, MAX_OUTPUT) + '\n…' : call.output}
            </pre>
          )}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  )
})
Tool.displayName = 'Tool'

const MAX_DIFF_LINES = 80

/** An edit as a small diff: removed lines, then added ones, per change. A new file is all added. */
export function Diff({ diff }: { diff: FileDiff }) {
  const lang = languageOf(diff.path)
  let shown = 0
  return (
    <div className="overflow-hidden rounded-md border border-border font-mono text-[11.5px] leading-[1.5]" data-testid="diff">
      <div className="flex h-7 items-center gap-2 border-b border-border bg-surface-2 px-2.5 text-[11px] text-muted">
        <span className="min-w-0 truncate" title={diff.path}>{diff.path}</span>
        {diff.created && <span className="text-muted">new file</span>}
      </div>
      <div className="max-h-[260px] overflow-auto">
        {diff.hunks.map((h, i) => {
          const rows = [...h.removed.map((l) => ['-', l] as const), ...h.added.map((l) => ['+', l] as const)]
          const room = Math.max(0, MAX_DIFF_LINES - shown)
          shown += rows.length
          return (
            <div key={i} className={cn(i > 0 && 'border-t border-border')}>
              {rows.slice(0, room).map(([sign, l], j) => (
                <div key={j} className={cn('flex whitespace-pre px-2.5', sign === '-' ? 'diff-del' : 'diff-add')}>
                  <span className="w-4 shrink-0 select-none text-muted">{sign}</span>
                  {lang ? <CodeBlock code={l || ' '} language={lang} className="overflow-visible" /> : <span>{l}</span>}
                </div>
              ))}
            </div>
          )
        })}
        {shown > MAX_DIFF_LINES && <div className="px-2.5 py-1 text-muted">{shown - MAX_DIFF_LINES} more lines</div>}
      </div>
    </div>
  )
}
