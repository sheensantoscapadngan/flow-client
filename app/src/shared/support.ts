// Logs for support (design.md section 34, Troubleshooting): the name a saved bundle is saved under, and the engine's
// answer once it is saved (`flow support-bundle --json`). The engine builds the bundle (lib/flowsupport.py); its
// README.txt says what the zip holds.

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
