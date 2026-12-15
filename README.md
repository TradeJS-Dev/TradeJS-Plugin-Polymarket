# Polymarket for TradeJS

[По-русски](README.ru.md)

Use the midpoint and spread of the [public Polymarket order book](https://docs.polymarket.com/market-data/prices-order-books) in AI Gate and backtests for one manually verified Fed outcome. A bid of 0.59 and an ask of 0.61 give a midpoint of 60% and a spread of two percentage points. No wallet, signing or order placement is involved.

## Setup

Use Node.js 24, Yarn 4, PostgreSQL and a [TradeJS](https://github.com/TradeJS-Dev/TradeJS) build with discrete feature projections from ADR 0009. TradeJS 3.1.30 predates this contract. Build a local archive in the package directory.

```sh
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-polymarket-0.2.0.tgz
```

1. In a test Project, run `yarn add file:../tradejs-plugin-polymarket/tradejs-plugin-polymarket-0.2.0.tgz`.
2. Add `'@tradejs/plugin-polymarket'` to `dataProviders` in `tradejs.config.ts`. Keep `dataProviderScope` stable and unique to the project and its license.
3. For observation, use `createObserveInputs(link)` from this package as the strategy's `dataInputs`. In `observe` mode, the values appear in `decision.inputs` and have no effect on trading.

## Verify and schedule a link

Bind `eventId` as `us.fomc.decision:<calendar-id>` to the verified [Gamma market](https://docs.polymarket.com/api-reference/markets/list-markets). Preserve the exact string IDs. Call `hashRules(question, description)` on the reviewed text. A new date, rule or outcome requires a new link version. Supply `closedAt` or `eventAt` when known. The earliest cutoff ends both series. Do not select by title. Check regional access and retention before polling.

`planCollection(link, now, ledger)` returns a single `data:sync` job for `polymarket.outcomeQuotes`, or `null` outside the final 24 hours. Persist the last minute slot and remaining request budget for each event in the scheduler. Reserve `job.maxRequests` before dispatch. One sample reads Gamma and the book. Forward the returned window, global subject, budget and serialized params. A failed request never refreshes a quote.

`outcomeMidPct` and `outcomeSpreadPp` require both sides and positive sizes. The default limits are 120 seconds and five percentage points. `outcomeMidChange1hPp` requires the same checks an hour earlier on the same link. A midpoint of 54% then gives +6 points now.

## Diagnostic history

Pass a positive `reconstructionDelayMs` in the second argument to `createObserveInputs(link, options)` to include `polymarket.outcomeHistory`. Run `data:backfill` for that input. Set `historical: true` for links chosen retrospectively. Only history is available in this case. `outcomePricePct` uses the original resolution, waits for the full interval and the delay, then expires after one minute. It cannot fill a book gap.

The example assumes a manually reviewed market, an event record and a persistent scheduler budget.

```ts
import {
  createObserveInputs,
  hashRules,
  planCollection,
  type Link,
} from '@tradejs/plugin-polymarket';

const link: Link = {
  eventId: 'us.fomc.decision:' + event.id,
  marketId: market.id,
  conditionId: market.conditionId,
  tokenId: verifiedYesTokenId,
  side: 'Yes',
  rulesHash: await hashRules(market.question, market.description),
  version: 1,
  confirmedAt: event.verifiedAt,
  validFrom: event.verifiedAt,
  validTo: event.scheduledAt,
  observeUntil: event.scheduledAt,
};
const dataInputs = createObserveInputs(link, {
  maxAgeMs: 120000,
  maxSpreadPp: 5,
});
const job = planCollection(link, Date.now(), ledger);
```

## AI Gate and backtests

Use the prospectively verified `link` above. A book is visible only after archival and within the observation window. Set `includeHourChange: true` for the one-hour change. Without a valid book an hour earlier the change is `null`. AI Gate accepts neither historical prices nor links marked `historical: true`.

```ts
import { createGateBinding } from '@tradejs/plugin-polymarket';

const binding = createGateBinding(link, { mode: 'optional' });
const contextRequirements = { dataProviders: binding.requirements };
const dataInputs = binding.dataInputs;
```

Add `contextRequirements.dataProviders` to the strategy manifest and set `dataInputs` on that strategy in your Project. For repeatable backtests pass both `--dataInputs` (input array) and `--dataSnapshot` (saved archive snapshot) to `backtest` as JSON.

In `postProcessLocalAnalysis`, read `payload.featureSnapshot?.values['providers.polymarket.outcomeQuotes.outcomeMidPct']`. In `optional` mode handle missing values separately from zero. In `required` mode any missing selected value blocks entries and position increases.

Version 0.2.0 uses `@tradejs/types@^3.1.31-beta.348`. Backtest rules using `registered.providers.polymarket.outcomeQuotes.outcomeMidPct` require a TradeJS build with registered provider predicates. This feature is absent from `beta.348`. When upgrading from 0.1.0, recreate bindings with the package helpers for `projectionVersion: 2`. The archive keeps `schemaVersion: 1`. Keep the old package for exact replay of previous decisions.

## Verification

Check your access and storage rights before collecting. Times use UTC milliseconds with an exclusive upper bound. The `maxRequests` budget includes retries. Keep the report's `snapshot` for exact replay. Reconstructed data is diagnostic only.

From a Project with a test PostgreSQL connection in `.env`, run the type, archive and replay checks. This test uses temporary tables and synthetic HTTP responses.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
node --env-file=.env --test ../tradejs-plugin-polymarket/test/archive.integration.mjs
```

[MIT license](LICENSE)
