// Adapted from AI Elements (https://github.com/vercel/ai-elements, packages/elements/src/prompt-input.tsx),
// Copyright 2023 Vercel, Inc., Apache-2.0 (see LICENSE in this folder). Changed: Flow's tokens; a controlled
// composer whose attachments the chat owns (they upload as soon as they are added); paste and drop anywhere on the
// chat; Enter sends, Shift+Enter is a new line, Backspace in an empty box removes the last attachment, Esc stops;
// model pickers, menus, tabs and the AI SDK types are left out.
import { ArrowUp, FileText, ImagePlus, LoaderCircle, Plus, Square, X } from 'lucide-react'
import { useRef, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { AttachedFile } from '../../../shared/attachments'
import { cn } from '../ui/cn'

/** A file in a box, as its list keeps it (shared/attachments.ts). */
export type ComposerFile = AttachedFile

const bytes = (n?: number) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/** Files in a paste: screenshots and copied files; plain text pastes as text. */
export function pastedFiles(e: ClipboardEvent): File[] {
  const files: File[] = []
  for (const item of e.clipboardData?.items ?? []) if (item.kind === 'file') {
    const f = item.getAsFile()
    if (f) files.push(f)
  }
  return files
}

export function PromptInput({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('flex flex-col rounded-xl border border-border-strong bg-surface transition-[border-color,box-shadow] duration-150 focus-within:border-ring/70 focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--ring)_18%,transparent)]', className)} data-testid="composer">
      {children}
    </div>
  )
}

export function PromptInputAttachments({ files, onRemove, onOpen, className }: { files: ComposerFile[]; onRemove: (key: string) => void; onOpen?: (f: ComposerFile) => void; className?: string }) {
  if (!files.length) return null
  return (
    <div className={cn('flex flex-wrap gap-2', className ?? 'px-3 pt-3')} data-testid="composer-attachments">
      {files.map((f) => (
        <div key={f.key} className={cn('group/att relative flex items-center gap-1.5 overflow-hidden border bg-surface-2',
          f.state === 'failed' ? 'border-failed/60' : 'border-border', f.kind === 'image' && f.preview ? 'size-14 rounded-md' : 'h-7 rounded-md pr-6 pl-2')}
          title={f.error ?? f.name} data-testid="attachment-chip" data-state={f.state}>
          {f.kind === 'image' && f.preview ? (
            <button type="button" className="size-full cursor-zoom-in" onClick={() => onOpen?.(f)} aria-label={`Open ${f.name}`}>
              <img src={f.preview} alt={f.name} className="size-full object-cover" draggable={false} />
            </button>
          ) : (
            <>
              <FileText className="size-3.5 shrink-0 text-muted" />
              <span className="max-w-[160px] min-w-0 truncate text-[12px]">{f.name}</span>
              {f.size != null && <span className="shrink-0 text-[11px] text-muted">{bytes(f.size)}</span>}
            </>
          )}
          {f.state === 'uploading' && (
            <span className="absolute inset-0 flex items-center justify-center bg-bg/50"><LoaderCircle className="size-4 animate-spin text-muted" /></span>
          )}
          <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.key)} data-testid="attachment-remove"
            className={cn('absolute right-1 flex size-4 cursor-pointer items-center justify-center rounded-full bg-text/80 text-bg opacity-55 transition-opacity duration-150 group-hover/att:opacity-100 focus-visible:opacity-100 [&_svg]:size-2.5',
              f.kind === 'image' && f.preview ? 'top-1' : 'top-1/2 -translate-y-1/2')}>
            <X />
          </button>
        </div>
      ))}
    </div>
  )
}

export function PromptInputTextarea({ value, onChange, onSubmit, onStop, onPasteFiles, onPasteText, onRemoveLast, onFocus, placeholder, disabled, busy, inputRef }: {
  value: string
  onChange: (v: string) => void
  /** Enter sends; without it the box is a field in a form, where Enter is a new line. */
  onSubmit?: () => void
  onStop?: () => void
  onPasteFiles: (files: File[]) => void
  /** Text was pasted; true when the host took it, and nothing goes in the box. */
  onPasteText?: (text: string) => boolean
  onRemoveLast?: () => void
  /** The box took focus: the person is about to write. */
  onFocus?: () => void
  placeholder: string
  disabled?: boolean
  busy?: boolean
  inputRef?: React.Ref<HTMLTextAreaElement>
}) {
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onSubmit && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onSubmit()
    } else if (e.key === 'Escape' && busy && onStop) {
      e.preventDefault()
      onStop()
    } else if (e.key === 'Backspace' && !value && onRemoveLast) {
      onRemoveLast()
    }
  }
  return (
    <textarea
      ref={inputRef}
      rows={1}
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onFocus={onFocus}
      onKeyDown={keyDown}
      onPaste={(e) => {
        const files = pastedFiles(e)
        if (files.length) {
          e.preventDefault()
          onPasteFiles(files)
        } else if (onPasteText?.(e.clipboardData.getData('text/plain'))) e.preventDefault()
      }}
      className="composer-input block max-h-[200px] min-h-[44px] w-full resize-none border-0 bg-transparent px-3.5 pt-3 pb-1 text-[13px] leading-[1.5] text-text outline-none placeholder:text-faint disabled:cursor-not-allowed"
      data-testid="composer-input"
    />
  )
}

export function PromptInputFooter({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-1 px-2 pb-2">{children}</div>
}

/** The + button: pick files to attach. `pictures`: the box takes pictures only, and says so. */
export function PromptInputAddFiles({ onFiles, disabled, pictures, testid = 'composer-file' }: { onFiles: (files: File[]) => void; disabled?: boolean; pictures?: boolean; testid?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const label = pictures ? 'Attach pictures' : 'Attach files'
  return (
    <>
      <input ref={input} type="file" multiple className="hidden" aria-label={label} data-testid={testid} accept={pictures ? 'image/png,image/jpeg,image/gif,image/webp' : undefined}
        onChange={(e) => {
          if (e.currentTarget.files?.length) onFiles([...e.currentTarget.files])
          e.currentTarget.value = ''
        }} />
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} aria-label={label} title={`${label} (or paste)`}
        className="inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-md text-muted transition-colors duration-150 hover:bg-hover hover:text-text disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4">
        {pictures ? <ImagePlus /> : <Plus />}
      </button>
    </>
  )
}

/** Send, or Stop while the agent works (with Send beside it to queue what is typed). */
export function PromptInputSubmit({ busy, canSend, onSend, onStop, stopping, escStops = true }: { busy: boolean; canSend: boolean; onSend: () => void; onStop: () => void; stopping?: boolean; escStops?: boolean }) {
  const round = 'inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors duration-150 disabled:pointer-events-none [&_svg]:size-3.5'
  return (
    <div className="flex items-center gap-1.5">
      {busy && (
        <button type="button" onClick={onStop} disabled={stopping} aria-label="Stop" title={escStops ? 'Stop (Esc)' : 'Stop'} data-testid="stop-turn"
          className={cn(round, 'border border-border-strong text-text hover:bg-hover disabled:opacity-50')}>
          {stopping ? <LoaderCircle className="animate-spin" /> : <Square className="fill-current !size-2.5" />}
        </button>
      )}
      {(!busy || canSend) && (
        <button type="button" onClick={onSend} disabled={!canSend} aria-label={busy ? 'Queue message' : 'Send'} title={busy ? 'Send when the reply finishes (Enter)' : 'Send (Enter)'}
          data-testid="send" className={cn(round, 'bg-primary text-primary-fg hover:bg-primary/85 disabled:bg-surface-2 disabled:text-faint')}>
          <ArrowUp strokeWidth={2.5} />
        </button>
      )}
    </div>
  )
}
