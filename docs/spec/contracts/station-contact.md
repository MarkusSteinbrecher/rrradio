# Station Contact Contract

```yaml
status: review
platforms: [web]
reconciled-against: 8329d8088
```

## Purpose

Lets the people who run a station tell the maintainer what is wrong with
their entry and where a better logo, a now-playing source or a programme
feed lives. It is a message, not an edit: nothing a sender types changes
the catalog. The maintainer reads the message and applies a change by
hand, through the normal catalog workflow.

Who must honor it: the web app (`src/contactSheet.ts`,
`src/stationContact.ts`), the pre-rendered station pages
(`tools/lib/station-landing.mjs`) and the `stats.rrradio.org` Worker
(`worker/src/contact.ts`). Decision: `design/decisions/decisions-log.md`,
"Station contact".

## Definition

### Entry points

- The **"Is this your station?"** button on every pre-rendered
  `/station/<id>/` page, below the station details.
- The address `/station/<id>/#station`, which opens the sheet on load.
  This is the link to give station staff.

There is no code, token or account in the link. Anyone may open the
sheet for any station; that is why a message is never applied
automatically and the sender is never treated as verified.

### Ingest

`POST https://stats.rrradio.org/api/public/station-contact`, JSON:

| Field | Required | Limit | Meaning |
|---|---|---|---|
| `stationId` | yes | 80 | catalog id |
| `stationName` | no | 90 | display name; the id is stored if absent |
| `message` | one of these four | 2000 | free text; newlines kept |
| `logoUrl` | one of these four | 300 | http(s) address of a logo |
| `titlesUrl` | one of these four | 300 | http(s) address of a now-playing source |
| `programUrl` | one of these four | 300 | http(s) address of a schedule source |
| `contact` | no | 200 | where the maintainer may answer; optional |

Answers: `202 { ok: true }` stored; `400` no station, invalid JSON, or
nothing to send; `413` body over 8 kB; `429` over 8 messages a day from
one address (salted daily hash, same limiter as broken reports, own
scope); `502` the row could not be stored. A link that is not http(s) is
dropped, not rejected. The Worker never fetches a submitted address.

### Storage and reading

D1 table `station_contacts` (`worker/migrations/0006_station_contacts.sql`),
status `new` → `handled`. Separate from `broken_reports` on purpose: the
report triage and fix automation must not act on these rows.

- `GET /api/station-contacts?status=new&limit=50` (Bearer `ADMIN_TOKEN`)
- `POST /api/admin/station-contacts` `{ ids: [...] }` marks rows handled

Retention: a handled message is deleted 90 days after it was handled, any
message after 12 months (hourly cron, 03:00 UTC tick).

### Privacy

The optional `contact` and the message stay in D1. Analytics receives one
event, `station-contact: <station name>`, with the station id and nothing
the sender typed. Neither field is copied into a GitHub issue, a commit
message or a log line.

## Platform deviations

iOS and Android do not ship the sheet. Station staff reach it in a
browser through the station page link.

## Open questions

- A dashboard view for the maintainer (today: the admin endpoint).
