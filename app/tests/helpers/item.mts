// An item of the evidence page opened (behaviour/page/ItemPane.tsx): its detail shows in the page's place, so another
// item is opened from the page, back from the one open.
import { expect, type Page } from '@playwright/test'

export async function openItem(page: Page, key: string) {
  const back = page.getByTestId('item-back')
  if (await back.count()) await back.click()
  await page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="${key}"]`).click()
  await expect(page.getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
}
