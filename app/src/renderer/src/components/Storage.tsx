// Storage on a machine's own page (design.md section 13, "Docker storage keeps itself in check"): a plain warning while
// its disk is low, and one quiet line with what Flow last cleaned up of Docker's storage there, which opens to what that
// was, what uses the space now, and whether Flow trims the build cache. Nothing at all on a machine where no app was
// ever set up and the disk has room. The words are shared/storage.ts.
import { useState } from 'react'
import type { Capacity } from '../../../shared/machines'
import { lowDisk, onDay, removedRows, storageLine, trimWords, usingRows, type StorageRow } from '../../../shared/storage'
import { useResource } from '../resource'
import { flow } from '../api'
import { settingKey, storage } from '../settings-data'
import { Checkbox } from '../ui/checkbox'
import { DisclosureRow, PANEL, ProblemRow, Section } from './MachinePage'

/** The changes to the setting, one after another, so the last click is what a machine keeps. */
let saving: Promise<unknown> = Promise.resolve()
let clicks = 0

export function StorageSection({ machine, capacity }: {
  /** The machine's id, or null for this one. */
  machine: string | null
  capacity: Capacity | null | undefined
}) {
  const key = settingKey(machine)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The machine's last report until its own answer is in; a report without the part is a Flow that has none.
  const known = capacity?.storage
  const read = useResource(storage, key, { every: 60_000, arg: undefined, fresh: true, on: Boolean(known) }).value
  const s = (known && read) || known || null
  const low = lowDisk(capacity?.disk, s)
  if (!s && !low) return null

  // Shown at once; the machine's answer takes its place, and only a failed save puts it back.
  const trim = (on: boolean) => {
    const id = `trim-${++clicks}`
    setError(null)
    if (storage.base(key) === undefined && s) storage.seed(key, s)
    storage.overlay(key, id, (v) => v && { ...v, trim: on })
    saving = saving.then(async () => {
      const r = await flow().setStorage(machine, on).catch(() => null)
      if (r?.ok && r.value) storage.seed(key, r.value, { own: true })
      else setError('That was not saved. Try again.')
      storage.drop(key, id)
    })
  }

  const removed = s ? removedRows(s) : []
  const using = usingRows(s)
  return (
    <Section title="Storage" testid="storage">
      <ul className={PANEL}>
        {low && (
          <ProblemRow tone="needs" id="disk" testid="disk-low">
            <span className="min-w-0 flex-1">
              <span className="font-medium">The disk is nearly full</span>
              <span className="text-muted"><span aria-hidden className="text-faint"> · </span>{low.left}</span>
              {low.uses && <span className="block text-[12px] text-muted" data-testid="disk-low-uses">{low.uses}</span>}
            </span>
          </ProblemRow>
        )}
        {s && (
          <DisclosureRow open={open} onToggle={() => setOpen((v) => !v)} label="Docker storage" testid="storage-line"
            detail={storageLine(s)} />
        )}
        {s && open && (
          <li className="flex flex-col gap-4 px-4 py-3 text-[13px]" data-testid="storage-details">
            {removed.length > 0 && <Rows title={`Removed ${onDay(s.cleaned!.at)}`} rows={removed} testid="storage-removed" />}
            {using.length > 0 && <Rows title="Taking up space now" rows={using} testid="storage-using" />}
            <p className="m-0 text-[12px] text-muted" data-testid="storage-when">
              Flow looks once a day and after a card’s work is removed, and never while an app is being built.
              {s.checked && ` It last looked ${onDay(s.checked)}.`}
            </p>
            <label className="flex min-w-0 cursor-pointer items-start gap-3" data-testid="storage-trim">
              <Checkbox className="mt-0.5" checked={s.trim} onChange={(e) => trim(e.target.checked)} data-testid="storage-trim-toggle" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">Trim Docker’s build cache</span>
                <span className="text-[12px] text-muted">{trimWords(s)}</span>
              </span>
            </label>
          </li>
        )}
      </ul>
      {error && <p className="mt-2 mb-0 px-1 text-[12px] text-failed" role="alert" data-testid="storage-error">{error}</p>}
    </Section>
  )
}

function Rows({ title, rows, testid }: { title: string; rows: StorageRow[]; testid: string }) {
  return (
    <div data-testid={testid}>
      <h3 className="m-0 mb-1 text-[12px] font-normal text-muted">{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {rows.map((r) => (
          <li key={r.id} className="flex min-w-0 items-baseline gap-3" data-testid="storage-row" data-id={r.id}>
            <span className="min-w-0 flex-1">
              {r.label}
              {r.note && <span className="text-muted"><span aria-hidden className="text-faint"> · </span>{r.note}</span>}
            </span>
            <span className="flex-none text-muted tabular-nums">{r.value}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
