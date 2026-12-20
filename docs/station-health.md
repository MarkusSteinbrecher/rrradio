# Station health record

`station-health.json` is the single per-station quality record for the
catalog. Every automated check writes its verdict into this one artifact
through `tools/lib/health-record.mjs`; the station tracker's Health tab and
any future tooling read it from one place instead of stitching together five
scattered report files.

Since ADR 002 the *live* copy lives on the orphan `health-data` branch, not in
the source tree — see "Where the data lives" below. `public/station-health.json`
is a local working file only (gitignored since #687): `npm run health:pull`
fetches the live record into it, and the facet writers update it in place.

## Why it exists

Before this record (June 2026) check results were scattered:

| Result | Where it lived | Freshness reality |
|---|---|---|
| stream + metadata probes | `public/station-status.json` (analyze) | frozen 2026-05-04, 771 of 24k stations |
| stream verdicts (2nd impl) | `validate-catalog` stdout only | discarded after each run |
| RB drift | `public/station-drift.json` | manual runs only — no workflow ran it |
| duplicates | `public/station-duplicates.json` | per-commit CI |
| logo state | `public/station-logo-status.json` | manual runs only |
| homepage liveness | `.cache/homepage-status.json` (gitignored) | manual runs only, local-only |

Nothing recorded *when a verdict changed*, nothing exposed *how stale each
check was*, and the two stream probes (`validate-catalog.mjs`, `analyze.mjs`)
duplicated each other sequentially — at 24k stations the weekly catalog-watch
job ran 4–5.5 h and then failed for five straight weeks (first on probe
volume, then on a Node 22 / npm-11 lockfile mismatch).

## Schema (version 1)

```jsonc
{
  "version": 1,
  "runs": {
    // One entry per facet — when it last ran, with what scope and tool.
    // Staleness badges in the tracker come from here, NOT from per-station
    // timestamps (see "churn control" below).
    "stream": {
      "lastRun": "2026-06-15T07:12:03Z",
      "tool": "health-probe",
      "scope": "full",            // "full" | "cc:DE" | "partial"
      "checked": 24320,
      "tally": { "ok": 23100, "warn": 600, "bad": 620, "na": 0 }
    }
  },
  "stations": {
    "de-dlf": {
      "stream":    { "v": "ok",   "since": "2026-06-01", "d": "audio/mpeg" },
      "https":     { "v": "ok",   "since": "2026-06-01" },
      "icy":       { "v": "ok",   "since": "2026-06-01" },
      "metadata":  { "v": "ok",   "since": "2026-06-01" },
      "fetcher":   { "v": "ok",   "since": "2026-06-01", "d": "dlf" },
      "program":   { "v": "ok",   "since": "2026-06-01" },
      "logo":      { "v": "ok",   "since": "2026-06-01", "d": "local asset" },
      "homepage":  { "v": "bad",  "since": "2026-05-12", "d": "HTTP 404" },
      "drift":     { "v": "warn", "since": "2026-06-02", "d": "changeuuid-mismatch" },
      "duplicate": { "v": "ok",   "since": "2026-06-09" }
    }
  }
}
```

- **Verdicts** are always one of `ok | warn | bad | na`.
- **`since`** is the date the verdict (or detail) last *changed* — a
  transition timestamp, not a last-checked timestamp. "Last checked" lives in
  `runs.<facet>.lastRun`.
- **`d`** (detail) is a short, *stable* string. Writers must not store
  volatile values (e.g. the currently playing track title) — a detail that
  changes every run would defeat churn control.

### Facets and their owners

| Facet | Writer | Verdict semantics |
|---|---|---|
| `stream` | `tools/health-probe.mjs` | ok = 2xx + audio-like content-type · warn = unexpected content-type · bad = HTTP ≥ 400 / network failure |
| `https` | `derive-health` (from the catalog, daily); `health-probe` locally | ok = https stream URL · bad = http (mixed content) |
| `icy` | `health-probe` → `derive-health` | ok = StreamTitle seen · warn = metaint advertised, no title in 64 KB · bad = none · na = HLS |
| `metadata` | `health-probe` → `derive-health` (fetched endpoints, tiered); `derive-health` from the catalog (everything else, daily) | metadataUrl / built-in fetcher reachability (analyze.mjs semantics) |
| `fetcher` | `derive-health` (from the catalog, daily); `health-probe` locally | ok = known key · bad = unknown key · na = generic |
| `program` | `derive-health` (from the catalog, daily); `health-probe` locally | ok = program-capable fetcher · warn = fetcher without program info · na = no fetcher |
| `logo` | `health-probe` → `derive-health` (phase 3) | ok = loads, decodes, big enough (`good` / `acceptable` / `vector`) · warn = too small (`poor` / `unknown`) or the URL heuristics distrust it (`generic` / `third-party` / `non-free-wiki`) · bad = `missing`, plain `http` (the app's CSP never shows it, but its https twin loads — soft, never cleared, upgraded by rule 8b), `not-image`, or the probe error token (`HTTP 404`, `timeout`, `dns`, …) — for an http favicon, the token of its https twin |
| `homepage` | `tools/check-homepages.mjs` → `derive-health` (tiered, daily); `check-homepages` directly for local sweeps | ok · warn = blocked (401/403/429) · bad = dead / server-error / network error · na = no homepage |
| `drift` | `tools/check-drift.mjs` | ok = changeuuid matches · warn = upstream changed / no baseline · bad = record gone upstream · na = not RB-bound |
| `duplicate` | `tools/check-duplicates.mjs` | ok = clean · warn = review-tier group · bad = blocking collision |

Since phase 3 the probe observes logos itself (`tools/lib/logo-probe.mjs`:
fetch the favicon with a 64 KB range, decode the header, bucket the size,
fold the URL heuristics in as `warn`) and `derive-health` writes the facet
from those observations. A plain-`http` favicon is fetched through its https
twin (scheme swapped, `:80` dropped — the #689 rule): if the twin fails, the
row records the twin's failure and the normal hard/soft logic applies; if it
loads and decodes, the row says `http`, which rule 8b turns into an upgrade. `tools/logo-status.mjs` keeps producing its
heuristic report (`public/station-logo-status.json`) for the tracker and the
curation tools, but runs with `--no-record` in CI so it no longer touches the
facet. Before phase 3 it was the facet's owner — an unobserved station still
carries its last `logo-status` verdict until the rotation reaches it.

### Churn control (this file is committed — daily, on `health-data`)

The repo already suffers from large committed artifacts churning every build
(see the `git gc` note in CLAUDE.md). Moving the record to `health-data`
takes that churn out of `main`, but the branch still accumulates a commit a
day, so the design still matters — the daily refresh produces a *small* diff:

1. Per-station rows change **only on verdict/detail transitions**. Re-probing
   24k stations that are all still `ok` touches zero station lines.
2. Run timestamps live only in the `runs` header (a handful of lines).
3. The file is serialised **one station per line**, sorted by id, so git
   diffs are per-station, not whole-file.
4. Partial runs (`--cc DE`, `--only`, resumed runs) merge — they never clear
   facets of stations outside their scope. Stations are pruned only when they
   leave the published catalog.

## The canonical probe: `tools/health-probe.mjs`

Replaces both `validate-catalog.mjs` and `analyze.mjs` (which probed the same
24k streams sequentially with two different verdict vocabularies).

```
npm run health                      # full sweep, concurrency 16
npm run health -- --cc DE           # one country
npm run health -- --only de-dlf     # specific stations
npm run health -- --limit 50        # smoke run
npm run health -- --strict          # exit 2 if any station is bad (CI)
npm run health -- --concurrency 24 --timeout 5000
```

- Reads `public/stations.json` (the merged artifact — RB-bound entries get
  their resolved streamUrl, fixing the audit-#68 class of false BROKEN).
- Probes stream + metadataUrl with a bounded worker pool (default 16).
  At ~24k stations and 8 s worst-case timeouts this bounds the full sweep to
  well under 2 h; the old sequential probes could not finish inside a CI job.
- Writes the `stream/https/icy/metadata/fetcher/program` facets into the
  health record (local runs; CI uses `--no-record`, see below).
- Prints a summary tally plus the bad stations, not 24k table rows.

In CI it runs from a plan instead of scanning the catalog itself:

```
npm run health -- --plan plan.json --shard 0 --observations obs-0.ndjson --no-record
```

- `--plan` + `--shard i` take the targets from the plan's shard `i`.
- `--observations <path>` appends one stream row per probed station, one
  logo row per catalogued station, and one `metadata` row per station whose
  metadataUrl it actually fetched.
- `--no-record` skips `public/station-health.json` — `derive-health` writes
  the record instead.
- `--strict` stays for local use; the workflow never passes it.

Classification (`classifyStream`, `classifyIcy`, hard/soft `failureClass`)
lives in `tools/lib/probe-classify.mjs` so it is testable and shared.

`npm run validate-catalog` and `npm run analyze` remain as aliases for
`npm run health` so docs, muscle memory and old issues keep working.

## The rest of the loop

### `tools/plan-probe.mjs` — who gets probed today

```
npm run plan-probe -- --out plan.json [--shards 6] [--day YYYY-MM-DD] [--offline] [--full]
```

Reads `public/stations.json`, `data/stations.yaml` (status, featured),
`data/highlights.yaml`, and the stats Worker's top-stations. The Worker call
failing is logged, not fatal (`--offline` skips it). Emits the day's `hot`
set, `plays`, `rotation`, per-station `tiers` and the balanced `targets`
arrays — one per shard.

**Escalation.** Any published station whose latest stream verdict is `bad`
(read from `health-data/station-health.json` when `--data` is given) joins
the daily targets until it resolves (`plan.escalated`). The policy counts
distinct failing days, so without this a dead long-tail stream needed three
*weekly* observations before it left the catalog; with it, three days — the
same reaction time as the curated tier. Around 2k extra probes a day at
today's failure rate, well inside the shard budget.

Tiering, because probing 31k streams daily is neither necessary nor kind:

- **Curated tier** — status `working` or `icy-only`, `featured: true`, or
  referenced from `data/highlights.yaml`. Probed daily, never changed
  without review.
- **Long tail** — everything else (bulk `stream-only` imports). Rotates
  through 7 daily shards: `fnv1a32(id) % 7 === daysSinceEpochUTC(day) % 7`.
- **Hot set** — curated tier ∪ every published station with plays in the
  last 30 days. Probed daily. Play telemetry is concentrated: ~50 stations
  carry almost all plays, so this is small and worth being strict about.

`--full` targets every published station (manual full sweeps).

### `tools/derive-health.mjs` — observations → record

```
npm run derive-health -- --data health-data/ [--catalog public/stations.json] [--record public/station-health.json] [--now ISO]
```

Reads every `observations/*.ndjson`. Per station and facet the latest row is
the verdict, applied through `applyFacet` (tool `derive-health`, scope
`rolling`, `checked` = stations observed in the last 7 days), so the `since`
transition semantics are preserved. Also writes `streaks.json` (consecutive
run of identical `(o, c)`, counting distinct UTC days only), `metrics.json`
and `metrics-history.ndjson`. Prunes stations that left the catalog and
observation files older than 90 days.

Two sources feed the record, and both run every day:

- **Observed facets** — `stream`, `icy`, `logo`, `metadata` (stations with a
  metadataUrl to fetch) and `homepage` come from the latest observation row,
  so they follow the probe's tiering: curated + hot set daily, the long tail
  on the 7-day rotation. A station the rotation has not reached keeps its
  last verdict; `checked` counts the stations observed in the last 7 days.
- **Catalog facets** — `https`, `fetcher`, `program`, the `metadata` of
  every station with nothing to fetch (slug, built-in fetcher,
  auto-discoverable, not declared) and `homepage: na` for a station without
  a homepage. They are pure functions of the catalog row
  (`catalogVerdicts` in `tools/lib/probe-classify.mjs`, the same classifiers
  the probe uses, so details are byte-identical), computed for every
  published station in every run. Where the catalog decides, it beats an
  older observation — a station that dropped its metadataUrl must not keep
  the verdict of its last fetch. Only catalogued stations: a `plan.extra`
  stub has no metadata key or homepage to judge.

A facet whose every verdict came from the catalog runs with scope `full`;
one with any observed rows with scope `rolling`. `drift` and `duplicate`
keep their own writers.

Until October 2026 only `stream`, `icy` and `logo` were derived. The CI
probe runs `--no-record`, so `https/metadata/fetcher/program` were last
written by a local full sweep (2026-06-15) and `homepage` by a manual
`check-homepages` run (2026-06-14). The first derive after the fix made
~1.6k one-time `fetcher`/`program` transitions — the URL-pattern (Triton)
fetchers wired since June — and none on re-runs.

`availability` in the metrics is play-weighted: Σ plays of stations whose
latest stream verdict is `ok` ÷ Σ plays. With no plays it is `null`, not 1.

### `tools/health-digest.mjs` — the weekly read

```
npm run health-digest -- --data health-data/ --out body.md [--days 7]
```

Decision-shaped markdown, in this order: the three metrics with
week-over-week deltas; **newly failing** stations grouped curated /
long-tail (hard streak ≥ 3 or soft streak ≥ 5, first day inside the window);
**recovered** (ok streak ≥ 2 after a bad streak); **hot-set stations failing
right now**; **actions this week** (unpublished / republished / swapped /
logos cleared / logos upgraded / awaiting review); top failure details;
per-facet freshness. No raw logs — the old
tracking issue was a 21 KB log dump nobody read. Exits 0 always.

## Observations: the append-only measurement log

The probe no longer writes verdicts directly. It appends one NDJSON row per
station probed, and the record is *derived* from those rows. History is what
makes an automatic status flip defensible: a station that has been `hard`-bad
for five consecutive days is a different thing from one that timed out once.

```jsonc
{"id":"de-dlf","at":"2026-09-04T05:12:03Z","v":"gha","f":"stream",
 "o":"bad","c":"soft","s":null,"ct":null,"ms":8004,"d":"timeout","icy":"na","r":true}
```

| key | meaning |
|---|---|
| `id` | station id |
| `at` | ISO-8601 UTC, second precision |
| `v` | vantage: `gha` (GitHub Actions runner). Reserved: `edge`, `client` |
| `f` | facet: `stream` (phase 1), `logo` (phase 3), `metadata` or `homepage`. Only stream rows carry an `icy` key |
| `o` | outcome `ok` \| `warn` \| `bad` |
| `c` | class `hard` \| `soft` \| `null` (only set when `o` is `bad`) |
| `s` | HTTP status or `null` |
| `ct` | lower-cased content-type or `null` |
| `ms` | wall time of the (final) attempt |
| `d` | stable detail string — identical vocabulary to the record's `d` |
| `icy` | `ok` \| `warn` \| `bad` \| `na` (stream rows only) |
| `r` | `true` when the row is the result of the soft-failure retry |

Metadata rows exist only for stations with a metadataUrl the probe has to
fetch (a few hundred); everything else about metadata is decided from the
catalog, so it costs no rows. Homepage rows are one per station probed —
`check-homepages` probes each unique URL once and fans the result out. A
homepage row's `c` is `hard` for a 4xx, `dns` or `refused`, `soft`
otherwise; `blocked` (401/403/429) is `warn`, never bad.

Keys are short on purpose: ~31k rows a week per facet. Rows are append-only — a run
never rewrites another run's rows.

### Failure classes

`timeout` was the top "bad" reason under the old single-fetch probe, and the
sponsor repeatedly caught it calling working stations broken. So a bad stream
verdict carries a class, and only the unambiguous ones count as hard:

| class | details |
|---|---|
| `hard` | `HTTP 404`, `HTTP 410`, `dns`, `refused`, `no-url` |
| `soft` | everything else that is bad: `timeout`, `HTTP 401/403/429`, `HTTP 5xx`, `reset`, `tls`, `network`, other 4xx |

A `soft` failure is retried once in the same run with double the timeout
(retries run after the first pass). `warn` (non-audio content-type) has no
class.

## Where the data lives

The record and its observations live on **`health-data`**, an orphan,
bot-only, unprotected branch:

```
README.md                       what this branch is, who writes it
observations/YYYY-MM-DD.ndjson  one file per UTC day; runs append
station-health.json             the derived record — schema v1, unchanged
streaks.json                    {"<id>": {"o":"bad","c":"soft","n":3,"first":"…","last":"…"}}
metrics.json                    latest metrics
metrics-history.ndjson          one metrics row per derive run
plan.json                       the most recent probe plan
unpublished/<id>.json           snapshot of a bot-unpublished station's published row
actions/YYYY-MM-DD.json         audit trail of every decide run (phase 2)
```

**Why not `main`.** The old weekly sweep committed ~17 MB of regenerated
report artifacts into a protected branch. A direct push is rejected with
GH006 before any check can run, so the sweep had to open a PR — and that PR
was a 135k-line generated diff nobody merged. The record froze at 2026-06-15
on every facet, and `propose-fixes` (which reads it to demote dead streams)
froze with it. Health data is high-churn machine output; it does not belong
behind a review gate that exists to protect hand-written code.

**How it reaches the app.** The `web` job in `deploy.yml` overlays it:

```
npm run health:pull   # tools/pull-health-record.mjs: fetch health-data, write public/station-health.json
```

The step runs before `npm run build`, so Vite copies the record to `dist/`
and `build-station-pages` reads the live verdicts when it keeps stations with
a dead stream out of hubs, related links and the indexed sitemap. (Until #687
the overlay ran after the build, and the station pages read a copy committed
in June.) `actions/checkout` does a shallow single-ref checkout, so the
explicit fetch is required. The step is never fatal: if the fetch fails the
site is built without a record, the tracker shows its loading error and
every station counts as eligible.

Observations older than 90 days are deleted by `derive-health` once the
streaks that depend on them are persisted.

## The loop closes: decide + act (phase 2)

Measurement alone changes nothing users see. Phase 2 turns the streaks into
catalog changes, once a day at 06:00 UTC (`catalog-actions.yml`), an hour
after the probe.

### Lifecycle fields (YAML only)

A bot unpublish rewrites the station's block in `data/stations.yaml`:

```yaml
  status: broken
  brokenSince: 2026-09-06          # day of the action
  brokenFrom: stream-only          # status restored on recovery
  brokenBy: station-probe          # marks the row as bot-managed
  brokenReason: "HTTP 404 ×3 · 2026-09-04→2026-09-06"
```

None of these reach `stations.json` (`broken` rows are not published). A
republish restores `status: <brokenFrom>` and removes the four fields. The
bot only ever touches rows carrying `brokenBy: station-probe` — a curator
who sets `status: broken` by hand, or removes `brokenBy`, owns that row.

### clear-logo (phase 3)

A dead favicon is not a dead station, so the action is a field edit, not a
status flip. The actuator removes `favicon`, `faviconSource`,
`faviconSourceType`, `faviconSourceUrl`, `faviconLicense` and `faviconOk` from
the YAML row and writes

```yaml
  faviconBlocked: true            # build-catalog: never fall back to the RB copy
  faviconBlockedBy: station-probe
  faviconBlockedReason: "HTTP 404 ×3 · 2026-09-04→2026-09-06"
```

and drops every favicon field (variants included) from the published JSON
row, so the app shows its placeholder instead of a broken image. Hard
failures only — a 403 from a CDN that dislikes the runner is what a soft
logo failure looks like, and there is no second vantage for images. A
curator replaces the logo by setting a new `favicon` and removing
`faviconBlocked`; the vision routine (issue #685, judgement half) is meant
to do that with a budget.

### upgrade-logo (rule 8b, #701)

About 1,500 published favicons are plain-`http` listings. The app's CSP
(`img-src https:`) never shows them, and most answer over https. For every
published station whose latest logo verdict is `http`, `decide-actions`
fetches the https twin (bounded by `--max-logo`, default 300, concurrency 8;
`--no-logo-upgrade` turns it off). If the twin loads and decodes, the action
is `upgrade-logo` (automatic for the long tail, proposed for review on the
curated tier or a highlighted row). The actuator sets `favicon:` to the https
URL in the YAML row (inserting it when the URL came from Radio Browser, since
local YAML wins on the next build), replaces `favicon` in the published JSON
row, and gives the matched rows in `public/stations-ios-local.json` the same
favicon (that builder drops http URLs, and `check-catalog` requires matched
rows to carry the curated favicon). Provenance fields stay: it is the same
image on the same host. The actuator refuses a row whose published favicon is
no longer the http URL the twin came from.

Upgrades have their own cap (`caps.upgrade`, 200/day) because sharing the
200-a-day stream cap would starve them behind any unpublish backlog. The logo
circuit breaker does not apply to them: a twin that loaded this run is
positive evidence. Rule 1 still applies. Rule 8 never clears an `http` logo,
even on a stale hard streak (rows written before 2026-09-26 classed `http` as
hard).

### fill-logo and replace-logo (rules 9 and 9b)

Rules 8 and 8b only remove or repair logos; nothing added one, so logo
coverage sat at 40 % from September to November 2026 while the loop cleared
about 150 dead logos a day. Rule 9 is the adding half. `decide-actions` runs
three steps for published stations whose logo verdict is `missing`, and
(rule 9b, `--no-logo-replace` turns it off) for those whose logo is weak:
`poor`, `third-party` or `generic`, shown from a remote https URL:

1. **Find** (free) — fetch the station's own homepage and read, in order of
   trust: the icons it declares (web-manifest icons, `apple-touch-icon`,
   large or vector `rel=icon` — one tier, the largest first whatever its
   kind, so a 512 px manifest icon beats a 180 px touch icon), then the logo
   image in the page header linked to the front page
   (`tools/lib/logo-context.mjs`), then JSON-LD `logo` and `og:image`
   (`tools/lib/logo-fill.mjs`). An image with "logo" only in its file name is
   never a candidate: on rockantenne.de those are other channels' tiles.
   Aggregator and social homepages are skipped.
   Never-tried stations are searched before 30-day retries, and retries go
   oldest attempt first.
2. **Guard** (free) — the image must load with the app as Referer, decode,
   be at least 120 px (`og:image` / JSON-LD also near-square), be visible on
   the dark theme, be the same picture the site's own page gets (hotlink
   protection), and grade `ok` under the probe's own `classifyLogo`
   (`tools/lib/logo-fill-fetch.mjs`). A picture shared by three unrelated
   sites is a platform default and is dropped and remembered. Every
   picture that passes is kept (up to five, the same picture once), not
   just the first: on amorfm.eu the declared app icon is a bare "A" and the
   full logo is the page's share image, and no fixed order gets that right.
   For a weak logo the current picture is inspected too, and the same
   picture at less than 1.5 times its size is not offered.
3. **Judge** — the survivors are queued per station on
   `health-data/logo-fill/candidates.json` (`options`, and `current` for a
   weak logo). A scheduled Claude session (runbook:
   `docs/logo-fill-judge.md`) lays them out one station a row
   (`tools/logo-fill-judge.mjs sheets`), and two judges, independently,
   each name a tile, "keep" or "none". `… record` compares them
   (`mergePicks`): the same tile from both is a `yes` with that picture, no
   tile from either a `no`, anything else `unsure`, listed in
   `logo-fill/disagreements.json` for a person to skim. The next morning's
   `decide-actions` settles the queue (`tools/lib/logo-fill-queue.mjs`):
   only `yes` acts. No API key and no model call from CI. A tile both
   judges flag `generic` teaches the platform-default filter that picture.
   The judges only choose among pictures the guards passed, so they cannot
   name a URL of their own or pick one that is too small.

A `yes` becomes `fill-logo`: automatic for the long tail, a review proposal
for curated and highlighted stations. The actuator writes `favicon`,
`faviconSource: broadcaster-site`, `faviconSourceType: cdn`,
`faviconSourceUrl` (the homepage) and `faviconLicense: broadcaster-implicit`,
removes the `faviconBlocked*` trio, and gives matched iOS-local rows the same
favicon. It refuses a station that has a favicon by now: a fill never
replaces a logo, so the worst outcome is the placeholder it started with.

For a station with a weak logo the `yes` becomes `replace-logo` instead,
with the same routing, cap and provenance. It carries the logo the judges
compared against (`favicon`) and is refused when the catalog shows any other
logo by then (curated since, cleared, upgraded), or when the record no
longer grades the station's logo weak.

Budget and memory: `--max-fill` homepages a run (default 600; stations whose
stream plays before those whose stream fails, then most-played, then
curated), and no homepage is started after ten minutes of searching — what
is left waits for the next run. `caps.fill` = 300 automatic fills and
replacements a day, own cap like 8b. The numbers are sized to work through
the roughly 6,000 stations with a weak or missing logo, a working stream and
a homepage of their own in about two weeks (December 2026); they can come
down again once the backlog is gone. `health-data/logo-fill/attempts.json` remembers who was tried and what
came of it — a station is not asked again for 30 days — and
`generic-hashes.json` the pictures learned to be platform defaults. The
finder pauses while 900 candidates await a verdict; an unjudged candidate
expires after 21 days. If the judging session stops running, the queue
fills, the finder pauses, and nothing else in the loop changes. Rule 1
applies; the logo breaker does not (the image loaded this run).

How to tell it works (all on `/dashboard`): the **Good logos** trend
(share of published stations with an `ok` logo), **Logo added or improved** in "Fixed
automatically", and the survival line under "Logo issues" — of the fills that
landed in the last 30 days, how many the probe still grades `ok`
(`dashboard.json` → `logoFill`), plus how many candidates wait for the judge
and since when. The weekly digest carries
`Logo coverage (ok ÷ published)` with its 7-day delta and `logos added n`.

Rehearse the whole cycle on a copy of `health-data` (nothing is pushed):

```bash
git worktree add --detach /tmp/hd origin/health-data
node tools/decide-actions.mjs --data /tmp/hd --out /tmp/a1.json --no-edge --no-rb --no-logo-upgrade   # queues candidates
node tools/logo-fill-judge.mjs sheets --data /tmp/hd --out /tmp/judge                                 # then judge + record
node tools/decide-actions.mjs --data /tmp/hd --out /tmp/a2.json --no-edge --no-rb --no-logo-upgrade --max-fill 0
```

### Snapshots

31,427 of 31,461 publishable rows are Radio Browser-bound, so a republish
cannot rebuild the row without RB. `apply-actions` therefore saves the
published JSON row to `health-data/unpublished/<id>.json` when it
unpublishes, and re-inserts exactly that row when it republishes. Bot-
unpublished stations stay in the daily plan (`plan.json.extra`) so recovery
is observed, not assumed.

### Policy (`tools/lib/health-policy.mjs`)

| # | Evidence | Long tail | Curated tier |
|---|---|---|---|
| 1 | **Circuit breaker**: bad share of today's stream verdicts > 15 %, or *fresh* candidates (streaks that crossed their threshold within the last 3 probe days) > 2 % of published — a spike holds it for three days, the older backlog never trips it and drains at the cap | no auto actions this run | same |
| 2 | `bad` · `hard` · ≥ 3 distinct days | unpublish, automatic | proposal for review |
| 3 | `bad` · `soft` · ≥ 5 distinct days | ask the Worker edge (`/api/admin/probe`); edge `bad` → unpublish; edge `ok` → skipped | proposal for review, edge answer attached |
| 4 | fold canonical (variants collapse into the row) | skipped and named in the digest — no status flip passes `check-catalog`; re-point the fold first | same |
| 4b | `highlights.yaml` entry | routed to review | — |
| 5 | `brokenBy: station-probe` and `ok` · ≥ 3 days | republish, automatic | republish, automatic |
| 6 | RB has a different https URL that probes `ok` | swap URL instead of unpublishing | proposal for review |
| 7 | cap: 200 automatic actions per run, worst first | overflow waits | — |
| 8 | `logo` · `bad` · `hard` · ≥ 3 distinct days (phase 3) — never for `missing` or `http`; a non-structural logo failure share > 15 % (missing / http excluded) skips every logo action (`logo-circuit-breaker`) | clear-logo, automatic | proposal for review |
| 8b | latest `logo` verdict `http` and the https twin loads and decodes when `decide-actions` probes it (#701) — own cap of 200, the logo breaker does not apply | upgrade-logo, automatic | proposal for review |
| 9 | latest `logo` verdict `missing`, a picture found on the station's own homepage passes every guard, and both judges of the judging session pick it — own cap of 100, the logo breaker does not apply | fill-logo, automatic | proposal for review |
| 9b | latest `logo` verdict `poor`, `third-party` or `generic`, the catalog still shows the logo the judges saw, and both pick the same picture from the station's own homepage over it — shares rule 9's cap | replace-logo, automatic | proposal for review |

Curated tier = `working` / `icy-only` / `featured: true` / referenced from
`data/highlights.yaml`. Every edge answer is appended to the observation log
as a `v: "edge"` row, so second opinions are history too.

### Two PRs, two labels

- **`catalog-actions`** — long-tail actions. Opened by the `rrradio-bot`
  GitHub App (PRs from the default `GITHUB_TOKEN` never receive checks) and
  merged automatically once `web` / `worker` / `catalog` / `e2e` pass.
  `apply-actions` runs `check-catalog` before the PR exists, so it is green
  by construction.
- **`catalog-review`** — curated-tier proposals, materialised as a diff so
  the review is a normal PR review. Never auto-merged; not opened while one
  is already open. What to do with one: open the stream in the app, read the
  edge answer and the RB record in the body, then merge (accept), edit the
  YAML on the branch (e.g. a hand-found replacement URL), or close (keep as
  is — the proposal returns only if the evidence persists).

### Dry run and override

`gh workflow run catalog-actions.yml -f dry_run=true` decides and plans
without opening or pushing anything; both would-be PR bodies land in the
job summary. Locally: `npm run decide-actions -- --data <health-data checkout> --no-edge --no-rb`
then `npm run apply-actions -- --actions actions.json --data <dir> --mode auto --dry-run`.

## CI wiring

`station-probe.yml` — daily 05:00 UTC, plus `workflow_dispatch` with `shards`
and `full` inputs. Four jobs, `concurrency: station-probe` (serial, never
cancelled — the merge job appends to a branch):

| Job | Budget | What it does |
|---|---|---|
| `plan` | 10 min | `plan-probe --out plan.json --shards N [--full]`; uploads `plan.json`; emits the `[0…N-1]` matrix |
| `probe` | 25 min per shard | matrix, `fail-fast: false`, `continue-on-error`; `health-probe --plan plan.json --shard i --observations obs-i.ndjson --no-record --concurrency 24 --quiet`; uploads its rows with `if: always()`; then `check-homepages --plan plan.json --shard i --observations obs-hp-i.ndjson --no-record --concurrency 6 --budget 600` (non-fatal, own 13 min step timeout) and uploads those rows as `obs-hp-i` |
| `merge` | 20 min | `if: always()`; appends every `obs-*.ndjson` into `health-data/observations/<day>.ndjson`, runs `logo-status` / `check-duplicates` (and `check-drift` on Mondays) non-fatally, runs `derive-health`, commits + pushes `health-data` with a rebase-retry |
| `digest` | 15 min | Mondays and on dispatch: `health-digest --data health-data --out body.md`, upserts one issue labelled `catalog-quality`, closes the legacy `catalog-watch` issue |

Notes on the shape, because each part is load-bearing:

- **Bad stations are data, never a job failure.** The workflow never passes
  `--strict`. Only `plan` failing (couldn't decide what to probe) or `merge`
  failing (couldn't persist what we measured) means the tooling broke, and
  only that upserts the `workflow-failure` issue. `probe` is
  `continue-on-error` so a slow or crashed shard is not a red run — and its
  upload is `if: always()` so half a shard of rows still lands.
- **The merge job seeds `public/station-health.json` from `health-data`
  before running the cheap facet writers**, so `logo-status` and
  `check-duplicates` merge into the current record rather than writing one
  that holds only their own facet.
- **The merge job never commits to `main`'s tree.** It checks `main` out for
  the tooling and `health-data` into `health-data/`, and every write goes to
  the latter. On the very first run the branch doesn't exist yet, so the job
  bootstraps it as an orphan with a README.
- **Node comes from `.nvmrc`** in every job (the hardcoded Node 22 pin broke
  `npm ci` for five weeks after the lockfile moved to npm 11).

`catalog-watch.yml` is now "Catalog refresh (manual)": dispatch-only, RB
refresh + duplicates + candidates + backlog + auto-curate. It no longer
probes, checks drift, refreshes logo status, or commits any health artifact.

`check-homepages` runs in every probe shard, on the same targets as the
stream probe, so the homepage facet has the stream's tiering (curated + hot
set daily, long tail weekly) instead of a full 18.5k-URL sweep. It stays
polite: one probe per unique URL, a `HEAD` first and a `GET` only when the
HEAD is not a clean 2xx (many servers 403/405 a HEAD, so a non-2xx HEAD is
never a verdict), never two requests in flight to the same host, 6 lanes
per shard, retries only for 5xx / network / 429. `--budget 600` stops it
starting new probes after 10 minutes; unreached stations keep their last
verdict. The homepage step runs after the stream rows are uploaded, so it
can never cost them. Run without `--plan` it is still the local curation
tool: country or full sweeps, a gitignored cache, and a direct write to the
record.

`catalog-actions.yml` (daily 06:00 UTC + dispatch with `dry_run`) is the
act half: App token → `decide-actions` → `apply-actions --mode auto` → PR
labelled `catalog-actions` with auto-merge → `apply-actions --mode review` →
PR labelled `catalog-review`. Snapshots and the actions audit trail go to
`health-data` in one commit at the end. Scheduled failures upsert the same
`workflow-failure` issue pattern.

## Reading it

- **Station tracker → Health tab** (`/station-tracker.html`): per-facet
  freshness strip (fresh < 8 days, stale < 30, dead ≥ 30 / never), summary
  verdict counts, filterable per-station facet-pill table, worst-first sort.
  It reads `/station-health.json` — which the deploy job overlays from
  `health-data`, so the tab is at most a day stale without the tracker
  knowing anything about the branch.
- **The weekly digest issue** (label `catalog-quality`): what changed and
  what is worth acting on, rather than the full record.
- Anything else (scripts, agents) should read `station-health.json` rather
  than re-deriving health from the individual report files.

## Invariants

- Only `tools/lib/health-record.mjs` writes the file. No other code touches
  it directly — that's what keeps the transition semantics and line-per-station
  serialisation consistent. `derive-health` is no exception: it turns
  observation rows into facet verdicts and then goes through `applyFacet`
  like every other writer.
- Observation rows are append-only. A run adds rows; it never edits or
  deletes another run's (only the 90-day rollup deletes, and only whole
  files whose streaks are already persisted).
- A facet writer reports a verdict for every station *in its scope*, `na`
  included; it never deletes facets outside its scope.
- Details must be stable strings (no track titles, no timestamps, no counts
  that wobble per probe).
- Verdict vocabulary is closed: `ok | warn | bad | na`. New quality
  dimensions are new facets, not new verdicts.

## Station dashboard: `/dashboard`

<https://rrradio.org/dashboard> is the one page for station quality: how
healthy the catalog is, and what to fix next. It is public. (The older
`/dashboard` is a different page: the token-gated listener statistics, see
[operations](operations.md#admin-dashboard).) It reads top to bottom:

- **Top nav**: the app's own (wordmark, Browse / Favorites / Library on
  desktop, iOS app, Ko-fi, theme). The sections are links into the app
  (`/`, `/?tab=fav`, `/?tab=library`). The dashboard itself is a small chart
  icon, lit on this page; the same icon sits in the app's nav as
  `#dashboard-link`, `hidden` until the dashboard is announced there. Under
  the nav is the page's section nav (Listeners, Health, Stations), centred,
  which marks the section in view. Both stay pinned. The filter bar sits under
  them and is pinned too on desktop (not on phones), and the table head pins
  under whatever is pinned.
- **Listeners**: plays (web and iOS), web visits and stations played over the
  last 7 days, plays over the last 30 days (a second request to the same
  endpoint), and iOS downloads once known. The same figures as the iOS app's
  stats screen, read live from the stats Worker (`/api/public/dashboard`);
  site-wide, not narrowed by the filters. Dashes when the Worker is unreachable.
  Beside the figures on desktop: plays per day (web and iOS stacked). Under
  them: the ten most-played stations (picking one searches the table for it)
  beside **Where listeners are**: listener countries from the same Worker
  answer, each bar split into web visits and iOS plays, with the number of
  catalog stations from that country and their share playing. Picking one
  scopes the page to that country's stations. If the Worker does not answer,
  the build's own unsplit 30-day list stands in. Below those, once the Worker
  has Apple's sales reports (`app_store` in its answer, see `worker/README.md`):
  **iOS app downloads per day** (total downloads, that is first-time downloads
  and redownloads, over the last 30 days; the split and the updates are in the
  note and on hover) beside **iOS app downloads by country** (App Store
  country, all stored days; picking one scopes the page like the listener
  countries). Both are drawn like the plays charts, first-time downloads and
  redownloads as the two parts of each bar. The iOS downloads figure is the
  same total, with the earliest day on record ("since …"): Apple keeps daily
  reports for a year, and the first backfill takes about a day.
- **Station health**: stations playing; the share of the last 30 days' plays
  that went to a station whose stream works; and how many played stations have
  something to fix, with a button that opens them as a work list. Under the
  figures, **Quality by check**: stream, now playing, logo, homepage, side by
  side. Each has the share that passes, a meter, when the check last ran, and
  its weak and bad counts as buttons that list those stations. Under that, a
  folded **Trend and automatic fixes** block.
- **Stations**: one table, most played first, so a problem on a station people
  listen to comes before the same problem on one nobody plays. Tabs narrow it
  to Needs work / Stream / Now playing / Logo / Homepage / All, each with its
  count. Each row starts with the station's logo (initials when it has none
  or it fails to load). The Plays column shows the count and, for the
  most-played stations, the top listener countries. The four checks are one
  icon each (check, warning triangle, crossed circle, dash; the word is in the
  tooltip and written out on a phone), next to two features that are never a
  fault: Lyrics (there wherever artist and title arrive, since the app looks
  them up per track) and Program (the `program` facet: a fetcher that knows
  the schedule). A weak or missing logo shows its reason (3rd party, Too
  small, Missing, …) next to the icon. The Info column, right after the
  station, has a button that opens the app's station-info card (format,
  country, plays, then Stream / Site / App / Tracker links) and a direct link
  to the station's website. The station id links to the tracker.
- **Trend and automatic fixes**, folded away: failing streams, share playing
  and good logos over time, and what the catalog-actions loop changed.

Search, country and tier are the scope: the key figures and the quality rows
follow them. Everything else (a picked count, a tab, "Played only") only
narrows the table. All of it is URL params, so any view is a link, e.g.
`?issue=any&played=1` is the work list.

**Grades, not a score.** `src/health/score.ts` grades each station good /
weak / bad per check (now playing: api/icy good, silent/hls weak, none bad); a
check that doesn't apply or hasn't run is left out. The checks are never
blended into one number.

**Plays.** The stats Worker's `GET /api/public/station-plays?days=30`
(`worker/src/station-plays.ts`) returns every `play:` path of the window with
its count and, for the 25 most played, listener countries (one path-filtered
GoatCounter `/stats/locations` call each; countries with fewer than three
listeners on a station are left out; cached for an hour). The artifact build
calls it and joins by station name, the only key the Worker has
(`joinPlays`): a name shared by several catalog entries splits its plays
evenly, and plays on names that match nothing are counted as `unmatched`.
While the route is unreachable the build falls back to `top-stations` (50
stations, no per-station countries, `capped`); with neither, `plays` is null
and the page says so.

**Artifact.** `tools/build-health-dashboard.mjs` (`npm run health-dashboard
-- --data health-data`) joins `stations.json` with the record, streaks, plan
tiers and metrics history into `dashboard.json` — one array row per station
under a `cols` header (`tools/lib/health-dashboard.mjs`, `COLS`; the last
columns are the station's plays and its `program` verdict), a `plays` block (window, totals, site-wide
listener countries, per-station listener countries by id), plus
`automation` (per-day action counts from `actions/<day>.json`), ~4.7 MB
raw / ~0.7 MB gzipped. No favicon URLs (they were 1.8 MB alone); the station
page carries the image. The merge job of `station-probe.yml` builds it after
`derive-health` and commits it onto `health-data` with the rest; `catalog-actions.yml` rebuilds
it after its run so "Fixed automatically" includes the same morning.

A 3rd-party logo (hosted by a directory, not the station) is never worded
"weak": it is labelled "3rd party" in the table and has a count of its own in
the Logo row of the quality panel, though it still grades `warn`.

**Station details.** The same build writes `dashboard-stations.json` next to
the artifact: logo, website, stream address, codec and bitrate by station id
(`DETAIL_COLS`, append-only; a plain-http logo is left out), one station per
line, ~5.4 MB raw / ~1.2 MB gzipped. The page fetches it after it has drawn,
so it never delays the figures; until then rows show initials and no website
link. `deploy.yml` overlays it as `dist/catalog-health-stations.json`; the
page's CSP allows `img-src https:` for the logos, as the app's does.

**Freshness without a deploy.** The page fetches the artifact from
`raw.githubusercontent.com/…/health-data/dashboard.json` first (CORS `*`,
gzip, 5-minute cache), so it shows the morning's probe as soon as the branch
commit lands. `deploy.yml` overlays the same file into `dist/catalog-health.json`
as the same-origin fallback. Locally: `npm run health-dashboard -- --data
<health-data checkout> --out public/catalog-health.json` (gitignored) feeds
`npm run dev` at <http://localhost:5173/dashboard>.

**Page.** `dashboard.html` (the old address `/catalog-health` redirects) + `src/health/` (`model.ts` parse, `score.ts`
grades, `filters.ts` filter / sort / URL state, `aggregate.ts` play figures,
all unit-tested; `main.ts` boot and rendering; `ui.ts`, `charts.ts` and
`icons.ts` DOM pieces; `theme.ts` shares the app's `rrradio.theme` key; `health.css` layout
only). It looks like the rest of rrradio.org: `health.css` points SteinerDesign's
role tokens at the app's palette (`src/style.css`), loads IBM Plex from
`src/fonts.css`, and adds the app's cards, pill controls and mono-caps
labels. SteinerDesign, vendored at `public/vendor/steinerdesign/` (tag in its
`VERSION`), still supplies the reset and the control and table mechanics.
Strict CSP: no inline script or style,
everything self-hosted (`style-src`/`font-src 'self'`), `connect-src` limited
to self + raw.githubusercontent.com. Grades are always a dot plus a word,
never colour alone.
