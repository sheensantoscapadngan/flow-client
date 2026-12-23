// Settings' Notifications (design.md "Notifications"): one switch, whether they make a sound, and which kinds behind a
// row until asked for; Send a test shows one. They are this computer's own, kept by the app. On a Mac the switch is off
// until the person answered whether to be notified, and switching it on sends one, so they see at once whether it
// works. What keeps them back is said here as in the bar at the top (NoticeBar.tsx), in the same words from the same
// state, and the way to the system's own page is always there.
import { useState, type ReactNode } from 'react'
import type { NoticeKind } from '../../../shared/notice'
import { flow } from '../api'
import { HELD, setNotices as set, testNotices, useNotices } from '../notices'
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
  const view = useNotices()
  const [open, setOpen] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  if (!view) return null
  const { settings: s, health, held } = view
  const test = async () => {
    setTesting(true)
    if (await testNotices()) setTested(true)
    setTesting(false)
  }
  const chosen = KINDS.filter((k) => s[k.id]).map((k) => k.name)
  const mac = OS === 'mac'
  // Switched on here, one was sent too.
  const says = !tested ? 'See what one looks like.' : health !== 'shown' ? 'Sent.'
    : `Sent. If you didn't see it, check that ${mac ? 'System Settings allows' : "your desktop's settings allow"} Flow's notifications${mac ? ' and that no Focus is on' : ''}.`
  return (
    <Section title="Notifications" testid="notifications" aside={<span className="min-w-0 truncate text-[12px] text-muted">Only on {thisMachine}</span>}>
      <ul className={PANEL}>
        <Toggle on={Boolean(s.on)} onChange={(on) => (set({ on }), setTested(on && mac))} label="Tell me when something needs me" testid="notices-on"
          says={`A notification when a card, a pull request or a chat waits on you and you aren't looking at it, and how many do on Flow's ${mac ? 'Dock icon' : 'icon, where the desktop shows it'}.`} />
        {s.on && (
          <>
            <Toggle on={s.sound} onChange={(sound) => set({ sound })} label="Play a sound" testid="notices-sound" />
            <DisclosureRow open={open} onToggle={() => setOpen(!open)} label="What to tell me about" testid="notices-kinds"
              detail={chosen.length ? upper(chosen.join(', ')) : 'Nothing'} />
            {open && KINDS.map((k) => <Toggle key={k.id} on={s[k.id]} onChange={(on) => set({ [k.id]: on })} label={k.label} says={k.says} testid={`notices-${k.id}`} />)}
            {health === 'none' ? (
              <li className="px-4 py-2.5 text-[13px] text-muted" data-testid="notices-none">This desktop has nothing to show notifications with.</li>
            ) : (
              <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid="notices-test-row" data-held={held ?? undefined}>
                {held && <span className={`size-1.5 flex-none rounded-full ${held === 'asking' ? 'bg-running' : 'bg-needs'}`} aria-hidden />}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5" role="status">
                  <span className="font-medium">{held ? HELD[held].says : 'Send a test'}</span>
                  <span className="text-[12px] text-muted" data-testid="notices-test-says">{held ? HELD[held].todo : says}</span>
                </span>
                <span className="flex flex-none items-center gap-2">
                  <Button size="sm" loading={testing} onClick={() => void test()} data-testid="notices-test">{held ? 'Send a test' : 'Send'}</Button>
                  {/* On a Mac always there, not only once macOS held one back: whoever is told to look there can go. */}
                  {mac && <Button size="sm" onClick={() => void flow().notices.systemSettings()} data-testid="notices-system">Open System Settings</Button>}
                </span>
              </li>
            )}
          </>
        )}
      </ul>
    </Section>
  )
}
