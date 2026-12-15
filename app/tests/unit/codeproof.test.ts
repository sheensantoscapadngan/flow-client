import { describe, expect, it } from 'vitest'
import { codeTargets, diffFiles, findWords, fragments, parseRef, screenShot, spotInDiff, spotInFile, wordsOf } from '@shared/codeproof'
import type { RecBehaviour, RecEvidence } from '@shared/record'

const row = (id: string, statement: string, more: Partial<RecBehaviour> = {}): RecBehaviour => ({
  id, question: 'feels', statement, before: null, after: null, status: 'proven', origin: 'built', kind: 'copy',
  decisions: [], evidence: ['codex:feel'], refs: [], scenarios: [], at: null, card: null, ...more
})

const PATCH = `diff --git a/templates/notes/index.html b/templates/notes/index.html
index 3f2a1c9..8b7e4d2 100644
--- a/templates/notes/index.html
+++ b/templates/notes/index.html
@@ -4,4 +4,7 @@
 {% block content %}
+<form action="/search" method="get" class="search">
+  <input type="search" name="q" placeholder="Search your notes" aria-label="Search your notes">
+  <button type="submit">Search</button>
+</form>
 <ul class="notes">
diff --git a/templates/notes/search.html b/templates/notes/search.html
new file mode 100644
index 0000000..5e1c309
--- /dev/null
+++ b/templates/notes/search.html
@@ -0,0 +1,6 @@
+{% block title %}Search &middot; Notes{% endblock %}
+{% block content %}
+<h1>Results for &quot;{{ term }}&quot;</h1>
+<p class="hint">Search for words in a note's title or text.</p>
+<a class="older" href="?q={{ term|urlencode }}&page={{ page + 1 }}">Older</a>
+{% endblock %}
`

const files = diffFiles([{ path: 'templates/notes/index.html', patch: PATCH.split('diff --git a/templates/notes/search.html')[0] },
  { path: 'templates/notes/search.html', status: 'A', patch: 'diff --git a/templates/notes/search.html' + PATCH.split('diff --git a/templates/notes/search.html')[1] }])

describe('the words a row says', () => {
  it('takes a Words row’s text, and what a title quotes', () => {
    expect(wordsOf(row('FC1', 'Search box, placeholder and screen reader label: Search your notes', { after: 'Search your notes' }))).toEqual(['Search your notes'])
    expect(wordsOf(row('FC2', 'Search button: Search'))).toEqual(['Search'])
    expect(wordsOf(row('FS1', 'Results page: Heading, search box. No "no results" text', { kind: 'states' }))).toEqual(['no results'])
    expect(wordsOf(row('J1', 'A person searches', { kind: 'journeys' }))).toEqual([])
  })

  it('splits words around what stands for a value', () => {
    expect(fragments('Results for "{term}"')).toEqual(['Results for "'])
    expect(fragments('Hello ${name}, welcome back')).toEqual([', welcome back', 'Hello'])
    expect(fragments('{n} of {m}')).toEqual([])
  })
})

describe('where the code says it', () => {
  it('finds the line with the literal words, added lines and whole strings first, with a line either side', () => {
    const s = findWords(files, ['Search your notes'])!
    expect(s).toMatchObject({ path: 'templates/notes/index.html', line: 6, mark: 'Search your notes' })
    expect(s.lines.map((l) => [l.n, l.hit])).toEqual([[5, false], [6, true], [7, false]])
    // A single word: the line where it stands as its own text, not inside "Search your notes".
    expect(findWords(files, ['Search'])).toMatchObject({ line: 7, mark: 'Search' })
    // Escaped in the template: still found, a value's place left out.
    expect(findWords(files, ['Results for "{term}"'])).toMatchObject({ path: 'templates/notes/search.html', line: 3 })
    expect(findWords(files, ['Search · Notes'])).toMatchObject({ line: 1, mark: 'Search &middot; Notes' })
    expect(findWords(files, ['Results for "{term}"'])?.mark).toBe('Results for &quot;')
    expect(findWords(files, ['Older'])).toMatchObject({ line: 5, mark: 'Older' })
    expect(findWords(files, ['Nothing like this'])).toBeNull()
  })

  it('reads a reference from the diff, or from the file as it is', () => {
    expect(parseRef('templates/notes/search.html:3')).toEqual({ repo: '', path: 'templates/notes/search.html', line: 3, end: null })
    expect(parseRef('sdk:client.py:4-6', ['sdk'])).toEqual({ repo: 'sdk', path: 'client.py', line: 4, end: 6 })
    expect(parseRef('not a ref')).toBeNull()
    const at = parseRef('templates/notes/search.html:3')!
    expect(spotInDiff(files, at)?.lines.map((l) => l.n)).toEqual([2, 3, 4])
    expect(spotInDiff(files, { ...at, path: 'app/views.py' })).toBeNull()
    const text = ['def search(request):', '    term = request.GET.get("q", "").strip()', '    if not term:', '        return redirect("/")'].join('\n')
    const s = spotInFile(text, { repo: '', path: 'app/views.py', line: 3, end: null }, ['not term'])!
    expect(s.lines.map((l) => [l.n, l.hit])).toEqual([[2, false], [3, true], [4, false]])
    expect(s.mark).toBe('not term')
    expect(spotInFile(text, { repo: '', path: 'app/views.py', line: 40, end: null })).toBeNull()
  })

  it('looks for a row’s words and those of the rows shown under it', () => {
    const rec = { behaviours: [row('A2', 'An empty name is refused', { kind: 'criterion', facets: ['A2.C1'], code: ['web/Signup.tsx:12'] }),
      row('A2.C1', 'Empty: Organization name is required', { after: 'Organization name is required', code: ['web/Signup.tsx:31'] })] }
    expect(codeTargets(rec.behaviours[0], rec)).toEqual({ words: ['Organization name is required'], refs: ['web/Signup.tsx:12', 'web/Signup.tsx:31'] })
  })
})

describe('a screenshot of its screen', () => {
  const shot = (id: string, proves: string[], result: RecEvidence['result'] = 'holds', fresh = true): RecEvidence => ({
    id: `test:${id}`, kind: 'scenario', title: id, proves, result, observed: '', media: [{ kind: 'image', path: `test-shots/${id}.png` }],
    at: null, fresh, scenario: id, url: null, card: null
  })

  it('is a current test’s picture of the screen the row is on, a passing one first', () => {
    const behaviours = [row('S2', 'Search results', { kind: 'screens', screen: 'S2' }), row('FS1', 'empty on Results page', { kind: 'states', screen: 'S2' }),
      row('FC4', 'Results navigation: Older', { screen: 'S2' }), row('FC1', 'Search box: Search your notes', { screen: 'S1' })]
    const evidence = [shot('T1', ['FS1'], 'fails'), shot('T9', ['S2']), shot('T3', ['FC4'], 'holds', false)]
    expect(screenShot(behaviours[2], { behaviours, evidence })?.e.id).toBe('test:T9')
    expect(screenShot(behaviours[2], { behaviours, evidence: evidence.slice(0, 1) })?.e.id).toBe('test:T1')
    expect(screenShot(behaviours[3], { behaviours, evidence })).toBeNull()
    expect(screenShot(row('J1', 'A journey', { kind: 'journeys' }), { behaviours, evidence })).toBeNull()
  })
})
