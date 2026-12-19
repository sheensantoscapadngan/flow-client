// Flow's own reading of a file for a row that is its text (lib/flowshowplan.py, design.md section 19): the record's
// `read` evidence is a reading, as a code check is, never a test or CI.
import { describe, expect, it } from 'vitest'
import { toEvidence } from '../../src/shared/record'
import { proofKind } from '../../src/shared/showit'

describe("Flow's reading of a file", () => {
  it('reads as a reading of the code, with what the file says', () => {
    const e = toEvidence({ id: 'read:1', kind: 'read', proves: ['FC2'], result: 'holds', name: 'Read in docs/shipping.md',
      observed: 'docs/shipping.md says “Orders ship within 2 days”', file: 'docs/shipping.md', fresh: true, media: { screenshots: [], video: null } })
    expect(e?.kind).toBe('codex')
    expect(e?.title).toBe('Read in docs/shipping.md')
    expect(e?.observed).toBe('docs/shipping.md says “Orders ship within 2 days”')
    expect(proofKind('unproven', e ? [e] : [])).toBe('code')
  })
})
