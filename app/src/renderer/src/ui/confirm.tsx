// A question before something that cannot be taken back (Stop, Post): a title, one line, Cancel and the action.
import type { ReactNode } from 'react'
import { Button } from './button'
import { cn } from './cn'
import { useEscape } from './escape'

export function Confirm({ title, children, action, onConfirm, onCancel, testid = 'confirm', busy, className }: {
  title: string
  children?: ReactNode
  action: string
  onConfirm: () => void
  onCancel: () => void
  testid?: string
  /** The action is under way, or waits for something first. */
  busy?: boolean
  className?: string
}) {
  useEscape(onCancel)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className={cn('dialog w-[400px] max-w-[calc(100vw-32px)]', className)} data-testid={testid}>
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        {children && <div className="text-[13px] text-muted">{children}</div>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button variant="default" autoFocus loading={busy} onClick={onConfirm} data-testid={`${testid}-ok`}>{action}</Button>
        </div>
      </div>
    </div>
  )
}
