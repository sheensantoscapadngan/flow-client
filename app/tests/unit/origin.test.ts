import { describe, expect, it } from 'vitest'
import { withoutCredentials } from '../../scripts/origin.mjs'

describe('the origin a packaged app carries', () => {
  it('drops the whole user part of an http(s) URL, where a token can be the user name', () => {
    expect(withoutCredentials('https://u:ghp_secret@github.com/o/r.git')).toBe('https://github.com/o/r.git')
    expect(withoutCredentials('https://ghp_secret@github.com/o/r')).toBe('https://github.com/o/r')
    expect(withoutCredentials('HTTPS://x-access-token:ghs_secret@github.com/o/r')).toBe('HTTPS://github.com/o/r')
    expect(withoutCredentials('git+https://tok@host/o/r')).toBe('git+https://host/o/r')
    expect(withoutCredentials('http://u@gitlab.example:8443/o/r')).toBe('http://gitlab.example:8443/o/r')
  })

  it('leaves nothing of a password that has an @, a ? or a # in it', () => {
    for (const url of ['https://u:p@ss@github.com/o/r', 'https://u:p?ss@github.com/o/r', 'https://u:p#ss@github.com/o/r']) {
      expect(withoutCredentials(url)).toBe('https://github.com/o/r')
    }
  })

  it('keeps the user name an ssh URL needs to clone, and drops only a password', () => {
    expect(withoutCredentials('ssh://git@github.com/o/r.git')).toBe('ssh://git@github.com/o/r.git')
    expect(withoutCredentials('ssh://git:secret@github.com/o/r.git')).toBe('ssh://git@github.com/o/r.git')
    expect(withoutCredentials('git+ssh://git@github.com/o/r.git')).toBe('git+ssh://git@github.com/o/r.git')
  })

  it('leaves URLs with no user part as they are', () => {
    for (const url of ['https://github.com/o/r', 'git@github.com:o/r.git', 'https://github.com/o/r@v1']) {
      expect(withoutCredentials(url)).toBe(url)
    }
  })
})
