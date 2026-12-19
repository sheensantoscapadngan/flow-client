// Deleting a card (design.md section 23, `flow delete`): "Delete card…" in a change's or a review's ⋯, and the confirm
// it opens. The confirm says what goes (the card, its chats and record here, its worktree and local branch, its stack),
// that nothing on GitHub changes, and what runs on it is stopped first. Work not committed or not pushed needs a
// second confirm, Delete anyway, as Mark done's does.
import { useEffect, useRef, useState } from 'react'
import { deleteWords, progressOf, type DeleteCheck } from '../../../shared/done'
import type { StreamLine } from '../../../shared/types'
import { plainError } from '../../../shared/errors'
import { flow } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import type { MenuItem } from '../ui/menu'
import type { Toast } from '../intent'

/** Delete card… for the card's ⋯ (`item`, none on a card that has ended), with the confirm it opens (`dialog`).
 * `onDeleted` runs once it is gone: the page leaves the card. */
export function useDeleteCard(name: string, kind: 'build' | 'review', ended: boolean, onDeleted: () => void, toast: Toast): { item: MenuItem | null; dialog: React.ReactNode } {
  const [open, setOpen] = useState(false)
  const item = ended ? null : { label: 'Delete card…', onSelect: () => setOpen(true), testid: 'menu-delete' }
  const dialog = open ? <DeleteDialog name={name} kind={kind} onClose={() => setOpen(false)} onDeleted={onDeleted} toast={toast} /> : null
  return { item, dialog }
}

type Run = { label: string; n?: number; of?: number }

export function DeleteDialog({ name, kind, onClose, onDeleted, toast }: {
  name: string
  kind: 'build' | 'review'
  onClose: () => void
  onDeleted: () => void
  toast: Toast
}) {
  // undefined while asking; null when the card's Flow can't delete cards yet.
  const [check, setCheck] = useState<DeleteCheck | null | undefined>(undefined)
  const [askError, setAskError] = useState<string | null>(null)
  // Work not pushed: the second step, Delete anyway.
  const [losing, setLosing] = useState(false)
  const [run, setRun] = useState<Run | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])
  useEffect(() => {
    void flow().deleteCheck(name).then((r) => {
      if (!live.current) return
      if (r.ok) setCheck(r.value ?? null)
      else setAskError(r.error ?? 'Flow did not answer.')
    })
  }, [name])
  useEscape(() => {
    if (!run) onClose()
  })
  const go = async (force: boolean) => {
    setError(null)
    setRun({ label: 'Stopping what runs on it…' })
    let browser: { stack: string; slot: number }[] = []
    let failure: string | null = null
    const onLine = (l: StreamLine) => {
      const p = progressOf(l)
      if (p && 'label' in p) setRun({ label: `${p.label}…`, n: p.n, of: p.of })
      if (l.type === 'flow' && l.event === 'deleted' && l.deleted && typeof l.deleted === 'object') {
        const b = (l.deleted as { browser?: unknown }).browser
        browser = Array.isArray(b) ? b.filter((x): x is { stack: string; slot: number } => typeof x?.stack === 'string' && typeof x?.slot === 'number') : []
      }
      if (l.type === 'flow' && l.event === 'exit' && l.code) failure = lastLine(String(l.error ?? '')) || 'It was not deleted.'
    }
    const r = await flow().deleteCard(name, force, onLine)
    if (!live.current) return
    if (!r.ok || failure) {
      setRun(null)
      setError(plainError(r.error ?? failure))
      return
    }
    // The browser pane's sign-ins for the slot it gave back go with the slot's data, as on Done.
    for (const b of browser) void flow().clearSlotProfile(b.stack, b.slot)
    toast(kind === 'review' ? 'Review deleted.' : 'Card deleted.', 'info')
    onDeleted()
  }
  const words = check ? deleteWords(check) : null
  const what = kind === 'review' ? 'review' : 'card'
  const title = losing ? 'Delete work not pushed?' : `Delete this ${what}?`
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !run && onClose()}>
      <div role="alertdialog" data-intent-region="" aria-label={title} className="dialog w-[460px] max-w-[calc(100vw-32px)]" data-testid="delete-dialog" data-step={losing ? 'lost' : 'confirm'}>
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="flex flex-col gap-2 text-[13px] text-muted">
          {askError ? (
            <p className="m-0 text-failed" data-testid="delete-error">Flow couldn’t say what deleting removes: {askError}</p>
          ) : check === undefined ? (
            <p className="m-0">Checking what it removes…</p>
          ) : check === null ? (
            <p className="m-0" data-testid="delete-unsupported">The Flow this {what} runs on can’t delete {what}s yet. Update Flow there first.</p>
          ) : losing ? (
            <>
              <p className="m-0 text-text" data-testid="delete-lost">{words!.lost}</p>
              <p className="m-0">Push it first if you want to keep it. Nothing else changes: GitHub stays as it is.</p>
            </>
          ) : (
            <>
              <p className="m-0 text-text" data-testid="delete-goes">{words!.goes}</p>
              {words!.running && <p className="m-0" data-testid="delete-running">{words!.running}</p>}
              <p className="m-0" data-testid="delete-stays">{words!.stays}</p>
              {words!.lost && <p className="m-0 text-text" data-testid="delete-pending">{words!.lost}</p>}
              <p className="m-0">This can’t be undone.</p>
            </>
          )}
          {run && (
            <div className="flex flex-col gap-1.5 pt-1" data-testid="delete-progress" aria-live="polite">
              <span className="text-text">{run.label}{run.n ? ` ${run.n} of ${run.of}` : ''}</span>
              <span className="h-1 overflow-hidden rounded-full bg-hover" aria-hidden>
                <span className={cn('block h-full rounded-full bg-primary transition-[width] duration-300', !run.n && 'w-1/6 animate-pulse')}
                  style={run.n && run.of ? { width: `${(run.n / run.of) * 100}%` } : undefined} />
              </span>
            </div>
          )}
          {error && <p className="m-0 text-failed" data-testid="delete-failed">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          {/* It can't be undone: Cancel has the focus, so Enter never deletes by accident. */}
          <Button variant="ghost" autoFocus onClick={onClose} disabled={Boolean(run)} data-testid="delete-cancel">{error ? 'Close' : 'Cancel'}</Button>
          {/* With work not pushed, the first button only leads to the second confirm; Delete anyway then deletes it. */}
          <Button variant="default" loading={Boolean(run)} disabled={!check} title={check ? undefined : 'Flow is checking what deleting it would lose first'} data-testid="delete-ok" data-intent="delete"
            onClick={() => (run ? undefined : check?.pending && !losing ? setLosing(true) : void go(losing))}>
            {losing ? 'Delete anyway' : check?.pending ? 'Delete…' : `Delete ${what}`}
          </Button>
        </div>
      </div>
    </div>
  )
}

const lastLine = (s: string) => (s.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '').replace(/^flow: /, '')
