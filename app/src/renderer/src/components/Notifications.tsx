// Settings' Notifications (design.md "Notifications"): one switch, whether they make a sound, and which kinds behind a
// row until asked for; Send a test shows one. They are this computer's own, kept by the app. macOS never says whether
// Flow may show notifications: the section says only what became of the last one it showed, and leads to the system's
// own page.
import { useEffect, useState, type ReactNode } from 'react'
import type { NoticeKind, NoticeSettings, NoticeView } from '../../../shared/notice'
import { flow } from '../api'
import { OS, thisMachine } from '../os'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { DisclosureRow, PANEL, Section } from './MachinePage'

const KINDS: { id: NoticeKind; name: string; label: string; says: string }[] = [
  { id: 'cards', name: 'cards', label: 'Cards that need you', says: 'Something to decide or approve, a test step only you can do, a run that stopped, a change ready to look at.' },
  { id: 'prs', name: 'pull requests', label: 'Pull requests waiting for you', says: 'Someone asks for your review.' },
  { id: 'chats', name: 'chat replies', label: 'Chat replies', says: 'Flow answers while another app is in front.' }
]

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function Toggle({ on, onChange, label, says, testid }: { on: boolean; onChange: (on: boolean) => void; label: string; says?: ReactNode; testid: string }) {
  return (
    <li className="flex min-w-0 items-start px-4 py-2.5 text-[13px]">
      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
        <Checkbox className="mt-0.5" checked={on} onChange={(e) => onChange(e.target.checked)} data-testid={testid} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">{label}</span>
          {says && <span className="text-[12px] text-muted">{says}</span>}
        </span>
      </label>
    </li>
  )
}

export function Notifications() {
  const [view, setView] = useState<NoticeView | null>(null)
  const [open, setOpen] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  useEffect(() => {
    flow().notices.state().then(setView, () => {})
    return flow().notices.on(setView)
  }, [])
  if (!view) return null
  const { settings: s, health } = view
  // The switch moves with the click; what was kept follows.
  const set = (patch: Partial<NoticeSettings>) => {
    setView({ ...view, settings: { ...s, ...patch } })
    void flow().notices.set(patch).then(setView, () => setView(view))
  }
  const test = async () => {
    setTesting(true)
    const v = await flow().notices.test().catch(() => null)
    setTesting(false)
    if (!v) return
    setView(v)
    setTested(true)
  }
  const chosen = KINDS.filter((k) => s[k.id]).map((k) => k.name)
  const mac = OS === 'mac'
  const says = tested && health === 'shown' ? `Sent. If you didn't see it, look for Flow under Notifications in ${mac ? 'System Settings' : "your desktop's settings"}.`
    : tested && health === 'unknown' ? `Sent. ${mac ? 'If macOS asks whether Flow may notify you, choose Allow, then send another.' : ''}`.trim()
    : 'See what one looks like.'
  return (
    <Section title="Notifications" testid="notifications" aside={<span className="min-w-0 truncate text-[12px] text-muted">Only on {thisMachine}</span>}>
      <ul className={PANEL}>
        <Toggle on={s.on} onChange={(on) => set({ on })} label="Tell me when something needs me" testid="notices-on"
          says={`A notification when a card, a pull request or a chat waits on you and you aren't looking at it, and how many do on Flow's ${mac ? 'Dock icon' : 'icon, where the desktop shows it'}.`} />
        {s.on && (
          <>
            <Toggle on={s.sound} onChange={(sound) => set({ sound })} label="Play a sound" testid="notices-sound" />
            <DisclosureRow open={open} onToggle={() => setOpen(!open)} label="What to tell me about" testid="notices-kinds"
              detail={chosen.length ? upper(chosen.join(', ')) : 'Nothing'} />
            {open && KINDS.map((k) => <Toggle key={k.id} on={s[k.id]} onChange={(on) => set({ [k.id]: on })} label={k.label} says={k.says} testid={`notices-${k.id}`} />)}
            {health === 'refused' ? (
              <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-[13px]" role="status" data-testid="notices-refused">
                <span className="size-1.5 flex-none rounded-full bg-needs" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">macOS didn't show Flow's last notification</span>
                  <span className="text-[12px] text-muted">Allow notifications for Flow in System Settings, then send a test.</span>
                </span>
                <span className="flex flex-none items-center gap-2">
                  <Button size="sm" loading={testing} onClick={() => void test()} data-testid="notices-test">Send a test</Button>
                  <Button size="sm" onClick={() => void flow().notices.systemSettings()} data-testid="notices-system">Open System Settings</Button>
                </span>
              </li>
            ) : health === 'none' ? (
              <li className="px-4 py-2.5 text-[13px] text-muted" data-testid="notices-none">This desktop has nothing to show notifications with.</li>
            ) : (
              <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-[13px]" data-testid="notices-test-row">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-medium">Send a test</span>
                  <span className="text-[12px] text-muted" data-testid="notices-test-says">{says}</span>
                </span>
                <Button size="sm" loading={testing} onClick={() => void test()} data-testid="notices-test">Send</Button>
              </li>
            )}
          </>
        )}
      </ul>
    </Section>
  )
}
