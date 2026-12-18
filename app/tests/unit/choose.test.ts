// A reply's suggested answer (shared/choose.ts): its Choose lines are read as bin/flow reads them, matched to the item
// and the button they name, and left out of the reply once the chat shows them as buttons.
import { describe, expect, it } from 'vitest'
import { chooseLines, matchOption, resolveLine, withoutLines, type ChoiceTarget } from '../../src/shared/choose'

const finding: ChoiceTarget = { key: 'BUG-1@ab12', title: 'An empty cart shows a total of NaN', options: ['Fix it', 'Drop', 'Note', 'Later'], decided: null }
const risk: ChoiceTarget = { key: 'risk:RK1', title: 'Big exports time out for large shops', options: ['Fix it first', 'Accept it'], decided: null }
const point: ChoiceTarget = { key: 'raise:RP2', title: 'The link lasts a day, not a week', options: ['Raise it', 'Drop it'], decided: null }

describe('reading Choose lines', () => {
  it('reads the button, the reason and, in a chat about several items, the title', () => {
    const reply = 'It only happens on an empty cart.\n\nChoose: Drop · an empty cart never reaches checkout\nChoose: **Note** · worth a look later'
    expect(chooseLines(reply)).toEqual([
      { option: 'Drop', reason: 'an empty cart never reaches checkout', about: null, line: 'Choose: Drop · an empty cart never reaches checkout' },
      { option: 'Note', reason: 'worth a look later', about: null, line: 'Choose: **Note** · worth a look later' }
    ])
    expect(chooseLines('Choose for “Big exports time out for large shops”: Accept it · a shop that big is rare')[0])
      .toMatchObject({ option: 'Accept it', reason: 'a shop that big is rare', about: 'Big exports time out for large shops' })
  })

  it('keeps the last two, and reads none inside code, without a reason, or in other words', () => {
    expect(chooseLines('Choose: Drop · a\nChoose: Note · b\nChoose: Later · c').map((l) => l.option)).toEqual(['Note', 'Later'])
    expect(chooseLines('```\nChoose: Drop · not a line\n```')).toEqual([])
    expect(chooseLines('Choose: Drop')).toEqual([])
    expect(chooseLines('You could choose Drop · or not')).toEqual([])
  })
})

describe('matching a line to an item and a button', () => {
  it('takes a button in its own words, or the only one starting the same way', () => {
    expect(matchOption('drop', finding.options)).toBe('Drop')
    expect(matchOption('Drop', point.options)).toBe('Drop it')
    expect(matchOption('“Accept it”', risk.options)).toBe('Accept it')
    expect(matchOption('Merge it', point.options)).toBeNull()
  })

  it('in a thread, the thread’s item; with a title, the one item clearly closest', () => {
    const targets = [finding, risk, point]
    expect(resolveLine(chooseLines('Choose: Drop · x')[0], targets, 'BUG-1@ab12')).toEqual({ target: finding, option: 'Drop' })
    expect(resolveLine(chooseLines('Choose: Drop · x')[0], targets, null)).toBeNull()
    expect(resolveLine(chooseLines('Choose for “Big exports time out for big shops”: Accept it · x')[0], targets)).toEqual({ target: risk, option: 'Accept it' })
    // No item close enough, or a button the item does not have: the line stays as written.
    expect(resolveLine(chooseLines('Choose for “Coupons apply twice”: Drop · x')[0], targets)).toBeNull()
    expect(resolveLine(chooseLines('Choose for “The link lasts a day, not a week”: Accept it · x')[0], targets)).toBeNull()
  })

  it('names no item when two are as close', () => {
    const twin = { ...risk, key: 'risk:RK2' }
    expect(resolveLine(chooseLines(`Choose for “${risk.title}”: Accept it · x`)[0], [risk, twin])).toBeNull()
  })
})

describe('the reply without its lines', () => {
  it('leaves out the lines shown as buttons, and the blank lines they leave', () => {
    const reply = 'It only happens on an empty cart.\n\nChoose: Drop · an empty cart never reaches checkout\n'
    expect(withoutLines(reply, chooseLines(reply))).toBe('It only happens on an empty cart.')
  })
})
