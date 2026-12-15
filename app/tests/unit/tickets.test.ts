import { describe, expect, it } from 'vitest'
import { stageGroups, verdictWords } from '../../src/shared/logic'
import { maybeRef, onHosts, ticketRef, toConnections, toLookup, toTicket } from '../../src/shared/tickets'

// Two sources, one of them made up: nothing in the app may depend on which source a ticket comes from.
const RAW = [
  // As flow's service gives them (lib/flowtickets.py describe()).
  { source: 'linear', title: 'Linear', connected: true, account: 'Sam Example',
    key_help: 'https://linear.app/settings/account/security', web_host: 'linear.app' },
  { name: 'tracker', connected: false, account: 'nobody', url: 'https://tracker.example.org/', hosts: ['tracker.example.org'] }
]

describe('connections', () => {
  it('reads whatever sources the engine lists, connected or not, and their hosts', () => {
    const [a, b] = toConnections({ connections: RAW })
    expect(a).toEqual({ source: 'linear', title: 'Linear', connected: true, account: 'Sam Example',
      keyUrl: 'https://linear.app/settings/account/security', hosts: ['linear.app'] })
    // No title: the source's name, capitalised; an account only once connected.
    expect(b).toMatchObject({ source: 'tracker', title: 'Tracker', connected: false, account: null, keyUrl: null, hosts: ['tracker.example.org'] })
    expect(toConnections(RAW)).toHaveLength(2)
    expect(toConnections({ nope: 1 })).toEqual([])
  })

  it('opens only https pages on a source host', () => {
    const hosts = ['linear.app']
    expect(onHosts('https://linear.app/acme/issue/ENG-1', hosts)).toBe(true)
    expect(onHosts('https://api.linear.app/x', hosts)).toBe(true)
    expect(onHosts('http://linear.app/x', hosts)).toBe(false)
    expect(onHosts('https://linear.app.evil.example/x', hosts)).toBe(false)
    expect(onHosts('https://evil.example/?u=https://linear.app', hosts)).toBe(false)
    expect(onHosts('file:///etc/passwd', hosts)).toBe(false)
    expect(onHosts(42, hosts)).toBe(false)
  })
})

describe('tickets', () => {
  const connections = toConnections(RAW)
  const ticket = { source: 'tracker', key: 'TRK-7', title: 'Fix it', url: 'https://tracker.example.org/7', state: { name: 'Open' },
    team: { name: 'Core' }, branch: 'trk-7-fix-it' }

  it('looks up one-token text only: an ID or a link, not a sentence', () => {
    expect(maybeRef('ENG-142')).toBe(true)
    expect(maybeRef('  https://linear.app/acme/issue/ENG-142/x ')).toBe(true)
    expect(maybeRef('make the invoices page show an empty state')).toBe(false)
    expect(maybeRef('')).toBe(false)
  })

  it('reads the engine answer: a ticket, a source not connected, nothing, or a failure', () => {
    expect(toLookup(200, ticket, connections)).toEqual({ kind: 'ticket', ticket: { source: 'tracker', key: 'TRK-7', title: 'Fix it',
      url: 'https://tracker.example.org/7', state: 'Open', team: 'Core', branch: 'trk-7-fix-it', assignee: null, assigneeAvatar: null, priority: null, labels: [], stateColor: null, labelColors: {}, description: null } })
    expect(toLookup(200, { ticket }, connections).kind).toBe('ticket')
    // `{ticket, branch}`: the branch flow will use in that repo wins over the source's own.
    expect(toLookup(200, { ticket, branch: 'trk-7-fix-it-2' }, connections)).toMatchObject({ kind: 'ticket', ticket: { branch: 'trk-7-fix-it-2' } })
    // flow's errors are {error, reason}; not_connected also names the source to connect.
    expect(toLookup(409, { error: 'Linear is not connected', reason: 'not_connected', source: 'linear' }, connections)).toEqual({ kind: 'not-connected', source: 'linear', title: 'Linear' })
    // No guessing from the list: an engine that does not name the source gets a general hint.
    expect(toLookup(409, { reason: 'not_connected' }, connections)).toEqual({ kind: 'not-connected', source: '', title: 'your tracker' })
    expect(toLookup(400, { error: 'x is not a ticket any connected tracker recognises', reason: 'no_source' }, connections)).toEqual({ kind: 'none' })
    expect(toLookup(404, 'Not found', connections)).toEqual({ kind: 'none' })
    expect(toLookup(404, { error: 'TRK-9 was not found', reason: 'not_found' }, connections)).toEqual({ kind: 'error', message: 'TRK-9 was not found' })
    expect(toLookup(502, { error: 'the source did not answer', reason: 'unreachable' }, connections)).toEqual({ kind: 'error', message: 'the source did not answer' })
  })

  it('reads the details a card shows: assignee and picture, priority, labels, description', () => {
    const t = toTicket({ ...ticket, assignee: { name: 'Sam', avatarUrl: 'https://img.example/sam.png' }, priority: 2,
      labels: { nodes: [{ name: 'Bug' }, { name: 'Web' }] }, description: '## Why\nBecause.' })
    expect(t).toMatchObject({ assignee: 'Sam', assigneeAvatar: 'https://img.example/sam.png', priority: 'High', labels: ['Bug', 'Web'], description: '## Why\nBecause.' })
    expect(toTicket({ ...ticket, assignee: { name: 'S', avatar_url: 'http://x/a.png' }, priority: { name: 'No priority' }, labels: ['a'] }))
      .toMatchObject({ assigneeAvatar: null, priority: null, labels: ['a'] })
  })

  it('reads details() as lib/flowtickets.py gives it: state and label colours, priority label, avatar', () => {
    const t = toTicket({ ...ticket, state: 'In Progress', state_type: 'started', state_color: '#f2c94c', assignee: 'Sam',
      assignee_avatar: 'https://avatars.example/sam.png', priority: 0, priority_label: null, labels: ['Bug'],
      label_colors: { Bug: 'eb5757', Odd: 'red; background: url(x)' }, body: 'Why' })
    expect(t).toMatchObject({ state: 'In Progress', stateColor: '#f2c94c', assignee: 'Sam', assigneeAvatar: 'https://avatars.example/sam.png',
      priority: null, labels: ['Bug'], labelColors: { Bug: '#eb5757' }, description: 'Why' })
  })

  it('reads the ticket in a status; a card from words has none, and a non-https link is dropped', () => {
    expect(ticketRef({ source: 'linear', key: 'ENG-1', title: 'T', url: 'https://linear.app/a/issue/ENG-1', state: 'Todo' }))
      .toEqual({ source: 'linear', key: 'ENG-1', title: 'T', url: 'https://linear.app/a/issue/ENG-1', state: 'Todo' })
    expect(ticketRef({ source: 'linear', key: 'ENG-1', url: 'javascript:alert(1)' })?.url).toBeNull()
    expect(ticketRef(null)).toBeNull()
    expect(ticketRef('ENG-1')).toBeNull()
  })
})

describe('the stage strip in plain words', () => {
  it('says verdicts as a person would', () => {
    expect(verdictWords('approve')).toBe('Approved')
    expect(verdictWords('pass')).toBe('Passed')
    expect(verdictWords('request_changes')).toBe('Changes asked')
    expect(verdictWords('fail')).toBe('Did not pass')
    expect(verdictWords('something_new')).toBe('Something new')
    const groups = stageGroups([{ name: 'plan-review', status: 'done', verdict: 'approve' }, { name: 'gate', status: 'done', verdict: 'pass' }] as never)
    expect(groups.map((g) => g.detail)).toEqual(['Approved', 'Passed'])
  })
})
