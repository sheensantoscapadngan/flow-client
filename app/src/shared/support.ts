// Logs for support (design.md section 34, Troubleshooting): what Settings says a saved bundle holds and never holds,
// the name it is saved under, and the engine's answer once it is saved (`flow support-bundle --json`). The engine
// builds the bundle (lib/flowsupport.py); these words must say the same as its README.txt.

/** What the zip holds: Flow's own records only. */
export const SUPPORT_INCLUDED = [
  'Versions of the app, Flow, macOS and the tools Flow uses',
  "Flow's checks of this Mac and their results",
  'When each Flow step ran, how long it took and how it ended',
  "Flow's own error messages, and errors the app and Flow's service logged"
]

/** What it never holds, whatever went wrong. */
export const SUPPORT_NEVER = [
  'Your code, diffs and plans',
  'Findings, decisions, notes and chats',
  'What Claude, Codex or another agent wrote',
  'Pull requests, issues and their comments',
  'Test reports, screenshots and videos',
  'Card titles, branch, repository and file names',
  'User names, emails, accounts and machine names',
  'Tokens, keys, passwords and saved test logins'
]

/** The name the save dialog offers: flow-logs-2026-12-16.zip, by the local date. */
export function supportFileName(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `flow-logs-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.zip`
}

export interface SupportFile {
  name: string
  bytes: number
}

export interface SupportSaved {
  /** Where it was saved. */
  path: string
  files: SupportFile[]
}

/** The engine's answer to `flow support-bundle --json`; throws when it is not one. */
export function parseSupportSaved(stdout: string): SupportSaved {
  const v = JSON.parse(stdout.trim().split('\n').pop() ?? '') as { out?: unknown; files?: unknown }
  if (typeof v?.out !== 'string' || !Array.isArray(v.files)) throw new Error('Flow did not say where it saved the logs.')
  const files = v.files.flatMap((f): SupportFile[] => {
    const o = f && typeof f === 'object' ? (f as Record<string, unknown>) : {}
    return typeof o.name === 'string' && typeof o.bytes === 'number' ? [{ name: o.name, bytes: o.bytes }] : []
  })
  return { path: v.out, files }
}
