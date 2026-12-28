// Buttons in the shadcn manner: monochrome primary, outline, ghost; 32px by default, 28px small.
import { Slot } from '@radix-ui/react-slot'
import { LoaderCircle } from 'lucide-react'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from './cn'
import { keys } from '../os'

export const buttonVariants = cva(
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-fg hover:bg-primary/85',
        outline: 'border border-border bg-surface text-text hover:bg-hover',
        ghost: 'text-muted hover:bg-hover hover:text-text',
        link: 'h-auto px-0 text-text underline-offset-4 hover:underline'
      },
      size: { default: 'h-8 px-3 text-[13px]', sm: 'h-7 px-2.5 text-xs', icon: 'size-7' }
    },
    // A link is text: no height or padding, whatever size it is given.
    compoundVariants: [{ variant: 'link', class: 'h-auto px-0' }],
    defaultVariants: { variant: 'outline', size: 'default' }
  }
)

/** `loading`: a spinner in the place of the button's icon, or before its label when it has none, and the button
 * disabled. The button draws it and hides its icon, so no caller adds a spinner of its own. `kbd`: a shortcut hint
 * after the label. */
export function Button({ className, variant, size, asChild, loading, kbd, children, disabled, ...props }: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean; loading?: boolean; kbd?: string }) {
  if (asChild) return <Slot className={cn(buttonVariants({ variant, size }), className)} {...props}>{children}</Slot>
  return (
    <button className={cn(buttonVariants({ variant, size }), loading && '[&>svg~svg]:hidden', className)} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading && <LoaderCircle className="animate-spin" aria-hidden />}
      {children}
      {kbd && <kbd className="ml-0.5 font-sans text-[11px] font-medium opacity-60">{keys(kbd)}</kbd>}
    </button>
  )
}
