# Polymarket для TradeJS

[English](README.md)

Передавайте в AI Gate и бэктест середину и спред [публичного стакана Polymarket](https://docs.polymarket.com/market-data/prices-order-books) для одного проверенного исхода заседания ФРС. При лучшей цене покупки 0,59 и продажи 0,61 середина равна 60%, спред равен двум процентным пунктам. Пакет не использует кошелёк, не подписывает сообщения и не выставляет заявки.

## Подключение

Нужны Node.js 24, Yarn 4, PostgreSQL и сборка [TradeJS](https://github.com/TradeJS-Dev/TradeJS) с поддержкой `discrete` из ADR 0009. Типы TradeJS 3.1.30 ещё не содержат этого контракта. Соберите локальный архив в каталоге пакета.

```sh
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-polymarket-0.2.0.tgz
```

1. В тестовом Project выполните `yarn add file:../tradejs-plugin-polymarket/tradejs-plugin-polymarket-0.2.0.tgz`.
2. В `tradejs.config.ts` добавьте `'@tradejs/plugin-polymarket'` в `dataProviders`. Задайте постоянное значение `dataProviderScope` для этого проекта и условий доступа.
3. Для наблюдения передайте `createObserveInputs(link)` из пакета в `dataInputs` стратегии. Режим `observe` сохраняет значения в `decision.inputs`. На торговые решения он не влияет.

## Проверка и расписание

Свяжите `eventId` вида `us.fomc.decision:<calendar-id>` с вручную проверенным [рынком Gamma](https://docs.polymarket.com/api-reference/markets/list-markets). Сохраните идентификаторы строками. Вычислите `hashRules(question, description)` по проверенному тексту. При смене даты, правил или исхода нужна новая версия связи. Укажите `closedAt` и `eventAt`, когда они известны. Самая ранняя граница завершает оба ряда. Выбор по заголовку исключён. Проверьте доступ в регионе запуска и разрешение на хранение.

`planCollection(link, now, ledger)` даёт одно задание `data:sync` для `polymarket.outcomeQuotes` либо `null` вне последних 24 часов. Планировщик хранит номер последней минуты и остаток запросов для каждого события. До запуска зарезервируйте `job.maxRequests`. Один снимок требует проверки Gamma и чтения стакана. Передайте границы задания, объект `global`, бюджет и параметры в виде JSON. Ошибка сети не продлевает срок котировки.

Для `outcomeMidPct` и `outcomeSpreadPp` нужны обе стороны с положительными объёмами. По умолчанию допустимы возраст до 120 секунд и разница до пяти процентных пунктов. Для `outcomeMidChange1hPp` те же проверки выполняются часом ранее по той же связи. Если тогда середина составляла 54%, изменение равно +6 п. п.

## Диагностическая история

Чтобы добавить `polymarket.outcomeHistory`, укажите положительное значение `reconstructionDelayMs` во втором аргументе `createObserveInputs(link, options)`. Загрузите этот набор через `data:backfill`. Для ретроспективного выбора задайте `historical: true`. Тогда доступна только история. `outcomePricePct` учитывает исходный шаг и появляется на одну минуту после окончания интервала и задержки. История не заполняет пропуски стакана.

В примере рынок и заседание уже проверены, а планировщик ведёт учёт запросов.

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

## AI Gate и бэктесты

Используйте проверенную заранее связь `link` из примера выше. Снимок стакана доступен после записи в архив и только до окончания окна наблюдения. При `includeHourChange: true` добавляется изменение за час. Без подходящего снимка часом ранее оно равно `null`. Историческую цену и связь с `historical: true` подключить к AI Gate нельзя.

```ts
import { createGateBinding } from '@tradejs/plugin-polymarket';

const binding = createGateBinding(link, { mode: 'optional' });
const contextRequirements = { dataProviders: binding.requirements };
const dataInputs = binding.dataInputs;
```

В манифесте стратегии добавьте `contextRequirements.dataProviders`, в настройках этой стратегии в Project укажите `dataInputs`. Для повтора передайте в `backtest` оба аргумента в формате JSON — `--dataInputs` со списком входов и `--dataSnapshot` с сохранённым снимком архива.

В `postProcessLocalAnalysis` читайте `payload.featureSnapshot?.values['providers.polymarket.outcomeQuotes.outcomeMidPct']`. При `optional` обработайте пропуск отдельно, сохраняя различие между `null` и нулём. При `required` отсутствие любого выбранного значения блокирует вход и увеличение позиции.

Версия 0.2.0 использует `@tradejs/types@^3.1.31-beta.348`. Для правил бэктеста с путями вида `registered.providers.polymarket.outcomeQuotes.outcomeMidPct` нужна сборка TradeJS с поддержкой этих путей. В `beta.348` её ещё нет. При переходе с 0.1.0 пересоздайте привязки через функции пакета для `projectionVersion: 2`. Архив сохраняет `schemaVersion: 1`. Для точного повтора старых решений оставьте прежнюю версию пакета.

## Проверка

Проверьте разрешение на сбор и хранение данных до первого запроса. Время в командах задаётся в миллисекундах UTC, правая граница исключается. Бюджет `maxRequests` включает повторы. Для точного повтора сохраните `snapshot` из отчёта. Реконструкция доступна только в диагностическом режиме.

Из Project с настройками тестового PostgreSQL в `.env` запустите проверку типов, записи и повтора. Тест использует временные таблицы и искусственные ответы HTTP.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
node --env-file=.env --test ../tradejs-plugin-polymarket/test/archive.integration.mjs
```

[Лицензия MIT](LICENSE)
