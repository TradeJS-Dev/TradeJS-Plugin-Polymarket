import { day, field, source, observe } from './protocol';
import { settings, type Link } from './link';
import { quotes, projectBook } from './book';
import { history, projectHistory } from './history';
export { hashRules, planCollection, type Link } from './link';
export { parsePoint } from './history';
const book = {
  ...source,
  id: 'polymarket.outcomeQuotes',
  lookbackMs: day,
  maxAgeMs: 120000,
  resources: {
    market: { url: 'https://gamma-api.polymarket.com/markets' },
    book: { url: 'https://clob.polymarket.com/book' },
  },
  parseParams: settings,
  collect: quotes,
  project: projectBook,
  fields: {
    outcomeMidPct: field(
      'global',
      'percent',
      'Midpoint of the verified outcome book',
    ),
    outcomeSpreadPp: field('global', 'pp', 'Best ask minus best bid'),
    outcomeMidChange1hPp: field(
      'global',
      'pp',
      'Midpoint change over one hour',
    ),
  },
};
const prices = {
  ...source,
  id: 'polymarket.outcomeHistory',
  lookbackMs: day,
  maxAgeMs: day,
  resources: {
    history: { url: 'https://data-api.polymarket.com/v2/prices-history' },
  },
  parseParams: settings,
  collect: history,
  project: projectHistory,
  fields: {
    outcomePricePct: field(
      'global',
      'percent',
      'Diagnostic historical outcome price',
    ),
  },
};
export const dataProviderEntries = [
  { id: 'polymarket', apiVersion: 1, datasets: [book, prices] },
] as const;
export function createObserveInputs(
  link: Link,
  options: {
    maxAgeMs?: number;
    maxSpreadPp?: number;
    reconstructionDelayMs?: number;
  } = {},
) {
  const p = settings({ ...link, ...options });
  if (p.historical && !p.reconstructionDelayMs)
    throw Error('Historical links require explicit delay');
  return [
    ...(p.historical ? [] : [observe(book.id, p)]),
    ...(p.reconstructionDelayMs ? [observe(prices.id, p)] : []),
  ];
}
