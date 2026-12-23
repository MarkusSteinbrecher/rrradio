/**
 * The /ios page: the live dial works from the built bundle under the page's
 * CSP. Streams are external, so playback itself is not asserted.
 */
import { expect, test } from 'playwright/test';

test('the headline follows the dial', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (err) => problems.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(msg.text()); });

  await page.goto('/ios/');
  const headline = page.locator('h1');
  await expect(headline).toHaveText(/^It’s \d\d:\d\d in .+\. .+ is on\.$/);
  const station = page.locator('.readout [data-name]');
  const first = await station.textContent();

  await page.getByRole('slider').press('ArrowRight');
  await expect(station).not.toHaveText(first ?? '');
  const second = (await station.textContent()) ?? '';
  await expect(headline).toContainText(second);

  // Dragging lands on a station too.
  const box = await page.getByRole('slider').boundingBox();
  if (!box) throw new Error('dial has no box');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.7, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, y, { steps: 5 });
  await page.mouse.up();
  await expect(station).not.toHaveText(second);

  await expect(page.locator('.said blockquote').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/ios/');
  await expect(page.locator('.city').first()).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});
