// A card has two Ask hosts (its tabs', and the Next panel's for Fix it with Flow): ⌘. reopens only the thread
// minimized last, in the host that minimized it.
import { describe, expect, it } from 'vitest'
import { AskHosts } from '../../src/renderer/src/components/ask-hosts'

describe('which Ask host ⌘. is for', () => {
  it('the host that minimized a thread last, and only it', () => {
    const hosts = new AskHosts()
    const tabs = {}
    const next = {}
    expect(hosts.owns(tabs) || hosts.owns(next)).toBe(false)
    hosts.docked(tabs)
    expect([hosts.owns(tabs), hosts.owns(next)]).toEqual([true, false])
    hosts.docked(next)
    expect([hosts.owns(tabs), hosts.owns(next)]).toEqual([false, true])
    // The Next panel's thread reopened and closed: ⌘. goes back to the tabs' minimized one.
    hosts.empty(next)
    expect([hosts.owns(tabs), hosts.owns(next)]).toEqual([true, false])
    hosts.docked(tabs)
    hosts.empty(tabs)
    expect(hosts.owns(tabs)).toBe(false)
  })
})
