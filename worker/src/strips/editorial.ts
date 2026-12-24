import type { Strip } from './types';

/**
 * Strips written by hand. Add one here and it shows in every app once the
 * Worker is deployed; no app release. Example:
 *
 *   {
 *     id: 'christmas',
 *     title: { en: 'Christmas radio', de: 'Weihnachtsradio' },
 *     placement: 'top',
 *     cards: [{
 *       type: 'station', id: 'christmas:x', stationId: '<catalog id>',
 *       text: { en: 'Carols around the clock' },
 *       start: '2027-12-01T00:00:00Z', end: '2027-12-27T00:00:00Z',
 *     }],
 *   }
 */
export const EDITORIAL_STRIPS: readonly Strip[] = [];
