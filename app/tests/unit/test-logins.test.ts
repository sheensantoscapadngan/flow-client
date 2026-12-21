// The browser pane's Test logins: the accounts and values a test pass used, read from test-report.md's final JSON
// block, tolerant of an old report, a half-written one, and fields of the wrong shape.
import { describe, expect, it } from 'vitest'
import { fillScript, hasTestAccess, lastJsonBlock, madeByWords, testAccess, toSavedLogins, usedInWords } from '../../src/shared/test-logins'

const report = (data: unknown) => `# Tests\n\n## Findings\n\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\`\n`

describe('testAccess', () => {
  it('reads the logins and values of the final JSON block', () => {
    const a = testAccess(report({
      report: 'test-report', scenarios: [{ id: 'T1' }],
      logins: [
        { where: 'The app', user: 'admin@example.test', password: 'Flow-test-1!', role: 'Admin', made_by: 'seeded' },
        { where: 'The app', user: 'member@example.test', password: 'pw2', made_by: 'T2', note: 'Invited by the admin' }
      ],
      values: [{ label: 'Workspace', value: 'Acme test', used_in: ['T1', 'T2'], note: 'Pick it after signing in' }]
    }))
    expect(a.logins).toEqual([
      { where: 'The app', user: 'admin@example.test', password: 'Flow-test-1!', role: 'Admin', madeBy: 'seeded', note: null },
      { where: 'The app', user: 'member@example.test', password: 'pw2', role: null, madeBy: 'T2', note: 'Invited by the admin' }
    ])
    expect(a.values).toEqual([{ label: 'Workspace', value: 'Acme test', usedIn: ['T1', 'T2'], note: 'Pick it after signing in' }])
    expect(hasTestAccess(a)).toBe(true)
  })

  it('has nothing for a report without them, an unreadable block, or no report', () => {
    for (const r of [report({ report: 'test-report', scenarios: [] }), '# Tests\n\n```json\n{"logins": [\n```\n', '# Tests, no block', '', null, undefined,
      report([{ user: 'a' }]), report('logins')]) {
      expect(testAccess(r)).toEqual({ logins: [], values: [] })
      expect(hasTestAccess(testAccess(r))).toBe(false)
    }
  })

  it("reads the card's test record, which is the JSON itself", () => {
    const record = JSON.stringify({ v: 1, scenarios: [], logins: [{ where: '/login', user: 'tester@example.com', password: 'pw' }], values: [{ label: 'Invite code', value: '482913' }] }, null, 1)
    expect(testAccess(record).logins.map((l) => l.user)).toEqual(['tester@example.com'])
    expect(testAccess(record).values.map((v) => v.label)).toEqual(['Invite code'])
    expect(testAccess('{not json')).toEqual({ logins: [], values: [] })
  })

  it('reads only the last block, and only a fence that starts its line', () => {
    const md = `${report({ logins: [{ user: 'old', password: 'x' }] })}\n+\`\`\`json\n{"logins": [{"user": "quoted"}]}\n\`\`\`\n\n${report({ logins: [{ user: 'new', password: 'y' }] })}`
    expect(testAccess(md).logins.map((l) => l.user)).toEqual(['new'])
    expect(lastJsonBlock('no block')).toBeNull()
  })

  it('drops rows of the wrong shape and keeps a login without a password', () => {
    const a = testAccess(report({
      logins: [null, 'admin', ['a'], { password: 'no user' }, { user: '  ' }, { user: 'link@example.test', where: 'The app' },
        { user: 42, password: 1234, role: ['x'], made_by: {} }],
      values: [{ label: 'No value' }, { value: 'no label' }, { label: 'Port', value: 3000, used_in: 'T1' }, { label: 'Code', value: 'ABC', used_in: ['T1', 7, null, ''] }]
    }))
    expect(a.logins).toEqual([
      { where: 'The app', user: 'link@example.test', password: '', role: null, madeBy: null, note: null },
      { where: '', user: '42', password: '1234', role: null, madeBy: null, note: null }
    ])
    expect(a.values).toEqual([
      { label: 'Port', value: '3000', usedIn: [], note: null },
      { label: 'Code', value: 'ABC', usedIn: ['T1', '7'], note: null }
    ])
  })

  it('lists the same account once, and cuts a runaway list', () => {
    const same = { where: 'The app', user: 'a@example.test', password: 'p' }
    expect(testAccess(report({ logins: [same, same, { ...same, made_by: 'T3' }] })).logins).toHaveLength(1)
    const many = Array.from({ length: 100 }, (_, i) => ({ user: `u${i}`, password: 'p' }))
    expect(testAccess(report({ logins: many })).logins).toHaveLength(40)
  })
})

describe('madeByWords and usedInWords', () => {
  const scenarios = [{ id: 'T1', name: 'An admin exports members' }, { id: 'T2' }]

  it('names the test that made an account, or the seed data', () => {
    expect(madeByWords('T1', scenarios)).toBe('Made by the test “An admin exports members”')
    expect(madeByWords('T2', scenarios)).toBe('Made by test T2')
    expect(madeByWords('T9', null)).toBe('Made by test T9')
    expect(madeByWords('seeded', scenarios)).toBe("Comes with the app's seed data")
    expect(madeByWords(null, scenarios)).toBeNull()
  })

  it('names the tests a value was used in', () => {
    expect(usedInWords([], scenarios)).toBeNull()
    expect(usedInWords(['T1'], scenarios)).toBe('Used in “An admin exports members”')
    expect(usedInWords(['T1', 'T2', 'T3'], scenarios)).toBe('Used in “An admin exports members”, test T2 and test T3')
  })
})

describe('saved test logins (flow#6)', () => {
  it('keeps each login with a user', () => {
    expect(toSavedLogins({ repo: 'shop', logins: [{ user: 'a@b.c', password: 'pw', where: '', note: 'admin' }, { password: 'x' }, 'junk'] }))
      .toEqual({ repo: 'shop', logins: [{ user: 'a@b.c', password: 'pw', where: '', note: 'admin' }] })
    expect(toSavedLogins(null)).toEqual({ repo: '', logins: [] })
  })

  /** The page as the script sees it: inputs with a value setter on their prototype, laid out and visible. */
  class Input {
    events: string[] = []
    id = ''
    autocomplete = ''
    placeholder = ''
    disabled = false
    readOnly = false
    private v = ''
    constructor(public type: string, public name = '') {}
    get value() { return this.v }
    set value(v: string) { this.v = v }
    getBoundingClientRect() { return { width: 10, height: 10 } }
    getAttribute() { return null }
    dispatchEvent(e: { type: string }) { this.events.push(e.type) }
    focus() {}
  }
  const run = (inputs: Input[], user: string, password: string): string =>
    new Function('document', 'getComputedStyle', 'HTMLInputElement', 'Event', `return ${fillScript(user, password)}`)(
      { querySelectorAll: () => inputs }, () => ({ visibility: 'visible', display: 'block' }), Input,
      class { constructor(public type: string) {} })

  it('fills a sign-in form as a person typing would', () => {
    const page = [new Input('text', 'search'), new Input('email', 'email'), new Input('password')]
    expect(run(page, 'tester@example.com', 'p"w\'</script>`${x}')).toBe('both')
    expect(page.map((i) => i.value)).toEqual(['', 'tester@example.com', 'p"w\'</script>`${x}'])
    expect(page[1].events).toEqual(['input', 'change'])
  })

  it('fills the user alone on a form that asks for it first', () => {
    const page = [new Input('email', 'login-email')]
    expect(run(page, 'u@x.y', 'pw')).toBe('user')
    expect(page[0].value).toBe('u@x.y')
    expect(run([], 'u@x.y', 'pw')).toBe('none')
  })
})
