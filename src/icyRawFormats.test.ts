import { describe, expect, it } from 'vitest';
import { extractStreamTitle, parseStreamTitle } from './icyMetadata';
import { parseRawFormat } from './icyRawFormats';

const song = (artist: string, track: string) => ({ artist, track, raw: `${artist} - ${track}` });

describe('parseRawFormat — Triton cue', () => {
  it('reads artist and title from a music cue', () => {
    const raw =
      'John Parr - text="St. Elmo\'s Fire" song_spot="M" spotInstanceId="-1" length="00:04:06" MediaBaseId="1091460" TAID="0" TPID="1018129" cartcutId="705337" amgArtworkURL="https://i.iheart.com/v3/catalog/track/1018129?ops=fit(200,200)"';
    expect(parseRawFormat(raw)).toEqual(song('John Parr', "St. Elmo's Fire"));
  });

  it('keeps dashes inside the artist and the title', () => {
    expect(parseRawFormat('Jay-Z - text="03\' Bonnie - Clyde" song_spot="M" length="00:03:25"'))
      .toEqual(song('Jay-Z', "03' Bonnie - Clyde"));
  });

  it('keeps the show name a talk station sends under its stream id', () => {
    expect(parseRawFormat('zc3223 - text="Coast to Coast AM Weekend" song_spot="T" length="01:00:00"'))
      .toEqual({ track: 'Coast to Coast AM Weekend', raw: 'Coast to Coast AM Weekend' });
    expect(parseRawFormat('zc301 - text="The Odd Couple w/Rob Parker &amp; Kelvin Washington" song_spot="T"'))
      .toEqual({ track: 'The Odd Couple w/Rob Parker & Kelvin Washington', raw: 'The Odd Couple w/Rob Parker & Kelvin Washington' });
    expect(parseRawFormat('zc301 - text="" song_spot="T"')).toBeNull();
  });

  it('shows nothing for spots, liners and voice tracks', () => {
    expect(parseRawFormat('- text="Procter & Gamble" song_spot="T" spotInstanceId="123" length="00:00:30"')).toBeNull();
    expect(parseRawFormat('Best Variety of the 80s Thru Today - text="SUNNY 99.1" song_spot="T" MediaBaseId="0"')).toBeNull();
  });

  it('handles cues without song_spot', () => {
    expect(parseRawFormat('Stella Lefty - text="Boston" length="00:02:49"')).toEqual(song('Stella Lefty', 'Boston'));
    expect(parseRawFormat('- text="Spot Block End" amgTrackId="9876543" length="00:00:00" show=""')).toBeNull();
    expect(parseRawFormat('Nfl Primetime Promos 6 - text="Nfl Primetime Promos 6" http://www.iheartradio.com')).toBeNull();
  });

  it('shows nothing for a cue cut off inside the title', () => {
    expect(parseRawFormat('HARRY CHAPIN - text="Cat')).toBeNull();
  });
});

describe('parseRawFormat — other automation formats', () => {
  it('reads title="…",artist="…" pairs', () => {
    expect(parseRawFormat('title="Hot Girl Bummer",artist="BLACKBEAR",url="song_spot=\\"M\\""'))
      .toEqual(song('BLACKBEAR', 'Hot Girl Bummer'));
    expect(parseRawFormat('title="",artist="",url=""')).toBeNull();
  });

  it('reads adw_ad rows and drops adverts', () => {
    expect(parseRawFormat('adw_ad:LITTLE MIX;durationMilliseconds:180000;artist:LITTLE MIX;title:BLACK MAGIC;album:'))
      .toEqual(song('LITTLE MIX', 'BLACK MAGIC'));
    expect(parseRawFormat('adw_ad:true;durationMilliseconds:30000;artist:true;title:')).toBeNull();
  });

  it('reads Mediaset rows (title first)', () => {
    const raw =
      "I Got Id~Pearl Jam~~1995~~264~2026-12-21T06:38:50~2026-12-21T06:41:24~Virgin Radio Hard Rock~154.80~87db6d39-905a-41db-8e3c-d2df327abefd";
    expect(parseRawFormat(raw)).toEqual(song('Pearl Jam', 'I Got Id'));
  });

  it('shows nothing for a Mediaset ident or news row (no artist)', () => {
    expect(parseRawFormat('Radio 105 Trap~~~2019~~120~2026-12-21T01:06:22~2026-12-21T01:06:23~Radio 105 Trap~1.26~db38a13a'))
      .toBeNull();
  });

  it('reads four-field rows ending in a year (artist first)', () => {
    expect(parseRawFormat('Glenn Frey~The Heat Is On~Beverly Hills Cop / Ost~1984'))
      .toEqual(song('Glenn Frey', 'The Heat Is On'));
  });

  it('leaves ordinary titles alone', () => {
    for (const t of ['Pet Shop Boys - Liberation', 'Wir sind der Westen.', 'A~B', 'Context - Small Town']) {
      expect(parseRawFormat(t)).toBeUndefined();
    }
  });
});

describe('parseStreamTitle with raw formats', () => {
  it('returns the cleaned song', () => {
    expect(parseStreamTitle('Don Mclean - text="American Pie" song_spot="M" length="00:08:30"'))
      .toEqual(song('Don Mclean', 'American Pie'));
  });

  it('returns null for a spot, so nothing is shown', () => {
    expect(parseStreamTitle('- text="Spot Block End" length="00:00:00"')).toBeNull();
  });
});

describe('extractStreamTitle', () => {
  it('keeps apostrophes inside the title', () => {
    expect(extractStreamTitle("StreamTitle='Fleetwood Mac - Don't Stop';StreamUrl='';")).toBe("Fleetwood Mac - Don't Stop");
  });

  it('stops at the first field terminator', () => {
    expect(extractStreamTitle("StreamTitle='ROCK ANTENNE - Indie';AdCreativeId='11357';AdTitle='x';"))
      .toBe('ROCK ANTENNE - Indie');
  });

  it('falls back to the first quote when the terminator is missing', () => {
    expect(extractStreamTitle("StreamTitle='Abba - SOS'")).toBe('Abba - SOS');
    expect(extractStreamTitle('no title here')).toBe('');
  });
});
