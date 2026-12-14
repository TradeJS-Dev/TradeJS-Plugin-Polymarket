import {
  day,
  integer,
  params,
  object,
  list,
  delayOf,
  type Values,
} from './protocol';
export type Link = {
  eventId: string;
  marketId: string;
  conditionId: string;
  tokenId: string;
  side: 'Yes' | 'No';
  rulesHash: string;
  version: number;
  validFrom: number;
  validTo: number;
  confirmedAt: number;
  observeUntil: number;
  closedAt?: number | null;
  eventAt?: number | null;
  historical?: boolean;
};
const keys = [
  'eventId',
  'marketId',
  'conditionId',
  'tokenId',
  'side',
  'rulesHash',
  'version',
  'validFrom',
  'validTo',
  'confirmedAt',
  'observeUntil',
  'closedAt',
  'eventAt',
  'historical',
  'maxAgeMs',
  'maxSpreadPp',
  'reconstructionDelayMs',
];
function match(x: unknown, re: RegExp) {
  if (typeof x !== 'string' || !re.test(x))
    throw Error('Invalid event, market, token or rules');
  return x;
}
export function settings(raw: unknown) {
  const p = params(raw, keys);
  if (p.side !== 'Yes' && p.side !== 'No')
    throw Error('Binary outcome required');
  const validFrom = integer(p.validFrom, 1),
    confirmedAt = integer(p.confirmedAt, 1),
    validTo = integer(p.validTo, validFrom + 1);
  const observeUntil = integer(p.observeUntil, validFrom + 1);
  if (p.historical !== undefined && typeof p.historical !== 'boolean')
    throw Error('Invalid historical flag');
  const maxSpreadPp = p.maxSpreadPp === undefined ? 5 : p.maxSpreadPp;
  if (
    typeof maxSpreadPp !== 'number' ||
    !(maxSpreadPp > 0 && maxSpreadPp <= 100)
  )
    throw Error('Invalid spread');
  return {
    eventId: match(p.eventId, /^us\.fomc\.decision:[a-zA-Z0-9._-]{1,100}$/),
    marketId: match(p.marketId, /^\d{1,40}$/),
    conditionId: match(p.conditionId, /^0x[a-fA-F0-9]{64}$/),
    tokenId: match(p.tokenId, /^\d{1,78}$/),
    side: p.side,
    rulesHash: match(p.rulesHash, /^[a-f0-9]{64}$/),
    version: integer(p.version, 1),
    validFrom,
    validTo,
    confirmedAt,
    observeUntil,
    closedAt: p.closedAt == null ? null : integer(p.closedAt, 1),
    eventAt: p.eventAt == null ? null : integer(p.eventAt, 1),
    historical: p.historical ?? false,
    maxAgeMs:
      p.maxAgeMs === undefined ? 120000 : integer(p.maxAgeMs, 1, 120000),
    maxSpreadPp,
    reconstructionDelayMs: delayOf(p.reconstructionDelayMs),
  };
}
export type Config = ReturnType<typeof settings>;
export function windowOf(p: Config) {
  const to = Math.min(
    p.observeUntil,
    p.validTo,
    p.closedAt ?? Infinity,
    p.eventAt ?? Infinity,
  );
  const from = Math.max(
    p.observeUntil - day,
    p.validFrom,
    p.historical ? 0 : p.confirmedAt,
  );
  return { from, to };
}
export async function hashRules(question: string, description: string) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([question, description]),
  );
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}
export async function binding(p: Config) {
  return hashRules('link-v1', JSON.stringify(identity(p)));
}
export function identity(p: Config): Values {
  const {
    eventId,
    marketId,
    conditionId,
    tokenId,
    side,
    rulesHash,
    version,
    validFrom,
    validTo,
    confirmedAt,
    observeUntil,
    historical,
  } = p;
  return {
    eventId,
    marketId,
    conditionId,
    tokenId,
    side,
    rulesHash,
    version,
    validFrom,
    validTo,
    confirmedAt,
    observeUntil,
    historical,
  };
}
export async function checkMarket(answer: unknown, p: Config) {
  const markets = list(answer);
  if (markets.length !== 1) throw Error('Ambiguous market');
  const m = object(markets[0]);
  if (m.id !== p.marketId || m.conditionId !== p.conditionId)
    throw Error('Wrong market');
  if (m.closed === true || m.active === false) return 'closed';
  if (
    m.closed !== false ||
    m.active !== true ||
    typeof m.question !== 'string' ||
    typeof m.description !== 'string'
  )
    throw Error('Unverified market');
  const array = (x: unknown) => list(typeof x === 'string' ? JSON.parse(x) : x);
  const outcomes = array(m.outcomes),
    tokens = array(m.clobTokenIds);
  if (
    outcomes.length !== 2 ||
    !outcomes.includes('Yes') ||
    !outcomes.includes('No') ||
    tokens.length !== 2 ||
    new Set(tokens).size !== 2 ||
    tokens[outcomes.indexOf(p.side)] !== p.tokenId ||
    (await hashRules(m.question, m.description)) !== p.rulesHash
  )
    return 'changed';
  return 'active';
}
// The project persists the per-event ledger before dispatch, including retries.
export function planCollection(
  link: Link,
  now: number,
  ledger: { remaining: number; lastSlot: number | null },
) {
  const p = settings(link),
    w = windowOf(p),
    slot = Math.floor(integer(now, 0) / 60000);
  if (
    p.historical ||
    now < w.from ||
    now >= w.to ||
    (ledger.lastSlot !== null && integer(ledger.lastSlot, 0) >= slot) ||
    integer(ledger.remaining, 0) < 2
  )
    return null;
  return {
    slot,
    dataset: 'polymarket.outcomeQuotes',
    operation: 'sync' as const,
    subjects: ['global'],
    from: Math.max(w.from, slot * 60000),
    to: Math.min(w.to, (slot + 1) * 60000),
    params: p,
    maxRequests: Math.min(4, ledger.remaining),
  };
}
