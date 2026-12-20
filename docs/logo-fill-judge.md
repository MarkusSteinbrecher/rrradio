# Logo-fill judge — runbook for the scheduled session

The catalog quality loop finds logos for stations that have none, and better
ones for stations whose logo is weak (`docs/station-health.md`, "fill-logo
and replace-logo"). Finding and guarding is done by CI every morning: per
station it keeps every picture from the station's own website that could
serve as its logo. The last step — *which of these, if any, is this
station's logo?* — is done by a scheduled Claude session following this
page. It uses no API key: two judges look at contact sheets and answer; the
next morning's CI run applies what both agreed on.

The session judges. It does not search for logos, edit the catalog, open
pull requests or touch `main`.

## Schedule

A Claude Code routine named "rrradio logo-fill judge" runs this page daily
at 20:00 UTC on the always-on Mac mini (bridge environment, its own
checkout and git credentials), well after the morning `station-probe` and
`catalog-actions` runs. It works in scratch worktrees of `origin/main` and
`origin/health-data` and leaves the mini's checkout alone. Manage it at
<https://claude.ai/code/routines>. It stops with "not merged yet" while this
page is missing from `main`.

## Steps

Run from a checkout of this repository on an up-to-date `main`
(`git pull --ff-only`; `npm ci` if `node_modules` is missing).

1. Get today's queue. Use a scratch directory outside the repository:

   ```bash
   WORK="$(mktemp -d)"
   git fetch origin health-data
   git worktree add --detach "$WORK/hd" origin/health-data
   node tools/logo-fill-judge.mjs sheets --data "$WORK/hd" --out "$WORK/judge"
   ```

   If it prints "nothing awaits a verdict", go to step 6.

2. Start two judges that do not see each other's answers: two subagents
   (Agent tool, model `sonnet`), one for `answers-a.json` and one for
   `answers-b.json`. Give each the same brief: the path of `$WORK/judge`,
   the rubric below word for word, and its own answer file. A judge reads
   `batch.json`, looks at every `sheet-NN.png` (six stations a sheet, one
   row each: the station's name, country and site, what is wrong with its
   current logo, then the tiles), and fills in its answer file. It runs no
   commands and browses nothing.

   If subagents cannot be started, judge once yourself into
   `answers-a.json` and pass `--single` in step 4.

3. An answer file is pre-filled with `n` and `id` per station. A judge sets
   `pick` and a short `why`, and never changes `n` or `id`:

   - `pick`: the number of the tile that should be the station's logo;
     `"keep"` when the row has a tile labelled `current` and none of the
     numbered ones is clearly better; `"none"` when the station has no
     logo today and no tile is its logo.
   - `generic` (optional): the numbers of tiles that are the default icon
     of a website builder, framework, hosting panel or streaming platform.

4. Record and publish the verdicts:

   ```bash
   node tools/logo-fill-judge.mjs record --data "$WORK/hd" --out "$WORK/judge"
   git -C "$WORK/hd" add logo-fill/verdicts.json logo-fill/disagreements.json
   git -C "$WORK/hd" commit -m "logo-fill: verdicts $(date -u +%Y-%m-%d)"
   git -C "$WORK/hd" pull --rebase origin health-data
   git -C "$WORK/hd" push origin HEAD:health-data
   ```

   `record` compares the two files: the same tile from both judges is a
   `yes`, "keep" or "none" from both is a `no`, anything else is `unsure`
   and goes on `logo-fill/disagreements.json` (the file exists only once
   there was one; leave it out of `git add` when it is missing). It refuses
   everything when an answer is invalid — have that judge fix its file and
   run it again; do not answer for a judge. If the push is rejected, pull
   `--rebase` and push again (up to three times). Commit nothing but those
   two files.

5. More may be waiting: one batch is at most 60 stations. Run step 1's
   `sheets` command again (same `$WORK`, a fresh `--out "$WORK/judge-2"`,
   `judge-3`, …) with two new judges, record and push, until it prints
   "nothing awaits a verdict" or seven batches are done. Start new judges
   for every batch; do not reuse one.

6. Clean up: `git worktree remove --force "$WORK/hd"`. Report how many were
   yes / no / unsure, how many the judges disagreed on, and anything odd (a
   sheet that would not render, a judge that did not finish, a push that
   failed).

## Rubric

Each row is one station. Every tile is a picture taken from that station's
own website, drawn on the app's dark background. Decide which tile the app
should show as the station's logo in a square frame.

1. It must be this station's own logo or brand mark: it shows the station's
   name, initials, frequency or call sign, or a distinctive emblem a station
   of that name would plausibly use. Not a photograph, a banner or advert, a
   programme picture, generic clip-art (a plain microphone, headphones, a
   play button, audio bars, a globe), a "hotlinking not allowed" picture, a
   website-builder or streaming-platform icon, or the brand of a different
   organisation.
2. The mark of the parent broadcaster or network counts only when the
   station has no mark of its own among the tiles and the row has no
   current logo: a plain "BBC" block is not the logo of BBC Radio 4.
3. Prefer a mark in which the station is recognisable (its name, or a
   symbol people know it by) over a bare initial letter, when both exist.
4. It must work in a square frame: roughly square, or a mark with room
   around it. A wide wordmark that becomes a thin strip is poor.
5. It must be visible on the dark background and sharp. Among tiles that
   look the same, pick the first. Between two different marks that are both
   right, prefer the larger one (`batch.json` gives each tile's size).
6. A row with a `current` tile: pick a numbered tile only when it is clearly
   better than the current logo, which the row's heading describes (too
   small, hosted by a directory, generic). Otherwise answer `"keep"`.
7. A wrong logo in the catalog is worse than a missing one. When you cannot
   tell whether a tile belongs to the station, do not pick it.

## What happens next

- `yes` → the next `catalog-actions` run proposes `fill-logo`, or
  `replace-logo` for a station that had a weak logo: automatic for long-tail
  stations, a review PR for curated ones.
- `no` / `unsure` → the station keeps what it has (its placeholder or its
  current logo) and is not looked at again for 30 days. What the judges
  disagreed on is in `logo-fill/disagreements.json` on `health-data`, with
  both picks and reasons, for a person to settle by hand.
- Not answered → stays in the queue. Unjudged candidates expire after 21
  days; the finder stops queueing at 900 waiting.

The public dashboard (`/dashboard`, under "Logo issues") shows how many
candidates are waiting and since when — a number that only grows means this
session is not running.
