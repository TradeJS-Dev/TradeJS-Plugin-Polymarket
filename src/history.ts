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
import { settings, windowOf, binding, identity } from './link';
import { decimal, matching } from './book';
export function parsePoint(raw: unknown, format: 'http' | 'typescript') {
  const x = object(raw),
    http = format === 'http';
  const at = http
    ? integer(x.timestamp, 1e9, 9999999999) * 1000
    : integer(x.timestamp, 1e12, 9999999999999);
  const width = integer(
    http ? x.resolution_seconds : x.resolutionSeconds,
    0,
    86400,
  );
  const price = decimal(x.price);
  if (price < 0 || price > 1) throw Error('Invalid price');
  return { at, width, price, end: at + width * 1000 };
}
export async function* history(q: Request, io: IO): AsyncGenerator<Page> {
  const p = settings(q.params),
    w = windowOf(p),
    delay = p.reconstructionDelayMs;
  if (q.operation !== 'backfill' || delay === null)
    throw Error('History requires a diagnostic backfill with explicit delay');
  const from = Math.max(q.from, w.from),
    to = Math.min(q.to, w.to, Date.now());
  if (from >= to) throw Error('Empty observation window');
  const id = await binding(p);
  const page: Page = { rows: [], coverage: [], cursor: null, complete: true };
  const seen = new Set<string>(),
    cursors = new Set<string>();
  let cursor = '',
    previous = 0;
  do {
    if (cursors.has(cursor) || cursors.size >= q.maxRequests)
      throw Error('Invalid cursor or exhausted history budget');
    cursors.add(cursor);
    const data = object(
      await read(
        io,
        'history',
        cursor
          ? { cursor }
          : {
              token_id: p.tokenId,
              start: String(Math.floor(from / 1000)),
              end: String(Math.ceil(to / 1000)),
            },
      ),
    );
    for (const item of list(data.data)) {
      const { at, end, width, price } = parsePoint(item, 'http');
      const key = [id, at, width].join(':');
      if (seen.has(key) || at < previous)
        throw Error('Duplicate or unordered price');
      previous = at;
      seen.add(key);
      if (at < from || at >= to || end > to || end + delay >= w.to) continue;
      const meta = {
        subject: 'global',
        provenance: 'reconstructed',
        availableAt: end + delay,
      } as const;
      page.rows.push({
        ...meta,
        kind: 'tick',
        eventAt: at,
        key,
        sequence: key,
        publishedAt: null,
        value: { ...identity(p), price, resolutionSeconds: width, end, delay },
      });
      page.coverage.push({ ...meta, from: at, to: Math.max(at + 1, end) });
    }
    const pagination = object(data.pagination);
    if (
      typeof pagination.has_more !== 'boolean' ||
      (pagination.has_more &&
        (!pagination.next_cursor || typeof pagination.next_cursor !== 'string'))
    )
      throw Error('Missing pagination');
    cursor = pagination.has_more ? String(pagination.next_cursor) : '';
  } while (cursor);
  if (!page.rows.length) throw Error('No eligible price history');
  yield page;
}
export function projectHistory(reader: Reader, raw: Values): Projection {
  const p = settings(raw);
  // One minute of visibility per publication. A coarse point is never expanded across its bucket.
  const points = matching(reader, p)
    .filter(
      (x) =>
        x.value.delay === p.reconstructionDelayMs &&
        typeof x.value.end === 'number' &&
        x.value.end <= reader.asOf &&
        reader.asOf - x.availableAt < 60000,
    )
    .sort(
      (a, b) =>
        b.availableAt - a.availableAt ||
        Number(a.value.resolutionSeconds) - Number(b.value.resolutionSeconds),
    );
  const latest = points[0]?.value;
  if (!latest || typeof latest.price !== 'number')
    return { values: {}, status: 'unavailable' };
  return {
    values: { outcomePricePct: Number((100 * latest.price).toFixed(10)) },
    diagnostics: {
      resolutionSeconds: latest.resolutionSeconds!,
      end: latest.end!,
    },
  };
}
