// Remote access, the words the screens add around the state's own (src/shared/link.ts, "the screens' words";
// design.md section 53): each sentence as the person reads it, the one line a machine's row and page show, which
// machines the Machines page names by themselves, and that the first words a click shows are the first words the
// flows then publish (tests/helpers/fake-link stands in for the program; no network, every name invented).
import { afterEach, describe, expect, it } from 'vitest'
import {
  codeSentence, FORGET_WARNING, forgetTitle, JOIN_ENDED, joinWords, LINE_LIFE, lineLeft, lineWait, LINK_FAILED, LINK_OFF, LINK_OFFER, LINKED, RELAY_ABOUT, RELAY_STEPS, relayAddress, linkLine, moveTitle,
  moveWarning, nameTaken, NEXT_SETUP, noCandidateWords, notMineWords, notSetUp, notSetUpWords, pendingWords, phraseCheck, relayAddressOf, relayAt, REMOVE_TITLE,
  REMOVE_WARNING, STARTS_AGAIN, systemLine, unheard, WANTS_TO_JOIN, workStarts, type LinkHostView, type LinkView, type LinkWork
} from '../../src/shared/link'
import { THIS_MACHINE, thisMachine } from '../../src/shared/platform'
import { fakeLink } from '../helpers/fake-link'

const host = (name: string, more: Partial<LinkHostView> = {}): LinkHostView =>
  ({ host: name, kind: 'machine', state: 'connected', words: 'Connected', detail: null, version: '0.1.0', relayVersion: null, current: true, update: null, ...more })
const on = (more: Partial<LinkView> = {}): LinkView => ({
  ...LINK_OFF, available: true, setUp: true, running: true,
  relay: { url: 'https://203.0.113.5', host: 'root@relay-box', state: 'connected', words: 'Connected', detail: null },
  hosts: [host('root@relay-box', { kind: 'relay' }), host('tester@build-box')], ...more
})
const work = (kind: LinkWork['kind'], name: string, more: Partial<LinkWork> = {}): LinkWork => ({ kind, host: name, words: workStarts(kind, name), error: null, detail: null, done: false, ...more })

/** What a person must never read. */
const BANNED = /connector|iroh|ticket|token|proxycommand|socket|flow-link|device id|!/i

describe('the sentences', () => {
  it('say what remote access is and what a line is, in plain words', () => {
    expect(LINK_OFFER).toBe('Reach your machines from anywhere, through a small relay server of your own.')
    // The setup says what the server it asks for is, and that the machines come after: it is never taken for one of them.
    expect(RELAY_ABOUT).toBe('Remote access goes through a relay: one small server of your own with a public IP address. It only passes connections along. You add your machines after this.')
    expect(RELAY_STEPS).toEqual(["The relay server's IP address", 'Paste this on the relay server'])
    for (const words of [LINK_OFFER, RELAY_ABOUT, ...RELAY_STEPS, joinWords('candidate', 'relay'), relayAddress('x').ok ? '' : (relayAddress('x') as { reason: string }).reason]) expect(words).toMatch(/relay/)
    expect(STARTS_AGAIN).toBe('It starts again by itself.')
    expect(LINE_LIFE).toBe('Works once, for 10 minutes')
    expect(NEXT_SETUP).toBe("Then Flow installs what's missing and takes you through each sign-in.")
    expect(LINKED).toBe('Reached through remote access')
    expect(WANTS_TO_JOIN).toBe('wants to join')
    expect(LINK_FAILED).toBe("Remote access couldn't do that. Try again.")
  })

  it('say how long the line still works, and nothing once it ran out', () => {
    expect(lineLeft(600)).toBe('10 min left')
    expect(lineLeft(541)).toBe('10 min left')
    expect(lineLeft(540)).toBe('9 min left')
    expect(lineLeft(61)).toBe('2 min left')
    expect(lineLeft(60)).toBe('1 min left')
    expect(lineLeft(59)).toBe('under a minute left')
    expect(lineLeft(1)).toBe('under a minute left')
    expect(lineLeft(0)).toBe('')
    expect(lineLeft(-5)).toBe('')
    expect(lineLeft(Number.NaN)).toBe('')
  })

  it('say that the first setup may ask for an approval, on a Mac only, and name this computer the app’s way', () => {
    expect(lineWait('machine')).toBe('Making the line…')
    expect(lineWait('relay')).toBe(THIS_MACHINE === 'This Mac' ? 'Making the line… This Mac may ask for your approval first.' : 'Making the line…')
  })

  it('show what the machine that ran the line runs, and which words to compare, without a count', () => {
    expect(systemLine({ os: 'Ubuntu 24.04', arch: 'x86_64' })).toBe('Ubuntu 24.04 · x86_64')
    expect(systemLine({ os: '', arch: 'aarch64' })).toBe('aarch64')
    expect(systemLine({ os: '', arch: '' })).toBe('')
    expect(phraseCheck('relay')).toBe('The server shows these words in its terminal. Check that they are the same.')
    expect(phraseCheck('machine')).toBe('The machine shows these words in its terminal. Check that they are the same.')
    expect(noCandidateWords('relay')).toBe("The server that ran the line has a name or an account that Flow can't use, so Flow can't add it.")
    expect(noCandidateWords('machine')).toBe("The machine that ran the line has a name or an account that Flow can't use, so Flow can't add it.")
    expect(notMineWords('relay')).toBe('That server was not added. The line no longer works.')
    expect(notMineWords('machine')).toBe('That machine was not added. The line no longer works.')
  })

  it('name the relay server by the address the person typed', () => {
    expect(relayAddressOf('https://203.0.113.5')).toBe('203.0.113.5')
    expect(relayAddressOf('https://203.0.113.5/')).toBe('203.0.113.5')
    expect(relayAt('https://203.0.113.5')).toBe('Relay server 203.0.113.5')
  })

  it('ask before a move, a removal and a forget, each with the one thing to know', () => {
    expect(moveTitle('build-box')).toBe('Use remote access for build-box?')
    expect(moveWarning('build-box')).toBe('An open terminal on build-box will close.')
    expect(REMOVE_TITLE).toBe('Remove remote access?')
    expect(REMOVE_WARNING).toBe('Flow takes its part off the relay server and stops using it. You can set remote access up again later.')
    expect(forgetTitle('tester@build-box')).toBe('Forget tester@build-box?')
    expect(FORGET_WARNING).toBe('It leaves remote access. To add it again, paste a new line on it.')
    expect(notSetUpWords('tester@build-box')).toBe("tester@build-box was added to remote access, but isn't set up yet.")
  })

  it('say what a machine has not heard yet, for one still listed and for one that was forgotten', () => {
    expect(pendingWords('tester@build-box', true)).toBe("tester@build-box doesn't have the latest list of who may reach it yet. Flow sends it when the machine next answers.")
    expect(pendingWords('tester@build-box', false))
      .toBe(`tester@build-box was removed while Flow couldn't reach it, so it hasn't heard yet. Until it does, it still lets ${thisMachine} in.`)
  })

  it('never carry an internal name, a program name or an exclamation mark', () => {
    const all = [LINK_OFFER, RELAY_ABOUT, ...RELAY_STEPS, STARTS_AGAIN, LINE_LIFE, NEXT_SETUP, LINKED, WANTS_TO_JOIN, LINK_FAILED, lineLeft(30), lineLeft(300), lineWait('relay'), lineWait('machine'),
      phraseCheck('relay'), phraseCheck('machine'), noCandidateWords('relay'), noCandidateWords('machine'), notMineWords('relay'), notMineWords('machine'),
      relayAt('https://203.0.113.5'), moveTitle('build-box'), moveWarning('build-box'), REMOVE_TITLE, REMOVE_WARNING, forgetTitle('build-box'), FORGET_WARNING,
      notSetUpWords('build-box'), pendingWords('build-box', true), pendingWords('build-box', false), nameTaken('tester@build-box'),
      ...(['move', 'remove', 'remove-relay', 'update'] as const).map((k) => workStarts(k, 'build-box'))]
    for (const s of all) expect(s).not.toMatch(BANNED)
  })

  it('know which joins have ended', () => {
    expect(JOIN_ENDED).toEqual(['joined', 'failed', 'expired', 'cancelled'])
  })

  it('word saying no to the approval the same before a line is made and after one was answered', () => {
    // The dialog shows either as the person's own choice, by this sentence (RemoteAccess.tsx noteOf).
    expect(joinWords('cancelled', 'relay', 'sign-cancelled')).toBe(codeSentence('sign-cancelled', 'relay'))
    expect(codeSentence('sign-cancelled', 'relay')).toBe("You didn't approve it, so nothing changed.")
  })
})

describe("a machine's one line about remote access", () => {
  it('is nothing where remote access is not in the app, not set up, or has nothing to do with the machine', () => {
    expect(linkLine(null, 'tester@build-box')).toBeNull()
    expect(linkLine(LINK_OFF, 'tester@build-box')).toBeNull()
    expect(linkLine({ ...on(), setUp: false }, 'tester@build-box')).toBeNull()
    expect(linkLine({ ...on(), available: false }, 'tester@build-box')).toBeNull()
    expect(linkLine(on(), 'lab-2')).toBeNull()
  })

  it('says quietly that the machine is reached through remote access', () => {
    expect(linkLine(on(), 'tester@build-box')).toEqual({ words: 'Reached through remote access', detail: null, tone: 'quiet', working: null, failed: false, linked: true })
  })

  it('shows a move from the click, in the state’s words, for a machine that is not on remote access yet', () => {
    const moving = linkLine(on({ work: work('move', 'lab-2') }), 'lab-2')
    expect(moving).toEqual({ words: 'Checking lab-2…', detail: null, tone: 'working', working: 'move', failed: false, linked: false })
    expect(linkLine(on({ work: work('move', 'lab-2', { words: 'Setting up remote access on lab-2…' }) }), 'lab-2')?.words).toBe('Setting up remote access on lab-2…')
    // Another machine's row says nothing of it.
    expect(linkLine(on({ work: work('move', 'lab-2') }), 'tester@build-box')?.words).toBe(LINKED)
  })

  it('says why a move did not go through, with what a program said kept for Details, and that the machine is as it was', () => {
    const failed = on({ work: work('move', 'lab-2', { done: true, error: "Remote access couldn't be set up on lab-2, so Flow changed nothing. Try again.", detail: 'sudo: a password is required' }) })
    expect(linkLine(failed, 'lab-2')).toEqual({
      words: "Remote access couldn't be set up on lab-2, so Flow changed nothing. Try again.", detail: 'sudo: a password is required', tone: 'problem', working: null,
      failed: true, linked: false
    })
  })

  it('says that a move went through, until something else is done', () => {
    const moved = on({ hosts: [host('lab-2')], work: work('move', 'lab-2', { done: true, words: 'lab-2 is now reached through remote access.' }) })
    expect(linkLine(moved, 'lab-2')).toMatchObject({ words: 'lab-2 is now reached through remote access.', tone: 'quiet', failed: false, linked: true })
    expect(linkLine({ ...moved, work: null }, 'lab-2')?.words).toBe(LINKED)
  })

  it('shows a removal while it runs, and leaves one that failed to Forget machine', () => {
    expect(linkLine(on({ work: work('remove', 'tester@build-box') }), 'tester@build-box')).toMatchObject({ words: 'Removing tester@build-box…', tone: 'working', working: 'remove' })
    const failed = on({ work: work('remove', 'tester@build-box', { done: true, error: 'It could not be removed.' }) })
    expect(linkLine(failed, 'tester@build-box')?.words).toBe(LINKED)
  })

  it('shows an update of its own remote access: under way, done, and not done with why', () => {
    const updating = on({ hosts: [host('tester@build-box', { update: { state: 'updating', words: 'Updating remote access on tester@build-box…' } })] })
    expect(linkLine(updating, 'tester@build-box')).toMatchObject({ words: 'Updating remote access on tester@build-box…', tone: 'working', working: 'update' })
    // Done: said while the state still holds what Flow did, then it is only reached through remote access again.
    const done = on({
      hosts: [host('tester@build-box', { update: { state: 'done', words: 'Remote access on tester@build-box is up to date.' } })],
      work: work('update', 'tester@build-box', { done: true, words: 'Remote access on tester@build-box is up to date.' })
    })
    expect(linkLine(done, 'tester@build-box')).toMatchObject({ words: 'Remote access on tester@build-box is up to date.', tone: 'quiet' })
    expect(linkLine({ ...done, work: null }, 'tester@build-box')?.words).toBe(LINKED)
    const words = "Flow couldn't update remote access on tester@build-box. Nothing changed there."
    const failed = on({
      hosts: [host('tester@build-box', { update: { state: 'failed', words } })],
      work: work('update', 'tester@build-box', { done: true, error: words, detail: 'the download did not match' })
    })
    expect(linkLine(failed, 'tester@build-box')).toMatchObject({ words, detail: 'the download did not match', tone: 'problem', failed: false })
    // Without the work that failed (dismissed, or another came after), the sentence stays and Details has nothing.
    expect(linkLine({ ...failed, work: null }, 'tester@build-box')).toMatchObject({ words, detail: null, tone: 'problem' })
  })

  it('says why a machine can’t be reached through remote access, before what it has not heard', () => {
    const away = on({
      hosts: [host('tester@build-box', { state: 'unreachable', words: "tester@build-box isn't answering through remote access.", detail: 'no answer in 10 s' })],
      pending: ['tester@build-box']
    })
    expect(linkLine(away, 'tester@build-box')).toMatchObject({ words: "tester@build-box isn't answering through remote access.", detail: 'no answer in 10 s', tone: 'problem' })
    expect(linkLine(on({ pending: ['tester@build-box'] }), 'tester@build-box'))
      .toMatchObject({ words: pendingWords('tester@build-box', true), tone: 'quiet' })
  })
})

describe('the machines the Machines page names by themselves', () => {
  it('are the ones on remote access that Flow’s own list does not have, never the relay server', () => {
    const v = on({ hosts: [host('root@relay-box', { kind: 'relay' }), host('tester@build-box'), host('tester@lab-box')] })
    expect(notSetUp(v, ['local', 'tester@build-box'])).toEqual(['tester@lab-box'])
    expect(notSetUp(v, ['local', 'tester@build-box', 'tester@lab-box'])).toEqual([])
    expect(notSetUp(v, [])).toEqual(['tester@build-box', 'tester@lab-box'])
  })

  it('and the ones forgotten while they could not be reached', () => {
    expect(unheard(on({ pending: ['tester@build-box', 'tester@lab-box'] }))).toEqual(['tester@lab-box'])
    expect(unheard(on())).toEqual([])
  })
})

describe('the first words a click shows', () => {
  let w: ReturnType<typeof fakeLink> | null = null
  afterEach(async () => {
    await w?.dispose()
    w = null
  })
  /** The first words the flows published for a piece of work. */
  const first = (kind: LinkWork['kind'], name: string) => w!.views.find((v) => v.work?.kind === kind && v.work.host === name)?.work?.words

  it('are the first words the flows publish for a move, a forget and a removal', async () => {
    w = fakeLink('flw-')
    await w.setUp(['tester@build-box'])
    w.machine('lab-2')
    await w.flows.move('lab-2')
    expect(first('move', 'lab-2')).toBe(workStarts('move', 'lab-2'))
    await w.flows.forget('tester@build-box', async () => {})
    expect(first('remove', 'tester@build-box')).toBe(workStarts('remove', 'tester@build-box'))
    await w.flows.forget('lab-2', async () => {})
    await w.flows.removeRelay()
    expect(first('remove-relay', '')).toBe(workStarts('remove-relay', ''))
  }, 60_000)
})
