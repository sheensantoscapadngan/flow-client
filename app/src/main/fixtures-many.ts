// A Behaviour page with many items (FLOW_APP_DEMO_MANY=1), for how the page feels when a change was seen running in
// dozens of places (tests/e2e/page-speed.spec.mts): "Export orders in every format", a change to acme's shop command
// line whose page is mostly terminal recordings (half with their Before on the base branch), with a behaviour proven
// by six of them, screenshots, a recording of a browser test and requests with their answers among them, a few that
// don't work, and checks on existing behaviour. The page is built here in the engine's shape (lib/flowpage.py,
// app/docs/shapes-page.md) and every recording is its own file, written here too, so each terminal reads its own when
// played, as on a real card. The pictures and the video are the demo task's own (fixtures/task). All of it invented
// demo data.

export const MANY_CARD = { name: 'shop-cli-many', title: 'Export orders in every format' }
export const manyCardOn = (): boolean => process.env.FLOW_APP_DEMO_MANY === '1'

/** How many rows of each kind the page has: the recordings first, as on a command-line change. */
const CASTS = 36
const SHOTS = 6
const CALLS = 6
const BROKEN = 4
const UNCHANGED = 4

const FORMATS = ['json', 'csv', 'ndjson', 'tsv', 'yaml', 'xml']
const FILTERS = ['', '--since 2026-11-01', '--status paid', '--status refunded', '--customer ada@example.com', '--limit 5']
const FILTER_WORDS = ['', 'since November', 'that are paid', 'that were refunded', 'of one customer', 'five at most']
const EMAILS = ['tester@example.com', 'ada@example.com', 'lin@example.com', 'sam@example.com', 'kim@example.com']
const AT = '2026-12-12T00:28:32'

type Frame = Record<string, unknown>
type Obs = Record<string, unknown>

/** One recording's text (asciicast v2, as `flow rec` writes it): a few progress lines, then the orders as asked. */
function castText(i: number, base: boolean): string {
  const format = FORMATS[i % FORMATS.length]
  const command = commandOf(i)
  const n = 3 + (i * 7) % 18
  const head = { version: 2, width: 100, height: 30, duration: 1, command, idle_time_limit: 2, env: { TERM: 'xterm-256color' },
    flow: { exit: base ? 2 : exitOf(i), duration: 1, cut: null, base: base ? 'c13d6cfa6983eed43aa25dd1d37dcf1798a9d6c1' : null } }
  if (base) return `${JSON.stringify(head)}\n${JSON.stringify([0.2, 'o', `shop: unknown format '${format}' (use csv)\r\n`])}\n`
  const lines = [JSON.stringify(head)]
  for (let k = 1; k <= 3; k++) lines.push(JSON.stringify([0.2 * k, 'o', `\r\x1b[2mReading orders ${k}/3\x1b[0m`]))
  const rows = Array.from({ length: n }, (_, k) => {
    const order = `ABC-${100 + i * 20 + k}`
    const email = EMAILS[(i + k) % EMAILS.length]
    const total = ((i * 13 + k * 7) % 90 + 0.25).toFixed(2)
    return format === 'csv' || format === 'tsv' ? [order, email, total].join(format === 'csv' ? ',' : '\t')
      : format === 'json' ? `  { "order": "${order}", "email": "${email}", "total": ${total} },`
        : format === 'yaml' ? `- order: ${order}\r\n  email: ${email}\r\n  total: ${total}`
          : format === 'xml' ? `  <order id="${order}" email="${email}" total="${total}"/>` : `{"order":"${order}","email":"${email}","total":${total}}`
  })
  const out = exitOf(i) ? `\x1b[31mshop: could not read order ABC-${100 + i * 20}: the total is missing\x1b[0m\r\n` : `${rows.join('\r\n')}\r\n\x1b[32mExported ${n} orders as ${format.toUpperCase()}\x1b[0m\r\n`
  lines.push(JSON.stringify([0.9, 'o', `\r\x1b[K${out}`]))
  return `${lines.join('\n')}\n`
}

const commandOf = (i: number) => `./bin/shop orders export --format ${FORMATS[i % FORMATS.length]} ${FILTERS[Math.floor(i / FORMATS.length) % FILTERS.length]}`.trim()
/** The recordings of rows that don't work end with an error. */
const exitOf = (i: number) => (i >= CASTS ? 1 : 0)
const castPath = (i: number, base: boolean) => `test-casts/M${i + 1}${base ? '.base' : ''}.cast`

function castFrame(i: number, obs: string, caption: string): Frame {
  const file = (base: boolean) => ({ kind: 'cast', src: castPath(i, base), exit: base ? 2 : exitOf(i), duration: base ? 0.2 : 0.9, cut: null })
  return { ...file(false), command: commandOf(i), caption, obs,
    base: i % 2 === 0 ? { ...file(true), caption: '', stale: false, steps: null, before: null } : null }
}

function shotFrame(obs: string, caption: string): Frame {
  return { kind: 'shot', src: 'test-shots/T1-1-end.png', caption, obs, base: null }
}

function callFrame(i: number, obs: string, caption: string, status = 200): Frame {
  const order = `ABC-${300 + i}`
  const body = status < 400 ? JSON.stringify({ order, email: EMAILS[i % EMAILS.length], total: 20 + i, format: FORMATS[i % FORMATS.length] }, null, 2)
    : JSON.stringify({ error: 'The export could not be written' }, null, 2)
  return { kind: 'exchange', caption, obs, base: null, exchange: { kind: 'http', status,
    request: `GET /orders/${order}/export?format=${FORMATS[i % FORMATS.length]}\nAccept: application/json`,
    response: `HTTP/1.1 ${status} ${status < 400 ? 'OK' : 'Internal Server Error'}\nContent-Type: application/json\n\n${body}` } }
}

/** The page as the engine writes it (record.page). */
export function manyPage(): unknown {
  const observations: Record<string, Obs> = {}
  const detail: Record<string, unknown> = {}
  const row = (n: number, group: 'working' | 'broken', title: string, frame: (obs: string) => Frame, o: { video?: string; expected?: string } = {}) => {
    const scenario = `T${n}`
    const id = `${scenario}/c1`
    const f = frame(id)
    const item = `A${n}`
    observations[id] = { id, scenario, case: 'c1', source: 'test', kind: 'change', result: group === 'broken' ? 'broken' : 'works', what: title,
      caption: title, expected: o.expected ?? null, frames: [f], video: o.video ?? null, before: f.base ? { before: null, stale: false, steps: null } : null,
      step: { name: 'Run the export', ms: 400 + (n * 37) % 900 }, input: null, items: [item], parts: [], parts_how: null, finding: null,
      related: true, at: AT, fresh: true }
    detail[item] = { kind: 'outputs', title, before: null, after: title, why: null, refs: [`lib/shop/export.py:${10 + n}`], decisions: [] }
    return { key: `scenario:${scenario}`, group, title, seen: title, expected: o.expected ?? null, obs: [id], frames: [f], items: [item],
      findings: [], decisions: [], fresh: true, parts: [], shifts: [] as string[] }
  }
  type Row = ReturnType<typeof row>
  const working: Row[] = []
  let n = 0
  for (let i = 0; i < CASTS; i++) {
    const format = FORMATS[i % FORMATS.length]
    const words = FILTER_WORDS[Math.floor(i / FORMATS.length) % FILTER_WORDS.length]
    const title = `The export printed the orders${words ? ` ${words}` : ''} as ${format.toUpperCase()}`
    working.push(row(++n, 'working', title, (obs) => castFrame(i, obs, title)))
  }
  // One behaviour proven by many tests, as the engine groups a behaviour's tests (lib/flowpage.py, `item:` rows): the
  // JSON export with each filter, the six JSON recordings above, so its detail is a checklist with "Show 2 more".
  {
    const title = 'The JSON export takes every filter'
    const ids = working.filter((_, i) => FORMATS[i % FORMATS.length] === 'json').map((r) => r.obs[0])
    const item = `A${++n}`
    ids.forEach((id) => (observations[id].items as string[]).push(item))
    detail[item] = { kind: 'outputs', title, before: null, after: title, why: null, refs: ['lib/shop/export.py:12'], decisions: [] }
    working.push({ key: `item:${item}`, group: 'working', title, seen: title, expected: null, obs: ids,
      frames: ids.map((id) => (observations[id].frames as Frame[])[0]), items: [item], findings: [], decisions: [], fresh: true, parts: [], shifts: [] })
  }
  for (let i = 0; i < SHOTS; i++) {
    const title = `The orders page offers the ${FORMATS[i].toUpperCase()} export`
    working.push(row(++n, 'working', title, (obs) => shotFrame(obs, title), i === 0 ? { video: 'test-videos/T1.webm' } : {}))
  }
  for (let i = 0; i < CALLS; i++) {
    const title = `Asking for /orders/ABC-${300 + i} as ${FORMATS[i].toUpperCase()} answers with the order`
    working.push(row(++n, 'working', title, (obs) => callFrame(i, obs, title)))
  }
  const broken: Row[] = []
  for (let i = 0; i < BROKEN; i++) {
    const title = ['An order with no total stops the JSON export', 'An order with no total stops the CSV export', 'The export download answers with an error', 'The export button stays greyed out'][i]
    const expected = 'Every order is exported, with an empty total where there is none'
    broken.push(row(++n, 'broken', title, (obs) => (i < 2 ? castFrame(CASTS + i, obs, title) : i === 2 ? callFrame(CALLS + i, obs, title, 500) : shotFrame(obs, title)), { expected }))
  }
  const unchanged: string[] = []
  for (let i = 0; i < UNCHANGED; i++) {
    const id = `E${i + 1}/c1`
    observations[id] = { id, scenario: `E${i + 1}`, case: 'c1', source: 'test', kind: 'existing', result: 'works',
      what: `The ${FORMATS[i].toUpperCase()} export of one order is as it was`, caption: `The ${FORMATS[i].toUpperCase()} export of one order is as it was`,
      expected: null, frames: [], video: null, before: null, step: null, input: null, items: [], parts: [], parts_how: null, finding: null,
      related: false, at: AT, fresh: true }
    unchanged.push(id)
  }
  // Two shifts at the top, each seen running as a recording beside its Before.
  const shifts = [0, 2].map((i, k) => {
    working[i].shifts = [`SH${k + 1}`]
    return { id: `SH${k + 1}`, was: `Asking the export for ${FORMATS[i].toUpperCase()} was refused: it only knew CSV.`,
      now: `The export prints every order as ${FORMATS[i].toUpperCase()}.`, was_from: 'seen', seen: castFrame(i, `T${i + 1}/c1`, working[i].title), rows: [working[i].key] }
  })
  return {
    v: 1,
    headline: { text: MANY_CARD.title, from: 'plan' },
    change: { shifts },
    counts: { working: working.length, broken: broken.length, unseen: 0, unchanged: UNCHANGED },
    action: { row: working[0].key, frames: working[0].frames, video: null, from: 'main' },
    working,
    broken,
    unseen: { count: 0, items: [] },
    unchanged: { count: UNCHANGED, works: UNCHANGED, broken: 0, items: unchanged },
    parts: null,
    observations,
    detail,
    claimed_findings: [],
    sections: [],
    from: { report: 'many', walkthrough: null }
  }
}

/** Each of the page's tests that ran a command, with its recording, for its replay (fixtures-replay-cli.ts). */
export function manyCommands(): Record<string, { name: string; cast: string }[]> {
  const page = manyPage() as { working: { title: string; obs: string[]; frames: { kind?: string }[] }[]; broken: { title: string; obs: string[]; frames: { kind?: string }[] }[] }
  const one = (r: (typeof page.working)[number], i: number): [string, { name: string; cast: string }[]] => [r.obs[0].split('/')[0], [{ name: r.title, cast: castText(i, false) }]]
  return Object.fromEntries([...page.working.slice(0, CASTS).map((r, i) => one(r, i)), ...page.broken.slice(0, 2).map((r, i) => one(r, CASTS + i))])
}

/** A recording of the page above, as the card's files route serves it; null for any other path. */
export function manyFile(path: string): Response | null {
  const m = /^test-casts\/M(\d+)(\.base)?\.cast$/.exec(path)
  const i = m ? Number(m[1]) - 1 : -1
  if (!m || i < 0 || i >= CASTS + BROKEN) return null
  return new Response(castText(i, Boolean(m[2])), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}
