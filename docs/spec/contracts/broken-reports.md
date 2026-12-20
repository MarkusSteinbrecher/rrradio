# Broken-Station Reports Contract

```yaml
status: review
platforms: [web, ios, android]
reconciled-against: d241aa9
```

## Purpose

Pins the cross-platform protocol for reporting a broken station and learning
what happened to the report. A user reports a station with a **category** and
optional **comment**, receives an anonymous **receipt id**, and is later
informed — via app polling — when the report is resolved. No account, no
reporter identity: the receipt token, held only by the reporting device, is
the entire relationship.

Who must honor it: every platform that ships the report sheet or receipt
polling, the `stats.rrradio.org` Worker (`worker/src/reports.ts`), and the
triage automation (issue-close Action, P2 prober/upserter). Defined by
[#507](https://github.com/MarkusSteinbrecher/rrradio/issues/507); the iOS
report-sheet UX is defined by the companion `rrradio-ios#77` and ships the
sheet, receipt store, polling, and resolved toast.

## Definition

### Report lifecycle (state machine)

```
received ──(probe fail | report threshold)──▶ confirmed   (threshold 1: every report)
received ─────────(issue closed / admin)──────▶ resolved
confirmed ────────(issue closed / admin)──────▶ resolved
```

- `received → confirmed` is driven by the P2 triage cron (see Triage
  automation); `→ resolved` by the issue-close Action or a manual admin call.
- The P3 fix agent (see Fix automation) turns a confirmed `broken-station`
  issue into the catalog-fix PR whose merge closes the issue → resolution.
- `resolved` is terminal and carries exactly one `resolution`:
  `fixed | removed | not-reproducible`.
- Nothing un-resolves a report. A still-broken station is a *new* report.

### `POST /api/public/report-broken` (extended, backward-compatible)

Request body (JSON, ≤4096 bytes; pre-#507 fields unchanged):

- `stationId` (required), `stationName`, `streamHost`, `platform`,
  `appVersion`, `reason`, `source` — as before.
- `category` — one of `no-audio | interruptions | wrong-station | wrong-logo |
  wrong-info | other`. Absent → stored as `no-audio`: only web builds from
  before October 2026 omit it, and their one button meant "this station does
  not play" (#823). Unrecognized → stored as `unspecified`.
- `comment` — optional plain text, ≤500 chars. Control characters (except
  newline) are stripped on ingest; rendering surfaces escape at the output
  edge. Never forwarded to analytics.

- `reportId` — optional: the receipt id of a report this device already sent
  for the same station. See *Follow-ups* below. Old clients never send it.

Response: `202` with `{ "ok": true, "reportId": "<token>" }`. The token is a
crypto-random UUID minted by the Worker. Clients built before receipts MUST
tolerate the extra field; clients built after MUST tolerate a missing
`reportId` (degraded mode — report recorded, no receipt).

### Follow-ups (one open report per station per device)

A device holds at most one open report per station. Reporting the same station
again while that report is open **adds to it**: the client sends the open
report's receipt id as `reportId`, with the new `category` and `comment`.

- The Worker stores the follow-up as its own row (`parent_id` = the report's
  id), so nothing already sent is replaced and triage still aggregates by
  `(station, category)`. The response is
  `202 { "ok": true, "reportId": "<the same id>", "followUp": true }`.
- The device keeps **one** receipt. It records the follow-up's category,
  comment and time on that receipt (local only) and shows one row.
- A follow-up is accepted only when `reportId` is the id of a report's first
  row, for the same `stationId`, and at least one of its rows is not resolved.
  In every other case (unknown or malformed id, another station, a closed
  report, a Worker without this feature) the request is stored as a **new**
  report and the response carries a different `reportId`, without `followUp`.
  The client then stores that as a new receipt.
- A report holds at most 10 rows; past that the Worker answers `409` and the
  client shows the failure path. A follow-up that cannot be stored answers
  `502` (there is no receipt-less fallback: the user's words must not look
  sent).
- A follow-up is not a new report: no analytics event, and in triage the same
  report counts once per category however many follow-ups it has there.
- `report-status` answers for the whole report: open while any row is open
  (`confirmed` if one of the open rows is), `resolved` once every row is, with
  the best outcome (`fixed`, then `removed`, then `not-reproducible`) and the
  latest `resolvedAt`.

### `GET /api/public/report-status?ids=a,b,c`

- `ids`: comma-separated receipt tokens, ≤50 per call; malformed ids are
  ignored.
- Response `200`: `{ "reports": [{ "id", "status", "resolution"?,
  "resolvedAt"? }] }` — `resolution`/`resolvedAt` only when resolved.
- Unknown ids are **omitted**; the client treats an omitted id as expired and
  drops the receipt locally.

### `POST /api/admin/resolve-reports` (Bearer `ADMIN_TOKEN`)

Body: `{ "resolution": "fixed|removed|not-reproducible" }` plus at least one
selector — `reportIds` (≤100), `stationId` (optionally scoped by `category`),
`githubIssue`. Selectors OR-combine; already-resolved rows are never touched.
Response: `{ "ok": true, "resolved": <n> }`.

### `POST /api/admin/triage-reports` (Bearer `ADMIN_TOKEN`)

Applies one station's automated-triage outcome. Body:
`{ "stationId", "confirmCategories"?: [...], "githubIssue"?: <int> }` — at least
one of `confirmCategories` / `githubIssue` required. `confirmCategories` flips
that station's matching `received` rows to `confirmed`; `githubIssue` stamps the
issue number on all the station's non-resolved rows. Idempotent (confirm only
touches `received`). Response: `{ "ok": true, "confirmed": <n>, "linked": <n> }`.

### Triage automation

- **Confirmation (P2 cron, every three hours — `.github/workflows/triage-reports.yml` →
  `tools/triage-reports.mjs`):** reads non-resolved reports, aggregates by
  `(station, category)`, and probes the catalog stream (`no-audio`,
  `interruptions`) or favicon (`wrong-logo`). A category is confirmed when the
  probe **fails** (stream unreachable / non-audio / favicon 404 or timeout) **or**
  the independent-report count reaches the threshold. The threshold defaults
  to **1**, so every report is confirmed, gets an issue and reaches the fix
  agent; `confirmed` then means "an issue exists and someone will look", not
  "verified broken". Raising `REPORT_THRESHOLD` brings back the hold: reports
  the probe cannot confirm wait in the digest until that many agree (the answer
  to fake reports, should they appear). Non-probe-able categories
  (`wrong-station`, `wrong-info`, `other`, `unspecified`) are threshold-only.
- **Issue upsert:** confirmed categories upsert **one** `broken-station` issue
  per station (matched by the body marker `<!-- rrradio:station-id=<id> -->`),
  labeled `broken-station` + each confirmed category, body carrying per-category
  counts, probe evidence, and reporter comments verbatim. User comment text is
  neutralized so it cannot forge the marker. The issue number is written back via
  `triage-reports`.
- **Resolution:** closing a `broken-station` issue triggers
  `.github/workflows/resolve-reports.yml`, which calls `resolve-reports`.
  Resolution = `resolved:fixed | resolved:removed | resolved:not-reproducible`
  label when present, else GitHub's close reason (completed → `fixed`,
  not planned → `not-reproducible`). The station id comes from the body marker.

### Fix automation (P3)

- **Fix agent (P3 — `.github/workflows/propose-fixes.yml` →
  `tools/propose-station-fix.mjs`, run as soon as the P2 workflow finishes,
  with a daily cron as the safety net):** reads the open `broken-station`
  issues (the confirmed work queue), parses the station-id marker + category
  labels, and gives each issue **one proposal**:
  - `no-audio` / `interruptions` → re-probe the stream; if dead, find a working
    **https** replacement (http→https upgrade, then Radio Browser by
    `stationuuid`, then exact name) and swap `streamUrl` (+ codec/bitrate); if
    none plays, propose `status: broken` (drops it from the published catalog).
    A stream another catalog station already uses is never a replacement: the
    name search also hits sibling stations (a regional or sister channel).
  - `wrong-logo` → probe the favicon; if 404/error, clear it so the app falls
    back to a monogram.
  - `wrong-station` / `wrong-info` → when Radio Browser disagrees on the
    country, correct it.
- **One proposal per issue:**
  - a catalog change → a **fix PR** titled `Report: <station> — <action>`;
  - the station works in every check → a comment proposing **close as not
    reproducible**;
  - findings automation cannot judge (favicon still loads, ambiguous name/tags,
    free-form `other`, a station missing from the catalog) → a comment that
    lists the findings and asks the approver to decide.

  The comment is posted once per issue (marked `<!-- rrradio:fix-bot -->`) and
  the issue gets the `awaiting-approval` label.
- **Notification:** the approver (`REPORT_APPROVER` repo variable, default the
  repo owner) is asked for review on the PR or @-mentioned at the start of the
  comment, so GitHub's own notification email carries the proposal and the
  link. No mail service of our own.
- **Approval:** merging the fix PR, or closing the issue. The open queue is
  `is:open label:broken-station-fix,awaiting-approval`.
- **Surgical patch:** both `data/stations.yaml` (source) and
  `public/stations.json` (the artifact deploys serve as-is, audit #65) are
  edited in place for a minimal diff — no full `npm run catalog` rebuild.
  `check-catalog` and `check-highlights` run before each PR is pushed; a
  change that fails them (removing a station featured in
  `data/highlights.yaml`) becomes a "your decision" comment instead of a PR.
- **CI on the fix PR:** GitHub starts no `pull_request` workflow for a PR
  opened with `GITHUB_TOKEN`, and `main` requires the CI checks, so the agent
  starts `deploy.yml` on the fix branch itself (`workflow_dispatch`, needs
  `actions: write`). Each run also starts CI for any open fix PR that still
  has no check.
- **Resolution:** the PR is normal (ready to merge), labeled
  `broken-station-fix`, its body carries `Closes #<issue>`, and it is deduped
  one-per-station by the `bot/broken-fix/<id>` branch. Merging closes the
  issue → `resolve-reports.yml` resolves the linked reports. A removal PR puts
  `resolved:removed` on the issue so reporters see "removed". P3 needs no
  Worker secret — it acts off the GitHub issues, not D1.

### Client report flow

The user-facing half of the loop — report sheet, receipt, status line,
resolution notice. Stated as product behavior; each platform renders it in its
own chrome.

- **Entry:** a "report broken station" control in the now-playing details opens
  a report sheet for the current station.
- **Category:** the sheet lists the six categories as a single-select list, none
  preselected. The category is always an explicit user choice (never
  auto-classified). Send stays disabled until one is picked.
- **Comment:** an optional free-text field, plainly labeled as going to the
  maintainer, hard-capped at 500 chars as the user types. The comment is
  **required only for `other`** (it carries no signal otherwise); for that
  category Send stays disabled until the comment is non-empty. Leading/trailing
  whitespace is trimmed; an empty comment is omitted from the payload.
- **Send:** posts the report, then dismisses the sheet. Success and failure each
  surface once (success acknowledgement; failure offers the email fallback —
  see Failure & fallback). The category is sent; the comment, when present, is
  sent; neither the comment nor anything user-authored is written to the local
  diagnostics breadcrumb (only station id/name + category).
- **Open report for this station:** the sheet opens as an update. It shows what
  was sent (categories, comments, dates), offers the same category list and
  comment field, and sends a follow-up (see *Follow-ups*). Send stays disabled
  until there is something new: a category not sent before, or a comment. Once
  the report is closed (resolved or expired) the sheet is a new report again.
- **Receipt:** when the response carries a `reportId`, the device stores a local
  receipt — `{ id, stationId, stationName, category, comment?, followUps?,
  sentAt, status, resolution?, resolvedAt?, seen }` (`followUps` holds what was
  added later: `{ category, comment?, sentAt }` each) — initial `status = received`. A response without
  `reportId` is fire-and-forget: no receipt, no follow-up (degraded mode).
- **Status line:** the now-playing details show the latest receipt for that
  station and its current state — `received` ("we'll look into it"), `confirmed`
  ("fix in progress"), or `resolved` with the outcome wording
  (`fixed` / `removed` / `not-reproducible`).
- **Polling:** receipts are refreshed opportunistically on app foreground (not on
  a timer), batching all held ids into one `report-status` call. The merge
  accepts `{ "reports": [...] }` or a bare array; unknown ids (omitted from a
  well-formed response) are dropped as expired. Any non-2xx, offline, or
  decode failure is a silent no-op — the UI never blocks on the poll.
- **Resolution notice:** the first time polling finds a receipt newly
  `resolved`, a root-level toast floats above the bottom chrome with the station
  name and outcome. Tapping it — or letting it sit ~7s — marks the resolution
  seen and dismisses it for good; the seen flag survives restarts so the toast
  fires exactly once per resolution. A second resolution restarts its own
  countdown. The toast yields its slot to a station-removal-undo toast when both
  want it (an unseen resolution persists; undo does not).
- **Report retention (server):** the Worker deletes a report row, comment
  included, 90 days after it was resolved, and any row 12 months after it was
  sent (`purgeExpiredReports`, once a day from the cron). A deleted row reads
  as an unknown receipt, which clients treat as expired; both windows are
  longer than the client keeps a receipt.
- **Receipt retention (client):** receipts age out 90 days after sending;
  a resolved receipt that has been seen lingers 7 days past its resolution (so
  the status line can still show the outcome), then self-prunes.

## Detail

| Field | Type | Optional? | Meaning | Default |
|---|---|---|---|---|
| `category` | enum (6 values) | yes | user's classification of the breakage | `no-audio` when absent, `unspecified` when unknown |
| `comment` | string ≤500 | yes | user-authored free text, plain text only | `''` |
| `reportId` | UUID string | server-minted | anonymous receipt; sole link between device and report | — |
| `status` | `received \| confirmed \| resolved` | no | lifecycle state | `received` |
| `resolution` | `fixed \| removed \| not-reproducible` | only when resolved | what closed it | — |
| `resolvedAt` | ISO 8601 UTC | only when resolved | resolution timestamp | — |
| `github_issue` | int (server-side) | yes | linked triage issue | unset |
| Report threshold | int (server-side env) | no | independent reports to confirm a non-probe-failed category | 1 (`REPORT_THRESHOLD`) |
| Receipt store (client) | local list of `{ id, stationId, stationName, category, comment?, followUps?, sentAt, status, resolution?, resolvedAt?, seen }` | yes | what the device polls with + renders the status line/toast from | empty |
| Receipt age-out (client) | 90 days after `sentAt` | no | unconditional prune window | 90d |
| Resolved-receipt linger (client) | 7 days past `resolvedAt`, once seen | no | keeps the outcome visible briefly, then prunes | 7d |
| Ingest rate limit | 20 reports / IP / UTC day | no | enforced via daily-salted IP hash, purged next day | — |
| Status ids per call | int (server-side) | no | receipt ids the status endpoint reads per request; excess ignored | 50 (`STATUS_IDS_MAX`) |

## Examples

Request (new client):

```json
{
  "stationId": "builtin-fm4",
  "stationName": "FM4",
  "streamHost": "orffm4shoutcast.sf.apa.at",
  "platform": "ios",
  "appVersion": "1.2 (57)",
  "reason": "stream failed: HTTP 403",
  "source": "manual",
  "category": "no-audio",
  "comment": "Plays a second of audio, then silence."
}
```

Response: `{ "ok": true, "reportId": "7f0c2b9e-4a1d-4e7b-9c3a-2d8f5e6a1b0c" }`

Status poll `…/report-status?ids=7f0c2b9e-…,11111111-1111-4111-8111-111111111111`:

```json
{
  "reports": [
    {
      "id": "7f0c2b9e-4a1d-4e7b-9c3a-2d8f5e6a1b0c",
      "status": "resolved",
      "resolution": "fixed",
      "resolvedAt": "2026-06-14T09:12:33.000Z"
    }
  ]
}
```

(The second id is unknown → omitted → client expires that receipt.)

## Versioning & evolution

- `category` values are append-only; servers map unknown values to
  `unspecified`, so clients may ship new categories before the Worker knows
  them (they degrade to `unspecified`, never error).
- `status`/`resolution` values are append-only; clients MUST render unknown
  values as a neutral "in review" state rather than failing.
- Receipt ids carry no version; treat them as opaque tokens.
- P2 adds server-side transitions to `confirmed` (stream/favicon prober) and
  the issue upsert — no client-visible protocol change.

## Failure & fallback

| Condition | Behavior |
|---|---|
| POST non-2xx / network failure | Client surfaces failure once; iOS offers a `mailto:support@rrradio.org` fallback prefilled with the station name, id, stream URL, and playback state. |
| 429 (rate limited) | Client shows the generic failure path; no retry-storm. |
| D1 down, analytics up | `202 { ok: true }` without `reportId` — report counted, no receipt. Client skips storing a receipt. |
| D1 and analytics both down | `502`; client failure path. |
| Status poll fails / non-200 | Keep receipts, retry next poll window. Never block UI on the poll. |
| Receipt unknown (omitted from response) | Treat as expired; drop the receipt silently. |
| Issue closed without station marker or linked rows | Action still calls the endpoint; `resolved: 0` — harmless. |

## Platform obligations

**All platforms**

- Send `category` from an explicit user choice; never auto-classify.
- The comment field is optional, plainly labeled as going to the maintainer,
  and capped at 500 chars client-side.
- Store receipts locally only ([privacy contract](privacy-data-boundaries.md)
  rows 4 and 15); never attach them to any other request.
- Poll opportunistically (app foreground / stats-sheet open), not on a timer;
  batch all outstanding ids into one call (≤50 ids reach the server per call).
- On `resolved`, inform the user once (a toast showing the station name and the
  outcome — "fixed" / "removed" / "couldn't reproduce it"), mark it seen, then
  let the receipt self-prune.

**Web** — ships the client flow (#614): the "Report · Broken station" row in
the station-info popup opens a report sheet (six-category single-select, none
preselected; optional comment, required for `other`, capped at 500, trimmed and
omitted when empty). `reportId` is parsed into a `localStorage` receipt store
(`rrradio.brokenReports.receipts.v1`, same 90d / 7d retention). The receipt
poll runs on page load and when the tab becomes visible again (one batched
call, newest 50 ids; receipts over the cap are kept, not expired). The
station-info popup shows the per-station status line under the Report row
(iOS wording). A newly resolved receipt shows a one-shot toast with the
station name and outcome, and is marked seen as soon as it is shown. A failed
POST shows "Could not send" plus a `mailto:support@rrradio.org` link
prefilled with the station name, id, stream URL and playback state.
`src/brokenReports.ts` (store, merge, prune, wording) and
`src/reportBroken.ts` (POST/GET) are the integration points. No telemetry or
breadcrumb carries the comment.

**iOS** — ships the full flow per the *Client report flow* section: the
now-playing report sheet (six-category single-select + optional/`other`-required
comment), the on-foreground receipt poll, the per-station status line, and the
root resolved-toast. Receipts persist in `UserDefaults`. `BrokenStationReporter`
is the POST integration point; the comment is hard-capped client-side and never
enters the diagnostics breadcrumb.

**Android** — ships the full flow per the *Client report flow* section
(2026-07-02): a category report sheet (six-value single-select +
optional/`other`-required comment, capped at 500), `reportId` parsed into a
DataStore receipt store (`rrradio.broken-receipts.v1`), an on-foreground
batched status poll (`MainActivity.onStart`), the per-station status line in
the station-info details, a resolved notice via the root Snackbar (dismissal
marks seen; the seen flag persists), 90d/7d retention, and the `mailto:`
fallback on POST failure. With an open report for the station the sheet opens
as an update and sends the receipt id as `reportId` (follow-ups, #863).
`BrokenStationReporter` is the POST/GET integration
point; only the station id/name + category reach the local diagnostics
breadcrumb (never user-authored text). Receipts are excluded from the SAF
backup.

## Platform Matrix

| Behavior | Web | iOS | Android |
|---|---|---|---|
| POST a broken-station report | Supported | Reference | Supported |
| Category single-select in the report sheet | Supported | Reference | Supported |
| Optional comment (`other` requires it) | Supported | Reference | Supported |
| Store the `reportId` receipt locally | Supported (localStorage) | Reference | Supported (DataStore) |
| Add to an open report instead of sending a second one (follow-ups) | Supported (report popup; no sent-reports list, the status line covers the report) | Reference | Supported (report sheet opens as an update; sent-reports page) |
| Poll `report-status` on foreground | Supported (page load + tab visible) | Reference | Supported |
| Per-station status line (received/confirmed/resolved) | Supported (station-info popup) | Reference | Supported |
| Resolved notification (toast) | Supported (seen when shown) | Reference | Supported (root Snackbar; dismissal marks seen) |
| Email fallback on POST failure | Supported | Supported | Supported |

## Open questions

1. ~~Retention: when (if ever) are resolved/stale `broken_reports` rows purged?~~
   Resolved (#826): 90 days after resolution, 12 months after sending at the
   latest. See "Report retention (server)" above.
2. ~~Should `confirmed` be user-visible or collapsed into "in review"?~~
   Resolved: iOS renders `confirmed` explicitly as "fix in progress" in the
   per-station status line. The contract still permits other platforms to
   collapse it into a neutral "in review" state; revisit only if that
   divergence proves confusing.
3. The prober stops at stream connect + content-type (the fast, decisive
   signal); it does not yet read several seconds of audio bytes. Intermittent
   `interruptions` therefore confirm by threshold (every report, at the
   default of 1). Revisit if byte-level
   probing proves necessary.

## Reference

- Worker: `worker/src/reports.ts`, schema `worker/migrations/0001_broken_reports.sql`,
  routes wired in `worker/src/index.ts`, tests `worker/src/reports.test.ts`.
- iOS client: `rrradio/Diagnostics.swift` (`BrokenStationReporter` — POST +
  payload + `reportId` parse), `rrradio/Models/BrokenStationReports.swift`
  (`BrokenStationReportCategory`, `BrokenReportReceipt`,
  `BrokenReportReceiptStore` — persistence, polling, prune), the
  `BrokenStationReportSheet` + `reportBroken` in `rrradio/Views/NowPlayingView.swift`,
  the status line in the same file's details block, the root toast
  `rrradio/Views/BrokenReportResolvedToast.swift` (presented from
  `rrradio/Views/ContentView.swift`), and the foreground poll in
  `rrradio/App.swift`.
- Triage cron (P2): `tools/triage-reports.mjs` (+ `tools/triage-reports.test.mjs`),
  `.github/workflows/triage-reports.yml`; reuses `tools/playable-check.mjs`'s
  `lenientProbe` for the stream probe.
- Fix agent (P3): `tools/propose-station-fix.mjs` (+ `tools/propose-station-fix.test.mjs`),
  `.github/workflows/propose-fixes.yml`; surgical-edit helpers
  `tools/lib/yaml-station-edit.mjs` + `tools/lib/catalog-json-patch.mjs`
  (each with a `.test.mjs`); reuses `lenientProbe`, `tools/rb-client.mjs`, and
  `tools/triage-reports.mjs`'s shared probe helpers.
- Resolution Action: `.github/workflows/resolve-reports.yml`.
- Privacy rows: [privacy-data-boundaries.md](privacy-data-boundaries.md) rows 4, 15.
- Pipeline definition: [#507](https://github.com/MarkusSteinbrecher/rrradio/issues/507).

## Known deviations

- iOS now ships the full client loop (sheet → receipt → poll → resolved toast),
  so the protocol is exercised end-to-end against the live server pipeline
  (ingest → confirm → issue → resolve). Web ships the same loop (#614), and
  so does Android (category sheet and receipts since 2026-07-02, follow-ups
  since the 2026-11-28 rebuild: `openReceiptForStation` in `BrokenReports.kt`,
  `reportId` sent from `RrradioViewModel`).
- **Web marks a resolution seen when the toast is shown**, not on tap or after
  ~7 s on screen. It reuses the shared ~4 s toast (no tap target), so a
  resolution the user looked away from is not shown again.
- **iOS does not chunk the status poll to the 50-id server cap:** it sends every
  held receipt id in one `report-status` call. A device holding >50 live
  receipts would have the overflow ignored by the server and then dropped
  client-side as "expired" on that poll. In practice the 90-day age-out and the
  20-reports/day ingest cap keep the held count far below 50, so this is latent,
  not user-visible. No audit filed yet.
- **P3 metadata fixes are narrow:** only a `country` disagreement with Radio
  Browser is auto-corrected. Name/tags corrections, and re-sourcing a *new*
  logo (vs. clearing a dead one), are left to a research comment + the
  `curate-stations`/`curate-logos` skills — they lack a confident automated
  signal. `wrong-station`/`wrong-info` that manifest as a dead stream are fixed
  via the stream path.
- **P3 patches the artifact surgically, not by rebuild:** a `name` change would
  leave the derived `shortName` in `stations.json` stale until the next
  catalog-watch rebuild — which is why P3 does not auto-edit `name`.
