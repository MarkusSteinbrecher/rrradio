/**
 * rrradio smoke test (audit #63 — at least one Playwright smoke).
 *
 * The unit suite covers pure logic; this exercises the real cold-boot
 * UI path — Vite-built bundle, real DOM event wiring, real catalog
 * loaded from `dist/stations.json`. We mock NO network here: the
 * preview server serves `dist/`, which already includes the
 * 771-station catalog. Anything that hits an external host (Worker,
 * stream URLs, Radio Browser) is best-effort and not asserted on —
 * tests assert only on what the static catalog guarantees.
 */
import { expect, test } from 'playwright/test';

test.describe('cold-boot UI', () => {
  test('renders the catalog with multiple station rows', async ({ page }) => {
    await page.goto('/');
    // Browse opens on the discovery landing now (chips + Featured rail);
    // pick a genre chip to drop into the catalog list. Local matches render
    // from the bundled catalog without any network.
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('.disc-genre', { hasText: 'Pop' }).first().click();
    // The catalog is loaded asynchronously after boot; wait until at
    // least one row materialises. Cap at 10s — a green test should
    // resolve in well under that.
    await expect(page.locator('#content .row').first()).toBeVisible({ timeout: 10_000 });
    const count = await page.locator('#content .row').count();
    expect(count).toBeGreaterThan(20);
  });

  test('search surfaces a known station', async ({ page }) => {
    await page.goto('/');
    // Catalog ready once the discovery chips render.
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });

    await page.locator('#search').fill('fm4');
    // Search debounces 300ms; rendering may take additional frames.
    // Wait until an FM4-named row appears rather than asserting a
    // before/after count diff (the home view layout — "Most played"
    // + "Curated" — makes a row-delta brittle).
    const fm4 = page.locator('#content .row .row-name', { hasText: /fm4/i });
    await expect(fm4.first()).toBeVisible({ timeout: 5_000 });

    // The row is a named button (#964), and the buttons inside it keep
    // their own names.
    const row = page.locator('#content .row[data-id="builtin-fm4"]').first();
    await expect(row).toHaveAccessibleName('Play FM4, Austria');
    await expect(row.getByRole('button', { name: 'Add to list' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Add favorite' })).toBeVisible();
    // Nothing plays yet, so the tab keeps the page's own title.
    await expect(page).toHaveTitle(/^rrradio/);
  });

  test('whitespace-insensitive search ("WDR5" finds "WDR 5")', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('#search').fill('WDR5');
    await page.waitForTimeout(500);
    const wdr5 = page.locator('#content .row .row-name', { hasText: /WDR\s*5/i });
    await expect(wdr5.first()).toBeVisible();
  });

  test('the topbar wordmark is present and labelled', async ({ page }) => {
    await page.goto('/');
    const wordmark = page.locator('#wordmark');
    await expect(wordmark).toBeVisible();
    await expect(wordmark).toHaveAttribute('aria-label', /home/i);
  });

  test('the topbar links to the iPhone app landing; no PSA banner', async ({ page }) => {
    await page.goto('/');
    const ios = page.locator('#ios-link');
    await expect(ios).toBeVisible();
    await expect(ios).toHaveAttribute('href', '/ios');
    await expect(ios).toHaveAttribute('aria-label', /ios app/i);
    await expect(page.locator('#promo')).toHaveCount(0);
  });

  test('Surprise me sits in the top nav on desktop, in the page on phones', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#surprise-btn')).toBeVisible();
    await expect(page.locator('.disc-surprise')).toBeHidden();

    await page.setViewportSize({ width: 375, height: 800 });
    await expect(page.locator('#surprise-btn')).toBeHidden();
    await expect(page.locator('.disc-surprise')).toBeVisible();
  });

  test('about tab opens within the settings sheet and closes', async ({ page }) => {
    await page.goto('/');
    // About is a tab of the consolidated settings sheet now.
    await page.locator('#settings-btn').click();
    const sheet = page.locator('#settings-sheet');
    await expect(sheet).toHaveClass(/open/);
    await page.locator('.sheet-tab[data-settings-tab="about"]').click();
    await expect(page.locator('.about-hero__name')).toBeVisible();
    await page.locator('#settings-close').click();
    await expect(sheet).not.toHaveClass(/open/);
  });

  test('add-station form rejects http:// stream URLs (audit #71)', async ({ page }) => {
    await page.goto('/');
    // Add is a tab of the consolidated settings sheet now.
    await page.locator('#settings-btn').click();
    await page.locator('.sheet-tab[data-settings-tab="add"]').click();
    await expect(page.locator('#settings-sheet')).toHaveClass(/open/);

    await page.locator('input[name="name"]').fill('Test FM');
    await page.locator('input[name="streamUrl"]').fill('http://example.com/stream');
    await page.locator('#add-submit').click();

    const err = page.locator('#add-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveText(/https/i);
  });

  test('CSP meta tag ships with the page (audit #75)', async ({ page }) => {
    await page.goto('/');
    const csp = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute('content');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain('https://gc.zgo.at');
    expect(csp).not.toContain('unsafe-eval');

    // Production build replaces the source's `script-src 'unsafe-inline'`
    // with a per-page list of `'sha256-<hash>'` entries (audit #75
    // follow-up — tools/build-station-pages.mjs computes them at build
    // time). The smoke runs against the built `dist/` so it should see
    // the strict form.
    const scriptSrc = csp!.match(/script-src\s+([^;]+);/);
    expect(scriptSrc).not.toBeNull();
    const sources = scriptSrc![1];
    expect(sources).not.toContain("'unsafe-inline'");
    expect(sources).toMatch(/'sha256-[A-Za-z0-9+/]+={0,2}'/);
  });

  test('clicking a row triggers a play attempt without crashing', async ({ page }) => {
    await page.goto('/');
    // Drop into the catalog list from the discovery landing first.
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('.disc-genre', { hasText: 'Pop' }).first().click();
    await expect(page.locator('#content .row').first()).toBeVisible({ timeout: 10_000 });

    // Capture page errors — clicking a row should never throw, even
    // when the audio engine can't actually play the stream.
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // Block audio + HLS playlist fetches so we don't actually stream.
    await page.route('**/*.{mp3,aac,m3u8,mp4}', (route) => route.abort());

    const firstRow = page.locator('#content .row').first();
    const stationId = await firstRow.getAttribute('data-id');
    expect(stationId).toBeTruthy();
    await firstRow.click();

    // Give the click handler a tick to wire the player. We're not
    // asserting on mini-player visibility — that depends on the audio
    // element reaching `loading` state, which in turn depends on the
    // browser starting the network fetch before our `route.abort()`
    // completes (a race). What we *do* assert: no thrown errors.
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);
  });

  test('list detail: trash is a remove-stations edit mode, not delete-list (#641)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (localStorage.getItem('rrradio.lists.v1')) return; // seed once
      localStorage.setItem(
        'rrradio.lists.v1',
        JSON.stringify([
          {
            id: 'l1',
            name: 'Jazz',
            createdAt: 1,
            stations: [
              { id: 'test-a', name: 'Station A', streamUrl: 'https://a.example/a.mp3' },
              { id: 'test-b', name: 'Station B', streamUrl: 'https://b.example/b.mp3' },
            ],
          },
        ]),
      );
    });
    await page.goto('/');
    await page.locator('.tab-btn[data-tab="library"]:visible').first().click();
    await page.locator('.lists-index').getByText('Jazz').first().click();
    await expect(page.locator('#content .row')).toHaveCount(2);

    await page.locator('[aria-label="Remove stations"]').click();
    await expect(page.locator('#content .row-remove')).toHaveCount(2);
    await page.locator('.row-remove[aria-label="Remove Station A from Jazz"]').click();
    // Stays in edit mode; the list itself survives.
    await expect(page.locator('#content .row')).toHaveCount(1);
    await expect(page.locator('#content .row-remove')).toHaveCount(1);
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('rrradio.lists.v1') ?? '[]'),
    );
    expect(stored).toHaveLength(1);
    expect(stored[0].stations.map((s: { id: string }) => s.id)).toEqual(['test-b']);

    // Toggling the trash again leaves edit mode.
    await page.locator('[aria-label="Remove stations"]').click();
    await expect(page.locator('#content .row-remove')).toHaveCount(0);
  });

  test('station landing page renders visible station details and links without hidden prose', async ({
    page,
  }) => {
    const deferredRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (
        /\/(discovery-summary|highlights|genre-art|surprise-exclude)\.json\b/.test(url) ||
        url.includes('/api/public/region')
      ) {
        deferredRequests.push(url);
      }
    });

    await page.goto('/station/builtin-grrif/');
    const landing = page.locator('#station-landing');
    await expect(landing).toBeVisible();
    await expect(landing.locator('h1')).toHaveText('Grrif');
    await expect(landing.locator('.station-landing__copy')).toContainText(
      'Swiss French-language alternative music radio',
    );
    await expect(landing.locator('.station-landing__facts')).toBeVisible();
    await expect(landing.locator('a[href="/country/ch/"]').first()).toBeVisible();
    await expect(landing.locator('a[href="/genre/rock/"]').first()).toBeVisible();
    await expect(landing.locator('.station-landing__related-link').first()).toBeVisible();

    // Hidden Browse surface stays unrendered and unfetched until dismissed.
    await expect(page.locator('#content img')).toHaveCount(0);
    expect(deferredRequests).toEqual([]);

    const csp = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute('content');
    const scriptSrc = csp?.match(/script-src\s+([^;]+);/)?.[1] ?? '';
    expect(scriptSrc).not.toContain("'unsafe-inline'");

    // Dismissing via "Browse all stations" boots and reveals the main Browse view.
    await page.locator('#station-landing-browse').click();
    await expect(landing).toBeHidden();
    await expect(page.locator('.disc-genre').first()).toBeVisible({ timeout: 10_000 });
  });

  test('/ad-free/ opens the app on the channels without advertising', async ({ page }) => {
    await page.goto('/ad-free/');
    const rows = page.locator('#content .rows .row');
    await expect(rows.first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#content h1')).toHaveText('Radio without ads');
    await expect(page.locator('.results-row__count')).toHaveText(/^Without ads · \d+$/);
    await expect(page.locator('#search')).toBeVisible();

    // Search stays inside the set: FM4 carries advertising, GDS.FM does not.
    await page.locator('#search').fill('fm4');
    await expect(page.locator('.empty')).toBeVisible();
    await page.locator('#search').fill('gds.fm');
    await expect(page.locator('#content .row[data-id="ch-gds-fm"]')).toBeVisible();

    // Back leaves the set and the address.
    await page.locator('.results-row__back').click();
    await expect(page.locator('.disc-genre').first()).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await expect(page).not.toHaveURL(/ad-free/);
  });

  test('"Without ads": the card turns the filter on, the sheet combines it', async ({ page }) => {
    await page.goto('/');
    const card = page.locator('.feat-rail .feat-card--ad-free');
    await expect(card).toContainText(/\d+ stations/, { timeout: 15_000 });
    await card.click();
    const count = page.locator('.results-row__count');
    await expect(count).toHaveText(/^Without ads · \d+$/);
    await expect(page).toHaveURL(/\/ad-free\/$/);
    await expect(page.getByRole('heading', { name: 'Radio without ads' })).toBeInViewport();

    // Browser Back and Forward close and open it.
    await page.goBack();
    await expect(card).toBeAttached();
    await page.goForward();
    await expect(count).toHaveText(/^Without ads · \d+$/);

    await page.locator('#filter-btn').click();
    const adFree = page.locator('.bf-switch');
    await expect(adFree).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Genre' }).click();
    await page.locator('.bf-row', { hasText: 'Jazz' }).click();
    await page.locator('#bf-apply').click();
    await expect(count).toHaveText(/^Jazz · Without ads · \d+$/);
    const both = await page.locator('#content .row').count();

    // Switched off, the genre alone matches more.
    await page.locator('#filter-btn').click();
    await adFree.click();
    await page.locator('#bf-apply').click();
    await expect(count).toHaveText(/^Jazz · [\d,]+$/);
    expect(await page.locator('#content .row').count()).toBeGreaterThan(both);
  });
});
