// A choice from a short, fixed list: the browser's own select box, drawn as the app's fields are. Every select in the
// app is this one (tests/unit/float.test.ts), so its text always has its whole line and its arrow sits where a field's
// does. Its list is the system's own, which nothing in the page can cut off.
import { ChevronDown } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from './cn'

/** `className` sizes the box (its width; h-8 for a taller one). */
export function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span className={cn('relative inline-flex h-7 min-w-0 text-[12px]', className)}>
      <select {...props}
        className="h-full w-full min-w-0 cursor-pointer appearance-none truncate rounded-md border border-border bg-surface py-0 pr-7 pl-2 text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-60">
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
    </span>
  )
}
