import { describe, expect, it } from 'vitest';
import type { EventCard, Strip } from '../worker/src/strips/types';
import { EDITORIAL_STRIPS } from '../worker/src/strips/editorial';
import * as feed from '../worker/src/strips/stations';
import catalog from '../public/stations.json';
import { eventMatches, searchStrips, stripView, stripsAt, whenLabel, type EventItem } from './strips';
import type { Station } from './types';

const at = (iso: string) => Date.parse(iso);
const byId = (id: string): Station | undefined =>
  id === 'gone' ? undefined : ({ id, name: id, streamUrl: `https://example.com/${id}` } as Station);
const event = (title: string, start: string, end: string, extra: Partial<EventCard> = {}): EventCard => ({
  type: 'event', id: `${title}${start}`, stationId: 'a', title, label: { en: 'Football' }, icon: 'football', keywords: 'Football Fußball soccer', start, end, ...extra,
});
const CARDS = [
  event('Bayern München gegen Hertha BSC', '2026-12-01T19:30:00Z', '2026-12-01T22:55:00Z', { detail: 'DFB-Pokal', stationId: 'zwei' }),
  event('VfB Stuttgart gegen Dynamo Dresden', '2026-12-01T16:45:00Z', '2026-12-01T20:10:00Z', { detail: 'DFB-Pokal' }),
  event('Bayer Leverkusen gegen RB Leipzig', '2026-12-02T16:45:00Z', '2026-12-02T20:10:00Z', { detail: 'DFB-Pokal' }),
  event('V-cup, langrenn', '2026-12-12T12:00:00Z', '2026-12-12T13:40:00Z', { detail: 'Sprint, finale', label: { en: 'Winter sports' }, keywords: 'Winter sports ski', stationId: 'nrk' }),
  event('Aalesund – Bodø/Glimt', '2026-12-05T17:00:00Z', '2026-12-05T19:00:00Z', { stationId: 'nrk' }),
  event('Lost – Station', '2026-12-01T16:45:00Z', '2026-12-01T20:10:00Z', { stationId: 'gone' }),
];
const strip = (extra: Partial<Strip> = {}): Strip => ({
  id: 'live-sport', title: { en: 'Live sport' }, badge: 'Beta', placement: 'afterCountries', aheadHours: 24, limit: 12, searchable: true, cards: CARDS, ...extra,
});
const now = at('2026-12-01T17:00:00Z');
const titles = (s: Strip, t = now) => (stripView(s, byId, t)?.items ?? []).map((i) => (i as EventItem).title);

describe('stripView', () => {
  it('shows events on air first, then those inside the window, on known stations', () => {
    expect(stripView(strip(), byId, now)?.items.map((i) => [i.station.id, (i as EventItem).live, (i as EventItem).subtitle])).toEqual([
      ['a', true, 'Football · DFB-Pokal'],
      ['zwei', false, 'Football · DFB-Pokal'],
      ['a', false, 'Football · DFB-Pokal'],
    ]);
  });

  it('is absent when nothing is near, and caps the cards', () => {
    expect(stripView(strip(), byId, at('2026-11-29T12:00:00Z'))).toBeNull();
    expect(stripView(strip(), byId, at('2026-12-20T12:00:00Z'))).toBeNull();
    expect(titles(strip({ limit: 2 }))).toHaveLength(2);
  });

  it('shows station cards inside their dates and skips card types it does not know', () => {
    const cards = [
      { type: 'station', id: '1', stationId: 'a', text: { en: 'Carols' } },
      { type: 'station', id: '2', stationId: 'b', end: '2026-11-01T00:00:00Z' },
      { type: 'station', id: '3', stationId: 'c', start: '2026-12-24T00:00:00Z' },
      { type: 'hologram', id: '4' },
    ] as unknown as Strip['cards'];
    expect(stripView(strip({ cards }), byId, now)?.items).toEqual([{ kind: 'station', station: byId('a'), text: 'Carols' }]);
  });
});

describe('stripsAt', () => {
  it('puts a strip with an unknown place after the countries', () => {
    const odd = strip({ id: 'odd', placement: 'ceiling' as Strip['placement'] });
    expect(stripsAt([strip({ placement: 'top' }), odd], 'afterCountries').map((s) => s.id)).toEqual(['odd']);
  });
});

describe('search', () => {
  it('matches on teams, competition and sport, whatever the case, accents or hyphens', () => {
    for (const q of ['DFB-Pokal', 'dfb pokal', 'bayern munchen', 'hertha pokal', 'Fußball', 'fussball']) expect(eventMatches(CARDS[0], q)).toBe(true);
    for (const q of ['dortmund', '  ', 'ayern']) expect(eventMatches(CARDS[0], q)).toBe(false);
    expect(eventMatches(CARDS[4], 'bodo glimt')).toBe(true);
    expect(eventMatches(CARDS[3], 'football')).toBe(false);
    expect(eventMatches(event('Bologna – Roma', '', '', { detail: 'Serie A' }), 'serie a')).toBe(true);
    expect(eventMatches(event('Radiosporten', '', '', { detail: 'Før 29. serierunde, alle kamper' }), 'serie a')).toBe(false);
    expect(eventMatches(event('X', '', '', { keywords: 'Футбол' }), 'футбол')).toBe(true);
  });

  it('finds events beyond the window, in searchable strips only', () => {
    const early = at('2026-11-25T12:00:00Z');
    expect(searchStrips([strip()], 'pokal', byId, early)[0].items).toHaveLength(3);
    expect(searchStrips([strip()], 'jazz', byId, early)).toEqual([]);
    expect(searchStrips([strip({ searchable: false })], 'pokal', byId, early)).toEqual([]);
  });
});

describe('feed stations', () => {
  it('are all in the published catalog', () => {
    const known = new Set((catalog as { stations: Array<{ id: string }> }).stations.map((s) => s.id));
    const used = [
      ...Object.values(feed).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v))),
      ...EDITORIAL_STRIPS.flatMap((s) => s.cards.map((c) => c.stationId)),
    ];
    expect(used.length).toBeGreaterThan(20);
    expect(used.filter((id) => !known.has(id))).toEqual([]);
  });
});

describe('whenLabel', () => {
  it('adds the date only for an event more than six days off', () => {
    const noon = at('2026-12-01T12:00:00Z');
    expect(whenLabel(at('2026-12-05T14:30:00Z'), 'en-GB', noon)).not.toMatch(/Dec/);
    expect(whenLabel(at('2026-12-12T14:30:00Z'), 'en-GB', noon)).toMatch(/12 Dec/);
  });
});
