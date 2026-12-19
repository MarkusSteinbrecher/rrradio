import { titleCase } from './format';
import type { ParsedTitle } from './icyMetadata';

/** Pure request/parse helpers for RadioKing's public current-track feed,
 *  kept out of src/builtins.ts so they unit-test without its fetch glue.
 *  RadioKing hosts small independent web radios; the feed is the one its
 *  own embeddable player reads: CORS `*`, no auth, JSON:
 *
 *    { "artist": "Juca Chaves", "title": "Presidente Bossa Nova",
 *      "started_at": "2026-12-06T11:18:11+0000",
 *      "end_at": "2026-12-06T11:20:22+0000", "is_live": false,
 *      "cover": "https://image.radioking.io/radios/…", "default_cover": false }
 *
 *  A radio is addressed by its numeric id or by its slug, on two
 *  different paths; a stream address carries one or the other. */

const API = 'https://api.radioking.io';

/** A track that ended longer ago than this means the feed stopped. */
export const RADIOKING_STALE_MS = 30 * 60_000;

export type RadiokingRef = { id: string } | { slug: string };

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;

function slugRef(slug: string | undefined): RadiokingRef | null {
  return slug && SLUG_RE.test(slug) ? { slug: slug.toLowerCase() } : null;
}

/** The radio behind a RadioKing stream address:
 *    listen.radioking.com/radio/<id>/stream/<n>   → id
 *    play.radioking.io/<slug>[/<n>]               → slug
 *    www.radioking.com/play/<slug>[/<n>]          → slug
 *  Null for anything else. */
export function radiokingRef(streamUrl: string | undefined): RadiokingRef | null {
  let url: URL;
  try {
    url = new URL(streamUrl ?? '');
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  if (host === 'listen.radioking.com') {
    return parts[0] === 'radio' && /^\d+$/.test(parts[1] ?? '') ? { id: parts[1] } : null;
  }
  if (host === 'play.radioking.io') return slugRef(parts[0]);
  if (host === 'www.radioking.com' || host === 'radioking.com') {
    return parts[0] === 'play' ? slugRef(parts[1]) : null;
  }
  return null;
}

/** A catalog `metadataUrl` override: the radio's slug. */
export function radiokingOverride(metadataUrl: string | undefined): RadiokingRef | null {
  return slugRef(metadataUrl?.trim());
}

export function radiokingUrl(ref: RadiokingRef): string {
  return 'id' in ref
    ? `${API}/widgets/api/v1/radio/${ref.id}/track/current`
    : `${API}/widget/radio/${encodeURIComponent(ref.slug)}/track/current`;
}

export interface RadiokingTrack {
  artist?: string | null;
  title?: string | null;
  end_at?: string | null;
  cover?: string | null;
  default_cover?: boolean;
}

function tidy(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').replace(/\.(mp3|wav|m4a)$/i, '').trim();
}

/** Caseless (CJK) and empty text count as caps so they don't veto. */
function isCaps(s: string): boolean {
  return !/\p{Ll}/u.test(s);
}

function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** Parse one answer. Returns null when there is no current track: no
 *  title, a feed that stopped, or a station ident (no artist, and the
 *  title contains the station's name: "This is Radio Good News"). An
 *  `Artist - Title` title is split when there is no separate artist. The
 *  cover is left out when it is the radio's default image, so the app
 *  keeps the station logo or looks the cover up itself. */
export function parseRadioking(
  data: RadiokingTrack | null | undefined,
  opts: { stationName?: string; now?: number } = {},
): ParsedTitle | null {
  if (!data || typeof data !== 'object') return null;
  const end = typeof data.end_at === 'string' ? Date.parse(data.end_at.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN;
  if (Number.isFinite(end) && (opts.now ?? Date.now()) - end > RADIOKING_STALE_MS) return null;

  let title = tidy(typeof data.title === 'string' ? data.title : '');
  let artist = tidy(typeof data.artist === 'string' ? data.artist : '');
  if (!artist) {
    const idx = title.indexOf(' - ');
    if (idx > 0 && idx < title.length - 3) {
      artist = title.slice(0, idx).trim();
      title = title.slice(idx + 3).trim();
    }
  }
  // ALL-CAPS tags → Title Case, only when the whole pair is caps, so
  // "INXS - Good times" keeps its band name.
  if (/\p{Lu}/u.test(artist + title) && isCaps(artist) && isCaps(title)) {
    artist = titleCase(artist);
    title = titleCase(title);
  }
  if (!title) return null;
  const name = squash(opts.stationName ?? '');
  if (!artist && name && squash(title).includes(name)) return null;

  const cover = typeof data.cover === 'string' ? data.cover : '';
  return {
    artist: artist || undefined,
    track: title,
    raw: artist ? `${artist} - ${title}` : title,
    coverUrl: !data.default_cover && /^https:\/\//i.test(cover) ? cover : undefined,
  };
}
