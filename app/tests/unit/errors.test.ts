import { describe, expect, it } from 'vitest'
import { actionVerb, apiError, couldnt, plainError, sentence } from '@shared/errors'

describe('errors as one sentence', () => {
  it("never shows ssh's own words: another machine that couldn't be reached says so plainly", () => {
    expect(plainError(new Error('ssh: connect to host gpu-1 port 22: Operation timed out'))).toBe("Can't reach gpu-1. Is it on and on this network?")
    expect(plainError("Error invoking remote method 'create-card': Error: gpu-1 could not start it: ssh: Could not resolve hostname gpu-1: nodename nor servname provided"))
      .toBe("Can't find gpu-1. Check its name or address.")
    expect(plainError('{"error": "box could not start it: Connection closed by remote host box port 22"}')).toBe('box dropped the connection. Try again in a moment.')
    expect(plainError('the worktree has uncommitted changes')).toBe('The worktree has uncommitted changes.')
  })
  it('keeps a repository’s or a path’s own spelling at the start of a sentence', () => {
    expect(sentence('acme/api is no longer on this machine')).toBe('acme/api is no longer on this machine.')
    expect(couldnt('create the change', '{"error": "acme/api is no longer on this machine", "reason": "bad_repo"}')).toBe("Couldn't create the change: acme/api is no longer on this machine.")
    expect(sentence('/work/acme/app is not a git repository')).toBe('/work/acme/app is not a git repository.')
    // A word is capitalised as ever.
    expect(sentence('the worktree has uncommitted changes')).toBe('The worktree has uncommitted changes.')
  })
  it("turns the engine's {error} into a sentence, without the pid", () => {
    expect(apiError(409, '{"error": "flow approve (pid 71510) is already running for this task"}')).toBe('Flow approve is already running for this task.')
  })
  it('puts error and reason together', () => {
    expect(apiError(400, '{"error": "the draft was not saved", "reason": "comment 3 is already posted."}')).toBe('The draft was not saved: comment 3 is already posted.')
    expect(apiError(400, '{"reason": "no plan yet"}')).toBe('No plan yet.')
  })
  it('never shows a reason code, only the words', () => {
    expect(apiError(409, '{"error": "the change is held for now", "reason": "failed.held_for_now"}')).toBe('The change is held for now.')
    // A code the app knows is said in its own words; a code-shaped reason it doesn't know is never shown.
    expect(apiError(422, '{"reason": "failed.too_many", "fields": {"of": 100}}')).toBe('Too many requests are already waiting on this card.')
    expect(apiError(422, '{"reason": "failed.not_a_code_yet"}')).toBe("Flow couldn't do that. Try again.")
    expect(apiError(409, '{"error": "the base branch moved", "reason": "failed.not_a_code_yet"}')).toBe('The base branch moved.')
  })
  it("never shows an engine's refusal word, nor the id its text names: the app's words for what it refused", () => {
    // A Flow older than this app (a machine not updated yet) has no review's own chat to close.
    const unknown = apiError(404, '{"error": "no chat review on this card", "reason": "no_chat"}')
    expect(unknown).toBe('That chat isn’t one Flow knows here. If the card runs on another machine, its Flow may be older than this app’s: try again once it’s updated.')
    expect(apiError(404, '{"error": "no chat rc-1a2b3c4d", "reason": "no_chat"}')).toBe(unknown)
    expect(plainError("Error invoking remote method 'intent': Error: {\"error\": \"no chat plan on this card\", \"reason\": \"no_chat\"}")).toBe(unknown)
    // Every refusal word the engine gives with its own words: the words, never the word.
    const refusals: [number, string, string][] = [
      [409, 'pick the repository to build in first', 'no_repo'],
      [404, 'this task has no walkthrough yet', 'no_walkthrough'],
      [409, 'branch shop-42 already exists', 'branch_exists'],
      [409, 'the card\'s attachments are on this machine, so it runs here', 'local_only'],
      [400, 'that stop is not one to dismiss', 'not_dismissible']
    ]
    for (const [status, error, reason] of refusals) {
      const said = apiError(status, JSON.stringify({ error, reason }))
      expect(said).not.toContain(reason)
      expect(said).not.toMatch(/\b[a-z]+_[a-z_]+\b/)
    }
    expect(apiError(409, '{"error": "pick the repository to build in first", "reason": "no_repo"}')).toBe('Pick the repository to build in first.')
    expect(apiError(409, '{"reason": "no_repo"}')).toBe("Flow couldn't do that. Try again.")
  })
  it('says an old engine is too old, not "no such endpoint"', () => {
    expect(apiError(404, '{"error": "no such endpoint"}')).toBe('This copy of Flow is too old for that. Update Flow, then try again.')
    expect(apiError(404, '')).toBe('This copy of Flow is too old for that. Update Flow, then try again.')
  })
  it('keeps plain text to its first line, and says something when there is nothing', () => {
    expect(apiError(500, 'Traceback (most recent call last):\n  File "x.py"')).toBe('Traceback (most recent call last).')
    expect(apiError(500, '')).toBe('Flow ran into a problem. Try again.')
    expect(apiError(400, '{}')).toBe('Flow did not accept that (400).')
  })
  it('cuts a long message', () => {
    expect(sentence('x'.repeat(400))).toHaveLength(198)
  })
  it("drops Electron's wrapper and reads JSON that slipped through", () => {
    expect(plainError(new Error("Error invoking remote method 'tasks': TypeError: fetch failed"))).toBe('Fetch failed.')
    expect(plainError('{"error": "flow run (pid 3) is already running for this task"}')).toBe('Flow run is already running for this task.')
    expect(plainError('approve did not start')).toBe('Approve did not start.')
  })
})

describe('couldnt', () => {
  it('says what failed and why, once', () => {
    expect(couldnt('approve the plan', '{"error": "flow approve (pid 7) stopped", "reason": "the worktree has uncommitted changes."}'))
      .toBe("Couldn't approve the plan: the worktree has uncommitted changes.")
    expect(couldnt('finish', "Error invoking remote method 'action': Error: The plan is not approved")).toBe("Couldn't finish: the plan is not approved.")
    expect(couldnt('post the review', 'GitHub said no')).toBe("Couldn't post the review: GitHub said no.")
    expect(couldnt('stop', undefined)).toBe("Couldn't stop.")
  })
  it('never passes an internal name or code marks through, nor an action key', () => {
    expect(couldnt('record the decision', '{"error": "no open decision plan:Q4 (`rec:1` is decided already)"}')).toBe("Couldn't record the decision: no open decision (is decided already).")
    expect(couldnt('make the fixes', 'Fixes for BUG-1, CDX-2 are already made')).toBe("Couldn't make the fixes: fixes are already made.")
    expect(actionVerb('merge-check')).toBe('check the merge')
    expect(actionVerb('some-new-action')).toBe('do that')
  })
})
