// Settings' Ask from anywhere (design.md section 59), on a Mac: the shortcut that opens Flow over any app, other keys
// for it, and macOS's permissions to read highlighted text and to take a picture of a window. This Mac's own.
import { useEffect, useState } from 'react'
import { pressed, shortcutLabel, type OverlayNeeds, type OverlaySettings, type OverlayView } from '../../../shared/overlay'
import { flow } from '../api'
import { thisMachine } from '../os'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { cn } from '../ui/cn'
import { PANEL, Section } from './MachinePage'

const MODIFIER = /^(Alt|Control|Shift|Meta|CapsLock|Fn)/

export function AskAnywhere() {
  const [view, setView] = useState<OverlayView | null>(null)
  const [recording, setRecording] = useState(false)
  const [refused, setRefused] = useState(false)
  const read = () => void flow().overlay.state().then(setView, () => {})
  /** Shows at once; then what was kept does. */
  const set = (patch: Partial<OverlaySettings>) => {
    setView((v) => v && { ...v, ...patch, working: true })
    void flow().overlay.set(patch).then(setView, read)
  }
  useEffect(() => {
    read()
    // Back from System Settings: what was allowed there shows.
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [])
  useEffect(() => {
    if (!recording) return
    setRefused(false)
    void flow().overlay.recording(true)
    const key = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') return setRecording(false)
      if (MODIFIER.test(e.key)) return
      const shortcut = pressed(e)
      if (!shortcut) return setRefused(true)
      set({ shortcut })
      setRecording(false)
    }
    const stop = () => setRecording(false)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', stop)
      void flow().overlay.recording(false)
    }
  }, [recording])
  if (!view) return null
  const keys = shortcutLabel(view.shortcut)
  // What is wrong, or else what to know: one line under the shortcut.
  const wrong = recording ? refused && 'Apps use that one themselves. Press ⌥ or ⌃ with another key.' : !view.working && 'macOS didn’t give Flow these keys. Choose others.'
  const says = wrong || (recording ? 'Press ⌥ or ⌃ with another key. Esc keeps the one you have.' : 'If another app opens too, choose other keys.')
  return (
    <Section title="Ask from anywhere" testid="ask-anywhere" aside={<span className="min-w-0 truncate text-[12px] text-muted">Only on {thisMachine}</span>}>
      <ul className={PANEL}>
        <li className="flex min-w-0 items-start px-4 py-2.5 text-[13px]">
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
            <Checkbox className="mt-0.5" checked={view.on} onChange={(e) => set({ on: e.target.checked })} data-testid="ask-anywhere-on" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">Open Flow over any app with a shortcut</span>
              <span className="text-[12px] text-muted">Press {keys} in any app to ask about the text you highlighted or, with none, the window you’re looking at. The conversation is in Chat too.</span>
            </span>
          </label>
        </li>
        {view.on && (
          <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid="ask-anywhere-keys">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5" role="status">
              <span className="font-medium">{recording ? 'Press the new keys' : `Shortcut: ${keys}`}</span>
              <span className={cn('text-[12px]', wrong ? 'text-failed' : 'text-muted')}>{says}</span>
            </span>
            <Button size="sm" onClick={() => setRecording(!recording)} data-testid="ask-anywhere-change">{recording ? 'Cancel' : 'Change'}</Button>
          </li>
        )}
        {view.on && (
          <li className="flex min-w-0 items-start px-4 py-2.5 text-[13px]">
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
              <Checkbox className="mt-0.5" checked={view.screenshots} onChange={(e) => set({ screenshots: e.target.checked })} data-testid="ask-anywhere-screenshots" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">Offer to ask about a screenshot</span>
                <span className="text-[12px] text-muted">Press ⌘⌃⇧4 and select a part of the screen: a card at the top of the screen asks Flow about it, and {keys} does too. Flow looks at the clipboard only while macOS takes a screenshot.</span>
              </span>
            </label>
          </li>
        )}
        {view.on && !view.allowed && <Missing needs="text" title="Flow can’t read highlighted text yet"
          how="Turn on Flow under Accessibility in System Settings. It reads what you highlighted only when you press the shortcut." />}
        {view.on && !view.pictures && <Missing needs="pictures" title="Flow can’t take a picture of a window yet"
          how={`Turn on Flow under ${flow().overlay.recordingPage} in System Settings. It takes one only for a question you ask with the shortcut, of the window you’re looking at.`} />}
      </ul>
    </Section>
  )
}

/** Something macOS does not let Flow do yet, and the way to its page of System Settings. */
function Missing({ needs, title, how }: { needs: OverlayNeeds; title: string; how: string }) {
  return (
    <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid={`ask-anywhere-allow-${needs}`}>
      <span className="size-1.5 flex-none rounded-full bg-needs" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-[12px] text-muted">{how}</span>
      </span>
      <Button size="sm" onClick={() => void flow().overlay.allow(needs)}>Open System Settings</Button>
    </li>
  )
}
