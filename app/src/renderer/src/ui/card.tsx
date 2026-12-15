import type { HTMLAttributes } from 'react'
import { cn } from './cn'

/** A surface: the card colour, a hairline border, the app's radius. */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-lg border border-border bg-surface', className)} {...props} />
}
