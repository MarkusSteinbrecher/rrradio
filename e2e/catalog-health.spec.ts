import { expect, test } from 'playwright/test';

/**
 * Station dashboard at /dashboard (docs/station-health.md, "Station dashboard").
 *
 * The data behind the page lives on the health-data branch and is fetched at
 * runtime, so this smoke deliberately asserts only what the built bundle
 * controls: the shell renders, the strict CSP holds (no inline script /
 * style violations), and the boot module runs far enough to either draw the
 * dashboard or report a load error — never a blank page.
 */
test.describe('station dashboard', () => {
  test('renders the shell and boots under its CSP', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) violations.push(msg.text());
    });
    await page.goto('/dashboard.html');
    await expect(page).toHaveTitle(/Station dashboard/);
    await expect(page.locator('#theme-toggle svg')).toBeVisible();

    const loaded = page.locator('#f-q');
    const failed = page.locator('#load-status.is-error');
    await expect(loaded.or(failed)).toBeVisible({ timeout: 20_000 });
    if (await loaded.isVisible()) {
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Station dashboard/);
      await expect(page.locator('#kpis .tile')).toHaveCount(3);
      await expect(page.locator('.secnav a')).toHaveCount(3);
      await expect(page.locator('#table-body td.col-cc').first()).toHaveAttribute('title', /\S/);
      await expect(page.locator('#kpis .tile__value').first()).toHaveText(/%$/);
      await expect(page.locator('#checks .check')).toHaveCount(4);
      await expect(page.locator('#issue-tabs .sd-tab')).toHaveCount(6);
      await expect(page.locator('#table-body tr').first()).toBeVisible();
      await expect(page.locator('#result-line')).toContainText(/stations/);
    }
    expect(violations).toEqual([]);
  });

  test('filters round-trip through the URL', async ({ page }) => {
    await page.goto('/dashboard.html?tier=curated&sort=plays&issue=any');
    const loaded = page.locator('#f-tier-curated');
    const failed = page.locator('#load-status.is-error');
    await expect(loaded.or(failed)).toBeVisible({ timeout: 20_000 });
    test.skip(await failed.isVisible(), 'no dashboard data available in this build');
    await expect(loaded).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('th[data-sort="plays"]')).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.locator('#issue-tabs .sd-tab[aria-selected="true"]')).toContainText('Needs work');
    await page.locator('#f-tier-long-tail').click();
    await expect.poll(() => page.url()).toContain('tier=long-tail');
  });

  test('picking a count in a check lists those stations and shows a chip', async ({ page }) => {
    await page.goto('/dashboard.html');
    const key = page.locator('#checks .check__key:not(:disabled):not(.check__key--static)').first();
    const failed = page.locator('#load-status.is-error');
    await expect(key.or(failed)).toBeVisible({ timeout: 20_000 });
    test.skip(await failed.isVisible(), 'no dashboard data available in this build');
    await key.click();
    await expect.poll(() => page.url()).toMatch(/(stream|np|logo|home)=/);
    await expect(page.locator('#chips .chip')).toHaveCount(1);
    await expect(page.locator('#checks .check__key[aria-pressed="true"]')).toHaveCount(1);
    await page.locator('#chips .chip').click();
    await expect(page.locator('#chips .chip')).toHaveCount(0);
  });

  test('picking a listener country scopes the page to its stations', async ({ page }) => {
    await page.goto('/dashboard.html');
    const loaded = page.locator('#f-q');
    const failed = page.locator('#load-status.is-error');
    await expect(loaded.or(failed)).toBeVisible({ timeout: 20_000 });
    test.skip(await failed.isVisible(), 'no dashboard data available in this build');
    const bar = page.locator('#listeners-chart .hbar').first();
    test.skip((await bar.count()) === 0, 'this build has no play data');
    await bar.click();
    await expect.poll(() => page.url()).toMatch(/cc=[A-Z]{2}/);
    await expect(page.locator('#listeners-chart .hbar[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#result-line')).toContainText(/in view/);
  });

  test('the info button opens the station-info card', async ({ page }) => {
    await page.goto('/dashboard.html');
    const loaded = page.locator('#f-q');
    const failed = page.locator('#load-status.is-error');
    await expect(loaded.or(failed)).toBeVisible({ timeout: 20_000 });
    test.skip(await failed.isVisible(), 'no dashboard data available in this build');
    // The table is redrawn once the station details arrive; click after that.
    await expect(page.locator('#table-body[data-details="ready"]')).toBeVisible({ timeout: 20_000 });
    await page.locator('#table-body button.info-btn').first().click();
    const card = page.locator('#station-info');
    await expect(card).toBeVisible();
    await expect(card.locator('.info__cell')).toHaveCount(3);
    await expect(card.locator('a.info__row', { hasText: 'Tracker' })).toHaveAttribute('href', /station-tracker\.html#\/station\//);
  });

  test('the built page keeps its palette (colours survive the CSS build)', async ({ page }) => {
    // The build lowers light-dark(); a missing color-scheme rule once left
    // every colour invalid in production while the dev server looked fine.
    await page.goto('/dashboard.html');
    await expect(page.locator('#kpis .tile').first()).toBeVisible();
    const colours = await page.evaluate(() => {
      const bg = (sel: string): string => getComputedStyle(document.querySelector(sel) as Element).backgroundColor;
      return [bg('#masthead'), bg('#kpis .tile')];
    });
    for (const c of colours) expect(c).not.toBe('rgba(0, 0, 0, 0)');
  });
});
