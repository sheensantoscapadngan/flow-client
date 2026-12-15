// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/reasoning.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: Flow's tokens; thinking stays folded
// (no auto-open while it streams); a thought with no text (Claude may keep it to itself) is one line that does not open.
import * as Collapsible from '@radix-ui/react-collapsible'
import { Brain, ChevronRight } from 'lucide-react'
import { memo } from 'react'
import { cn } from '../ui/cn'
import { Shimmer } from './shimmer'

export const Reasoning = memo(({ text, streaming, className }: { text: string; streaming: boolean; className?: string }) => {
  const label = streaming ? <Shimmer>Thinking…</Shimmer> : <span>Thought</span>
  if (!text.trim())
    return (
      <div className={cn('flex h-6 items-center gap-2 text-[12px] text-muted [&_svg]:size-3.5', className)} data-testid="reasoning">
        <Brain /> {label}
      </div>
    )
  return (
    <Collapsible.Root className={cn('group/reasoning', className)} data-testid="reasoning">
      <Collapsible.Trigger className="flex h-6 cursor-pointer items-center gap-2 text-[12px] text-muted transition-colors duration-150 hover:text-text [&_svg]:size-3.5">
        <Brain /> {label}
        <ChevronRight className="transition-transform duration-150 group-data-[state=open]/reasoning:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Content className="collapsible-content">
        <p className="m-0 whitespace-pre-wrap border-l border-border py-1 pl-3 text-[12px] leading-[1.55] text-muted">{text}</p>
      </Collapsible.Content>
    </Collapsible.Root>
  )
})
Reasoning.displayName = 'Reasoning'
