// A chat on another machine (design.md section 37, "On another machine"): one list from every machine, each chat
// named by its key and saying where it is, and everything asked of a chat going to its own machine's Flow.
import { describe, expect, it } from 'vitest'
import type { DataSource } from '../../src/main/datasource'
import { Homes, keyedChat, mergedSource } from '../../src/main/homes'
import { branchListKey, chatRepoRequest, onlyHere, onlyHereLine, parseBranchListKey, type ChatRepoRequest, type RepoChat } from '../../src/shared/chats'
import { oldChange, type ChatStart } from '../../src/shared/chatchanges'
import { chatKey, inChatFolder, parseChat } from '../../src/shared/chat-files'
import { chatFileRequest, chatFileResponse } from '../../src/main/chat-files'
import { fileUrl as fileAt, READ_EACH_TIME } from '../../src/renderer/src/api'
import { outsideCards, termToShow } from '../../src/shared/terminal'
import type { StreamLine } from '../../src/shared/types'

/** A chat's own file, as every place that shows one addresses it. */
const fileUrl = (of: string, path: string) => fileAt({ chat: of }, path, READ_EACH_TIME)

const chat = (id: string, updated: string, more: Partial<RepoChat> = {}): RepoChat => ({
  id, title: id, repos: [], created: updated, updated, turns: 1, running: false, closed: false, cards: [], proposal: null, changes: null, branches: false, prs: false, ...more
})

/** A Flow that keeps chats, and says what it was asked. */
function home(chats: RepoChat[], kind: 'service' | 'fixtures' = 'service') {
  const calls: string[] = []
  let up = true
  const find = (id: string) => {
    const c = chats.find((x) => x.id === id)
    if (!c) throw new Error(`no chat ${id}`)
    return c
  }
  const src = {
    kind,
    tasks: async () => [],
    repoChats: async () => {
      if (!up) throw new Error("Can't reach Flow on that machine.")
      return chats
    },
    repoChatNew: async (repos: ChatRepoRequest[], machine?: string | null) => {
      calls.push(`new ${JSON.stringify(repos)}${machine ? ` on ${machine}` : ''}`)
      const c = chat(machine ? `${machine}:rc-new` : 'rc-new', '2026-12-30T10:00:00Z', machine ? { machine } : {})
      chats.push(c)
      return c
    },
    repoChatAddRepos: async (id: string, repos: ChatRepoRequest[]) => (calls.push(`add ${id} ${JSON.stringify(repos)}`), find(id)),
    repoChatSetBranch: async (id: string, repo: ChatRepoRequest) => (calls.push(`branch ${id} ${JSON.stringify(repo)}`), find(id)),
    repoChatDismiss: async (id: string) => (calls.push(`dismiss ${id}`), find(id)),
    repoChatSet: async (id: string, op: string, title?: string) => (calls.push(`set ${id} ${op} ${title ?? ''}`.trim()), op === 'delete' ? null : find(id)),
    repoChatNewer: async (id: string) => (calls.push(`newer ${id}`), []),
    repoChatUpload: async (id: string, file: { name: string }) => (calls.push(`upload ${id} ${file.name}`), { id: 'f1', name: file.name, kind: 'file', size: 1 }),
    repoChatBrief: async (id: string) => (calls.push(`brief ${id}`), { changes: [{ ...oldChange({ title: 'Export members', notes: 'As CSV.' }), state: 'started' as const, card: { task: 'export-members', title: 'Export members' } }], allStarted: false, cards: [{ task: 'export-members', title: 'Export members' }] }),
    repoChatBuild: async (id: string, body: ChatStart, onLine: (l: StreamLine) => void) => {
      calls.push(`build ${id} ${body.changes[0].title}`)
      onLine({ type: 'flow', event: 'created', task: 'export-members' } as StreamLine)
      if (body.changes.length > 1) onLine({ type: 'flow', event: 'change_failed', change: body.changes[1].id, reason: 'already_started', card: { task: 'members-audit', title: 'Audit members' } } as StreamLine)
      onLine({ type: 'text', text: 'made' } as unknown as StreamLine)
      return 'export-members'
    },
    repoChatBranches: async (repo: string, after?: number) => (calls.push(`branches ${repo} ${after ?? ''}`.trim()), { default: 'main', current: null, branches: [], refreshing: false, error: null }),
    transcript: async (name: string, session: string) => (calls.push(`transcript ${name} ${session}`), []),
    turn: async (name: string, session: string, message: string) => void calls.push(`turn ${name} ${session} ${message}`),
    stopTurn: async (name: string, session: string) => void calls.push(`stop ${name} ${session}`),
    warmTurn: async (name: string, session: string) => void calls.push(`warm ${name} ${session}`),
    chatFile: async (name: string, id: string, path: string) => (calls.push(`file ${name} ${id} ${path}`), new Response('bytes')),
    chatPicture: async (name: string, id: string) => (calls.push(`picture ${name} ${id}`), new Response('bytes'))
  } as unknown as DataSource
  return { src, calls, chats, set up(v: boolean) { up = v } }
}

function several(hosts: Record<string, ReturnType<typeof home>>, mac = home([chat('rc-1', '2026-12-29T09:00:00Z')])) {
  const homes = new Homes(mac.src)
  const names = () => Object.keys(hosts)
  const ds = mergedSource(homes, mac.src, { hosts: async () => names(), remote: (h) => hosts[h].src, hostsEvery: 0, answerWithin: 200 })
  return { ds, mac, homes }
}

describe('chats on every machine as one list', () => {
  it('each chat elsewhere is named by its key and says where it is; all of them newest first', async () => {
    const box = home([chat('rc-7', '2026-12-30T08:00:00Z', { cards: [{ task: 'acme-1', title: 'Acme' }] }), chat('rc-2', '2026-12-28T08:00:00Z')])
    const { ds } = several({ 'build-box': box })
    const list = (await ds.repoChats!())!
    expect(list.map((c) => [c.id, c.machine ?? null])).toEqual([['build-box:rc-7', 'build-box'], ['rc-1', null], ['build-box:rc-2', 'build-box']])
    // The change it started is that machine's card, named as the boards name it.
    expect(list[0].cards).toEqual([{ task: 'build-box:acme-1', title: 'Acme' }])
    expect(keyedChat(chat('rc-7', ''), 'tester@10.0.0.5').id).toBe('tester@10.0.0.5:rc-7')
  })

  it('with no other machine, or none of them with a chat, it is this computer’s list as its Flow gave it', async () => {
    const mine = [chat('rc-b', '2026-12-01T00:00:00Z'), chat('rc-a', '2026-12-30T00:00:00Z')]
    expect(await several({}, home(mine)).ds.repoChats!()).toBe(mine)
    expect(await several({ 'build-box': home([]) }, home(mine)).ds.repoChats!()).toBe(mine)
    // A Flow there from before chats has none, and is no error.
    const old = home([])
    ;(old.src as { repoChats?: unknown }).repoChats = undefined
    expect(await several({ 'build-box': old }, home(mine)).ds.repoChats!()).toBe(mine)
  })

  it('a machine that does not answer keeps the chats it last listed, marked, with nothing shown running', async () => {
    const box = home([chat('rc-7', '2026-12-30T08:00:00Z', { running: true })])
    const slow = home([chat('rc-9', '2026-12-30T09:00:00Z')])
    slow.src.repoChats = () => new Promise(() => {})
    const { ds, homes } = several({ 'build-box': box, mini: slow })
    expect((await ds.repoChats!())!.map((c) => [c.id, c.running, c.offline ?? false])).toEqual([['build-box:rc-7', true, false], ['rc-1', false, false]])
    box.up = false
    expect((await ds.repoChats!())!.map((c) => [c.id, c.running, c.offline ?? false])).toEqual([['build-box:rc-7', false, true], ['rc-1', false, false]])
    box.up = true
    expect((await ds.repoChats!())!.find((c) => c.id === 'build-box:rc-7')).toMatchObject({ running: true, machine: 'build-box' })
    // Forgotten: its chats go with it.
    homes.remove('build-box')
    expect(await homes.chatsElsewhere(50)).toEqual([])
  })

  it('a machine that takes too long is waited for once: after that the list comes at once, and has its chats when it answers', async () => {
    const slow = home([chat('rc-9', '2026-12-30T09:00:00Z')])
    let asks = 0
    let answer: (list: RepoChat[]) => void = () => {}
    slow.src.repoChats = () => (asks++, new Promise((done) => (answer = done)))
    const { ds } = several({ mini: slow })
    const timed = async () => {
      const at = Date.now()
      const list = (await ds.repoChats!())!
      return { ids: list.map((c) => c.id), took: Date.now() - at }
    }
    // The first listing waits for it, as long as a machine is given (200 ms here), and goes on without it.
    const first = await timed()
    expect(first.ids).toEqual(['rc-1'])
    expect(first.took).toBeGreaterThanOrEqual(190)
    // The next ones don't wait, and don't ask it again while it still has not answered.
    for (let i = 0; i < 3; i++) expect((await timed()).took).toBeLessThan(100)
    expect(asks).toBe(1)
    // It answers: the next listing has its chats, and it is asked as any machine again.
    answer(slow.chats)
    await new Promise((r) => setTimeout(r, 10))
    slow.src.repoChats = async () => (asks++, slow.chats)
    expect((await timed()).ids).toEqual(['mini:rc-9', 'rc-1'])
    expect(asks).toBe(2)
  })

  it('this computer’s Flow with no chats at all stays so, whatever the machines have', async () => {
    const mac = home([])
    mac.src.repoChats = async () => null
    expect(await several({ 'build-box': home([chat('rc-7', '')]) }, mac).ds.repoChats!()).toBeNull()
  })
})

describe('a chat is on one machine from start to end', () => {
  it('a new chat is made where the person picked: this computer, or that machine’s Flow, never a machine Flow does not have', async () => {
    const box = home([])
    const { ds, mac } = several({ 'build-box': box })
    expect((await ds.repoChatNew!([{ repo: '/home/tester/src/shop' }])).id).toBe('rc-new')
    expect((await ds.repoChatNew!([], 'local')).machine).toBeUndefined()
    expect(mac.calls).toEqual(['new [{"repo":"/home/tester/src/shop"}]', 'new []'])
    const there = await ds.repoChatNew!([{ github: 'acme/shop', branch: 'main' }], 'build-box')
    expect(there).toMatchObject({ id: 'build-box:rc-new', machine: 'build-box' })
    // Its own Flow is told nothing of machines: the chat is simply its own.
    expect(box.calls).toEqual(['new [{"github":"acme/shop","branch":"main"}]'])
    await expect(ds.repoChatNew!([], 'not-a-machine')).rejects.toThrow('Flow has no machine called not-a-machine any more.')
    expect(mac.calls).toHaveLength(2)
  })

  it('the demo data stands in for its demo machines', async () => {
    const demo = home([], 'fixtures')
    const { ds } = several({}, demo)
    expect(await ds.repoChatNew!([{ github: 'acme/app' }], 'inference-2')).toMatchObject({ id: 'inference-2:rc-new', machine: 'inference-2' })
    expect(demo.calls).toEqual(['new [{"github":"acme/app"}] on inference-2'])
    // And what is asked of that chat reaches the demo data by its whole name.
    await ds.repoChatDismiss!('inference-2:rc-new')
    await ds.turn('inference-2:rc-new', 'repo', 'hello', [], () => {})
    expect(demo.calls.slice(1)).toEqual(['dismiss inference-2:rc-new', 'turn inference-2:rc-new repo hello'])
  })

  it('everything asked of a chat goes to its machine by its name there, and comes back named as the list names it', async () => {
    const box = home([chat('rc-7', '2026-12-30T08:00:00Z', { cards: [{ task: 'acme-1', title: 'Acme' }] })])
    const { ds, mac } = several({ 'build-box': box })
    await ds.repoChats!()
    const id = 'build-box:rc-7'
    expect((await ds.repoChatAddRepos!(id, [{ github: 'acme/api' }])).id).toBe(id)
    expect(await ds.repoChatSetBranch!(id, { repo: '/srv/src/shop', branch: 'next' })).toMatchObject({ id, machine: 'build-box', cards: [{ task: 'build-box:acme-1', title: 'Acme' }] })
    expect((await ds.repoChatDismiss!(id)).id).toBe(id)
    expect((await ds.repoChatSet!(id, 'rename', 'Exports'))?.id).toBe(id)
    expect(await ds.repoChatNewer!(id)).toEqual([])
    await ds.repoChatUpload!(id, { name: 'orders.csv', type: 'text/csv', bytes: new ArrayBuffer(1) } as never)
    // What Build this at the top offers names that machine's cards by their keys, as the chat does.
    expect(await ds.repoChatBrief!(id)).toMatchObject({ changes: [{ title: 'Export members', card: { task: 'build-box:export-members' } }], cards: [{ task: 'build-box:export-members' }] })
    await ds.transcript(id, 'repo')
    await ds.turn(id, 'repo', 'and tests?', [], () => {})
    await ds.stopTurn(id, 'repo')
    await ds.warmTurn!(id, 'repo')
    expect(await ds.repoChatSet!(id, 'delete')).toBeNull()
    expect(box.calls).toEqual([
      'add rc-7 [{"github":"acme/api"}]', 'branch rc-7 {"repo":"/srv/src/shop","branch":"next"}', 'dismiss rc-7', 'set rc-7 rename Exports', 'newer rc-7',
      'upload rc-7 orders.csv', 'brief rc-7', 'transcript rc-7 repo', 'turn rc-7 repo and tests?', 'stop rc-7 repo', 'warm rc-7 repo', 'set rc-7 delete'
    ])
    // This computer's own chats are asked of this computer, as they always were.
    await ds.repoChatDismiss!('rc-1')
    await ds.turn('rc-1', 'repo', 'hi', [], () => {})
    await ds.warmTurn!('rc-1', 'repo')
    expect(mac.calls).toEqual(['dismiss rc-1', 'turn rc-1 repo hi', 'warm rc-1 repo'])
  })

  it('an answer is made ready on the chat’s machine even when this computer’s Flow cannot do that itself', async () => {
    const box = home([chat('rc-7', '2026-12-30T08:00:00Z')])
    const mac = home([chat('rc-1', '2026-12-29T09:00:00Z')])
    ;(mac.src as { warmTurn?: unknown }).warmTurn = undefined
    const { ds } = several({ 'build-box': box }, mac)
    await ds.warmTurn!('build-box:rc-7', 'repo')
    expect(box.calls).toEqual(['warm rc-7 repo'])
    // Asked of this computer's own chat, it is simply nothing.
    await expect(ds.warmTurn!('rc-1', 'repo')).resolves.toBeUndefined()
    expect(mac.calls).toEqual([])
  })

  it('Build this makes the change on the chat’s machine: the card and its lines come back by its key', async () => {
    const box = home([chat('rc-7', '')])
    const { ds, mac } = several({ 'build-box': box })
    const lines: StreamLine[] = []
    expect(await ds.repoChatBuild!('build-box:rc-7', { changes: [{ id: 'ch1', title: 'Export members', notes: 'n' }], bases: {} }, (l) => lines.push(l))).toBe('build-box:export-members')
    expect(lines).toEqual([{ type: 'flow', event: 'created', task: 'build-box:export-members' }, { type: 'text', text: 'made' }])
    expect(box.calls).toEqual(['build rc-7 Export members'])
    // A change that already has its card there names that card by its key too.
    lines.length = 0
    await ds.repoChatBuild!('build-box:rc-7', { changes: [{ id: 'ch1', title: 'Export members', notes: 'n' }, { id: 'ch2', title: 'Audit members', notes: 'n' }], bases: {} }, (l) => lines.push(l))
    expect(lines[1]).toMatchObject({ event: 'change_failed', change: 'ch2', card: { task: 'build-box:members-audit', title: 'Audit members' } })
    box.calls.length = 1
    // This computer's: as it was.
    lines.length = 0
    expect(await ds.repoChatBuild!('rc-1', { changes: [{ id: 'ch1', title: 'Here', notes: 'n' }], bases: {} }, (l) => lines.push(l))).toBe('export-members')
    expect(lines[0]).toEqual({ type: 'flow', event: 'created', task: 'export-members' })
    expect(mac.calls).toEqual(['build rc-1 Here'])
  })

  it('the branches a chat there can read are that machine’s to list; this computer’s for its own', async () => {
    const box = home([])
    const { ds, mac } = several({ 'build-box': box })
    await ds.repoChats!()
    await ds.repoChatBranches!('acme/shop', 3, 'build-box')
    await ds.repoChatBranches!('/home/tester/src/shop')
    await ds.repoChatBranches!('acme/shop', undefined, 'local')
    // A machine Flow does not have is never asked: this computer answers.
    await ds.repoChatBranches!('acme/shop', undefined, 'not-a-machine')
    expect(box.calls).toEqual(['branches acme/shop 3'])
    expect(mac.calls).toEqual(['branches /home/tester/src/shop', 'branches acme/shop', 'branches acme/shop'])
  })

  it('a machine whose Flow is from before chats says so, by its name', async () => {
    const old = home([chat('rc-7', '')])
    ;(old.src as { repoChatNew?: unknown; repoChatBrief?: unknown }).repoChatNew = undefined
    ;(old.src as { repoChatBrief?: unknown }).repoChatBrief = undefined
    const { ds } = several({ 'build-box': old })
    await expect(ds.repoChatNew!([], 'build-box')).rejects.toThrow("build-box's Flow can't keep chats yet. Update Flow there.")
    await expect(ds.repoChatBrief!('build-box:rc-7')).rejects.toThrow("build-box's Flow can't keep chats yet. Update Flow there.")
  })
})

describe('what a chat elsewhere made', () => {
  const there = 'repo-chat:build-box:rc-7'
  it('its folder of files has the chat’s key, and a path its reply names is found in the folder on its machine', () => {
    expect(chatKey('build-box:rc-7', 'repo')).toBe(there)
    expect(chatKey('tester@10.0.0.5:rc-7', 'repo')).toBe('repo-chat:tester@10.0.0.5:rc-7')
    expect(parseChat(there)).toEqual({ kind: 'repo', id: 'build-box:rc-7' })
    expect(inChatFolder(there, '/home/tester/work/.chats/rc-7/files/pages/chart.png')).toBe('pages/chart.png')
    // Another chat's folder, a climb out of it, and a name no machine has are none of its files.
    expect(inChatFolder(there, '/home/tester/work/.chats/rc-8/files/chart.png')).toBeNull()
    expect(inChatFolder(there, '/home/tester/work/.chats/rc-7/files/../chat.json')).toBeNull()
    for (const bad of ['repo-chat:build box:rc-7', 'repo-chat:a/b:rc-7', 'repo-chat:-x:rc-7', 'repo-chat:build-box:../x', 'repo-chat:build-box:']) expect(parseChat(bad)).toBeNull()
  })

  it('the file is read from its machine’s Flow, by the chat’s name there', async () => {
    const box = home([chat('rc-7', '2026-12-30T08:00:00Z')])
    const { ds, mac } = several({ 'build-box': box })
    const req = chatFileRequest(fileUrl(there, 'pages/chart.png'))!
    expect((await chatFileResponse(ds, req, null)).status).toBe(200)
    expect(box.calls).toEqual(['file rc-7 repo pages/chart.png'])
    // A picture sent in it too.
    await ds.chatPicture!(there.slice('repo-chat:'.length), 'a1')
    expect(box.calls.pop()).toBe('picture rc-7 a1')
    expect(mac.calls).toEqual([])
    // This computer's own chat keeps reading from this computer.
    await chatFileResponse(ds, chatFileRequest(fileUrl('repo-chat:rc-1', 'chart.png'))!, null)
    expect(mac.calls).toEqual(['file rc-1 repo chart.png'])
  })
})

describe('what the window asks for a chat elsewhere', () => {
  const repos = [
    { name: 'shop', path: '/home/tester/src/shop', github: 'acme/shop', branch: 'next' },
    { name: 'notes', path: '/home/tester/notes', github: null },
    { name: 'acme/api', path: null, github: 'acme/api', pr: 42 }
  ]
  it('a repository goes by its GitHub name, never by this computer’s folder', () => {
    expect(chatRepoRequest(repos)).toEqual([{ repo: '/home/tester/src/shop', branch: 'next' }, { repo: '/home/tester/notes' }, { github: 'acme/api', pr: 42 }])
    expect(chatRepoRequest(repos, true)).toEqual([{ github: 'acme/shop', branch: 'next' }, { github: 'acme/api', pr: 42 }])
  })
  it('one that is only a folder here can’t go, and the person is told which and what to do', () => {
    expect(onlyHere(repos)).toEqual(['notes'])
    expect(onlyHere([repos[0], repos[2]])).toEqual([])
    expect(onlyHereLine(['notes'], 'build-box', 'This Mac')).toBe('notes is only on this Mac, so build-box can’t read it. Put it on GitHub first, or chat on this Mac.')
    expect(onlyHereLine(['notes', 'drafts', 'old'], 'build-box', 'This computer'))
      .toBe('notes, drafts and old are only on this computer, so build-box can’t read them. Put them on GitHub first, or chat on this computer.')
  })
  it('its branches are listed by its machine: the list’s key says which', () => {
    expect(branchListKey('acme/shop')).toBe('acme/shop')
    expect(branchListKey('acme/shop', null)).toBe('acme/shop')
    expect(parseBranchListKey('/home/tester/src/shop')).toEqual({ ref: '/home/tester/src/shop', machine: null })
    expect(parseBranchListKey(branchListKey('/srv/src/shop', 'tester@10.0.0.5'))).toEqual({ ref: '/srv/src/shop', machine: 'tester@10.0.0.5' })
    expect(branchListKey('acme/shop', 'build-box')).not.toBe(branchListKey('acme/shop'))
  })
  it('the terminal button in it is a terminal on its machine, as on that machine’s page', () => {
    const there = outsideCards({ id: 'build-box:rc-7', repos: [{ name: 'shop', repo: '/srv/src/shop', github: 'acme/shop', branch: null, pr: null }], machine: 'build-box' })
    expect(there).toMatchObject({ page: 'chat:build-box:rc-7', start: { kind: 'machine', machine: 'build-box' }, repos: [], machine: { id: 'build-box', name: 'build-box' } })
    // Left in a shell here, it brings up one on the machine, not this computer's.
    const was = { up: 'h', page: '' }
    expect(termToShow([{ id: 'h', repo: null, machine: null }], there, was)).toEqual({ open: { kind: 'machine', machine: 'build-box' } })
    expect(termToShow([{ id: 'm', repo: null, machine: 'build-box' }, { id: 'h', repo: null, machine: null }], there, was)).toEqual({ show: 'm' })
    // This computer's chats: as they were.
    expect(outsideCards({ id: 'rc-1', repos: [{ name: 'shop', repo: '/home/tester/src/shop', github: 'acme/shop', branch: null, pr: null }] }).start)
      .toEqual({ kind: 'repo', repo: '/home/tester/src/shop' })
  })
})
