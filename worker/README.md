# rrradio-stats Worker

Cloudflare Worker that solves four problems for the rrradio app:

1. **GoatCounter token shielding** — the app's Stats sheet and the
   station dashboard at `/dashboard` read aggregated stats without ever
   seeing the GC API token. The token stays as a Cloudflare secret on
   the Worker side; the admin endpoints need a separate `ADMIN_TOKEN`.
2. **Broadcaster CORS workaround** — many now-playing JSON APIs are
   useful but don't ship `Access-Control-Allow-Origin`. A generic
   `/api/public/proxy?url=…` route with a regex allowlist gives the
   browser a safe read path without becoming an open proxy.
3. **BBC origin gating** — `rms.api.bbc.co.uk` returns 403 for any
   `Origin` header that isn't a `bbc.co.uk` subdomain. The
   `/api/public/bbc/...` routes spoof the right `Origin` server-side
   so the browser can consume the data.
4. **Broken-station reports** (issue #507) — anonymous user reports
   with a category and optional comment land in a D1 table, the
   reporter gets a random receipt id, and the apps poll
   `/api/public/report-status` to learn when a report is resolved.
   Protocol contract: `../docs/spec/contracts/broken-reports.md`.

Routing lives in `src/index.ts`; the report pipeline in
`src/reports.ts`. All responses are JSON. All errors have shape
`{ error: string, message?: string, status?: number }`.

---

## Endpoints

### Public (no auth, CORS `*`)

| Path | Query | Returns | Cache |
| --- | --- | --- | --- |
| `/api/public/top-stations` | `days` (1–90, default 7), `limit` (1–50, default 5) | `{ items: [{ name, count, series }], total, range_days, days }` — top stations from `play: <name>` events. `series[i]` is the play count on `days[i]` (oldest → newest, zero-filled for empty days). | 1 h |
| `/api/public/station-plays` | `days` (1–90, default 7) | `{ generated_at, range_days, total, stations: [{ name, count, countries? }], locations, capped?, partial? }`: every `play: <name>` path of the window, busiest first. The 25 most played carry `countries` (`[{ code, count }]`, top 5, at least 3 listeners each) from one path-filtered GoatCounter `/stats/locations` call per station. `locations` is the site-wide list. Read once a day by `tools/build-health-dashboard.mjs` for the station dashboard. | 1 h (an incomplete read is not cached) |
| `/api/public/totals` | `days` | `{ total, total_events, range_days }` — site-wide pageview + event counts | 1 h |
| `/api/public/region` | — | `{ country }` — visitor's ISO 3166-1 alpha-2 country code from `CF-IPCountry`, or `null` when unknown (Tor, anycast, etc.). Used by the apps to surface geo-restricted-station badges. | no-store |
| `/api/public/locations` | `days`, `limit` | `{ items: [{ code, name, count }], total, range_days }` — visitor country breakdown | 1 h |
| `/api/public/proxy` | `url=<encoded>` | Forwarded JSON body of the upstream URL, **only** if the URL matches the allowlist (else 403) | 1 m |
| `/api/public/sportschau` | — | `{ events: [{ channel, title, subtitle?, start, end }] }` — the games on Sportschau's 20 event channels (`liga1spiel1`…`liga2konferenz`: Bundesliga, 2. Bundesliga, DFB-Pokal), today and the coming days. Read off four sportschau.de pages (`src/sportschau.ts`); a page that fails or changes shape contributes nothing, so the list can be short or empty but the route does not error. | 5 m (edge cache; an empty list is not cached) |
| `/api/public/rac1` | — | `{ events: [{ station, title, subtitle?, start, end }] }` — the football commentaries of the week on RAC1 (`station: "rac1"`) and RAC1 +1 (`"rac1plus"`): every Barça and Espanyol game. Read off `rac1.cat/graella` (`src/rac1.ts`); a page that fails or changes shape gives an empty list, not an error. | 5 m (edge cache; an empty list is not cached) |
| `/api/public/dj-sets` | — | `{ shows: [{ source, channel, title, genres?, image?, start, end }] }` — the live DJ shows of the next twelve hours on the independent stations: NTS 1/2, Rinse (UK, France, Kool, SWU), Refuge Worldwide, nine stations hosted on Airtime Pro and three on Radiocult (`src/djsets.ts`). Repeats and filler slots are dropped. A source that fails or changes shape contributes nothing. | 5 m (edge cache; an empty list is not cached) |
| `/api/public/bbc/schedule/<service>[/<YYYY-MM-DD>]` | `service` is the BBC station slug (e.g. `bbc_world_service`); the optional date picks the day, today without it | Forwarded `rms.api.bbc.co.uk` schedule JSON | 10 m |
| `/api/public/bbc/play/<service>` | same | Forwarded `rms.api.bbc.co.uk` now-playing JSON | 1 m |
| `/api/public/play` (POST) | body: `stationName` (required, ≤90 chars), `stationId`, `platform` | `202 { ok }` — forwarded to GoatCounter as a `play: <stationName>` event (title `station=… · platform=…`), with the caller's country (`CF-IPCountry`, two letters) as the hit's `location`, so native-app plays count in `top-stations` like web plays. Sent through GoatCounter's `POST /api/v0/count` with a random session per ping, so every ping counts as one play. No other storage. Rate-limited 300/IP/day (same daily-salted hash table as reports, separate budget). Used by the iOS app (rrradio-ios#166). | no-store A play with `platform: ios` is recorded a second time as `play-ios: <stationName>`; `/api/public/dashboard` reports the split in its `platforms` block, and the countries of the iOS plays alone in `locations_ios` (GoatCounter `/stats/locations` with `include_paths` set to the `play-ios:` path ids; rows without a two-letter country, such as GoatCounter's `(unknown)`, are left out; `null` when the window has no iOS plays or the call fails). |
| `/api/public/report-broken` (POST) | body: `stationId` (required), `stationName`, `streamHost`, `platform`, `appVersion`, `reason`, `source`, `category` (`no-audio\|interruptions\|wrong-station\|wrong-logo\|wrong-info\|other`, else `unspecified`), `comment` (≤500 chars) | `202 { ok, reportId }` — row in D1 `broken_reports`; `reportId` is the anonymous receipt token. Rate-limited 20/IP/day (daily-salted hash, purged next day). Old payloads without category/comment stay valid. | no-store |
| `/api/public/report-status` | `ids=<receipt,receipt,…>` (≤50) | `{ reports: [{ id, status, resolution?, resolvedAt? }] }` — `status` ∈ received/confirmed/resolved. Unknown ids omitted (client treats as expired). | no-store |

`days` is clamped to `[1, 90]`. The public top-stations endpoint backs
both `tools/candidates.mjs` (curation surfacing) and the in-app stats
sheet, so its 1-hour cache is intentional — at most one upstream GC
call per hour regardless of traffic.

### Admin (`Authorization: Bearer ${ADMIN_TOKEN}`, CORS limited to `ALLOWED_ORIGIN`)

| Path | Returns |
| --- | --- |
| `/api/totals` | `{ total, total_events, range_days }` |
| `/api/top-stations` | top 20 from `play: <name>` events |
| `/api/errors` | top 20 from `error: <name>` events; `title` carries the error message |
| `/api/reports` | top 20 from `report-broken: <name>` events; `title` carries station id, stream host, platform, app version, and reason |
| `/api/tabs` | counts for `tab/<browse\|fav\|recent\|playing>` |
| `/api/genres` | counts for `genre/<all\|jazz\|...>` |
| `/api/favorites` | top 20 from `favorite: <name>` events |
| `/api/locations` | top 20 visitor countries (GC `/stats/locations`) |
| `/api/browsers` | top 10 browser shares (GC `/stats/browsers`) |
| `/api/systems` | top 10 OS shares (GC `/stats/systems`) |
| `/api/debug` | raw upstream `/stats/total` body — surfaces which fields this GC account/version actually exposes |
| `/api/everything` | one call returns totals + stations + favorites + errors + reports + tabs + genres + locations + browsers + systems. Sequential internally with 300 ms sleeps to stay under GC's 4 req/s limit. |
| `/api/broken-reports` | recent D1 report rows for triage: `{ items: [{ id, stationId, …, category, comment, status, resolution, githubIssue }], total }`. `?status=received\|confirmed\|resolved`, `?limit=N` (1–500, default 200). no-store. |
| `/api/admin/resolve-reports` (POST) | body: `{ resolution: fixed\|removed\|not-reproducible }` + at least one of `reportIds` (≤100), `stationId` (+ optional `category`), `githubIssue`. Marks matching open reports resolved, stamps the issue number, returns `{ ok, resolved: n }`. Called by `.github/workflows/resolve-reports.yml` when a `broken-station` issue closes. |
| `/api/admin/triage-reports` (POST) | body: `{ stationId }` + at least one of `confirmCategories` (string[]), `githubIssue` (int). Flips that station's matching `received` rows to `confirmed` and stamps the issue number on its non-resolved rows. Returns `{ ok, confirmed: n, linked: n }`. Called by the P2 triage cron (`.github/workflows/triage-reports.yml` → `tools/triage-reports.mjs`). |

All GoatCounter-backed admin endpoints accept `?days=N` (1–90, default
7) and cache 5 min at the Cloudflare edge; the D1-backed report
endpoints are no-store.

---

## The proxy allowlist

`/api/public/proxy` accepts arbitrary `url=<encoded>` values, but only
forwards URLs matching one of an in-source regex allowlist (see
`src/index.ts` around line 291). This stops the route from being a
generic open proxy.

Current allowlist (after the Phase 1 Germany work, 2026-05-02):

| Pattern | Used by |
| --- | --- |
| `^https://www\.hr[1-4]\.de/` | Hessischer Rundfunk (hr1 / hr2 / hr3 / hr4) — `fetchHrMetadata` |
| `^https://www\.br\.de/` | Bayerischer Rundfunk — `fetchBrMetadata` |
| `^https://api\.radioswiss(?:pop\|jazz\|classic)\.ch/api/v1/.../playlist_(?:small\|large)$` | Radio Swiss Pop / Jazz / Classic — `fetchRadioSwissMetadata` |
| `^https://www\.antenne\.de/api/metadata/now$` | Antenne Bayern + Oldie Antenne — `fetchAntenneMetadata` |
| `^https://www\.rockantenne\.de/api/metadata/now$` | Rock Antenne — `fetchAntenneMetadata` |
| `^https://www\.bremen(?:eins\|zwei\|vier\|next)\.de/.+~ajax_ajaxType-epg\.json$` | Radio Bremen — `fetchRadioBremenMetadata` |
| `^https://www\.sr\.de/sr/epg/nowPlaying\.jsp\?welle=[a-z0-9]+$` | Saarländischer Rundfunk — `fetchSrMetadata` |

### Adding a new CORS-blocked broadcaster

1. Probe the API: `curl -sI -H 'Origin: https://rrradio.org' '<api-url>'`. If you see no `Access-Control-Allow-Origin` header, you need the proxy.
2. Add a regex to the `ALLOW` array in `src/index.ts` (be specific —
   anchor the host, anchor the path; the goal is to grant the minimum
   surface that satisfies the fetcher).
3. Write or extend the matching fetcher in `../src/builtins.ts` (it
   should call `fetch(\`${PROXY}?url=${encodeURIComponent(targetUrl)}\`, …)`).
4. Wire YAML for the affected stations (`metadata: <key>` on the
   broadcaster, per-station `metadataUrl`).
5. **Redeploy the Worker** (see "When to redeploy" below).
6. Verify: `curl '<worker>/api/public/proxy?url=…'` should return the
   upstream JSON; a 403 means the regex didn't match.

---

## When to redeploy

Pushes to `main` that touch `worker/**` (or `.github/workflows/deploy-worker.yml`)
trigger `.github/workflows/deploy-worker.yml`, which runs typecheck +
tests and then `wrangler deploy`. So the typical workflow is:

1. Edit `src/index.ts` (or `wrangler.toml`).
2. Push to `main`.
3. Wait ~30s for the workflow to deploy. CI gates on `npm test` so a
   failing test blocks the deploy.

After a deploy that touches how events are sent, check it end to end:
send one ping and see it on the dashboard (the unit tests cannot tell
whether GoatCounter keeps a hit, #856).

```sh
curl -s -X POST https://stats.rrradio.org/api/public/play -H 'Content-Type: application/json' --data '{"stationName":"FM4","platform":"ios"}'
curl -s 'https://stats.rrradio.org/api/public/dashboard?days=1' | jq '.platforms.totals'
```

The second call shows `all` and `ios` one higher within about a minute.

For a manual deploy (e.g. before the secrets are set up, or
out-of-band), use:

```sh
cd worker
npx wrangler deploy
```

Confirm:

```sh
# pick any allowlisted URL and check the proxy returns the upstream JSON
curl -s 'https://stats.rrradio.org/api/public/proxy?url=https%3A%2F%2Fwww.antenne.de%2Fapi%2Fmetadata%2Fnow' \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["data"]), "mountpoints")'
```

### CI deploy secret

The deploy workflow needs `CLOUDFLARE_API_TOKEN` in
*Settings → Secrets and variables → Actions*. Mint it at
https://dash.cloudflare.com/profile/api-tokens with the
**Edit Cloudflare Workers** template (account-scoped). The
`GOATCOUNTER_TOKEN` and `ADMIN_TOKEN` secrets stay on Cloudflare's
side via `wrangler secret put` — the workflow does not touch them.

---

## D1: the broken-reports database

The report pipeline stores rows in a D1 database (`rrradio-reports`,
binding `DB`, schema under `migrations/`). The database is provisioned
(2026-06-12, region EEUR; id in `wrangler.toml`) — recreating it from
scratch would be:

```sh
cd worker
npx wrangler d1 create rrradio-reports
# paste the printed database_id into wrangler.toml
npx wrangler d1 migrations apply rrradio-reports --remote
```

CI applies pending migrations on every deploy
(idempotent step in `.github/workflows/deploy-worker.yml`) — note the
`CLOUDFLARE_API_TOKEN` repo secret needs the **D1: Edit** permission in
addition to the Workers template. For local dev, `wrangler dev`
provisions a local sqlite copy; apply migrations to it with the same
command minus `--remote`.

Inspect live reports without the dashboard:

```sh
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  'https://stats.rrradio.org/api/broken-reports?status=received' | jq .
```

### Automated triage (P2 cron)

`.github/workflows/triage-reports.yml` runs daily (06:00 UTC; also
`workflow_dispatch` with an optional `dry_run`). It runs
`tools/triage-reports.mjs`, which reads non-resolved reports from this
Worker, probes each reported station's stream (`no-audio` /
`interruptions`) or favicon (`wrong-logo`), confirms a category when
the probe fails or enough independent reports agree (threshold,
default 3), upserts one `broken-station` GitHub issue per station, and
POSTs `/api/admin/triage-reports` to flip the confirmed rows and link
the issue number. Needs the `STATS_ADMIN_TOKEN` repo secret; the
issues are written with the workflow's built-in `GITHUB_TOKEN`. The
full protocol lives in `../docs/spec/contracts/broken-reports.md`.

### Automated fix PRs (P3 cron)

`.github/workflows/propose-fixes.yml` runs daily (07:00 UTC, an hour
after triage; also `workflow_dispatch` with `dry_run`). It runs
`tools/propose-station-fix.mjs`, which reads the open `broken-station`
issues, re-probes each station, and opens a catalog-fix PR — swapping a
dead stream for a working https replacement (Radio Browser lookup) or
marking it `broken`, clearing a dead favicon, or correcting the country
— with `Closes #<issue>` in the body. A human merges (the control
point), which closes the issue and triggers the resolve Action above.
It acts off the GitHub issues, not D1, so it needs **no Worker secret**.

### Resolving reports via issue close

`.github/workflows/resolve-reports.yml` fires when an issue labeled
`broken-station` is closed. It picks the resolution from a
`resolved:fixed` / `resolved:removed` / `resolved:not-reproducible`
label (falling back on the close reason: completed → fixed, not
planned → not-reproducible), pulls the station id from a
`<!-- rrradio:station-id=<id> -->` marker in the issue body, and POSTs
`/api/admin/resolve-reports`. It needs the `STATS_ADMIN_TOKEN` repo
secret set to the Worker's `ADMIN_TOKEN` value.

---

## One-time setup

1. **Create a GoatCounter API token**
   - GC dashboard → Settings → API → New token
   - Permissions: tick "Read statistics" only
   - Copy the token (shown only once)

2. **Generate an admin token** for the dashboard
   ```sh
   openssl rand -hex 24
   ```
   Save it somewhere — you'll paste it once into the dashboard.

3. **Install Wrangler + log in**
   ```sh
   cd worker
   npm install
   npx wrangler login
   ```

4. **Set Worker secrets**
   ```sh
   npx wrangler secret put GOATCOUNTER_TOKEN   # paste the GC token
   npx wrangler secret put ADMIN_TOKEN         # paste the admin token from step 2
   ```

5. **Deploy**
   ```sh
   npx wrangler deploy
   ```
   Wrangler prints the deployed URL — something like
   `https://rrradio-stats.<your-subdomain>.workers.dev`.

6. **Point the app at it** — set the Worker URL in `src/config.ts` (`STATS_WORKER_BASE`), commit and push.

---

## Local development

```sh
cd worker
npm install
echo 'GOATCOUNTER_TOKEN = "..."' > .dev.vars
echo 'ADMIN_TOKEN = "dev-token"' >> .dev.vars
npx wrangler dev
```

`.dev.vars` is gitignored. The Worker runs at `http://localhost:8787`.

To point the rrradio web app at a local Worker, set
`VITE_STATS_WORKER_BASE=http://localhost:8787` in `../.env.local` and
restart `npm run dev`.

## Tests

```sh
cd worker
npm test                  # vitest run
npm run typecheck
```

Tests stub `globalThis.fetch` and call the default export's
`fetch(req, env)` directly — no wrangler runtime needed. Cover CORS,
auth, public endpoints, BBC routing, the proxy allowlist, GoatCounter
error handling, and cache headers. Run on every push via
`.github/workflows/deploy.yml` (CI gate) and again before deploy in
`.github/workflows/deploy-worker.yml`.

## Rotating the admin token

```sh
npx wrangler secret put ADMIN_TOKEN
```

Pick a new token, paste it; the dashboard's localStorage entry will
fail authorization, the gate re-prompts, paste the new token.

## Tail live logs

```sh
npx wrangler tail
```

Useful when the dashboard returns "fetch failed" or when
`/api/public/proxy` returns 502 — the upstream response (GoatCounter
or broadcaster API) is logged here. Allowlist-403s and upstream-502s
are different code paths so the logs disambiguate them.

---

## File map

```
worker/
  src/index.ts          — routing + GoatCounter/proxy/BBC endpoints.
                          Public routes: /api/public/...
                          Admin routes: /api/...
                          Allowlist: const ALLOW = [...]
  src/reports.ts        — broken-station report pipeline (D1 ingest,
                          receipt polling, resolve, triage list)
  src/appstore.ts       — iOS downloads, redownloads and updates from
                          Apple's daily sales reports (hourly cron →
                          D1 → dashboard)
  src/env.ts            — Env bindings interface
  src/respond.ts        — shared JSON response helpers
  src/test-d1.ts        — in-memory D1 stand-in for tests
  migrations/           — D1 schema migrations (broken_reports,
                          app_store_downloads, app_store_units)
  wrangler.toml         — non-secret config (GC site, allowed origin,
                          D1 binding)
  .dev.vars             — local-dev secrets (gitignored)
  README.md             — this file
```

## Configuration

`wrangler.toml` exposes two non-secret vars:

- `GOATCOUNTER_SITE` — `<subdomain>.goatcounter.com`, the GC instance
  the worker reads from.
- `ALLOWED_ORIGIN` — the origin that admin endpoints accept (the
  dashboard's host, e.g. `https://rrradio.org`). Public endpoints
  echo `*` and don't read this.

Two secrets, set via `wrangler secret put`:

- `GOATCOUNTER_TOKEN` — GC API token. Needs "Read statistics", and
  "Record pageviews" for the events the Worker sends (`play:`,
  `play-ios:`, `report-broken:`). Without the second permission those
  events still go out through the public `/count` endpoint, but
  GoatCounter then sees one sender for all of them and counts a station
  once per session, so plays by different listeners can merge into one.
- `ADMIN_TOKEN` — bearer for the admin endpoints.

Four more, optional, for the iOS download figures on the station dashboard
(`src/appstore.ts`). Without them the hourly run does nothing and the
dashboard answers `app_store: null`:

- `ASC_ISSUER_ID`, `ASC_KEY_ID`, `ASC_PRIVATE_KEY` — an App Store
  Connect API key (Users and Access → Integrations → App Store Connect
  API) with the **Sales** role: the issuer id, the key id, and the whole
  text of the downloaded `.p8` file.
- `ASC_VENDOR_NUMBER` — the vendor number shown in Sales and Trends.

`IOS_APP_ID` in `wrangler.toml` `[vars]` is the app's public App Store id.

## App Store downloads

Apple has no "total downloads" figure in its API, only one sales report
per day, published about a day late. The cron trigger in `wrangler.toml`
(hourly) fetches the days that are not stored yet and sums the app's
rows per storefront country and kind: first downloads (product types
`1`, `1F`, `1T`, `F1`, `1E*`), redownloads (`3*`, `F3`) and updates
(`7*`, `F7`). In-app purchases are left out. D1 keeps one row per day in
`app_store_downloads` (migration `0004`: the day's first downloads, and
`detail = 1` once its rows are stored) and the rows themselves in
`app_store_units` (migration `0005`: day, country, kind, units).
`/api/public/dashboard` reads only D1 and answers

```
app_store: {
  downloads, redownloads, updates,   // all stored days
  through,                           // last day Apple reported
  since,                             // earliest stored day with units
  recent: { days: 30, downloads, redownloads, updates },
  per_day: [{ day, downloads, redownloads, updates }],  // those 30 days
  countries: [{ code, downloads, redownloads }]  // most of the two first
}
```

`downloads` is first downloads only; the dashboard shows downloads and
redownloads together as total downloads, as App Store Connect does.

### Deletions

The sales reports have no deletions. Those come from Apple's analytics
report "App Store Installations and Deletions" (`src/appstore-deletions.ts`,
D1 `app_store_deletions`), read on every sixth hourly tick. Apple
produces it only after a one-time report request for the app:

```sh
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://stats.rrradio.org/api/admin/app-store-report-request
```

Apple refuses that request (the answer carries `status: 403`) unless the
`ASC_*` key has the Admin role; reading the reports afterwards works with
"Sales and Reports". The first reports appear one to two days later, and
a request that is not read for a long time stops and has to be made again.

The count is a lower bound: Apple includes only devices whose owners
share analytics with developers, and leaves a day out when fewer than
five people produced events. A later report instance replaces an
earlier one for the same day. The dashboard draws the bars below the
baseline once any day is stored (`deletions_tracked`).
The figures do not follow the request's `days`. Opening the dashboard
never calls Apple.

- Days stored before migration `0005` have `detail = 0` and are fetched
  again, so their per-country rows fill in over the next runs.
- A first run backfills up to a year (Apple keeps daily reports that
  long), 20 days per run.
- Apple answers 404 both for "report not ready" and "no downloads that
  day". A day without a report is retried for five days, then stored
  as zero.
- Check a run: `npx wrangler tail` shows `[app-store] {"stored":…}`;
  `npx wrangler d1 execute rrradio-reports --remote --command "SELECT COUNT(*), SUM(units), MAX(day) FROM app_store_downloads"`.
