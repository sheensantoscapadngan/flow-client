import { describe, expect, it } from 'vitest'
import { encodeKey, isAnswer, KeyModes, type KeyPress } from '../../src/shared/termkeys'

const bytes = (s: string) => new TextEncoder().encode(s)
const E = '\x1b'

const NAMES: Record<string, string> = { Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace' }
/** A press written as "Ctrl+Shift+c": the key as typed, with the code of a US keyboard's key unless one is given. */
function press(what: string, code?: string): KeyPress {
  const parts = what.split('+')
  const key = parts.pop()!
  return {
    key, code: code ?? NAMES[key] ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key),
    shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt'), ctrlKey: parts.includes('Ctrl'), metaKey: parts.includes('Meta')
  }
}

describe('the keys a program asked for', () => {
  it('nothing changes until a program asks: a plain shell gets every key as before', () => {
    for (const k of ['Shift+Enter', 'Enter', 'Escape', 'Ctrl+c', 'Alt+b']) expect(encodeKey(press(k), 0, false), k).toBeNull()
  })

  it('Shift+Enter is told apart from Enter, which stays Enter', () => {
    expect(encodeKey(press('Shift+Enter'), 1, true)).toBe(`${E}[13;2u`)
    expect(encodeKey(press('Alt+Enter'), 1, true)).toBe(`${E}[13;3u`)
    expect(encodeKey(press('Ctrl+Enter'), 1, true)).toBe(`${E}[13;5u`)
    expect(encodeKey(press('Enter'), 1, true)).toBeNull()
  })

  it('the other ambiguous keys follow the protocol, and text stays text', () => {
    const sent = (k: string, code?: string) => encodeKey(press(k, code), 1, false)
    expect(sent('Escape')).toBe(`${E}[27u`)
    expect(sent('Shift+Tab')).toBe(`${E}[9;2u`)
    expect(sent('Tab')).toBeNull()
    expect(sent('Backspace')).toBeNull()
    expect(sent('Ctrl+Backspace')).toBe(`${E}[127;5u`)
    expect(sent('Ctrl+c')).toBe(`${E}[99;5u`)
    expect(sent('Ctrl+Shift+C')).toBe(`${E}[99;6u`)
    expect(sent('Alt+b')).toBe(`${E}[98;3u`)
    expect(sent('Ctrl+Shift+!', 'Digit1')).toBe(`${E}[49;6u`)
    expect(sent('Ctrl+/', 'Slash')).toBe(`${E}[47;5u`)
    for (const k of ['a', 'Shift+A', 'ArrowUp', 'Shift+ArrowUp', 'Ctrl+ArrowLeft', 'F5', 'Shift', 'Ctrl+Control', 'Alt+Dead']) expect(sent(k), k).toBeNull()
  })

  it('Ctrl with a letter is that letter on any layout', () => {
    expect(encodeKey(press('Ctrl+с', 'KeyC'), 1, false)).toBe(`${E}[99;5u`)
    // The letter typed wins where the keys are placed differently.
    expect(encodeKey(press('Ctrl+a', 'KeyQ'), 1, false)).toBe(`${E}[97;5u`)
  })

  it('a key that types a character of its own, a word being composed and the app’s ⌘ keys are left alone', () => {
    expect(encodeKey(press('Alt+å', 'KeyA'), 1, true)).toBeNull()
    expect(encodeKey({ ...press('Ctrl+Alt+@', 'KeyQ'), getModifierState: (m) => m === 'AltGraph' }, 1, false)).toBeNull()
    expect(encodeKey({ ...press('Shift+Enter'), isComposing: true }, 1, true)).toBeNull()
    expect(encodeKey(press('Meta+Enter'), 1, true)).toBeNull()
  })
})

describe('what programs ask', () => {
  it('a program asks whether it can, turns the keys on, and puts them back as it leaves', () => {
    const k = new KeyModes()
    expect(k.read(bytes('welcome'))).toBe('')
    expect(k.read(bytes(`${E}[?u${E}[c`))).toBe(`${E}[?0u`)
    k.read(bytes(`${E}[>5u${E}[>4;2m`))
    expect(k.flags).toBe(1)
    expect(k.read(bytes(`${E}[?u`))).toBe(`${E}[?1u`)
    k.read(bytes(`${E}[<u`))
    expect(k.flags).toBe(0)
  })

  it('one inside another, and one that puts back more than there is', () => {
    const k = new KeyModes()
    k.read(bytes(`${E}[>1u${E}[>0u`))
    expect(k.flags).toBe(0)
    k.read(bytes(`${E}[<u`))
    expect(k.flags).toBe(1)
    k.read(bytes(`${E}[<99999999u`))
    expect(k.flags).toBe(0)
    k.read(bytes(`${E}[=1u`))
    expect(k.flags).toBe(1)
    k.read(bytes(`${E}[=1;3u`))
    expect(k.flags).toBe(0)
    k.read(bytes(`${E}[=1;2u`))
    expect(k.flags).toBe(1)
    for (let i = 0; i < 1000; i++) k.read(bytes(`${E}[>1u`))
    k.read(bytes(`${E}[<32u`))
    expect(k.flags).toBe(1)
    k.read(bytes(`${E}[<u`))
    expect(k.flags).toBe(0)
  })

  it('a full-screen program’s keys end with its screen, and a reset ends them all', () => {
    const k = new KeyModes()
    k.read(bytes(`${E}[>1u${E}[?1049h`))
    expect(k.flags).toBe(0)
    k.read(bytes(`${E}[>1u`))
    expect(k.flags).toBe(1)
    k.read(bytes(`${E}[<u${E}[?25h${E}[?1049l`))
    expect(k.flags).toBe(1)
    k.read(bytes(`${E}c`))
    expect(k.flags).toBe(0)
  })

  it('reads it however the output is cut up, and restoring the cursor is not it', () => {
    const all = `text ${E}[0m${E}[?u more ${E}[>1u${E}[u end`
    for (let cut = 0; cut <= all.length; cut++) {
      const k = new KeyModes()
      expect(k.read(bytes(all.slice(0, cut))) + k.read(bytes(all.slice(cut))), `cut at ${cut}`).toBe(`${E}[?0u`)
      expect(k.flags).toBe(1)
    }
    const k = new KeyModes()
    let answer = ''
    for (const c of all) answer += k.read(bytes(c))
    expect([answer, k.flags]).toEqual([`${E}[?0u`, 1])
  })

  it('a lot of output at once', () => {
    const k = new KeyModes()
    expect(k.read(bytes(`${'x'.repeat(300_000)}${E}[?u${'y'.repeat(300_000)}`))).toBe(`${E}[?0u`)
  })
})

it('the terminal’s own answers are told from what a person types or pastes', () => {
  for (const a of [`${E}[?1;2c`, `${E}[>0;276;0c`, `${E}[0n`, `${E}[12;40R`, `${E}[?2026;2$y`, `${E}]11;rgb:0a/0a/0a${E}\\`, `${E}P1$r0m${E}\\`]) expect(isAnswer(a), JSON.stringify(a)).toBe(true)
  for (const a of ['c', '\r', E, `${E}[A`, `${E}[13;2u`, `${E}b`, `${E}[200~[1;2c${E}[201~`, `${E}[I`]) expect(isAnswer(a), JSON.stringify(a)).toBe(false)
})
