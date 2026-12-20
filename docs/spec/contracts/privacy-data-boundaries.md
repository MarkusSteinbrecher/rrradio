# Privacy & Data Boundaries Contract

```yaml
status: review
platforms: [web, ios, android]
reconciled-against: d241aa9
```

## Purpose

This contract pins the cross-platform privacy invariant: **rrradio is an
accountless radio player with no analytics SDK and no per-user telemetry.** Library data is private and local by
default. Every byte that leaves the device is enumerated here, with what is sent,
to which endpoint, when, whether the user opted in, and the retention intent.

Who must honor it:

- Every platform (web, iOS, Android) that opens a network connection.
- Anyone adding a new outbound call — it is not shipped until it appears in the
  matrix below or is explicitly justified against the contract rules.
- The App Store / Play Store privacy-label authors: the matrix is the source
  of truth for the declared data flows.

It does **not** restate catalog/curation rules (see
[`../operations.md`](../../operations.md)) or the metadata privacy rules
(see [`../features/metadata-artwork.md`](../features/metadata-artwork.md) §Privacy
Rules and [`../features/preferences-diagnostics.md`](../features/preferences-diagnostics.md)
§Diagnostics). It links to them; it does not duplicate them.

## Definition

The contract is the set of **boundary rules** plus the **outbound matrix**. A
build conforms iff every network call it makes is listed in the matrix and obeys
every rule.

### Boundary rules (invariant, all platforms)

1. **No account.** No login, no user identifier minted by the app, no
   long-lived unique ID attached to any request.
2. **Library data is local-first.** Favorites, station lists, recents, custom
   stations, theme/UI preferences, sleep-timer state, and wake alarm live on
   device. They are never sent to analytics. iOS additionally syncs a subset to
   the user's *own* CloudKit private database (see [`../data-sync.md`](../data-sync.md));
   that is end-to-end the user's iCloud, not a rrradio-operated store.
3. **No track-content telemetry.** Track titles, artist names, user-entered
   stream URLs, user-entered homepage URLs, and search-query text MUST NOT be
   sent to any analytics or telemetry endpoint.
4. **Metadata/content fetches are functional, not analytic.** Contacting a
   broadcaster API, lyrics provider, or music-search API to render the current
   track is allowed — it is what the user asked for. Sending the same data to a
   *counting* endpoint is not.
5. **Diagnostics are local, opt-in, capped, redacted on export.** Off by
   default; never auto-uploaded; see the diagnostics rule block below.
6. **First-party telemetry is anonymous and aggregate-only.** The web app's
   pageview/event analytics (GoatCounter) carries no cookies, no user IDs, no
   query text, no track titles, no full stream URLs (see
   [`../operations.md`](../../operations.md) §Telemetry / GoatCounter). Its
   events name a station (`play:`, `favorite:`, `unfavorite:`, `pause:`,
   `resume:`, `error: <name>`, the title of `lock-skip-*`) only when the station
   is in the published catalog: never for custom stations (`custom-…` ids) and
   never for Radio Browser search results outside the catalog, whose names stay
   in the browser. iOS and
   Android ship **no** analytics SDK. Each sends one anonymous play ping per
   catalog-station play (row 16): station name + catalog id only, after 30 s of
   listening, on by default with a Settings switch, never for custom stations,
   no identifier of any kind. It lands in the same aggregate `play: <name>`
   count as the web app, and iOS plays a second time as `play-ios: <name>` so the
   public stats sheet can show the web and iOS shares apart. Both are
   counts per station name; neither says who played. The Worker adds the
   listener's **country** (two letters, read at the edge from the IP as
   `CF-IPCountry`) to the event, so native plays appear in the aggregate
   listener-locations count like web plays do. Nothing finer than the
   country is derived, the IP is not forwarded, and each ping carries a
   fresh random session, so the country cannot be tied to a device or to
   another play.
7. **rrradio-operated endpoints live under `rrradio.org`.** User data
   (IP-bearing region/stats/report/proxy calls) routes through the
   first-party domain, never a developer-personal host. See Known deviations
   for the historical `*.workers.dev` exposure that this rule closed.
8. **Fail-open on privacy-sensitive lookups.** Region/GeoIP resolution that
   cannot complete leaves the user unbadged and unblocked rather than retrying
   or fingerprinting.
9. **rrradio-operated IP-bearing flows are disclosed, not hidden.** The
   first-party region/stats/proxy/report calls (matrix rows 2–6 and 15) are
   declared on the App Store privacy nutrition label and the Play Store Data
   Safety form, and **no in-app surface may claim "nothing is sent" or "stays on
   this device" while any of them can fire.** (Decision 2026-06-13: *disclose* —
   see Open questions.)

### Diagnostics rule block

- Default OFF; the user must explicitly enable "Collect Diagnostics".
- Two local stores, both gated by the single opt-in switch:
  - **Breadcrumb events** — capped 100 events / 14 days (iOS), pruned
    oldest-first.
  - **MetricKit reports** — crash/hang reports the OS hands the app; capped 6
    reports / 14 days, each call stack truncated to 6000 chars.
- Disabling clears both local stores immediately.
- Allowed breadcrumb categories only: playback lifecycle, stream-retry category,
  network availability, metadata-fetch category, cloud-sync availability (iOS),
  local persistence, MetricKit-report breadcrumb. (Full list in
  [`../features/preferences-diagnostics.md`](../features/preferences-diagnostics.md).)
- Breadcrumb events MUST NOT contain: stack traces, search queries, full
  stream/homepage URLs, custom-station URLs, track titles, artist names,
  long-lived user IDs.
- Write-time: breadcrumb detail values are host-reduced (`URL → host`) and
  length-capped (120 chars).
- Export-time: breadcrumbs have a sensitive-key allow-list dropped and any
  residual URL/host regex-redacted to `[url]` / `[host]`.
- MetricKit report bodies are exported verbatim (own-app binary frames + offsets
  only — no URLs/PII), bypassing the host/URL regex that would mangle them; they
  are still opt-in-gated, capped, and cleared on disable like everything else.
- Diagnostics never auto-upload. They leave the device only when the user
  invokes the Share/Copy action, and only the redacted (breadcrumb) / verbatim
  (MetricKit) form described above.

### Outbound data matrix (reconciled-against `d241aa9`)

| # | Endpoint | What is sent | When | Opt-in? | rrradio-operated? | Retention intent |
|---|---|---|---|---|---|---|
| 1 | `https://rrradio.org/stations.json` | nothing but the GET (+ IP via TCP) | on launch / catalog refresh | No (core function) | Yes | none app-side; OS cache |
| 2 | `https://stats.rrradio.org/api/public/region` | nothing in body; IP read at the edge for `CF-IPCountry` | first launch + every cold launch past the 24h region cache | No (silent) | Yes (subdomain — see Open Qs) | aggregate/none intended; edge logs at CF |
| 3 | `https://stats.rrradio.org/api/public/top-stations`, `/totals`, `/locations` | nothing in body (+ IP via TCP); `?days=7`, plus `?limit=25` (top-stations) / `?limit=50` (locations) | every time the Stats sheet opens (three GETs in parallel) | No (silent on open) | Yes (subdomain) | public aggregate; edge logs |
| 4 | `https://stats.rrradio.org/api/public/report-broken` | `stationId`, `stationName`, `streamHost`, `platform=ios`, `appVersion`, `reason` (≤160 chars of player state), `source=manual`, `category` (user-chosen breakage class), `comment` (**user-authored text**, ≤500 chars, optional), `reportId` (the device's own receipt token for this station's open report, when adding to it) (+ IP) | user taps "Report broken station" | **Yes** (explicit tap; comment is explicit typed input) | Yes (subdomain) | broken-station triage store (D1, no reporter identity; comments verbatim — see [broken-reports](broken-reports.md)); a row is deleted 90 days after it was resolved and 12 months after it was sent at the latest. IP used only for a daily-salted rate-limit hash, purged next day |
| 5 | `https://stats.rrradio.org/api/public/proxy?url=<stream/metadata URL>` | the station's stream/metadata URL as a query param (+ IP) | metadata poll for stations routed through the CORS/ICY proxy | No (core function) | Yes (subdomain) | none intended; edge logs |
| 6 | `https://stats.rrradio.org/api/public/bbc/play/<service>` | BBC service id (+ IP) | metadata poll for BBC stations | No (core function) | Yes (subdomain) | none intended |
| 7 | Broadcaster metadata APIs (e.g. `audioapi.orf.at`, `api.laut.fm`, `www.ffh.de`, `www.radioeins.de`, `www.grrif.ch`) | nothing identifying; the station's own now-playing endpoint (+ IP) | metadata poll while that station plays | No (core function) | No (third party) | none app-side |
| 8 | `https://itunes.apple.com/search` | **current track artist + title** as `term`; `entity=song`, `limit=5` (request shape owned by [`metadata-fetchers.md`](metadata-fetchers.md)) | on each new resolved track, to find cover art + music-service buttons | No (core function) | No (Apple) | in-memory LRU cache (64), not persisted |
| 9 | `https://lrclib.net/api/get`, `https://api.lyrics.ovh/v1/<artist>/<track>` | **current track artist + title** (request shape owned by [`metadata-fetchers.md`](metadata-fetchers.md) §Lyrics lookup) | when the Lyrics pane is shown for a resolved track | No (core function) | No (third party) | none app-side |
| 10 | `https://{de1,at1,nl1}.api.radio-browser.info/json/stations/search` | **the user's typed search query**, plus tag/country filters; `User-Agent` carries app name+version (request shape owned by [`search.md`](search.md) §Radio Browser API) | live station search beyond the bundled catalog | No (core function) | No (Radio Browser) | none app-side |
| 11 | Station favicon / cover-art image hosts (broadcaster + RB-hosted URLs) | nothing identifying; the image URL (+ IP) | rendering station/track art | No (core function) | No (third party) | byte-budgeted `URLCache` |
| 12 | Music-service deep links: `music.apple.com/search`, `open.spotify.com/search`, `music.youtube.com/search`, `music.apple.com/.../album/...` | search term or Apple-track URL **opened in the external app/browser** — not a background request | user taps a music-service button on Now Playing | **Yes** (explicit tap) | No (third party) | n/a (handoff) |
| 13 | `mailto:support@rrradio.org` (Add Station catalog submission; broken-station email fallback) | station name + stream URL + the user's own email return address — composed in the OS Mail app, **sent only if the user taps Send** | user submits a catalog request, or emails a broken-station report after the HTTP path fails | **Yes** (explicit send) | Yes (first-party inbox) | maintainer inbox |
| 14 | iCloud / CloudKit (iOS only) | favorites, station lists, custom stations, preferences, and listening-history sessions when history is enabled — in the **user's own** private database | when iCloud sync is enabled | per-user iCloud (system) | n/a (Apple, user-owned) | until user disables/removes; recents, diagnostics, one-shot intents NOT synced |
| 15 | `https://stats.rrradio.org/api/public/report-status?ids=…` | the device's locally-stored report receipt tokens (random, Worker-minted — see [broken-reports](broken-reports.md)), comma-joined in one batched GET (+ IP) | app polls while unresolved receipts are held — on foreground (scene-active, debounced) | follows from row 4's explicit report | Yes (subdomain) | none intended; receipts dropped client-side once resolved/expired or aged out |
| 16 | `https://stats.rrradio.org/api/public/play` (iOS and Android) | `stationName` (≤90 chars), `stationId`, `platform=ios` or `platform=android` (+ IP via TCP; the Worker reads the country from it at the edge and keeps only a daily-salted rate-limit hash) | once per play of a **catalog** station after 30 s of listening; never for custom stations. The Worker also refuses (400) a ping whose `stationId` is missing, starts with `custom-`, or is a bare Radio Browser UUID | No — on by default, switch in Settings › Station statistics | Yes (subdomain) | aggregate per-station count (GoatCounter `play: <name>`) and aggregate per-country count (GoatCounter locations); rate-limit hash purged daily |
| 17 | `https://stats.rrradio.org/api/public/station-contact` (web only) | `stationId`, `stationName`, the typed `message`, optional `logoUrl` / `titlesUrl` / `programUrl`, and an **optional reply address** the sender types (+ IP via TCP, hashed with a daily salt for the rate limit) — see [station-contact](station-contact.md) | only when station staff submit the "Is this your station?" form | Yes (explicit submit) | Yes (subdomain) | D1: 90 days after handled, 12 months at most; analytics gets the station only |

Rows 2–6, 15 and 16 are the **IP-bearing, rrradio-operated** flows that MUST be
declared on the App Store privacy nutrition label and the Play Store Data Safety
form (the *disclose* decision — see Open questions and boundary rule 9).

## Detail

| Field / Boundary | Type | Optional? | Meaning | Default |
|---|---|---|---|---|
| Region cache (`rrradio.region.v1`) | UserDefaults string + date (iOS) / DataStore string + epoch millis (Android) | yes | Cached `CF-IPCountry` result | unset → unknown |
| Region cache TTL | duration | no | How long a region is reused | 24h |
| Region resolution outcome | `unfetched` / `unknown` / `known(CC)` | no | Drives geo-badge UX | `unfetched` |
| `isAvailable` semantics | fail-open | no | Unknown region ⇒ treat station as available | fail-open |
| Diagnostics enabled (`rrradio.diagnostics.enabled.v1`) | bool | no | Master opt-in switch | `false` |
| Diagnostics events store (`rrradio.diagnostics.events.v1`) | UserDefaults JSON | yes | Breadcrumb ring buffer | empty / removed when OFF |
| Diagnostics event cap | int | no | Ring-buffer size | 100 |
| Diagnostics max age | duration | no | Time-based prune (events + reports) | 14 days |
| Diagnostics detail value cap | int | no | Per-value truncation | 120 chars |
| MetricKit reports store (`rrradio.diagnostics.reports.v1`) | UserDefaults JSON | yes | Crash/hang call stacks | empty / removed when OFF |
| MetricKit report cap | int | no | Reports ring-buffer size | 6 |
| MetricKit report detail cap | int | no | Per-report call-stack truncation | 6000 chars |
| Diagnostics export redaction | sensitive-key drop + URL/host regex | no | Strips host/url/station keys + inline URLs on breadcrumb export (MetricKit bodies verbatim) | always-on at export |
| Broken-report `reason` cap | int | no | Player-state error prefix length | 160 chars |
| Broken-report `comment` cap | int | no | User-authored comment length (optional) | 500 chars |
| Report receipts store (`BrokenStationReports`) | UserDefaults JSON | yes | Worker-minted tokens polled via row 15; with follow-ups, also what the user sent on that report (categories, their own comment text, dates), shown back in the report sheet | empty; dropped when resolved/expired |
| Catalog cache | Caches file | yes | Last `stations.json` payload | OS-managed lifetime |
| Listening history | local file, opt-in | yes | Station (and optional track) sessions | OFF; 90d when on; synced to the user's private CloudKit database when iCloud sync is on, never to rrradio |
| Analytics SDK (iOS/Android) | none | n/a | No telemetry library is linked | absent |

Sensitive diagnostic export keys that are always dropped: `coverhost`, `host`,
`hostname`, `homepage`, `metadataurl`, `station`, `stationid`, `stationname`,
`stream`, `streamhost`, `streamurl`, `url`.

## Examples

Region resolution response body (row 2):

```json
{ "country": "DE" }
```

`null` country ⇒ state becomes `unknown`, user treated as fail-open available.

Broken-station report body (row 4), exactly as built — `category` is always
present (the user picks one in the report sheet); `comment` only when the user
typed non-empty text (trimmed, ≤500 chars):

```json
{
  "stationId": "builtin-fm4",
  "stationName": "FM4",
  "streamHost": "orffm4shoutcast.sf.apa.at",
  "platform": "ios",
  "appVersion": "1.0 (42)",
  "reason": "stream failed: HTTP 403",
  "source": "manual",
  "category": "no-audio",
  "comment": "Plays a second of audio, then silence."
}
```

The Worker answers with `{ "ok": true, "reportId": "<random token>" }`; the
token is stored locally and polled via row 15.

iTunes cover-art / verify request (row 8) — note artist+title leave the device,
which is allowed (functional, not analytic):

```
https://itunes.apple.com/search?term=Radiohead%20Reckoner&entity=song&limit=5&media=music
```

Catalog-submission mailto (row 13), reconciled destination:

```
mailto:support@rrradio.org?subject=rrradio%20catalog%20station%20request
&body=Please%20consider%20adding%20this%20station...%0AName:%20...%0AStream%20URL:%20https://...
```

Diagnostics export line (always redacted form):

```
- 2026-05-31T10:22:01.500Z [playback] stream failed code=403
```

## Versioning & evolution

- **Adding an outbound call** requires adding a matrix row in this contract in
  the same change. A call that is not in the matrix is a contract violation,
  not a feature.
- **Cache/store keys are versioned** (`…v1`, `…v2`). Bumping the suffix orphans
  the old data (acceptable for caches and opt-in diagnostics; never for the
  user's library — see [`../data-sync.md`](../data-sync.md) for migration).
- **Endpoint host changes** (e.g. moving a route under `rrradio.org`) are
  backward-incompatible for already-installed builds: old builds keep calling
  the old host until updated, so the old host must stay alive through the
  deprecation window or the feature fails open/silent.
- **New telemetry events** (web) follow the GoatCounter rule in
  [`../operations.md`](../../operations.md): coarse lifecycle/error events only,
  never per-poll, never query/track content.
- **Privacy-label drift**: any change to rows 2–6 or 15 (the IP-bearing
  first-party flows) requires re-checking the store privacy disclosures before
  release.

## Failure & fallback

| Input / condition | Behavior |
|---|---|
| Region endpoint unreachable / non-200 / decode error | Region stays previous value; cache NOT updated; next launch retries; user treated as available (fail-open). |
| Region 200 with `null` country (Tor / anycast / unknown IP) | State becomes `unknown`; cache IS written (empty value + fresh timestamp), so no retry for 24h; user treated as available (fail-open). |
| Region payload malformed (bad CC) | Normalizes to `unknown`; fail-open. |
| Stats endpoints unreachable | Each fetch returns empty; Stats sheet renders "no data" (indistinguishable from a genuinely empty week — see Known deviations DH4). |
| Broken-report non-2xx | Surfaces as a single failure; iOS offers the `mailto:support@rrradio.org` fallback (row 13). No idempotency key sent (see deviation D2). |
| Metadata/proxy/broadcaster API fails | Track metadata silently absent; playback continues; only a coarse diagnostic category is recorded. |
| iTunes/lyrics fails | Cover-art falls back to station favicon; lyrics pane stays hidden; transient errors are not cached. |
| Search endpoint fails | Falls back across RB mirrors; on total failure, search shows bundled-catalog results only. |
| Diagnostics disabled | `record(...)` is a no-op; store removed; export reports "collection off". |
| CloudKit unavailable | Library stays fully functional locally; sync is best-effort (see [`../data-sync.md`](../data-sync.md)). |

## Platform obligations

**Web**

- Analytics is GoatCounter only: anonymous, no cookies/IDs, `event:true`, no
  query/track/URL content. No-op on `localhost`.
- Region/stats/report flows hit the same first-party `rrradio.org` boundary
  (Worker), cached in `localStorage` for 24h for region.
- Library/custom state stays in `localStorage`; no library data sent to
  analytics.
- A station name goes to analytics only for a catalog station
  (`src/statsStation.ts`). Custom stations and Radio Browser results outside the
  catalog send no named event; until the catalog has loaded, nothing is named.

**iOS** (reference)

- Ships **no** analytics SDK; rows 2–6, 15 and 16 are the only rrradio-operated
  calls and MUST point at the first-party domain (no `*.workers.dev`).
- Diagnostics off by default, capped (100 breadcrumbs + 6 MetricKit reports /
  14d), redacted on breadcrumb export, cleared on disable; never auto-uploaded.
  MetricKit reports carry only own-app stack frames (no URLs/PII).
- mailto destinations MUST be a first-party inbox (`support@rrradio.org`),
  never a developer-personal address.
- Region resolution fails open; never blocks playback on an unknown IP.
- CloudKit uses the user's private database only; recents, diagnostics, and
  one-shot playback intents are never synced. Listening history syncs there
  when enabled and is never sent to a rrradio endpoint.
- The play ping (row 16) is catalog stations only, once per play, with no
  identifier; the country the Worker attaches to it is read from the IP at
  the edge, never sent by the app. It MUST be declared in `PrivacyInfo.xcprivacy` and on the App
  Store label as Usage Data › Product Interaction, not linked, not tracking.
- Track titles/artists/URLs/queries never enter diagnostics or any counting
  endpoint (functional fetches to iTunes/lyrics/RB are exempt by rule 4).

**Android**

- Ships **no** analytics SDK (verified: the Gradle dependency set links none —
  Compose, media3, coil, okhttp, kotlinx-serialization, datastore only). If
  telemetry is ever added, match the web GoatCounter rules exactly.
- The only rrradio-operated outbound calls built today are the catalog GET
  (`rrradio.org/stations.json`) and the broken-station POST
  (`stats.rrradio.org/api/public/report-broken`); both route through the
  first-party domain, with no `*.workers.dev` host anywhere.
- Diagnostics are local opt-in (DataStore Preferences, default OFF),
  count-capped (200 entries), and redacted at write time (URLs → `[url]`,
  message length-capped). They are exportable as a JSON file. **Diverges from
  iOS:** disabling the switch does not auto-clear the log (a separate "Clear
  diagnostics" action does), there is no 14-day time-based prune (count-only),
  and MetricKit-style crash/hang capture is absent — *Planned* to bring the cap,
  the clear-on-disable, and an OS-native crash source to iOS parity.
- Broken-station report is a fire-and-forget anonymous POST
  (`platform=android`, `source=manual`, `reason` ≤160 chars of player state, no
  reporter identity). `category`, `comment`, and receipt polling (rows 4/15) are
  *Planned* to reach the iOS sheet+receipt shape.
- Region/GeoIP resolution and the Stats-sheet fetches (rows 2, 3) are not built;
  *Planned*. When added they must use the first-party boundary and fail open.
- The metadata proxy and BBC proxy (rows 5, 6) are not used: Android contacts
  broadcaster now-playing endpoints directly (ORF/FM4, grrif) and reads inline
  ICY metadata; *Planned* to wire the proxied stations.
- No mailto flow is built (no catalog-submission compose, no broken-report email
  fallback); a manual SAF/file library backup export/import stands in for iOS's
  iCloud sync. When mailto flows are ported, destinations must target the
  first-party inbox (`support@rrradio.org`).
- Library data stays local (DataStore); no track/query content to analytics.

## Platform Matrix

| Behavior | Web | iOS | Android |
|---|---|---|---|
| No account / no app-minted user ID | Supported | Reference | Supported |
| No analytics SDK linked | Not planned (GoatCounter only) | Reference | Supported |
| First-party telemetry anonymous + aggregate (GoatCounter) | Reference | Supported (play ping via Worker, row 16; no SDK) | Supported (play ping via Worker, row 16; no SDK) |
| All rrradio-operated calls under `rrradio.org` | Supported | Reference | Supported (catalog → `rrradio.org`; broken-report → `stats.rrradio.org`; no `*.workers.dev`) |
| Region/GeoIP resolution, fail-open, 24h cache | Supported | Reference | Planned |
| Diagnostics opt-in, capped, redacted on export, cleared on disable | Planned | Reference | Partial (opt-in + count-cap 200 + write-time URL/length redaction + export, but disabling does not auto-clear — a separate "Clear" action does — and the cap is count-only with no 14-day time prune) |
| MetricKit crash/hang reports (own-app frames, opt-in) | Not planned | Reference | Not applicable (Apple-only framework) |
| Broken-station report (anonymous POST + receipt polling) | Partial (fire-and-forget POST only; no `category`/`comment`, no receipt polling) | Reference | Partial (fire-and-forget POST `platform=android`, `source=manual`, `reason` ≤160; no `category`/`comment`, no receipt polling) |
| Library data local-first; never sent to analytics | Supported | Reference | Supported (DataStore Preferences; no analytics) |
| CloudKit sync to user's own private DB | Not planned | Reference | Not applicable (Apple-only) |
| mailto destinations → first-party inbox only | Not planned (web has only a feedback `mailto:` → personal Gmail, not a first-party inbox; no catalog/broken-report mailto) | Reference | Planned (no mailto flow built yet — broken-report has no email fallback and there is no catalog-submission mailto) |

## Open questions

1. **`stats.rrradio.org` disclosure — RESOLVED: disclose (2026-06-13).** Rows
   2–6 and 15 are IP-bearing and qualify as "data linked to the user" under store
   privacy definitions. **Decision: option (a) — keep `stats.rrradio.org` and
   fully declare** the IP/region/stats/proxy/report flows on the App Store privacy
   nutrition label and the Play Store Data Safety form (not gate behind consent,
   not remove). Execution (tracked in
   [rrradio-ios#80](https://github.com/MarkusSteinbrecher/rrradio-ios/issues/80)):
   (a) author the store privacy-label / Data-Safety entries from the matrix above;
   (b) reconcile the in-app copy so no surface claims "nothing is sent" / "stays
   on this device" while rows 2–6 or 15 can fire (closes DH5 — see Q3);
   (c) settle the proxy-retention confirmation (Q4) and the privacy-manifest field
   (Q5). **A TestFlight/Play build MUST NOT ship until the labels reflect rows
   2–6 and 15.**
2. **Region call frequency.** Row 2 fires on every cold launch past the 24h
   cache. Confirm this cadence is acceptable for the privacy label and consider
   widening the TTL or removing the auto-refresh on launch.
3. **Stats-sheet copy reconciliation (DH5).** Row 3 sends three GETs on every
   Stats-sheet open; sibling Settings copy frames the app as on-device ("History
   stays on this device", "Nothing is sent automatically"). Per the *disclose*
   decision (Q1), the resolution is to **make the copy honest** — drop the
   "nothing is sent" / "stays on this device" claims wherever rows 2–6 or 15 can
   fire, and surface the stats fetch in-screen — **not** to gate it. Exact wording
   is iOS/Android implementation work.
4. **Proxy URL exposure (row 5).** The metadata proxy forwards the station's
   stream/metadata URL as a query param to the first-party Worker. Confirm the
   Worker does not log these URLs against the requesting IP, or document the
   retention.
5. **Versioning / privacy-manifest field.** There is no shipped contract-version
   or privacy-manifest version field tying a build to the matrix above; decide
   whether to add one so store reviews can pin the declared flows to a build.

## Reference

- **Related contracts:** [metadata-fetchers](metadata-fetchers.md) owns the
  request shapes for the iTunes (row 8) and lyrics (row 9) outbound flows;
  [search](search.md) owns the Radio Browser query request shape (row 10).

iOS source the contract was reconciled against:

- `rrradio/Models/RegionResolver.swift` — region/GeoIP resolution, `WorkerAPI.base = "https://stats.rrradio.org"`, 24h cache, fail-open.
- `rrradio/Views/DashboardView.swift` — Stats sheet GETs to `/api/public/{top-stations,totals,locations}`.
- `rrradio/Diagnostics.swift` — local opt-in ring buffer (100 events / 14d, 120-char detail cap), write-time host-reduction, redacted export (sensitive-key allow-list + URL/host regex), and `BrokenStationReporter` POST to `/api/public/report-broken` (with `category` + optional `comment` ≤500 chars; returns `reportId`).
- `rrradio/Models/BrokenStationReports.swift` — receipt store; `/api/public/report-status?ids=…` polling (row 15), driven by the foreground refresh in `rrradio/App.swift`.
- `rrradio/Views/AddStationView.swift` — `catalogSubmissionMailURL` → `mailto:support@rrradio.org`.
- `rrradio/Views/NowPlayingView.swift` — broken-station `mailto:support@rrradio.org` fallback; music-service deep links.
- `rrradio/Player/Metadata/DirectMetadataFetchers.swift` — `/api/public/proxy`, `/api/public/bbc`, broadcaster APIs (laut.fm, ffh, radioeins, grrif).
- `rrradio/Player/Metadata/CoverArtFetcher.swift` — `itunes.apple.com/search` (artist+title).
- `rrradio/Player/Metadata/LyricsFetcher.swift` — LRCLIB + Lyrics.ovh (artist+title).
- `rrradio/Player/Metadata/MusicServiceLinks.swift` — Apple/Spotify/YT Music search links.
- `rrradio/Models/RadioBrowserClient.swift` — search query to radio-browser.info mirrors.
- `rrradio/Models/Catalog.swift` — `rrradio.org/stations.json` fetch.
- `rrradio/Images/RemoteImageCache.swift` — byte-budgeted favicon/cover fetch + cache.
- `rrradio/Views/AboutView.swift` — in-app privacy disclosure copy and links.
- `rrradio/CloudSync/CloudSyncStore.swift` — `iCloud.ios.rrradio.org` container (user's private DB).

## Known deviations

- **Developer-personal infrastructure exposure — RESOLVED (verified at `d241aa9`).**
  Five production paths previously routed user data (IP, station IDs, stream
  hosts, user email return address) to a developer-personal Cloudflare Workers
  subdomain (`rrradio-stats.markussteinbrecher.workers.dev`) and personal Gmail
  (`redsukramst@gmail.com`). Migrated to `stats.rrradio.org` and
  `support@rrradio.org` by commit `2cd5cff` ("PR2: privacy boundary"); all
  iOS endpoints at `d241aa9` route through `WorkerAPI.base =
  https://stats.rrradio.org` and every mailto targets `support@rrradio.org`.
  The contract above states the corrected intent; the original findings:
  - `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice11.md` (M3/M4 — RegionResolver region endpoint, IP exposure).
  - `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice20.md` (D1 — BrokenStationReporter endpoint; D3 — `recentSummary` text-selection bypassing redaction; D2 — no idempotency on report).
  - `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice22.md` (AS2 — AddStation mailto → personal Gmail).
  - `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice23.md` (DH1 — DashboardView stats GETs; DH5 — privacy-posture inconsistency "nothing is sent" vs. silent stats fetch).
  - `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice24.md` (N2 — NowPlayingView mailto fallback → personal Gmail).
  - Roll-up + remediation plan: `rrradio-ios/internal/audit/2026-05-25-fixes-prioritized.md` (PR 2).
- **Stats-sheet silent fetch with no failure distinction (DH4)** —
  `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice23.md`. A failed
  stats fetch is rendered identically to a genuinely empty week.
- **Diagnostics on-screen text-selection vs. export redaction (D3) — RESOLVED at
  `d241aa9`** — `rrradio-ios/internal/audit/2026-05-25-ios-code-review-slice20.md`.
  The contract intent is that anything copyable matches the redacted export; the
  on-screen inline summary now renders the same redacted variant the Copy/Share
  action exports, so a Copy of selected text no longer leaks unredacted detail.
