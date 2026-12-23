// Deleting a card (design.md section 23, `flow delete`): "Delete card…" in a change's or a review's ⋯, and the confirm
// it opens. The confirm says what goes (the card, its chats and record here, its worktree and local branch, its stack),
// that nothing on GitHub changes, and what runs on it is stopped first. Work not committed or not pushed needs a
// second confirm, Delete anyway, as Mark done's does. It can be closed while it deletes: a toast says how it ended.
import { useEffect, useRef, useState } from 'react'
import { deleteWords, progressOf, type DeleteCheck } from '../../../shared/done'
import type { StreamLine } from '../../../shared/types'
import { plainError } from '../../../shared/errors'
import { DELETE_CHECKING, DELETE_WAIT, deleteAfterCheck } from '../../../shared/waiting'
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
  // Deleted with the page left meanwhile: only the toast says so, and the page they are on stays.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const item = ended ? null : { label: 'Delete card…', onSelect: () => setOpen(true), testid: 'menu-delete' }
  const dialog = open ? <DeleteDialog name={name} kind={kind} onClose={() => setOpen(false)} onDeleted={() => here.current && onDeleted()} toast={toast} /> : null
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
  useEscape(onClose)
  const go = async (force: boolean) => {
    setError(null)
    setRun({ label: 'Stopping what runs on it…' })
    let browser: { stack: string; slot: number }[] = []
    let failure: string | null = null
    const onLine = (l: StreamLine) => {
      const p = progressOf(l)
      if (live.current && p && 'label' in p) setRun({ label: `${p.label}…`, n: p.n, of: p.of })
      if (l.type === 'flow' && l.event === 'deleted' && l.deleted && typeof l.deleted === 'object') {
        const b = (l.deleted as { browser?: unknown }).browser
        browser = Array.isArray(b) ? b.filter((x): x is { stack: string; slot: number } => typeof x?.stack === 'string' && typeof x?.slot === 'number') : []
      }
      if (l.type === 'flow' && l.event === 'exit' && l.code) failure = lastLine(String(l.error ?? '')) || 'It was not deleted.'
    }
    const r = await flow().deleteCard(name, force, onLine)
    if (!r.ok || failure) {
      const why = plainError(r.error ?? failure)
      if (!live.current) return toast(why, 'error')
      setRun(null)
      setError(why)
      return
    }
    // The browser pane's sign-ins for the slot it gave back go with the slot's data, as on Done.
    for (const b of browser) void flow().clearSlotProfile(b.stack, b.slot)
    toast(kind === 'review' ? 'Review deleted.' : 'Card deleted.', 'info')
    onDeleted()
  }
  // Delete clicked while Flow checks what deleting would lose: taken at once, it deletes once the check answers, or
  // shows the second confirm first when work would be lost (shared/waiting.ts).
  const [waiting, setWaiting] = useState(false)
  const answered = check !== undefined || Boolean(askError)
  useEffect(() => {
    if (!waiting || !answered) return
    setWaiting(false)
    const after = askError ? 'none' : deleteAfterCheck(check)
    if (after === 'confirm') setLosing(true)
    else if (after === 'delete') void go(false)
  }, [waiting, answered]) // eslint-disable-line react-hooks/exhaustive-deps
  const click = () => {
    if (run || waiting) return
    if (!answered) return setWaiting(true)
    if (check?.pending && !losing) return setLosing(true)
    void go(losing)
  }
  const words = check ? deleteWords(check) : null
  const what = kind === 'review' ? 'review' : 'card'
  const title = losing ? 'Delete work not pushed?' : `Delete this ${what}?`
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="alertdialog" data-intent-region="" aria-label={title} className="dialog w-[460px] max-w-[calc(100vw-32px)]" data-testid="delete-dialog" data-step={losing ? 'lost' : 'confirm'}>
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="flex flex-col gap-2 text-[13px] text-muted">
          {askError ? (
            <p className="m-0 text-failed" data-testid="delete-error">Flow couldn’t say what deleting removes: {askError}</p>
          ) : check === undefined ? (
            <p className="m-0" data-testid="delete-checking">{DELETE_CHECKING}</p>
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
          {waiting && (
            <p className="m-0 flex flex-wrap items-center gap-x-2" role="status" data-testid="delete-waiting">
              <span className="text-text">{DELETE_WAIT}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-[13px]" onClick={() => setWaiting(false)} data-testid="delete-waiting-cancel">Cancel</Button>
            </p>
          )}
          {error && <p className="m-0 text-failed" data-testid="delete-failed">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          {/* It can't be undone: Cancel has the focus, so Enter never deletes by accident. */}
          <Button variant="ghost" autoFocus onClick={onClose} data-testid="delete-cancel">{error || run ? 'Close' : 'Cancel'}</Button>
          {/* With work not pushed, the first button only leads to the second confirm; Delete anyway then deletes it. */}
          {/* Never refused while Flow checks: the click waits for the answer (above). Only a Flow that can't delete
              cards leaves nothing to do, and the confirm says so. With no answer, a click deletes as `flow delete`
              does: it still refuses to lose work not pushed without Delete anyway. */}
          <Button variant="default" loading={Boolean(run)} disabled={check === null} data-testid="delete-ok" data-intent="delete"
            data-phase={waiting ? 'saved' : undefined} onClick={click}>
            {losing ? 'Delete anyway' : check?.pending ? 'Delete…' : `Delete ${what}`}
          </Button>
        </div>
      </div>
    </div>
  )
}

const lastLine = (s: string) => (s.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '').replace(/^flow: /, '')
