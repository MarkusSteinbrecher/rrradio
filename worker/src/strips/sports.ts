import type { Localized } from './types';

/** The sports a source can name. A new one needs a row here (and a web
 *  icon in src/sport-icons.ts; without it the web shows the cup). */
export type Sport =
  | 'football'
  | 'cricket'
  | 'rugby'
  | 'motorsport'
  | 'tennis'
  | 'golf'
  | 'handball'
  | 'icehockey'
  | 'winter'
  | 'cycling'
  | 'athletics'
  | 'other';

/** One game (or race) as a source reads it off its schedule. */
export interface SportGame {
  /** "Bayern München gegen Hertha BSC", or "V-cup, langrenn". */
  title: string;
  /** Competition or detail: "DFB-Pokal", "Sprint, finale". */
  subtitle?: string;
  sport: Sport;
  stationId: string;
  from: number;
  to: number;
}

interface SportInfo {
  label: Localized;
  symbol: string;
  /** Search words beyond the labels. */
  words?: string;
}

export const SPORTS: Record<Sport, SportInfo> = {
  football: {
    label: { en: 'Football', de: 'Fußball', es: 'Fútbol', fr: 'Football', hu: 'Labdarúgás', it: 'Calcio', ro: 'Fotbal', ru: 'Футбол' },
    symbol: 'soccerball',
    words: 'soccer fotball foci futbol',
  },
  cricket: {
    label: { en: 'Cricket', es: 'Críquet', hu: 'Krikett', ro: 'Crichet', ru: 'Крикет' },
    symbol: 'cricket.ball',
  },
  rugby: { label: { en: 'Rugby', hu: 'Rögbi', ro: 'Rugbi', ru: 'Регби' }, symbol: 'figure.rugby' },
  motorsport: {
    label: { en: 'Motorsport', es: 'Automovilismo', fr: 'Sport automobile', hu: 'Autósport', it: 'Motori', ro: 'Motorsport', ru: 'Автоспорт' },
    symbol: 'flag.checkered',
    words: 'formula 1 f1 racing',
  },
  tennis: { label: { en: 'Tennis', es: 'Tenis', hu: 'Tenisz', ro: 'Tenis', ru: 'Теннис' }, symbol: 'tennisball' },
  golf: { label: { en: 'Golf', ru: 'Гольф' }, symbol: 'figure.golf' },
  handball: {
    label: { en: 'Handball', es: 'Balonmano', hu: 'Kézilabda', it: 'Pallamano', ro: 'Handbal', ru: 'Гандбол' },
    symbol: 'figure.handball',
    words: 'håndball',
  },
  icehockey: {
    label: { en: 'Ice hockey', de: 'Eishockey', es: 'Hockey sobre hielo', fr: 'Hockey sur glace', hu: 'Jégkorong', it: 'Hockey su ghiaccio', ro: 'Hochei pe gheață', ru: 'Хоккей' },
    symbol: 'hockey.puck',
    words: 'ishockey',
  },
  winter: {
    label: { en: 'Winter sports', de: 'Wintersport', es: 'Deportes de invierno', fr: 'Sports d’hiver', hu: 'Téli sportok', it: 'Sport invernali', ro: 'Sporturi de iarnă', ru: 'Зимние виды спорта' },
    symbol: 'figure.skiing.crosscountry',
    words: 'ski skiing biathlon langlauf',
  },
  cycling: {
    label: { en: 'Cycling', de: 'Radsport', es: 'Ciclismo', fr: 'Cyclisme', hu: 'Kerékpár', it: 'Ciclismo', ro: 'Ciclism', ru: 'Велоспорт' },
    symbol: 'figure.outdoor.cycle',
    words: 'sykkel',
  },
  athletics: {
    label: { en: 'Athletics', de: 'Leichtathletik', es: 'Atletismo', fr: 'Athlétisme', hu: 'Atlétika', it: 'Atletica', ro: 'Atletism', ru: 'Лёгкая атлетика' },
    symbol: 'figure.run',
    words: 'friidrett',
  },
  other: { label: { en: 'Sport', es: 'Deporte', it: 'Sport', ru: 'Спорт' }, symbol: 'trophy' },
};

/** Every name of the sport plus its extra words, for the search. */
export function sportKeywords(sport: Sport): string {
  const { label, words } = SPORTS[sport];
  return [...new Set([...Object.values(label), ...(words ? [words] : [])])].join(' ');
}
