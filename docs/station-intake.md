# Station intake

A repeatable way to find stations the catalog lacks, check them, let the sponsor decide, and enter the chosen ones.

| Step | Who | How |
|---|---|---|
| 1. Find | Claude session, `/find-stations [source or country]` | writes a lead file, then `npm run intake -- add leads.json` |
| 2. Check | script | `npm run intake -- check` |
| 3. Review | sponsor | <http://rrradio-intake.localhost> (`devhub run rrradio-intake`): play, then Add, Later or Skip |
| 4. Prepare | Claude session or sponsor, on a branch | `npm run intake -- prepare` (`--dry-run` shows what it would do), then a PR |

The list is `notes/station-intake/stations.json` in the main checkout: local, never committed, shared by all worktrees. `STATION_INTAKE_FILE` points the tools at another file for testing. Skipped stations stay in it, so a later search does not bring them back. `npm run intake -- status` counts them.

## Lead file

A JSON list. Only `name` is required; `country` is needed before a station can be entered.

```json
[{
  "name": "Example Radio", "place": "Bergen", "country": "NO",
  "website": "https://example.org", "instagram": "exampleradio",
  "plays": "jazz and local talk", "tags": ["jazz", "talk"],
  "stream": "", "foundVia": "Instagram", "note": ""
}]
```

A lead is new when its site, Instagram handle and stream are all unknown to the list. Without any of these, the name decides.

## What the check does

1. Reads the site, its scripts, embeds and up to three listen pages for a stream, and the site's app icon for a logo.
2. Looks the station up on Radio Browser. A record counts only when its site or stream agrees: equal names are often other stations.
3. Decodes eight seconds of the stream with `ffmpeg` and measures the sound. A server that answers can still send silence.
4. Compares stream, site and name with `public/stations.json`, `public/stations-ios-local.json` and `data/stations.yaml`. The same name alone is shown as a hint, never as a match.

| Verdict | Meaning |
|---|---|
| `ready` | HTTPS stream with sound, not in the catalog |
| `off-air` | silent, or a placeholder title |
| `http-only` | plays, but only over HTTP |
| `no-stream` | none found, or it did not play |
| `in-catalog` | same stream or same site as an entry |

Everything but `ready` is on the page's Problems tab. Check again with `--all` or `--id ID`; decisions and notes are kept.

## What prepare does

Appends an entry to `data/stations.yaml` and the same row to `public/stations.json`, in place: a local catalog build rewrites unrelated rows. It refuses to run on `main`, and leaves out stations that are not `ready` or have since reached the catalog, saying why. Entries get `source: manual`, a Radio Browser binding when the record is unused, and `icy-only` when the stream sent a title, otherwise `stream-only`. Stations without a logo are left to the logo loop.

Afterwards: read the diff, `npm run check-catalog`, commit, open a PR. Code: `tools/station-intake.mjs`, `tools/station-intake/`.
