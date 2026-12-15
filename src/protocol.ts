import type {
  CollectorIO as IO,
  DataParams as Values,
  DataRecord,
  DataCoverageInterval,
  DataInput,
} from '@tradejs/types';
export type { IO, Values };
export type {
  DataRequest as Request,
  DataReader as Reader,
  DataProjection as Projection,
} from '@tradejs/types';
export type Page = {
  rows: DataRecord[];
  coverage: DataCoverageInterval[];
  cursor: null;
  complete: true;
};

export const day = 86400000;
export function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x))
    throw Error('Expected object');
  return x as Record<string, unknown>;
}
export function list(x: unknown): unknown[] {
  if (!Array.isArray(x)) throw Error('Expected array');
  return x;
}
export function integer(
  x: unknown,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < min || x > max)
    throw Error('Invalid integer');
  return x;
}
export function params(raw: unknown, keys: string[]) {
  const p = object(raw);
  if (Object.keys(p).some((k) => !keys.includes(k)))
    throw Error('Unknown parameters');
  return p;
}
export async function read(
  io: IO,
  resource: string,
  query: Record<string, string>,
  deadlineAt?: number,
): Promise<unknown> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  for await (const chunk of io.read({ resource, query, deadlineAt }))
    body += decoder.decode(chunk, { stream: true });
  return JSON.parse(body + decoder.decode());
}
export function delayOf(x: unknown) {
  return x == null ? null : integer(x, 1, 365 * day);
}
export const source = {
  schemaVersion: 1,
  kind: 'features',
  discrete: true,
  subject: { kind: 'global' },
} as const;
export const observe = (
  {
    id,
    schemaVersion,
    projectionVersion,
  }: { id: string; schemaVersion: number; projectionVersion: number },
  params: Values,
): DataInput => ({
  dataset: id,
  schemaVersion,
  projectionVersion,
  mode: 'observe',
  params,
});
