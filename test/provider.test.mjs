import test from 'node:test';
import assert from 'node:assert/strict';
import * as pkg from '../dist/index.js';
const [entry] = pkg.dataProviderEntries;
const day = 86400000;
const today = Math.floor(Date.now() / day) * day;
async function collect(ds, answer, options = {}) {
  const q = {
    from: today - 10 * day,
    to: today,
    operation: 'sync',
    params: {},
    maxRequests: 4,
    subjects: ['global'],
    signal: new AbortController().signal,
    ...options,
  };
  const io = {
    async *read(request) {
      const data = await answer(request);
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      yield bytes.slice(0, 7);
      yield bytes.slice(7);
    },
  };
  return (await Array.fromAsync(ds.collect(q, io)))[0];
}
function observed(rows, at) {
  return rows.map((r) => ({
    ...r,
    observedAt: at,
    availableAt: Math.max(at, r.availableAt ?? 0),
  }));
}

const [quotes, history] = entry.datasets;
const now = Date.now(),
  hour = 3600000;
const link = {
  eventId: 'us.fomc.decision:123',
  marketId: '42',
  tokenId: '123456789012345678901234567890',
  conditionId: '0x' + 'b'.repeat(64),
  version: 1,
  side: 'Yes',
  rulesHash: await pkg.hashRules('Question', 'Rules'),
  validFrom: now - day,
  validTo: now + day,
  confirmedAt: now - day,
  observeUntil: now + hour,
};
const market = {
  active: true,
  closed: false,
  id: '42',
  conditionId: link.conditionId,
  clobTokenIds: JSON.stringify([link.tokenId, '32']),
  outcomes: '["Yes","No"]',
  question: 'Question',
  description: 'Rules',
};
const book = {
  market: link.conditionId,
  asset_id: link.tokenId,
  timestamp: String(now),
  bids: [
    { price: '0.3', size: '4' },
    { price: '0.59', size: '1' },
  ],
  asks: [
    { price: '0.61', size: '2' },
    { price: '0.8', size: '2' },
  ],
};
const run = (b = book, m = market, p = link) =>
  collect(quotes, (r) => (r.resource === 'market' ? [m] : b), {
    from: now - 60000,
    to: now + 60000,
    params: p,
  });
const project = (rows, asOf = now + 1000, p = link) =>
  quotes.project({ asOf, rows, subject: 'global' }, p);
test('only prospective quotes can be bound to the gate, with an explicit hour opt-in', () => {
  const { dataInputs, requirements } = pkg.createGateBinding(link);
  assert.equal(dataInputs[0].mode, 'optional');
  assert.equal(dataInputs[0].projectionVersion, 2);
  assert.deepEqual(requirements[0].fields, [
    'outcomeMidPct',
    'outcomeSpreadPp',
  ]);
  const all = pkg.createGateBinding(link, {
    mode: 'required',
    includeHourChange: true,
  });
  assert.equal(all.dataInputs[0].mode, 'required');
  assert.deepEqual(all.requirements[0].fields, Object.keys(quotes.fields));
  assert.ok(Object.values(quotes.fields).every((f) => f.ai));
  assert.equal(history.observeOnly, true);
  assert.equal(history.fields.outcomePricePct.ai, false);
  assert.throws(() => pkg.createGateBinding({ ...link, historical: true }));
  assert.throws(() => quotes.parseParams({ ...link, historical: true }));
  assert.throws(() =>
    pkg.createGateBinding({ ...link, confirmedAt: link.observeUntil }),
  );
  assert.throws(() =>
    pkg.createGateBinding(link, { reconstructionDelayMs: 60000 }),
  );
  assert.throws(() => pkg.createGateBinding(link, { mode: 'observe' }));
});
test('never substitutes a reconstructed tick or a late arrival for an observed book', async () => {
  const [row] = observed((await run()).rows, now + 100);
  assert.equal(project([row], row.availableAt - 1).status, 'unavailable');
  assert.equal(project([row], row.availableAt).values.outcomeMidPct, 60);
  assert.equal(project([row], now + 120000).values.outcomeMidPct, 60);
  for (const v of [
    { ...row, provenance: 'reconstructed' },
    { ...row, observedAt: now + 2000 },
    { ...row, value: { ...row.value, state: 'unknown' } },
  ]) {
    assert.equal(project([v]).status, 'unavailable');
  }
  const closed = {
    ...row,
    observedAt: now + 2000,
    availableAt: now + 2000,
    value: { ...row.value, state: 'closed' },
  };
  assert.equal(project([row, closed], now + 1999).values.outcomeMidPct, 60);
  assert.equal(project([row, closed], now + 2000).status, 'unavailable');
});
test('manual link, exact decimal token and event budget are mandatory', async () => {
  for (const patch of [
    { eventId: 'Fed Rates' },
    { tokenId: 123 },
    { side: 'Maybe' },
    { observeUntil: undefined },
    { version: 0 },
    { otherToken: '3' },
  ])
    assert.throws(() => pkg.createObserveInputs({ ...link, ...patch }));
  const ledger = { remaining: 3, lastSlot: null };
  const job = pkg.planCollection(link, now, ledger);
  assert.equal(job.maxRequests, 3);
  assert.equal(
    pkg.planCollection(link, now, { remaining: 1, lastSlot: null }),
    null,
  );
  assert.equal(
    pkg.planCollection(link, now, { ...ledger, lastSlot: job.slot }),
    null,
  );
  assert.equal(pkg.planCollection(link, now + hour, ledger), null);
  assert.equal(
    pkg.planCollection({ ...link, historical: true }, now, ledger),
    null,
  );
  assert.throws(() => pkg.createObserveInputs({ ...link, historical: true }));
  assert.equal(
    pkg.createObserveInputs(
      { ...link, historical: true },
      { reconstructionDelayMs: 60000 },
    )[0].dataset,
    history.id,
  );
  await assert.rejects(run({ ...book, asset_id: '45' }), /token/);
  await assert.rejects(run(book, { ...market, id: '43' }), /market/);
});
test('observes both endpoints independently without looking ahead or crossing a link revision', async () => {
  const [current] = observed((await run()).rows, now + 100);
  const prior = {
    ...current,
    eventAt: now - hour,
    availableAt: now - hour + 100,
    observedAt: now - hour + 100,
    value: {
      ...current.value,
      bid: 0.53,
      ask: 0.55,
      sourceAt: now - hour,
      receivedAt: now - hour,
    },
  };
  const out = project([prior, current]);
  assert.deepEqual(out.values, {
    outcomeMidPct: 60,
    outcomeSpreadPp: 2,
    outcomeMidChange1hPp: 6,
  });
  for (const old of [
    { ...prior, availableAt: now - hour + 1001 },
    { ...prior, value: { ...prior.value, side: 'No' } },
    { ...prior, value: { ...prior.value, version: 2 } },
  ])
    assert.equal(project([old, current]).values.outcomeMidChange1hPp, null);
  assert.equal(project([current], now + 120001).status, 'stale');
  assert.equal(
    project([current], now + 1000, { ...link, closedAt: now + 500 }).status,
    'unavailable',
  );
  assert.equal(
    project([current], now + 1000, { ...link, eventAt: now + 500 }).status,
    'unavailable',
  );
  assert.equal(
    project([current], now + 1000, { ...link, confirmedAt: now + 5000 }).status,
    'unavailable',
  );
});
test('a later bad book or changed rules cannot refresh or revive a prior quote', async () => {
  const first = observed((await run()).rows, now);
  for (const patch of [
    { bids: [] },
    { asks: [] },
    { bids: [{ price: 0.62, size: 1 }] },
    { asks: [{ price: 0.7, size: 1 }] },
    { bids: [{ price: -0.1, size: 1 }] },
    { bids: [{ price: 0.59, size: 0 }] },
    { timestamp: String(now + 50000) },
  ]) {
    const bad = observed((await run({ ...book, ...patch })).rows, now + 100);
    assert.equal(project([...first, ...bad]).status, 'unavailable');
  }
  for (const change of [
    { description: 'Other' },
    { closed: true },
    { clobTokenIds: '["32","33"]' },
    { outcomes: '["No","Yes"]' },
  ]) {
    const marker = observed(
      (await run(book, { ...market, ...change })).rows,
      now + 100,
    );
    assert.equal(project([...first, ...marker]).status, 'unavailable');
  }
});
test('HTTP seconds and client milliseconds are distinct, and mixed resolutions retain separate keys', async () => {
  const timestamp = Math.floor((now - 2 * hour) / 1000);
  const point = { timestamp, price: 0.54, resolution_seconds: 0 };
  assert.deepEqual(
    pkg.parsePoint(point, 'http'),
    pkg.parsePoint(
      { timestamp: timestamp * 1000, price: '0.54', resolutionSeconds: 0 },
      'typescript',
    ),
  );
  assert.throws(() =>
    pkg.parsePoint({ ...point, timestamp: timestamp * 1000 }, 'http'),
  );
  assert.throws(() =>
    pkg.parsePoint(
      { timestamp, price: 0.54, resolutionSeconds: 0 },
      'typescript',
    ),
  );
  const params = { ...link, reconstructionDelayMs: 60000 };
  const options = {
    operation: 'backfill',
    params,
    from: now - 3 * hour,
    to: now,
  };
  const page = await collect(
    history,
    ({ query }) =>
      query.cursor
        ? {
            data: [
              { ...point, resolution_seconds: 3600 },
              { ...point, timestamp: timestamp + 8000 },
            ],
            pagination: { has_more: false },
          }
        : { data: [point], pagination: { has_more: true, next_cursor: 'a' } },
    options,
  );
  assert.equal(page.rows.length, 2);
  assert.notEqual(page.rows[0].key, page.rows[1].key);
  const output = (t) =>
    history.project({ asOf: t, rows: page.rows, subject: 'global' }, params);
  assert.equal(output(timestamp * 1000 + 59999).status, 'unavailable');
  assert.equal(output(timestamp * 1000 + 60000).values.outcomePricePct, 54);
  assert.equal(output(timestamp * 1000 + 120000).status, 'unavailable');
  assert.equal(
    output(timestamp * 1000 + hour + 60000).diagnostics.resolutionSeconds,
    3600,
  );
  assert.equal(
    project(page.rows, timestamp * 1000 + 60000).status,
    'unavailable',
  );
  await assert.rejects(
    collect(
      history,
      () => ({ data: [point, point], pagination: { has_more: false } }),
      options,
    ),
    /Duplicate/,
  );
  await assert.rejects(
    collect(
      history,
      () => ({ data: [point], pagination: { has_more: true } }),
      options,
    ),
    /pagination/,
  );
  await assert.rejects(
    collect(history, () => {}, { ...options, params: link }),
    /delay/,
  );
});
