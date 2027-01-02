/**
 * Automation-system formats some stations put into `StreamTitle` verbatim
 * instead of "Artist - Title" (#1045). Shown as they come they are noise,
 * so each is reduced to artist + track, or to "nothing playing" for
 * spots, liners and idents.
 *
 * `parseRawFormat` returns:
 *  - a ParsedTitle when the string is one of these formats and names a song
 *  - `null` when it is one of these formats but not a song (show nothing)
 *  - `undefined` when it is none of them (caller uses the plain split)
 */

import type { ParsedTitle } from './icyMetadata';

function song(artist: string, track: string): ParsedTitle | null {
  const a = artist.trim();
  const t = track.trim();
  if (!a || !t) return null;
  return { artist: a, track: t, raw: `${a} - ${t}` };
}

/** Triton / iHeart cue: `Artist - text="Title" song_spot="M" length="…" …`.
 *  `song_spot` is "M" for music and "T" for everything else; older
 *  encoders leave it out, then a spot has no artist or repeats the text.
 *  Talk stations name the running show in a row whose "artist" is the
 *  stream id (`zc3223 - text="Coast to Coast AM" song_spot="T"`); that is
 *  kept as a title without an artist. */
function parseTritonCue(t: string): ParsedTitle | null | undefined {
  const at = t.indexOf('text="');
  if (at < 0) return undefined;
  const m = /^(.*?)\s*-?\s*text="([^"]*)"(.*)$/s.exec(t);
  if (!m) return null; // cut off before the closing quote
  const [, artist, title, rest] = m;
  if (/^zc\d+$/i.test(artist.trim())) {
    const show = title.replace(/&amp;/g, '&').trim();
    return show && !/^spot block/i.test(show) ? { track: show, raw: show } : null;
  }
  const spot = /\bsong_spot="([^"]*)"/.exec(rest)?.[1];
  if (spot !== undefined && spot !== 'M') return null;
  if (spot === undefined && (artist.trim() === title.trim() || /^spot block/i.test(title))) return null;
  return song(artist, title);
}

/** `title="Liar",artist="JELLY ROLL",url="…"` */
function parseKeyedPairs(t: string): ParsedTitle | null | undefined {
  if (!/^title="/.test(t)) return undefined;
  const title = /^title="([^"]*)"/.exec(t)?.[1] ?? '';
  const artist = /[, ]artist="([^"]*)"/.exec(t)?.[1] ?? '';
  return song(artist, title);
}

/** `adw_ad:<artist|true>;durationMilliseconds:…;artist:…;title:…;album:…`
 *  — `adw_ad:true` marks an advert. */
function parseAdwizz(t: string): ParsedTitle | null | undefined {
  if (!t.startsWith('adw_ad:')) return undefined;
  const fields = new Map<string, string>();
  for (const part of t.split(';')) {
    const i = part.indexOf(':');
    if (i > 0) fields.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  if (fields.get('adw_ad') === 'true') return null;
  return song(fields.get('artist') ?? '', fields.get('title') ?? '');
}

/** `~`-separated rows. Mediaset (R101, Radio 105, Virgin Radio Italy,
 *  Radio Monte Carlo) sends `Title~Artist~Album~Year~ISRC~Length~…`, with
 *  an empty artist for idents and news. A four-field row ending in a year
 *  is `Artist~Title~Album~Year`. */
function parseTildeRow(t: string): ParsedTitle | null | undefined {
  const f = t.split('~');
  if (f.length >= 5) return song(f[1], f[0]);
  if (f.length === 4 && /^\d{4}$/.test(f[3].trim())) return song(f[0], f[1]);
  return undefined;
}

export function parseRawFormat(t: string): ParsedTitle | null | undefined {
  for (const parse of [parseAdwizz, parseKeyedPairs, parseTritonCue, parseTildeRow]) {
    const result = parse(t);
    if (result !== undefined) return result;
  }
  return undefined;
}
