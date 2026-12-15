import type { DataInput, DataRequirement } from '@tradejs/types';
import { day, source, observe } from './protocol';
import { settings, windowOf, type Link } from './link';
import { quotes, projectBook } from './book';
import { history, projectHistory } from './history';
export { hashRules, planCollection, type Link } from './link';
export { parsePoint } from './history';
function quoteSettings(raw: unknown) {
  const p = settings(raw);
  const window = windowOf(p);
  if (p.historical || window.from >= window.to)
    throw Error(
      'Quotes require a prospective link with a valid observation window',
    );
  return p;
}
const quoteField = (unit: string, description: string) => ({
  scope: 'global' as const,
  unit,
  description,
  ai: true,
});
const book = {
  ...source,
  id: 'polymarket.outcomeQuotes',
  projectionVersion: 2,
  lookbackMs: day,
  maxAgeMs: 120000,
  resources: {
    market: { url: 'https://gamma-api.polymarket.com/markets' },
    book: { url: 'https://clob.polymarket.com/book' },
  },
  parseParams: quoteSettings,
  collect: quotes,
  project: projectBook,
  fields: {
    outcomeMidPct: quoteField(
      'percent',
      'Midpoint of the verified outcome book',
    ),
    outcomeSpreadPp: quoteField('pp', 'Best ask minus best bid'),
    outcomeMidChange1hPp: quoteField('pp', 'Midpoint change over one hour'),
  },
};
const prices = {
  ...source,
  id: 'polymarket.outcomeHistory',
  projectionVersion: 1,
  observeOnly: true,
  lookbackMs: day,
  maxAgeMs: day,
  resources: {
    history: { url: 'https://data-api.polymarket.com/v2/prices-history' },
  },
  parseParams: settings,
  collect: history,
  project: projectHistory,
  fields: {
    outcomePricePct: {
      scope: 'global' as const,
      unit: 'percent',
      description: 'Diagnostic historical outcome price',
      ai: false,
    },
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
    ...(p.historical ? [] : [observe(book, p)]),
    ...(p.reconstructionDelayMs ? [observe(prices, p)] : []),
  ];
}

/** The hour change is opt-in so a required midpoint works from the first quote. */
export function createGateBinding(
  link: Link,
  {
    mode = 'optional',
    includeHourChange = false,
    ...limits
  }: {
    mode?: 'optional' | 'required';
    maxAgeMs?: number;
    maxSpreadPp?: number;
    includeHourChange?: boolean;
  } = {},
) {
  if (mode !== 'optional' && mode !== 'required')
    throw Error('Invalid gate mode');
  const params = quoteSettings({ ...link, ...limits });
  if (params.reconstructionDelayMs !== null)
    throw Error('Reconstructed prices cannot be used as gate inputs');
  const { id: dataset, schemaVersion, projectionVersion } = book;
  const binding = { dataset, schemaVersion, projectionVersion };
  const fields = Object.keys(book.fields).filter(
    (key) => includeHourChange || key !== 'outcomeMidChange1hPp',
  );
  const requirements: DataRequirement[] = [{ ...binding, fields }];
  const dataInputs: DataInput[] = [{ ...binding, mode, params }];
  return { dataInputs, requirements };
}
