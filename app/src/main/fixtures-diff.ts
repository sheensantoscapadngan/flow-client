// Demo changes for the Changes view (design.md section 27), shaped as `flow diff --json` lists them: one patch per
// file. "Rate limit the login endpoint" has every kind of file the view draws (added, deleted, renamed, binary, a mode
// change, a generated file, one too large to open at first); "Export members as CSV" spans three repositories when
// FLOW_APP_DEMO_MULTI=1; the proof card (FLOW_APP_DEMO_PROOF=1) has its two sign-up pages, and the files its choices
// copy are whole (demoFile). Every other card keeps its one small file.
import type { PatchEntry } from '../shared/diff'
import { multiDemoOn, MULTI_CARD } from './fixtures-multi'

/** A hunk: where it starts on each side, what git names after the range, and its lines with their ' ', '-' or '+'. */
type H = [number, number, string, string[]]

function hunks(hs: H[]): string {
  return hs
    .map(([o, n, section, lines]) => {
      const old = lines.filter((l) => l[0] !== '+').length
      const now = lines.filter((l) => l[0] !== '-').length
      return `@@ -${o},${old} +${n},${now} @@${section ? ' ' + section : ''}\n${lines.join('\n')}\n`
    })
    .join('')
}

const modified = (path: string, hs: H[]): string => `diff --git a/${path} b/${path}\nindex 3f2a1c9..8b7e4d2 100644\n--- a/${path}\n+++ b/${path}\n${hunks(hs)}`

const added = (path: string, lines: string[]): string =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\nindex 0000000..5e1c309\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}\n`

const deleted = (path: string, lines: string[]): string =>
  `diff --git a/${path} b/${path}\ndeleted file mode 100644\nindex 9a4c2e1..0000000\n--- a/${path}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${lines.map((l) => '-' + l).join('\n')}\n`

const entry = (path: string, patch: string | null, more: Partial<PatchEntry> = {}): PatchEntry => ({ path, status: 'M', patch, ...more })

const RATE_LIMIT: PatchEntry[] = [
  entry('api/auth/login.ts', modified('api/auth/login.ts', [
    [1, 1, '', [
      " import { Router } from 'express'",
      " import { verifyPassword } from './passwords'",
      "+import { loginLimiter } from './rate-limit'",
      " import { sessions } from '../sessions'"
    ]],
    [18, 19, 'export const login = Router()', [
      ' ',
      "-login.post('/login', async (req, res) => {",
      "+login.post('/login', loginLimiter, async (req, res) => {",
      '   const { email, password } = req.body',
      '   const user = await users.byEmail(email)',
      '   if (!user || !(await verifyPassword(user, password))) {',
      "-    return res.status(401).json({ error: 'Wrong email or password' })",
      '+    loginLimiter.failed(req)',
      "+    return res.status(401).json({ error: 'Wrong email or password', triesLeft: loginLimiter.left(req) })",
      '   }',
      '+  loginLimiter.reset(req)',
      '   const session = await sessions.start(user)'
    ]]
  ])),
  entry('api/auth/rate-limit.ts', added('api/auth/rate-limit.ts', [
    "import type { NextFunction, Request, Response } from 'express'",
    "import limits from '../../config/limits.json'",
    '',
    '/** Failed sign-ins per address and email, in the window the config sets. */',
    'const failures = new Map<string, { count: number; since: number }>()',
    '',
    "const key = (req: Request) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`",
    '',
    'function current(req: Request) {',
    '  const at = failures.get(key(req))',
    '  if (!at || Date.now() - at.since > limits.login.windowMs) return { count: 0, since: Date.now() }',
    '  return at',
    '}',
    '',
    'export function loginLimiter(req: Request, res: Response, next: NextFunction) {',
    '  if (current(req).count >= limits.login.maxTries) {',
    "    res.setHeader('Retry-After', Math.ceil(limits.login.windowMs / 1000))",
    "    return res.status(429).json({ error: 'Too many sign-in attempts. Try again in a few minutes.' })",
    '  }',
    '  next()',
    '}',
    '',
    'loginLimiter.failed = (req: Request) => {',
    '  const at = current(req)',
    '  failures.set(key(req), { count: at.count + 1, since: at.since })',
    '}',
    'loginLimiter.left = (req: Request) => Math.max(0, limits.login.maxTries - current(req).count)',
    'loginLimiter.reset = (req: Request) => failures.delete(key(req))'
  ]), { status: 'A' }),
  entry('api/auth/rate-limit.test.ts', added('api/auth/rate-limit.test.ts', [
    "import { describe, expect, it } from 'vitest'",
    "import { signIn } from '../test/helpers'",
    '',
    "describe('the login limit', () => {",
    "  it('refuses the sixth wrong password with 429 and Retry-After', async () => {",
    "    for (let i = 0; i < 5; i++) expect((await signIn('a@b.co', 'nope')).status).toBe(401)",
    "    const res = await signIn('a@b.co', 'nope')",
    '    expect(res.status).toBe(429)',
    "    expect(res.headers['retry-after']).toBe('900')",
    '  })',
    '',
    "  it('starts again after a good sign-in', async () => {",
    "    await signIn('c@d.co', 'nope')",
    "    expect((await signIn('c@d.co', 'right')).status).toBe(200)",
    "    expect((await signIn('c@d.co', 'nope')).body.triesLeft).toBe(4)",
    '  })',
    '})'
  ]), { status: 'A' }),
  // The old file had no newline at its end.
  entry('config/limits.json', [
    'diff --git a/config/limits.json b/config/limits.json',
    'index 3f2a1c9..8b7e4d2 100644',
    '--- a/config/limits.json',
    '+++ b/config/limits.json',
    '@@ -1,4 +1,5 @@',
    ' {',
    '   "uploads": { "maxMb": 25 },',
    '-  "search": { "perMinute": 60 }',
    '-}',
    '\\ No newline at end of file',
    '+  "search": { "perMinute": 60 },',
    '+  "login": { "maxTries": 5, "windowMs": 900000 }',
    '+}',
    ''
  ].join('\n')),
  entry('docs/auth/login.md', [
    'diff --git a/docs/auth/LOGIN.md b/docs/auth/login.md',
    'similarity index 82%',
    'rename from docs/auth/LOGIN.md',
    'rename to docs/auth/login.md',
    'index 41d2c8e..a9f03b7 100644',
    '--- a/docs/auth/LOGIN.md',
    '+++ b/docs/auth/login.md',
    hunks([[3, 3, '## Signing in', [
      ' Send the email and password to `POST /login`.',
      ' ',
      '-There is no limit on attempts.',
      '+After five wrong passwords in fifteen minutes the endpoint answers 429 with a `Retry-After` header;',
      '+a good sign-in starts the count again.'
    ]]])
  ].join('\n'), { status: 'R' }),
  entry('api/legacy/throttle.js', deleted('api/legacy/throttle.js', [
    '// Superseded by api/auth/rate-limit.ts.',
    'module.exports = function throttle(ms) {',
    '  let last = 0',
    '  return (req, res, next) => {',
    '    if (Date.now() - last < ms) return res.sendStatus(429)',
    '    last = Date.now()',
    '    next()',
    '  }',
    '}'
  ]), { status: 'D' }),
  entry('web/public/locked.png', 'diff --git a/web/public/locked.png b/web/public/locked.png\nnew file mode 100644\nindex 0000000..c1a5f0e\nBinary files /dev/null and b/web/public/locked.png differ\n', { status: 'A' }),
  entry('scripts/reset-limits.sh', 'diff --git a/scripts/reset-limits.sh b/scripts/reset-limits.sh\nold mode 100644\nnew mode 100755\n'),
  entry('api/auth/blocklist.txt', added('api/auth/blocklist.txt', Array.from({ length: 1200 }, (_, i) => `203.0.${Math.floor(i / 250)}.${i % 250}`)), { status: 'A' }),
  entry('package-lock.json', null, { skim: true })
]

const APP_FILES: PatchEntry[] = [
  entry('api/members/export.ts', added('api/members/export.ts', [
    "import { Router } from 'express'",
    "import { exports } from '../../jobs/members-export'",
    '',
    'export const membersExport = Router()',
    '',
    "membersExport.post('/members/export', async (req, res) => {",
    "  if (req.body.format && req.body.format !== 'csv') return res.status(400).json({ error: 'Exports are CSV files only' })",
    '  const job = await exports.start(req.org.id)',
    '  res.status(202).json({ id: job.id, state: job.state })',
    '})'
  ]), { status: 'A' }),
  entry('jobs/members-export.ts', added('jobs/members-export.ts', [
    "import { members } from '../db/members'",
    '',
    "export const HEADER = ['name', 'email', 'role', 'joined']",
    '',
    'export async function* rows(org: string) {',
    '  yield HEADER.join(",")',
    '  for await (const m of members.of(org)) yield [m.name, m.email, m.role, m.joined.toISOString()].join(",")',
    '}'
  ]), { status: 'A' }),
  entry('web/members/MembersPage.tsx', modified('web/members/MembersPage.tsx', [
    [12, 12, 'export function MembersPage()', [
      '   return (',
      '     <Page title="Members">',
      '-      <InviteButton />',
      '+      <div className="actions">',
      '+        <InviteButton />',
      '+        <ExportButton />',
      '+      </div>',
      '       <MembersTable />'
    ]]
  ]))
]

const LINKED: PatchEntry[] = [
  entry('dashboard:src/members/ExportButton.tsx', added('src/members/ExportButton.tsx', [
    "import { startExport, exportState } from '../api/exports'",
    '',
    'export function ExportButton() {',
    '  const [busy, setBusy] = useState(false)',
    '  return <Button disabled={busy} onClick={() => (setBusy(true), startExport().then(poll))}>Export CSV</Button>',
    '}'
  ]), { repo: 'dashboard', status: 'A' }),
  entry('dashboard:src/api/exports.ts', modified('src/api/exports.ts', [
    [10, 10, '', [
      " export const listExports = () => get('/exports')",
      "+export const startExport = () => post('/members/export', { format: 'csv' })",
      '+export const exportState = (id: string) => get(`/exports/${id}`)'
    ]]
  ]), { repo: 'dashboard' }),
  entry('cli:src/commands/members-export.ts', added('src/commands/members-export.ts', [
    "import { api } from '../api'",
    '',
    "export const command = 'members export'",
    "export const options = { format: { choices: ['csv', 'xlsx'], default: 'csv' } }",
    '',
    'export async function run({ format }: { format: string }) {',
    "  const job = await api.post('/members/export', { format })",
    '  return api.waitFor(job.id)',
    '}'
  ]), { repo: 'cli', status: 'A' })
]

const AVERAGE = 'diff --git a/average.js b/average.js\n--- a/average.js\n+++ b/average.js\n@@ -1 +1,2 @@\n-module.exports = xs => xs.reduce((a, b) => a + b) / xs.length;\n+module.exports = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);\n'
const CALC = 'diff --git a/calc.js b/calc.js\n--- a/calc.js\n+++ b/calc.js\n@@ -1,3 +1,4 @@\n-module.exports.average = xs => Math.round(xs.reduce((a, b) => a + b) / xs.length);\n+const sum_values = xs => xs.reduce((a, b) => a + b, 0);\n+module.exports.average = xs => Number((sum_values(xs) / xs.length).toFixed(0));\n+module.exports.title = name => `<h1>Report for ${name}</h1>`;\n'

/** What the author's two commits after your review changed (fixtures-rounds.ts), as `flow diff --json --since` lists it. */
const SINCE_REVIEW: PatchEntry[] = [
  entry('calc.js', modified('calc.js', [
    [1, 1, '', [
      ' const sum_values = xs => xs.reduce((a, b) => a + b, 0);',
      '+// Half even, as finance reconciles the monthly totals.',
      '-module.exports.average = xs => Number((sum_values(xs) / xs.length).toFixed(0));',
      '+module.exports.average = xs => (xs.length ? Number((sum_values(xs) / xs.length).toFixed(0)) : 0);'
    ]]
  ])),
  entry('src/dashboard/Average.tsx', modified('src/dashboard/Average.tsx', [
    [8, 8, 'export function Average({ value })', [
      '-  return <span>{value}</span>',
      "+  return <span>{value === 0 ? '–' : value}</span>"
    ]]
  ]))
]

/** The organization step's schema as the proof run wrote it (FLOW_APP_DEMO_PROOF): what its choices point at. */
const orgSchema = (start: number): H => [start, start, '', [
  ' ',
  " // The organization step's form.",
  ' const organizationSchema = z.object({',
  '-  organizationName: nameSchema,',
  '+  organizationName: z',
  '+    .string()',
  '+    .trim()',
  '+    .min(1, {',
  '+      message: "Organization name is required",',
  '+    })',
  '+    .pipe(nameSchema),',
  ' });',
  ' ',
  ' type OrganizationForm = z.infer<typeof organizationSchema>;'
]]

const PROOF: PatchEntry[] = [
  entry('web/src/pages/admin/SignUpPage/SignUpPage.tsx', modified('web/src/pages/admin/SignUpPage/SignUpPage.tsx', [orgSchema(35)])),
  entry('web/src/pages/v2/auth/AdminSignUpPage/AdminSignUpPage.tsx', modified('web/src/pages/v2/auth/AdminSignUpPage/AdminSignUpPage.tsx', [orgSchema(53)]))
]

/** Files the proof card's choices copy, which its change leaves alone: read whole at the branch's head (GET …/file). */
const PROOF_FILES: Record<string, string[]> = {
  'web/src/pages/admin/SignUpPage/adminSignUpSchema.ts': [
    'import { z } from "zod";',
    '',
    'import { passwordSchema } from "@/lib/schemas";',
    '',
    '// The account step: who is setting up this instance.',
    'export const adminSignUpSchema = z.object({',
    '  firstName: z.string().trim().min(1, { message: "First name is required" }),',
    '  lastName: z.string().trim().optional(),',
    '  email: z',
    '    .string()',
    '    .trim()',
    '    .min(1, { message: "Email is required" })',
    '    .email({ message: "Enter a valid email address" }),',
    '  password: passwordSchema,',
    '});',
    '',
    'export type AdminSignUpForm = z.infer<typeof adminSignUpSchema>;'
  ],
  'web/src/lib/schemas/index.ts': [
    'import { z } from "zod";',
    '',
    '// Names of organizations, projects and environments: one set of rules and messages.',
    '',
    'export const nameSchema = z',
    '  .string()',
    '  .trim()',
    '  .min(1, { message: "Name must be at least 1 character" })',
    '  .max(64, { message: "Name must be 64 or fewer characters" })',
    '  .regex(',
    '    /^[a-zA-Z0-9 _-]+$/,',
    '    { message: "Name can only contain letters, numbers, spaces, hyphens and underscores" }',
    '  );',
    '',
    'export const passwordSchema = z.string().min(12, { message: "Password must be at least 12 characters" });'
  ]
}

/** The "Search your notes" review (FLOW_APP_DEMO_SEARCH=1): a search box on the note list, a results page whose
 * heading sends the term raw, and the view behind it. Its rows only found in the code point at these lines. */
const SEARCH: PatchEntry[] = [
  entry('templates/notes/index.html', modified('templates/notes/index.html', [[1, 1, '', [
    ' {% extends "base.html" %}',
    ' {% block title %}Notes{% endblock %}',
    ' {% block content %}',
    '+<form action="{% url \'search\' %}" method="get" class="search">',
    '+  <input type="search" name="q" value="{{ term }}"',
    '+         placeholder="Search your notes" aria-label="Search your notes">',
    '+  <button type="submit">Search</button>',
    '+</form>',
    ' <ul class="notes">',
    '   {% for note in notes %}'
  ]]])),
  entry('templates/notes/search.html', added('templates/notes/search.html', [
    '{% extends "base.html" %}',
    '{% block title %}Search &middot; Notes{% endblock %}',
    '{% block content %}',
    '<h1>Results for &quot;{{ term|safe }}&quot;</h1>',
    '<ul class="notes">',
    '  {% for note in notes %}',
    '  <li><a href="{% url \'note\' note.id %}">{{ note.title }}</a></li>',
    '  {% endfor %}',
    '</ul>',
    '<nav class="pages">',
    '  {% if page > 1 %}<a href="?q={{ term|urlencode }}&page={{ page|add:-1 }}">Newer</a>{% endif %}',
    '  {% if notes|length == 10 %}<a href="?q={{ term|urlencode }}&page={{ page|add:1 }}">Older</a>{% endif %}',
    '</nav>',
    '<a href="{% url \'notes\' %}">Back to your notes</a>',
    '{% endblock %}'
  ]), { status: 'A' }),
  entry('app/views.py', modified('app/views.py', [[24, 24, 'def note(request, note_id):', [
    '     return render(request, "notes/note.html", {"note": note})',
    ' ',
    ' ',
    '+@login_required',
    '+def search(request):',
    '+    """The notes whose title or text holds the words, newest first, ten to a page."""',
    '+    term = request.GET.get("q", "").strip()',
    '+    if not term:',
    '+        return redirect("notes")',
    '+    page = int(request.GET.get("page", 1))',
    '+    notes = db.search_notes(request.user, term, offset=page * 10, limit=10)',
    '+    return render(request, "notes/search.html", {"term": term, "notes": notes, "page": page})'
  ]]]))
]

/** Files the search review's rows point into that its change leaves alone. */
const SEARCH_FILES: Record<string, string[]> = {
  'app/db.py': [
    '"""The notes database: every read is scoped to the signed-in person."""',
    'from .conn import query',
    '',
    '',
    'def notes_of(user, limit=50):',
    '    return query("SELECT * FROM notes WHERE owner = %s ORDER BY updated DESC LIMIT %s", user.id, limit)',
    '',
    '',
    'def search_notes(user, term, offset=0, limit=10):',
    '    """The person\'s notes whose title or text holds the words, newest first."""',
    '    like = "%" + term.replace("%", r"\%").replace("_", r"\_") + "%"',
    '    return query(',
    '        "SELECT * FROM notes WHERE owner = %s"',
    '        " AND (title ILIKE %s OR body ILIKE %s)"',
    '        " ORDER BY updated DESC OFFSET %s LIMIT %s",',
    '        user.id, like, like, offset, limit,',
    '    )'
  ]
}

/** A file the demo data has whole (the proof card's precedents, the search review's), or null for the stand-in's
 * placeholder. */
export function demoFile(path: string): string | null {
  return (PROOF_FILES[path] ?? SEARCH_FILES[path])?.join('\n') ?? null
}

/** The demo card's change, as `flow diff --json` lists its files; `since`, only what changed after that commit. */
export function demoDiff(name: string, kind: 'build' | 'review' | undefined, since?: string | null): PatchEntry[] {
  if (since) return kind === 'review' ? SINCE_REVIEW : [entry('average.js', AVERAGE)]
  if (name === 'review-search-notes') return SEARCH
  if (kind === 'review') return [entry('calc.js', CALC)]
  if (name === 'login-rate-limit') return RATE_LIMIT
  if (name === 'proof') return PROOF
  if (name === MULTI_CARD && multiDemoOn()) return [...APP_FILES, ...LINKED]
  return [entry('average.js', AVERAGE)]
}
