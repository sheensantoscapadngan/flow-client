// Settings' Troubleshooting (design.md section 34): when something goes wrong, Flow's own logs saved as a zip to send
// to Flow's developer, the diagnostics copied as text, and the app's logs folder, behind one row until asked for. The
// main process asks the engine for them (`flow support-bundle`), which keeps only Flow's own records.
import { useState, type ReactNode } from 'react'
import type { SupportSaved } from '../../../shared/support'
import { flow } from '../api'
import { Button } from '../ui/button'
import { DisclosureRow, PANEL, Section } from './MachinePage'
import { OS, thisMachine } from '../os'
import { plainError } from '../../../shared/errors'

const ROW = 'flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-[13px]'

function Row({ title, says, testid, children }: { title: string; says: string; testid: string; children: ReactNode }) {
  return (
    <li className={ROW} data-testid={testid}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-[12px] text-muted">{says}</span>
      </span>
      <span className="flex flex-none items-center gap-2">{children}</span>
    </li>
  )
}

export function Troubleshooting() {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<SupportSaved | null>(null)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    const r = await flow().support.save()
    setSaving(false)
    if (!r.ok) return setError((r.error && plainError(r.error)) || 'The logs were not saved.')
    // Closing the save dialog saves nothing and leaves the row as it was.
    if (r.value) setSaved(r.value)
  }
  const copy = async () => {
    setCopying(true)
    setError(null)
    const r = await flow().support.diagnostics()
    setCopying(false)
    if (!r.ok) return setError((r.error && plainError(r.error)) || 'The diagnostics were not copied.')
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  const name = saved?.path.split('/').pop()

  return (
    <Section title="Troubleshooting" testid="troubleshooting"
      aside={<span className="min-w-0 truncate text-[12px] text-muted">For when something goes wrong</span>}>
      <ul className={PANEL}>
        <DisclosureRow open={open} onToggle={() => setOpen(!open)} label="Logs for Flow's developer"
          detail="Save logs for support, Copy diagnostics, Logs folder" testid="support-more" />
        {open && (
          <>
            <Row title="Save logs for support" testid="support-save-row"
              says={saved ? `Saved ${name}. Send it to Flow's developer.` : "A zip of Flow's own logs to send to Flow's developer."}>
              {saved && (
                <Button variant="link" className="text-[12px] text-muted" onClick={() => void flow().support.show()} data-testid="support-show">
                  {OS === 'mac' ? 'Show in Finder' : 'Show in folder'}
                </Button>
              )}
              <Button size="sm" loading={saving} onClick={() => void save()} data-testid="support-save">Save logs…</Button>
            </Row>
            <Row title="Copy diagnostics" testid="support-copy-row" says={`Versions and Flow's checks of ${thisMachine}, as text to paste in a message.`}>
              <Button size="sm" loading={copying} onClick={() => void copy()} data-testid="support-copy">{copied ? 'Copied' : 'Copy'}</Button>
            </Row>
            <Row title="Logs folder" testid="support-logs-row" says="Where the app keeps its own log.">
              <Button size="sm" onClick={() => void flow().support.logsFolder()} data-testid="support-logs">Open</Button>
            </Row>
          </>
        )}
      </ul>
      {error && <p className="mt-2 mb-0 px-1 text-[12px] text-failed" data-testid="support-error">{error}</p>}
    </Section>
  )
}
