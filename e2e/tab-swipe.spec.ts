/**
 * Touch swipes between Browse, Favorites and Library. Real touch input
 * (CDP) matters here: the browser itself decides whether a touch becomes a
 * scroll, which cancels the pointer events the tab swipe listens to.
 */
import { devices, expect, test, type Page } from 'playwright/test';

test.use({ ...devices['Pixel 7'] });

interface Point {
  x: number;
  y: number;
}

async function drag(page: Page, from: Point, to: Point): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = (t: number): Array<Point & { id: number }> => [
    { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, id: 1 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 10) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Middle of the element. Browse renders again while the catalog lands, so
 *  the element can be replaced mid-measure: ask until there is a box. */
async function centre(page: Page, selector: string): Promise<Point> {
  let point: Point = { x: 0, y: 0 };
  await expect(async () => {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`${selector} is not on screen`);
    point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }).toPass({ timeout: 10_000 });
  return point;
}

const body = (page: Page) => page.locator('body');

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
});

test('a sideways swipe moves through the tabs and back', async ({ page }) => {
  // From a heading: the card rails own the swipes that start on them.
  const { y } = await centre(page, '.disc-section-label:has-text("Browse by country")');
  const left = (): Promise<void> => drag(page, { x: 330, y }, { x: 90, y });
  const right = (): Promise<void> => drag(page, { x: 90, y }, { x: 330, y });

  await left();
  await expect(body(page)).toHaveClass(/tab-fav/);
  await left();
  await expect(body(page)).toHaveClass(/tab-library/);
  await right();
  await expect(body(page)).toHaveClass(/tab-fav/);
  await right();
  await expect(body(page)).not.toHaveClass(/tab-(fav|library)/);
  await expect(page.locator('.disc-genre').first()).toBeVisible();
});

test('a card rail scrolls sideways and the page scrolls down', async ({ page }) => {
  const { y } = await centre(page, '.disc-genre');
  // Browse renders again when the full catalog lands, which puts the rail
  // back at its start: drag again until it holds.
  await expect(async () => {
    await drag(page, { x: 330, y }, { x: 90, y });
    const scrolled = await page.locator('.disc-rail').first().evaluate((el) => el.scrollLeft);
    expect(scrolled).toBeGreaterThan(100);
  }).toPass({ timeout: 10_000 });

  // Also when the drag starts on a card.
  await drag(page, { x: 200, y: y + 200 }, { x: 200, y: y - 60 });
  await expect.poll(() => page.locator('#content').evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  await expect(body(page)).not.toHaveClass(/tab-(fav|library)/);
});
