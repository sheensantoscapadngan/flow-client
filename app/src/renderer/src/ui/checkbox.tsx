// A checkbox in the app's own look: 16 px, radius 4, the accent colour when checked, never the
// OS's black box. A real <input type="checkbox">, so labels, keyboard and tests treat it as one.
import { Check } from 'lucide-react'
import type { InputHTMLAttributes } from 'react'
import { cn } from './cn'

export function Checkbox({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <span className={cn('relative inline-flex size-4 flex-none', className)}>
      <input type="checkbox" {...props}
        className="peer size-4 cursor-pointer appearance-none rounded-[4px] border border-border bg-bg outline-none transition-colors duration-150 checked:border-[var(--accent)] checked:bg-[var(--accent)] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-50" />
      <Check className="pointer-events-none absolute inset-0 m-auto hidden size-3 text-bg peer-checked:block" strokeWidth={3} aria-hidden />
    </span>
  )
}
