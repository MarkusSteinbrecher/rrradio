# Browse Strips Contract

```yaml
status: review
platforms: [web, ios]
reconciled-against: feat/live-sport (iOS), feat/browse-strips (web)
```

## Purpose

Pins the feed behind the extra rows on Browse, such as "Live sport":
`https://stats.rrradio.org/api/public/strips`. The Worker decides which strips
exist, where they sit, what they are called and which cards they hold. A new
strip, sport or schedule is a Worker deploy; no app release.

Who must honor it:

- The Worker, which composes the feed (`worker/src/strips/`).
- Every client that shows strips. It reads the feed, picks the cards that count
  right now and draws them. It holds no schedule, sport list or strip title of
  its own.

The look of a strip and its place in the page belong to
[browse](../features/browse.md).

## Definition

One JSON object (types: `worker/src/strips/types.ts`):

```jsonc
{
  "version": 1,
  "strips": [{
    "id": "live-sport",
    "title": { "en": "Live sport", "de": "Live-Sport" },  // en always there
    "badge": "Beta",                 // optional mark after the title
    "placement": "afterCountries",   // top | afterGenres | afterCountries | afterFeatured
    "aheadHours": 24,                // events show this long before they start; default 24
    "limit": 12,                     // most cards at once; default 12
    "searchable": true,              // a Browse text search looks through the events; default false
    "cards": [ EventCard | StationCard ]
  }]
}
```

| Field | Event card (`"type": "event"`) | Station card (`"type": "station"`) |
|---|---|---|
| `id`, `stationId` | required; `stationId` is a catalog id | required |
| `title` | required, in the source's language | not used |
| `label` | optional, localized kind of event ("Football") | not used |
| `detail` | optional, the source's own words ("DFB-Pokal") | not used |
| `icon` / `symbol` | optional: web icon name / SF Symbol name | not used |
| `text` | not used | optional, localized |
| `start`, `end` | required, ISO 8601 UTC | optional: shown only between them |
| `keywords` | optional extra search words | not used |

## Rules

1. **What shows.** An event shows while `end > now` and
   `start <= now + aheadHours`. On air (`start <= now`) comes first, then by
   start. Station cards follow the events. The list is cut at `limit`.
2. **Nothing to show, no strip.** A strip without a visible card is absent, its
   heading included.
3. **Unknown parts never break a client.** Skip an unknown card type, a
   malformed card or strip, and a card whose station is not in the catalog.
   Treat an unknown `placement` as `afterCountries`. Draw a trophy for an
   unknown or missing icon. Ignore unknown fields.
4. **The feed only grows.** A field may be added; none changes meaning or goes
   away, because old app versions keep reading it. `version` is information, not
   a gate.
5. **Search.** Over strips with `searchable`, on event cards only, and without
   the `aheadHours` window. Case, accents and punctuation do not count. Each word
   of the query starts a word of title, detail, label or keywords; a word of one
   or two letters has to be a whole word. Matches show above the stations.
6. **Playing.** A tap plays the card's station. The client sends nothing about
   the event.
7. **Failure.** A failed load leaves strips out, or leaves the last good copy;
   it is never an error on screen. In the Worker, a source that fails keeps the
   cards it gave before, and an empty feed is not cached.
8. **Freshness.** The Worker refreshes the feed after five minutes. A client
   asks at most every five minutes and only while Browse is in use; the web app
   asks once per page load.

## Adding to the feed

- **A strip by hand:** `worker/src/strips/editorial.ts`.
- **A sports source:** a parser next to `nrkSport.ts`, listed in `liveSport.ts`;
  its stations go in `stations.ts`, which a test checks against the catalog.
- **A sport:** `sports.ts` (label, icon, SF Symbol, search words). The web icon
  is drawn in `src/sport-icons.ts`; until it exists the web shows the cup.

## Platform Matrix

| Rule | Web | iOS | Android |
|---|---|---|---|
| Strips on Browse, both card types | Supported | Supported from the version after 1.2 | Not built |
| Search over events | Supported | Supported from the version after 1.2 | Not built |
| Last good copy kept on the device | No | Yes, in Caches | — |
| Apple TV | — | Not shown | — |

## Reference

- Worker: `worker/src/strips/` (`index.ts` serves it).
- Web: `src/strips.ts`, `src/discovery-cards.ts`.
- iOS: `rrradio/Models/BrowseStrips.swift`,
  `rrradio/Views/FeedPages/BrowseStripSection.swift`.
