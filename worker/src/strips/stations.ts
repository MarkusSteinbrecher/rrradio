/** The catalog stations the strips play, by the key each schedule uses.
 *  src/strips.test.ts checks that every id is in the published catalog. */

/** Catalog station on each Sportschau event channel. */
export const SPORTSCHAU_STATIONS: Readonly<Record<string, string>> = {
  liga1konferenz: 'de-fu-ball-bundesliga-konferenz',
  liga1spiel1: 'de-fu-ball-bundesliga-spiel-1',
  liga1spiel2: 'de-fu-ball-bundesliga-spiel-2',
  liga1spiel3: 'de-fu-ball-bundesliga-spiel-3',
  liga1spiel4: 'de-fu-ball-bundesliga-spiel-4',
  liga1spiel5: 'de-fu-ball-bundesliga-spiel-5',
  liga1spiel6: 'de-fu-ball-bundesliga-spiel-6',
  liga1spiel7: 'de-sportschau-live-1-bundesliga-spiel-7',
  liga1spiel8: 'de-fu-ball-bundesliga-spiel-8',
  liga1spiel9: 'de-fu-ball-bundesliga-spiel-9',
  liga2konferenz: 'de-fu-ball-bundesliga-2-konferenz',
  liga2spiel1: 'de-fu-ball-bundesliga-2-spiel-1',
  liga2spiel2: 'de-fu-fball-bundesliga-2-spiel-2',
  liga2spiel3: 'de-fu-ball-bundesliga-2-spiel-3',
  liga2spiel4: 'de-fu-ball-bundesliga-2-spiel-4',
  liga2spiel5: 'de-fu-ball-bundesliga-2-spiel-5',
  liga2spiel6: 'de-fu-ball-bundesliga-2-spiel-6',
  liga2spiel7: 'de-fu-ball-bundesliga-2-spiel-7',
  liga2spiel8: 'de-fu-ball-bundesliga-2-spiel-8',
  liga2spiel9: 'de-fu-ball-bundesliga-2-spiel-9',
};

export const RAC1_STATIONS: Readonly<Record<string, string>> = { rac1: 'es-rac1', rac1plus: 'es-rac1-1' };

/** Services read for live sport, each with the catalog station that
 *  plays it. The Sports Extra services are understood below, but the
 *  catalog has no station for them. */
export const BBC_SPORT_STATIONS: Readonly<Record<string, string>> = {
  bbc_radio_five_live: 'builtin-bbc-radio-5-live',
  bbc_radio_scotland_fm: 'builtin-bbc-radio-scotland',
};

export const NRK_SPORT_STATION_ID = 'no-nrk-sport';
export const RAI_RADIO1_STATION_ID = 'builtin-rai-radio-1';
