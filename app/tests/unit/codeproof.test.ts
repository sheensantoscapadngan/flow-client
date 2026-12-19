import { describe, expect, it } from 'vitest'
import { parseRef } from '@shared/codeproof'

describe('where the code says it', () => {
  it('reads a reference from the diff, or from the file as it is', () => {
    expect(parseRef('templates/notes/search.html:3')).toEqual({ repo: '', path: 'templates/notes/search.html', line: 3, end: null })
    expect(parseRef('sdk:client.py:4-6', ['sdk'])).toEqual({ repo: 'sdk', path: 'client.py', line: 4, end: 6 })
    expect(parseRef('not a ref')).toBeNull()
  })
})

