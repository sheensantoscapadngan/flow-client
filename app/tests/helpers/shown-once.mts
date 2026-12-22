// Each decision shows once on Decisions (shared/attention.ts IN_PLACE, recordApart): a decision a row shows where it is
// (a fault's folded answer, a walkthrough choice answered on the page, each with `data-decision`; a change since the
// build, under its own label) is never in the record's one line at the same time. Any spec that answers something in
// place checks it with this, whatever kind of row it is.
import { expect, type Page } from '@playwright/test'

export async function expectShownOnce(page: Page) {
  const view = page.getByTestId('decisions-view')
  const inPlace = await view.locator('[data-decision], [data-testid=decisions-changes] [data-testid=decision]')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.decision ?? (e as HTMLElement).dataset.entity ?? ''))
  expect(inPlace.length).toBeGreaterThan(0)
  const line = view.getByTestId('decisions-record').getByTestId('decisions-record-line')
  if (!(await line.count())) return
  const opened = (await line.getAttribute('aria-expanded')) === 'true'
  if (!opened) await line.click()
  const listed = await view.getByTestId('decisions-record-rows').getByTestId('decision')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.entity ?? ''))
  if (!opened) await line.click()
  expect(inPlace.filter((id) => listed.includes(id))).toEqual([])
}
