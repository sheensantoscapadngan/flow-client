// Every facet a card's record holds is on the Behaviour view within two clicks of its first screen (design.md section
// 18): the fold its behaviour is in ("+N more" among the rows that need the person, or the proven rows' fold) when it
// is folded away, then the behaviour itself, which lists its facets in place.
import { expect, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'

interface Row { id: string; status?: string; origin?: string; context?: boolean; shows?: string[]; facets?: string[] }

/** The record's facets by the behaviour on the first screen that owns them, as the record (record.ts) reads them. */
function facetsByOwner(file: string): Map<string, string[]> {
  const rows = (JSON.parse(readFileSync(file, 'utf8')) as { behaviours: Row[] }).behaviours
  const live = (b: Row) => b.status !== 'dropped'
  const counted = rows.filter((b) => live(b) && b.origin !== 'threatened' && !b.shows?.length && !b.context)
  const owners = new Map<string, string[]>()
  for (const f of rows.filter((b) => live(b) && b.shows?.length)) {
    const own = counted.filter((b) => f.shows!.includes(b.id) || (b.facets ?? []).includes(f.id))
    expect(own.length, `${f.id} belongs to a behaviour on the first screen`).toBeGreaterThan(0)
    for (const b of own) owners.set(b.id, [...(owners.get(b.id) ?? []), f.id])
  }
  return owners
}

export async function facetsWithinTwoClicks(view: Locator, recordFile: string): Promise<number> {
  const owners = facetsByOwner(recordFile)
  const list = view.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  const item = (id: string) => list.getByTestId('behaviour-item').filter({ has: list.page().locator(`[data-testid="criterion"][data-behaviour-id="${id}"]`) })
  // Click one, at most: the fold the behaviour is in, "+N more" or the proven rows'. Each opens with one click, and a
  // behaviour is in one of them only.
  const folded = []
  for (const id of owners.keys()) if (!(await item(id).count())) folded.push(id)
  if (folded.length && (await list.getByTestId('show-more').count())) await list.getByTestId('show-more').click()
  if (folded.length && (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count())) await list.getByTestId('proven-fold').click()
  // Click two: the behaviour, with every one of its facets in it.
  let seen = 0
  for (const [id, facets] of owners) {
    const row = item(id)
    await expect(row, `${id} is on the first screen${folded.includes(id) ? ' after opening its fold' : ''}`).toHaveCount(1)
    const open = row.getByTestId('behaviour-open')
    const was = (await open.getAttribute('aria-expanded')) === 'true'
    if (!was) await open.click()
    for (const f of facets) await expect(row.locator(`[data-testid="facet"][data-behaviour-id="${f}"]`), `${f} under ${id}`).toBeVisible()
    seen += facets.length
    if (!was) await open.click()
  }
  return seen
}
