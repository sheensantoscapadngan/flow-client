// AI tools (design.md section 33): what Flow works with on This Mac, above which of them does what. Every tool Flow knows
// has a row, on this machine or not: whether it is used, what it does now in the Models section's own words, and the one
// button that gets it ready, right here: installed, signed in to, then used (ai-setup.ts). Ticking one that isn't set up
// starts that; unticking one moves its work to the tools still used, and the last one stays.
import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { plainError } from '../../../shared/errors'
import { toolRows, type ModelsView, type ToolId, type ToolRow } from '../../../shared/models'
import { askForKey, cancelSetUp, setUpTool, signInOver, signInTool, useAiSetups, type AiSetup } from '../ai-setup'
import { flow } from '../api'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { cn } from '../ui/cn'
import { THIS_MACHINE } from '../os'
import { AntigravityKey, Details, GeminiKey, Login } from '../views/Setup'
import { PANEL, Section, StatusMark } from './MachinePage'

let asked: Promise<boolean> | null = null
/** Whether the app sets AI tools up here (not with FLOW_APP_SETUP=0). */
export function useSetsUpTools(): boolean {
  const [can, setCan] = useState(false)
  useEffect(() => {
    let live = true
    void (asked ??= flow().setup.aiTools().catch(() => false)).then((v) => live && setCan(v))
    return () => void (live = false)
  }, [])
  return can
}

export function AiToolsSection({ view, onUse, error }: {
  view: ModelsView
  /** Uses a tool that is set up, or stops using one. */
  onUse: (tool: ToolId, use: boolean) => void
  /** What a row couldn't do, and why. */
  error: { tool: ToolId; text: string } | null
}) {
  const setups = useAiSetups()
  const can = useSetsUpTools()
  return (
    <Section title="AI tools" testid="ai-tools" aside={<span className="min-w-0 truncate text-[12px] text-muted">What Flow works with</span>}>
      <ul className={PANEL}>
        {toolRows(view).map((t) => (
          <ToolItem key={t.id} tool={t} setup={setups.get(t.id) ?? null} can={can} error={error?.tool === t.id ? error.text : null}
            onUse={(use) => (!use && setups.has(t.id) ? cancelSetUp(t.id) : use && t.state !== 'ready' && can ? setUpTool(t.id) : onUse(t.id, use))} />
        ))}
      </ul>
      <p className="mt-2 mb-0 px-1 text-[12px] text-muted" data-testid="ai-tools-how">
        Flow runs these on {THIS_MACHINE.replace('This', 'this')}, with your own accounts. One is enough. With two or more, one checks what another built.
      </p>
    </Section>
  )
}

/** Where a setup is, in one line, while it needs nothing from the person. */
function doing(s: AiSetup): string | null {
  if (s.error || s.run?.error) return null
  if (s.phase === 'wait') return 'Waiting for the other install to finish…'
  if (s.phase === 'save') return 'Almost done…'
  if (s.run?.login) return null
  if (s.phase === 'sign-in' && !s.run) return s.asks ? null : 'Opening the sign-in…'
  return s.run?.status ?? 'Starting…'
}

function ToolItem({ tool, setup, can, error, onUse }: { tool: ToolRow; setup: AiSetup | null; can: boolean; error: string | null; onUse: (use: boolean) => void }) {
  const now = setup && doing(setup)
  const failed = setup && (setup.error ?? setup.run?.error)
  // Its form is up: a key to paste (or, for Gemini CLI, a company account).
  const asks = setup?.asks && setup.phase === 'sign-in' && !setup.run?.busy
  const useKey = tool.id === 'antigravity' ? () => askForKey(tool.id) : undefined
  return (
    <li className="flex min-w-0 flex-col gap-2.5 px-4 py-3 text-[13px]" data-testid="ai-tool" data-tool={tool.id} data-state={tool.state} data-setup={setup?.phase}>
      <div className="flex min-w-0 items-center gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
          <Checkbox className="mt-0.5" checked={tool.used || Boolean(setup)} onChange={(e) => onUse(e.target.checked)} data-testid="ai-tool-use" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{tool.title}</span>
            {now ? (
              <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted" role="status" data-testid="ai-tool-doing"><Loader2 className="size-3 flex-none animate-spin" />{now}</span>
            ) : (
              <span className={cn('text-[12px]', tool.needs ? 'text-needs' : 'text-muted')} data-testid="ai-tool-line">{asks ? 'Installed. Sign in to start using it' : setup?.run?.login ? 'Signing in' : tool.line}</span>
            )}
          </span>
        </label>
        {setup ? (
          !asks && setup.phase !== 'save' && <Button variant="ghost" size="sm" onClick={() => cancelSetUp(tool.id)} data-testid="ai-tool-cancel">Cancel</Button>
        ) : tool.state === 'ready' ? (
          <span className="flex flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="ai-tool-ready"><StatusMark tone="ready" label="Set up" />Ready</span>
        ) : can && (
          <Button size="sm" onClick={() => setUpTool(tool.id)} data-testid="ai-tool-set-up">{tool.state === 'signed-out' ? 'Sign in' : 'Set up'}</Button>
        )}
      </div>
      {setup && (failed || asks || setup.run?.login || setup.run?.lines.some((l) => l.type !== 'status')) && (
        <div className="flex min-w-0 flex-col gap-2.5 pl-7" data-testid="ai-tool-body">
          {failed && (
            <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-failed" role="alert" data-testid="ai-tool-error">
              <span className="min-w-0 [overflow-wrap:anywhere]">{plainError(failed)}</span>
              {!asks && <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => setUpTool(tool.id)} data-testid="ai-tool-again">Try again</Button>}
              {useKey && !asks && setup.phase === 'sign-in' && <Button variant="link" className="h-auto p-0 text-[12px]" onClick={useKey} data-testid="antigravity-use-key">Use an API key instead</Button>}
            </p>
          )}
          {setup.run?.login && setup.run.busy && <Login key={setup.run.n} n={setup.run.n} step={tool.id} login={setup.run.login} busy onStartOver={() => void signInOver(tool.id)} onKey={useKey} />}
          {asks && (tool.id === 'gemini'
            ? <GeminiKey after={setup.run} onGo={(input) => void signInTool(tool.id, input)} onCancel={() => cancelSetUp(tool.id)} />
            : <AntigravityKey onGo={(input) => void signInTool(tool.id, input)} onGoogle={() => void signInTool(tool.id, {})} onCancel={() => cancelSetUp(tool.id)} />)}
          {setup.run?.lines.some((l) => l.type !== 'status') && <Details run={setup.run} />}
        </div>
      )}
      {error && <span className="pl-7 text-[12px] text-needs" role="alert" data-testid="ai-tool-refused">{error}</span>}
    </li>
  )
}
