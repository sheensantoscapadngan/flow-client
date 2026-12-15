// This Mac's Connections: every ticket source the engine reports (design.md section 11), each connected or not and as
// whom. Connect opens a small field to paste the source's key, with a link to where that key lives; the key goes to
// the engine and is not kept here.
import { useCallback, useEffect, useState } from 'react'
import type { Connection } from '../../../shared/tickets'
import { flow } from '../api'
import { Dot } from '../ui/badge'
import { Button } from '../ui/button'
import { SourceIcon } from './TicketChip'
import { couldnt, plainError } from '../../../shared/errors'
import { LoaderCircle } from 'lucide-react'
import { cn } from '../ui/cn'
import { ExternalMark } from './PrChip'

/** `rows`: only the rows, for This Mac's accounts group; otherwise a section of its own (during setup). */
export function Connections({ rows }: { rows?: boolean } = {}) {
  const [list, setList] = useState<Connection[] | null>(null)
  const refresh = useCallback(() => flow().connections().then(setList, () => setList([])), [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  if (!list?.length) return null
  if (rows) return <div className="divide-y divide-border" data-testid="connections">{list.map((c) => <Row key={c.source} c={c} onChanged={refresh} rows />)}</div>
  return (
    <section className="mt-2 overflow-hidden rounded-lg border border-border bg-surface" data-testid="connections">
      <h2 className="flex h-10 items-center px-4 text-[13px] font-medium">Connections</h2>
      <div className="divide-y divide-border border-t border-border">
        {list.map((c) => <Row key={c.source} c={c} onChanged={refresh} />)}
      </div>
    </section>
  )
}

function Row({ c, onChanged, rows }: { c: Connection; onChanged: () => Promise<unknown>; rows?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const disconnect = async () => {
    setBusy(true)
    setError(null)
    const r = await flow().disconnectSource(c.source)
    setBusy(false)
    if (!r.ok) setError(couldnt('disconnect', r.error))
    await onChanged()
  }

  return (
    <div className={cn('py-2', rows ? 'pr-4 pl-6' : 'px-4')} data-testid="connection" data-source={c.source} data-connected={c.connected}>
      <div className="flex min-h-8 items-start gap-3">
        <span className="flex h-8 flex-none items-center gap-3">
          <Dot tone={c.connected ? 'ready' : 'neutral'} label={c.connected ? 'Connected' : 'Not connected'} />
          {/* Among This Mac's checks the row reads like them: "Linear · Not connected.", no logo. */}
          <span className="flex items-center gap-1.5 font-medium">{!rows && <SourceIcon source={c.source} />}{c.title}</span>
        </span>
        {open && !c.connected ? (
          // Connecting takes the row's right side: the key field, Connect, Cancel.
          <ConnectKey c={c} buttons className="ml-auto w-[420px] max-w-full" onCancel={() => setOpen(false)} onConnected={async () => { setOpen(false); await onChanged() }} />
        ) : (
          <>
            <span className={cn('min-w-0 flex-1 truncate leading-8 text-muted', rows && '-ml-3')} data-testid="connection-account">
              {rows && <span aria-hidden className="text-faint">{'\u00a0· '}</span>}
              {c.connected ? (c.account ? `Connected as ${c.account}` : 'Connected') : 'Not connected'}{rows && '.'}
            </span>
            <span className="flex h-8 items-center">
              {c.connected ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void disconnect()} data-testid="connection-disconnect">Disconnect</Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="connection-connect">Connect</Button>
              )}
            </span>
          </>
        )}
      </div>
      {error && <p className="m-0 pb-2 pl-[18px] text-[12px] text-failed" role="alert" data-testid="connection-error">{error}</p>}
    </div>
  )
}

/**
 * Paste a source's key: one field with "Get a key" inside it on the right. Enter connects and Esc goes
 * back. `buttons` adds Connect and Cancel beside it (This Mac); New card has none. A refused key turns the border red
 * and says why in one line.
 */
export function ConnectKey({ c, onConnected, onCancel, buttons, className }: {
  c: Connection
  onConnected: () => void | Promise<void>
  onCancel: () => void
  buttons?: boolean
  className?: string
}) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (!key.trim() || busy) return
    setBusy(true)
    setError(null)
    const r = await flow().connectSource(c.source, key)
    setBusy(false)
    if (!r.ok) return setError(plainError(r.error ?? '') || `${c.title} didn't accept that key.`)
    setKey('')
    await onConnected()
  }
  return (
    <form className={cn('flex min-w-0 flex-col gap-1.5', className)} onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void save() }} data-testid="connect-key">
      <div className="flex min-w-0 items-center gap-2">
        <div className={cn('flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border bg-surface pr-2.5 pl-1 focus-within:border-ring/70 focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--ring)_18%,transparent)]',
          error ? 'border-failed' : 'border-border-strong')}>
          <span className="ml-1.5 flex flex-none text-muted"><SourceIcon source={c.source} /></span>
          <input type="password" autoFocus autoComplete="off" spellCheck={false} value={key} disabled={busy}
            placeholder={`Paste your ${c.title} API key`} aria-label={`${c.title} key`} aria-invalid={Boolean(error)}
            onChange={(e) => (setKey(e.target.value), setError(null))}
            onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onCancel())}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 px-1 text-[13px] shadow-none outline-none placeholder:text-faint focus:border-0 focus:shadow-none"
            data-testid="connection-key" />
          {busy && <LoaderCircle className="size-3.5 flex-none animate-spin text-faint" aria-label="Connecting" />}
          {c.keyUrl && (
            <button type="button" onClick={() => void flow().openSourceUrl(c.keyUrl!)} data-testid="connection-key-link"
              className="inline-flex flex-none cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
              Get a key<ExternalMark />
            </button>
          )}
        </div>
        {buttons && (
          <>
            <Button type="submit" size="sm" loading={busy} disabled={!key.trim()} data-testid="connection-save">Connect</Button>
            <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
          </>
        )}
      </div>
      {error && <p className="m-0 text-[12px] text-failed" role="alert" data-testid="connection-error">{error}</p>}
    </form>
  )
}
