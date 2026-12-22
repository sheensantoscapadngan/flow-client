// A test waiting on the person, on the evidence page: Behaviour's "never seen running" list, opened, and the test's
// line opened as its detail in the page's place, which holds Your step for it (behaviour/page/ItemPane.tsx).
import { expect, type Page } from '@playwright/test'

export async function openStep(page: Page, id: string, { shown = true }: { shown?: boolean } = {}) {
  // A build card's Behaviour; a review's is its Read tab, as it was left: the page, or an item open on it.
  await page.getByTestId('tab-behaviour').or(page.getByTestId('tab-read')).click()
  await expect(page.getByTestId('evidence-page')).toBeVisible()
  // Already open on it (See what it needs opens the detail on the step): nothing to click.
  const body = page.getByTestId('item-pane-body')
  if ((await body.count()) && (await body.getAttribute('data-item')) === `scenario:${id}`) {
    if (shown) await expect(page.getByTestId('item-pane').getByTestId('your-step')).toBeVisible()
    return
  }
  // Another item open: back to the page first.
  if (await body.count()) await page.getByTestId('item-back').click()
  const toggle = page.getByTestId('never-seen-toggle')
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  await page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="scenario:${id}"]`).click()
  await expect(page.getByTestId('item-pane-body')).toHaveAttribute('data-item', `scenario:${id}`)
  if (shown) await expect(page.getByTestId('item-pane').getByTestId('your-step')).toBeVisible()
}
