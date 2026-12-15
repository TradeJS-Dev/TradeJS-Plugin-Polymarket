import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('collects polymarket in PostgreSQL and replays a pinned decision offline', async (t) => {
  // The host and plugin use only public package entry points. Run as a separate process.
  const plugin = resolve(import.meta.dirname, '..');
  const framework =
    process.env.TRADEJS_FRAMEWORK_REPOSITORY_ROOT ||
    resolve(plugin, '../investing');
  const host = createRequire(join(framework, 'package.json'));
  const root = mkdtempSync(join(tmpdir(), 'tradejs-polymarket-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.PROJECT_CWD = root;
  process.env.PG_POOL_MAX = '1';
  process.env.PGOPTIONS = '-c search_path=pg_temp';
  const { closeTimescalePool } = host('@tradejs/infra/timescale/client');
  t.after(() => closeTimescalePool());
  const { collectProvider, createDataPlan, resolveDataFrame } = host(
    '@tradejs/node/dataProviders',
  );
  const { readProviderArchive } = host('@tradejs/infra/dataProviders');
  const scope = join(root, 'node_modules', '@tradejs');
  mkdirSync(scope, { recursive: true });
  symlinkSync(plugin, join(scope, 'plugin-polymarket'), 'dir');
  symlinkSync(
    join(framework, 'node_modules', '@tradejs', 'types'),
    join(scope, 'types'),
    'dir',
  );
  const contract = join(root, 'host-contract.mts');
  copyFileSync(join(import.meta.dirname, 'host-contract.mts'), contract);
  execFileSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      '--noEmit',
      contract,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  writeFileSync(
    join(root, 'tradejs.config.cjs'),
    "module.exports={dataProviders:['@tradejs/plugin-polymarket']}",
  );

  const pkg = createRequire(join(root, 'package.json'))(
    '@tradejs/plugin-polymarket',
  );
  const day = 86400000,
    today = Math.floor(Date.now() / day) * day;
  const signal = new AbortController().signal;
  const subject = 'global';
  const request = (input, overrides = {}) => ({
    projectRoot: root,
    dataset: input.dataset,
    params: input.params,
    subjects: [subject],
    operation: 'sync',
    maxRequests: 4,
    from: today - 10 * day,
    to: today,
    signal,
    ...overrides,
  });
  const archive = (q, snapshot) =>
    readProviderArchive({
      ...q,
      snapshot,
      subject,
      scope: snapshot.scope,
      schemaVersion: 1,
    });
  const read = async (input, snapshot, at, options = {}) => {
    const plan = await createDataPlan(root, 'BTCUSDT', undefined, {
      inputs: [input],
      snapshot,
      ...options,
    });
    const frame = await resolveDataFrame(plan, at);
    assert.deepEqual(frame.providers, {});
    assert.deepEqual(frame.signalDecision.inputs, {});
    return frame.decision;
  };
  const replay = async (input, decision, diagnostic = false) => {
    const count = http.mock.callCount();
    const again = await read(input, null, decision.asOf, {
      diagnostic,
      expected: new Map([[decision.asOf, decision]]),
    });
    assert.deepEqual(again, decision);
    assert.equal(http.mock.callCount(), count);
  };

  const at = Date.now(),
    link = {
      eventId: 'us.fomc.decision:123',
      marketId: '42',
      tokenId: '123456789012345678901234567890',
      conditionId: '0x' + 'b'.repeat(64),
      version: 1,
      side: 'Yes',
      rulesHash: await pkg.hashRules('Question', 'Rules'),
      validFrom: at - day,
      validTo: at + day,
      confirmedAt: at - day,
      observeUntil: at + 3600000,
    };
  const [input, history] = pkg.createObserveInputs(link, {
    reconstructionDelayMs: 60000,
  });
  const { projectAiFeatures } = host('@tradejs/core/aiFeatures');
  const gate = async (snapshot, time, includeHourChange = false) => {
    const { requirements, dataInputs } = pkg.createGateBinding(link, {
      mode: 'required',
      includeHourChange,
    });
    const plan = await createDataPlan(
      root,
      'BTCUSDT',
      { contextRequirements: { dataProviders: requirements } },
      { inputs: dataInputs, snapshot },
    );
    const frame = await resolveDataFrame(plan, time);
    const signal = {
      additionalIndicators: { baseContext: { providers: frame.providers } },
    };
    return {
      blocked: frame.blocked,
      values: projectAiFeatures(frame.features, { signal, payload: {} }).values,
    };
  };
  await assert.rejects(
    createDataPlan(root, 'BTCUSDT', undefined, {
      inputs: [{ ...history, mode: 'optional' }],
    }),
    /only supports observe/,
  );
  let closed = false;
  const http = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.host === 'gamma-api.polymarket.com')
      return Response.json([
        {
          active: !closed,
          closed,
          id: '42',
          conditionId: link.conditionId,
          clobTokenIds: JSON.stringify([link.tokenId, '32']),
          outcomes: '["Yes","No"]',
          question: 'Question',
          description: 'Rules',
        },
      ]);
    if (url.host === 'data-api.polymarket.com')
      return Response.json({
        data: [
          {
            timestamp: Math.floor(at / 1000) - 180,
            price: 0.5,
            resolution_seconds: 60,
          },
        ],
        pagination: { has_more: false },
      });
    assert.equal(url.host, 'clob.polymarket.com');
    return Response.json({
      market: link.conditionId,
      asset_id: link.tokenId,
      timestamp: String(at),
      bids: [{ price: '0.59', size: '1' }],
      asks: [{ price: '0.61', size: '2' }],
    });
  });
  const q = request(input, { from: at - 1000, to: at + 60000 });
  const a = await collectProvider(q);
  const [row] = (await archive(q, a.snapshot)).rows;
  const decision = await read(input, a.snapshot, row.availableAt);
  assert.equal(decision.inputs[input.dataset].values.outcomeMidPct, 60);
  assert.match(
    (await gate(a.snapshot, row.availableAt - 1)).blocked,
    /DATA_PROVIDER_UNAVAILABLE/,
  );
  const first = await gate(a.snapshot, row.availableAt);
  assert.deepEqual(first, {
    blocked: undefined,
    values: {
      'providers.polymarket.outcomeQuotes.outcomeMidPct': 60,
      'providers.polymarket.outcomeQuotes.outcomeSpreadPp': 2,
    },
  });
  const noAnchor = await gate(a.snapshot, row.availableAt, true);
  assert.match(noAnchor.blocked, /DATA_PROVIDER_UNAVAILABLE/);
  assert.equal(
    noAnchor.values['providers.polymarket.outcomeQuotes.outcomeMidChange1hPp'],
    null,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  closed = true;
  const b = await collectProvider(q);
  assert.deepEqual(await gate(b.snapshot, row.availableAt), first);
  assert.match(
    (await gate(b.snapshot, Date.now() + 50)).blocked,
    /DATA_PROVIDER_UNAVAILABLE/,
  );
  assert.equal(
    (await read(input, b.snapshot, Date.now() + 50)).inputs[input.dataset]
      .status,
    'unavailable',
  );
  const c = await collectProvider(
    request(history, { operation: 'backfill', from: at - 3600000, to: at }),
  );
  const time = Math.floor(at / 1000) * 1000 - 60000;
  assert.equal(
    (await read(history, c.snapshot, time)).inputs[history.dataset].status,
    'unavailable',
  );
  const prices = await read(history, c.snapshot, time, { diagnostic: true });
  assert.equal(prices.inputs[history.dataset].values.outcomePricePct, 50);
  await replay(history, prices, true);
  await replay(input, decision);
});
