import { describe, expect, it } from 'vitest'
import { partWords } from '../../src/shared/evidence'
import { behaviourParts, behaviourTitle, toBehaviour } from '../../src/shared/record'
import { labelLine, labelled, splitLabel } from '../../src/shared/rowlabel'

describe("a behaviour's label, apart from its sentence (issue 31)", () => {
  it('takes a short lead-in and a colon, as rows recorded before the label had its own field say it, as a tag', () => {
    expect(splitLabel('Invite dialog v2, member: No invites yet. Ask your organization admin to send one.'))
      .toEqual({ tag: 'Invite dialog v2, member', text: 'No invites yet. Ask your organization admin to send one.' })
    expect(splitLabel('Same screens, admin: the Invite link, no ask-an-admin line'))
      .toEqual({ tag: 'Same screens, admin', text: 'The Invite link, no ask-an-admin line' })
    expect(splitLabel('Export page v3, member, no exports: The banner and the list both say to ask an admin').tag)
      .toBe('Export page v3, member, no exports')
    // Only a plain lower-case word takes a capital.
    expect(splitLabel('Invite dialog: v2 shows a banner').text).toBe('v2 shows a banner')
  })

  it('leaves a sentence whole: a long lead-in, one with a verb, a quote or code, and a colon with no space after it', () => {
    for (const t of [
      'A member who opens the Invite dialog with no invites: sees a message',
      'An admin sees: Save and Cancel',
      '"Send": the button an admin clicks',
      'The export link at https://example.com/exports/42 works for 24 hours',
      'A member sends an invite at 10:30 and it shows at once',
      'An admin sends an invite from the Members page'
    ]) expect(splitLabel(t)).toEqual({ tag: null, text: t })
  })

  it("uses the record's own label, and takes it off the front of the title that leads with it", () => {
    expect(labelled('Invite dialog: Shows "No invites yet"', 'Invite dialog')).toEqual({ tag: 'Invite dialog', text: 'Shows "No invites yet"' })
    // A label with a verb in it is still the record's label.
    expect(labelled('a member has no invites: Shows "No invites yet"', 'a member has no invites').tag).toBe('a member has no invites')
    expect(labelled('Shows "No invites yet"', 'Invite dialog').text).toBe('Shows "No invites yet"')
    expect(labelLine({ tag: 'Invite dialog', text: 'Shows "Send"' })).toBe('Invite dialog · Shows "Send"')
    expect(labelLine({ tag: null, text: 'An admin sends an invite' })).toBe('An admin sends an invite')
  })

  it("reads the record's `where`, and an engine without it still works", () => {
    const now = toBehaviour({ id: 'FC1', kind: 'copy', question: 'feels', statement: 'Shows "No invites yet"', after: 'No invites yet', where: 'Invite dialog' })!
    const old = toBehaviour({ id: 'FC1', kind: 'copy', question: 'feels', statement: 'Invite dialog: No invites yet', after: 'No invites yet' })!
    expect(now.where).toBe('Invite dialog')
    expect(old.where).toBeUndefined()
    // Where only text fits, the label stays with the sentence, as an older record says it.
    expect(behaviourTitle(now)).toBe('Invite dialog: Shows "No invites yet"')
    expect(behaviourTitle(old)).toBe('Invite dialog: No invites yet')
    expect(behaviourParts(now)).toEqual({ tag: 'Invite dialog', text: 'Shows "No invites yet"' })
    expect(behaviourParts(old)).toEqual({ tag: 'Invite dialog', text: 'No invites yet' })
    // A screen's line of words: where it is and the words, from either.
    expect(partWords(now)).toMatchObject({ where: 'Invite dialog', words: 'No invites yet' })
    expect(partWords(old)).toMatchObject({ where: 'Invite dialog', words: 'No invites yet' })
    const screen = toBehaviour({ id: 'S1', kind: 'screens', question: 'looks', statement: 'An Invite button opens a dialog', where: 'Members page' })!
    expect(behaviourParts(screen)).toEqual({ tag: 'Members page', text: 'An Invite button opens a dialog' })
  })
})
