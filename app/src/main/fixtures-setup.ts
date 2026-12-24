// The demo's AI tools set up (Settings, design.md section 33): nothing installs or signs in, but each step looks and
// waits as the real one (setup.ts) and the demo's Models then has the tool. A Gemini API key with "wrong" in it is
// refused, as Google refuses one.
import { AI_TOOLS, type ToolId } from '../shared/models'
import { isGoogle, type SetupLine } from '../shared/setup'
import type { SetupInput } from './setup'

/** What the demo's machine has of a tool, from now on. */
type Have = (tool: ToolId, state: { installed?: boolean; signed_in?: boolean }) => void

export class DemoSetup {
  private going = new Map<string, { end: (how: 'stopped' | 'done') => void }>()
  /** The last code pasted. */
  private said = ''

  /** `speed` is how many times faster than a real one it waits. */
  constructor(private have: Have, private speed = 1) {}

  async run(step: string, input: SetupInput, emit: (l: SetupLine) => void): Promise<{ ok: boolean; error?: string }> {
    this.said = ''
    const tool = AI_TOOLS.find((t) => t.id === (step === 'install-ai' ? input.tool : step))
    if (!tool) return { ok: false, error: 'This is demo data: nothing is set up here.' }
    if (step === 'install-ai') {
      emit({ type: 'status', text: `Installing ${tool.title}…` })
      if ((await this.wait(step, 1800)) === 'stopped') return { ok: false, error: 'Stopped.' }
      emit({ type: 'item', step: tool.id, state: 'done', message: tool.title })
      this.have(tool.id, { installed: true })
      return { ok: true }
    }
    if (typeof input.key === 'string') {
      emit({ type: 'status', text: 'Checking the key with Google…' })
      if ((await this.wait(step, 900)) === 'stopped') return { ok: false, error: 'Stopped.' }
      if (/wrong/i.test(input.key)) return { ok: false, error: "Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API." }
    } else {
      emit({ type: 'status', text: 'Your browser opens to sign in. Come back here when it says you are done.' })
      emit({ type: 'login', url: 'https://example.com/sign-in', asksCode: isGoogle(tool.id) })
      // Google's tools wait for the code; the others for the browser. A code with "wrong" in it is refused, as Google does.
      if ((await this.wait(step, isGoogle(tool.id) ? 0 : 2500)) === 'stopped') return { ok: false, error: 'Stopped.' }
      if (/wrong/i.test(this.said)) return { ok: false, error: "Google didn't accept that code. Start the sign-in again, and paste the whole code it shows." }
    }
    this.have(tool.id, { signed_in: true })
    return { ok: true }
  }

  /** Until `ms` have passed (0: until input), or it is stopped. */
  private wait(step: string, ms: number): Promise<'stopped' | 'done'> {
    return new Promise((done) => {
      const timer = ms ? setTimeout(() => end('done'), ms / this.speed) : null
      const end = (how: 'stopped' | 'done') => {
        if (timer) clearTimeout(timer)
        this.going.delete(step)
        done(how)
      }
      this.going.set(step, { end })
    })
  }

  input(step: string, text: string): boolean {
    if (!text.trim()) return false
    this.said = text
    this.going.get(step)?.end('done')
    return true
  }

  stop(step: string): boolean {
    this.going.get(step)?.end('stopped')
    return true
  }
}
