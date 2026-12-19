// What a row only read in the code shows the person (design.md section 19): never a bare claim. Three things, in this
// order of value: Show it working, which has Flow show it working in the app when the person asks; a screenshot a
// test already took of the screen the row is on; and always the line of code that
// says it, under the row, with the words it shows marked, opening the code sheet on a click. A Words row's line is the
// one with its literal text ("placeholder=\"Search your notes\""), found in the change's diff; else the walkthrough's
// `path:line` reference for the row (the record's `code`).

// ------------------------------------------------------------------------------------------------ the words it says

// ------------------------------------------------------------------------------------------------ where the code says it

/** `path:line`, `path:start-end` or `repo:path:line`, as the record keeps them. */
export function parseRef(ref: string, repos: string[] = []): { repo: string; path: string; line: number; end: number | null } | null {
  const m = /^(?:([\w.-]+):)?([^:\s]+):(\d+)(?:-(\d+))?$/.exec(ref.trim().replace(/^`|`$/g, ''))
  if (!m) return null
  const repo = m[1] && repos.includes(m[1]) ? m[1] : ''
  const path = m[1] && !repo ? `${m[1]}:${m[2]}` : m[2]
  return { repo, path, line: Number(m[3]), end: m[4] ? Number(m[4]) : null }
}

// ------------------------------------------------------------------------------------------------ a screenshot of it
