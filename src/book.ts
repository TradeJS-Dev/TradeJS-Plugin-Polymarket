import {
  integer,
  object,
  list,
  read,
  type Request,
  type IO,
  type Page,
  type Reader,
  type Projection,
  type Values,
} from './protocol';
import {
  settings,
  windowOf,
  binding,
  identity,
  checkMarket,
  type Config,
} from './link';
export function decimal(x: unknown) {
  if (typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x)) x = Number(x);
  if (typeof x !== 'number' || !Number.isFinite(x))
    throw Error('Invalid decimal');
  return x;
}
function best(rows: unknown, bid: boolean) {
  let result: { price: number; size: number } | undefined;
  for (const x of list(rows)) {
    const level = object(x),
      price = decimal(level.price),
      size = decimal(level.size);
    if (price < 0 || price > 1 || size <= 0) throw Error('Invalid level');
    if (!result || (bid ? price > result.price : price < result.price))
      result = { price, size };
  }
  return result;
}
function book(raw: unknown, p: Config): Values {
  const b = object(raw);
  if (b.market !== p.conditionId || b.asset_id !== p.tokenId)
    throw Error('Unmatched token');
  const sourceAt = integer(decimal(b.timestamp), 1e12, 9999999999999);
  try {
    const bid = best(b.bids, true),
      ask = best(b.asks, false);
    return {
      sourceAt,
      bid: bid?.price ?? null,
      bidSize: bid?.size ?? null,
      ask: ask?.price ?? null,
      askSize: ask?.size ?? null,
    };
  } catch {
    return { sourceAt, invalid: true };
  }
}
export async function* quotes(q: Request, io: IO): AsyncGenerator<Page> {
  const p = settings(q.params),
    w = windowOf(p),
    now = Date.now(),
    to = Math.min(q.to, w.to);
  if (
    p.historical ||
    q.operation !== 'sync' ||
    now < Math.max(w.from, q.from) ||
    now >= to ||
    q.maxRequests < 2 ||
    q.maxRequests > 4
  )
    throw Error('Invalid live window or budget');
  const state = await checkMarket(
    await read(io, 'market', { id: p.marketId }, to),
    p,
  );
  const value =
    state === 'active'
      ? book(await read(io, 'book', { token_id: p.tokenId }, to), p)
      : {};
  const receivedAt = Date.now();
  if (receivedAt >= to) throw Error('Window closed');
  const key = (await binding(p)) + ':' + receivedAt;
  const meta = { subject: 'global', provenance: 'observed' } as const;
  yield {
    rows: [
      {
        ...meta,
        kind: 'tick',
        eventAt: receivedAt,
        sequence: key,
        key,
        publishedAt: null,
        value: { ...identity(p), ...value, state, receivedAt },
      },
    ],
    coverage: [{ ...meta, from: receivedAt, to: receivedAt + 1 }],
    cursor: null,
    complete: true,
  };
}
export function matching(r: Reader, p: Config) {
  const w = windowOf(p),
    entries = Object.entries(identity(p));
  if (r.asOf < w.from || r.asOf >= w.to) return [];
  return r.rows.filter(
    (row) =>
      row.kind === 'tick' &&
      row.subject === 'global' &&
      row.availableAt <= r.asOf &&
      row.eventAt <= r.asOf &&
      row.eventAt >= w.from &&
      entries.every(([k, v]) => row.value[k] === v),
  );
}
const round = (x: number) => Number(x.toFixed(10));
export function projectBook(r: Reader, raw: Values): Projection {
  const p = settings(raw),
    rows = matching(r, p).filter(
      (row) =>
        row.provenance === 'observed' &&
        Number.isSafeInteger(row.observedAt) &&
        row.observedAt <= row.availableAt,
    ),
    w = windowOf(p);
  if (p.historical || rows.some((row) => row.value.state !== 'active'))
    return { status: 'unavailable', values: {} };
  function sample(t: number) {
    const row = rows
      .filter((x) => x.availableAt <= t && x.kind === 'tick' && x.eventAt <= t)
      .sort(
        (a, b) => b.availableAt - a.availableAt || b.observedAt - a.observedAt,
      )[0];
    if (!row || row.kind !== 'tick') return null;
    const { sourceAt, receivedAt, bid, ask, bidSize, askSize } = row.value;
    if (
      typeof sourceAt !== 'number' ||
      typeof receivedAt !== 'number' ||
      receivedAt !== row.eventAt ||
      sourceAt > receivedAt ||
      sourceAt < w.from ||
      receivedAt > t
    )
      return null;
    if (t - sourceAt > p.maxAgeMs || t - receivedAt > p.maxAgeMs)
      return 'stale';
    if (
      typeof bid !== 'number' ||
      typeof ask !== 'number' ||
      typeof bidSize !== 'number' ||
      typeof askSize !== 'number' ||
      bidSize <= 0 ||
      askSize <= 0 ||
      bid < 0 ||
      ask > 1 ||
      bid > ask
    )
      return null;
    const spread = round(100 * (ask - bid));
    if (spread > p.maxSpreadPp) return null;
    return { mid: round(50 * (bid + ask)), spread, sourceAt, receivedAt };
  }
  const current = sample(r.asOf);
  if (!current || current === 'stale')
    return { values: {}, status: current ?? 'unavailable' };
  const prior = sample(r.asOf - 3600000);
  const change =
    prior && prior !== 'stale' ? round(current.mid - prior.mid) : null;
  return {
    values: {
      outcomeMidPct: current.mid,
      outcomeSpreadPp: current.spread,
      outcomeMidChange1hPp: change,
    },
    diagnostics: { sourceAt: current.sourceAt, receivedAt: current.receivedAt },
    ...(change === null
      ? { missing: { outcomeMidChange1hPp: 'no_hour_anchor' } }
      : {}),
  };
}
