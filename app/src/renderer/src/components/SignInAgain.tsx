// Claude's, Codex's or Gemini's sign-in that ended (shared/signins.ts): the boards' one banner, and the card's way through a run
// that was refused for it. Both sign in with the setup checklist's own sign-in (Setup.tsx SignIn), in the browser,
// never a new flow of their own.
import { useEffect, useState } from 'react'
import type { DoctorItem } from '../../../shared/types'
import { bannerText, endingSignIns, TERMINAL_SIGN_IN, type SignInTool } from '../../../shared/signins'
import { toolName } from '../../../shared/machines'
import { flow } from '../api'
import { Button } from '../ui/button'
import { SignIn } from '../views/Setup'
import { reloadMachines, useMachines } from './Machines'
import { A_TERMINAL, THIS_MACHINE } from '../os'

/**
 * One line over the boards while any machine's AI tool sign-in ends within three days or has ended: the most
 * pressing one, and Sign in again. On This Mac the sign-in runs in place; another machine's opens Machines, where its
 * row signs in there.
 */
export function SignInBanner({ thisMac, here, onMachines, onSignedIn }: {
  /** This Mac's doctor, as freshly as the app has it. */
  thisMac: DoctorItem[] | undefined
  /** The app sets this Mac up itself, so it can sign in here (not with demo data or FLOW_APP_SETUP=0). */
  here: boolean
  onMachines: () => void
  onSignedIn: () => void
}) {
  const [machines] = useMachines()
  const list = endingSignIns(thisMac, machines, Date.now())
  const first = list[0]
  if (!first) return null
  const ended = first.end.state === 'expired'
  return (
    <div className="flex items-center gap-3 px-6 pt-4" data-testid="signin-banner" data-tool={first.tool} data-state={first.end.state}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-[13px]">
        <span className={`size-1.5 flex-none rounded-full ${ended ? 'bg-failed' : 'bg-needs'}`} aria-hidden />
        <span className="min-w-0 flex-1" data-testid="signin-banner-text">{bannerText(list)}</span>
        {first.host === null && (!here || first.tool === 'gemini') ? (
          <span className="text-[12px] text-muted" data-testid="signin-banner-terminal">In {A_TERMINAL}: {TERMINAL_SIGN_IN[first.tool]}</span>
        ) : first.host === null ? (
          <SignIn step={first.tool as 'claude' | 'codex'} label="Sign in again" onDone={() => {
            void reloadMachines(true)
            onSignedIn()
          }} />
        ) : (
          <Button variant="outline" size="sm" onClick={onMachines} data-testid="signin-banner-machines">Sign in again</Button>
        )}
      </div>
    </div>
  )
}

/**
 * Under a card's stop, once Sign in again is clicked: This Mac's sign-in, started at once; `onDone` carries on. Where
 * the app does not set this Mac up itself (demo data, FLOW_APP_SETUP=0), it says where to sign in instead, as This
 * Mac's rows offer no sign-in there either.
 */
export function SignInAgain({ tool, onDone }: { tool: SignInTool; onDone: () => void }) {
  const [done, setDone] = useState(false)
  const [here, setHere] = useState<boolean | null>(null)
  useEffect(() => {
    flow().setup.auto().then(setHere, () => setHere(false))
  }, [])
  if (here === null) return null
  // Gemini signs in inside its own session, which the app can't drive: Terminal it is.
  if (!here || tool === 'gemini')
    return (
      <p className="m-0 border-t border-border pt-2.5 text-[12px] text-muted" data-testid="signin-again">
        Sign in to {toolName(tool)} in {A_TERMINAL} ({TERMINAL_SIGN_IN[tool]}), then carry on.
      </p>
    )
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2.5 text-[12px] text-muted" data-testid="signin-again">
      <span className="min-w-0 flex-1">{done ? 'Signed in. Carrying on…' : `Signing in to ${toolName(tool)} on ${THIS_MACHINE}, in your browser.`}</span>
      {!done && (
        <SignIn step={tool} label="Sign in again" autoStart onDone={() => {
          setDone(true)
          void reloadMachines(true)
          onDone()
        }} />
      )}
    </div>
  )
}
