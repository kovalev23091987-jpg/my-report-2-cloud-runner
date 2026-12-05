# B5: узкий proposal writer/storage, default-off

**Статус:** проект стыка для ROOT; это не реализация, не приёмка writer/storage и не разрешение на включение ценового влияния. Аналитика, профиль, policy, budget, source admission и production runtime не менялись. Тесты и внешние операции не запускались.

## Закреплённая база

- Установленный донор: 3cf artifact `f3a2852581a13e67a17d74f802e983be49273760dde73ec5bfd4cb8a96049bd4`, pin `3cfbbeba08b02d6899ac023fdc895b2b79d5b3fda043c7581dd0547925ed5e07`, 122 modules; install FULL `b6ed1e7d8ce63ec3c4720990352add71f3d527b2e354dc8db3871243034dd16f`.
- Прочитанный кандидат с reader seam: `B5_READERS_REVIEW.json` SHA `5145b6d4fb089e4fe6ab2309b99a33322ab715e482b04db6fac071ce14fc4076`, pin `4976e945f563441fdcb56393941b81a8f9cdb87da6676ca106ae69ceb9167405`, 125 modules. ROOT local integration `LOCAL_REVIEW.json` SHA `6cd7a0adb213000a602e350e1c5d1be1fb15155feb0f70c19e37a9ce1dbfcaa5`; ANA review `B5_COMBINED_3CF_REVIEW_20261205_RU.md` SHA `04c4fa432dccafd747d8e6cc1947de70f57d7bdda2a66099497f6642f0107d78` принята именно для reader seam. Проверенный scope: worker imports и обычный BASE остаются совместимы; writer/storage для selected B5 ещё не подключён.
- Точный donor API/порядок: `B5_CAPSULE_3CF_DONOR_DEPENDENCIES_20261205.json`, SHA `d254a7408a4f5824959e8fc1a8d2608eaff82dc94cb0f86f55a9da6b353821f3`; donor patches: B5_MAP_PLAN `4f680aaa489eb5a4c3159ec7984bb98242b78af731284c400cb16550b3037360`, E4B_CROSS_VENUE_B5 `af5775c4ff64320548567fb84341a98fdd870d1a4da599e2e91c511e07c6b0f2`, B5_STRUCTURAL_PROJECTION `15135242598bd1fed38cae5294dac585d06cc679367b40e81faf4d9faab79990`, B5_CAPSULE_READER `e12f840bc1a7e220e4d9bf13f7d895a3bc0ea55ae5614c9718f1dab1e7f82f4f`, B5_LATE_ACK_AUDIT `93d060f6150c0a0d05077cda19fa7bcaf76df6b8713a88f878ce39712220dd2d`.
- Writer-owned integration target (ROOT scope): `runtime/retained-capsules.mjs`, SHA `001060ac260219e6460e9d921ce938bf0778d86c850d666d058d3420ead2fe3c` in both exact 3cf and 125-module stages. No ANA edit to that file is proposed.

## Минимальный путь подключения

Сохранить текущие вызовы ROOT `remember(key)` при индексации READY и `record(signal, summary_record)` из outcome journal. Writer остаётся вспомогательным и не переносится в delivery/send путь.

1. Для обычного анализа, отсутствующего решения B5 или отказа его строгой проверки оставить текущую запись и ключи `seed-window-r1` без нового B5 поля. Не создавать `map_display_layout` только из профиля и не менять обычный текст/план.
2. Для явно допущенного B5 ROOT передаёт writer **фактически выбранные** `analysis`, `input`, `analysis_key`, `profile`, B5 decision, structural-origin capsule и `ordinary_record`, загруженный по точному `ordinary_analysis_key`. Использовать принятый `proveStructuralLiquidationAdjustment` / `prepareLiquidationPlan` путь и `prepareFeatureCapsule({analysis,input,analysis_key,structural_origin_capsule,ordinary_record,profile})`; не копировать валидатор и не выводить версию только из revision selector. Base anchor и выбранная геометрия хранятся раздельно.
3. До публикации `projectProtectedReferences({analysis_key,analysis,input,card,signal,summary_records,structural_origin_capsule,ordinary_record,profile})` связывает B5 с теми же original, карточкой и сигналом. Feature, pointer, outcome и summary link используют только принятую revision `seed-window-r1-b5-structural-v1` и exact ключи из donor reader; не перезаписывают legacy R1. В `record` передать фактически выбранный signal в `prepareOutcomeCapsule(..., signal)` и связать ссылку с действительным summary record.
4. B5 decision пригодно только при совпадении `ordinary_analysis_key`, `analysis_key` и фактического выбранного `source_input_key`; hash/readback исходного оригинала; неизменённого результата V1/V2 structural verifier; точных BASE/adjusted plan hashes, decision и dependencies. Требуется `decided_ts === t0`; часы решения и исходных фактов сохраняются без подмены `recorded_ts`.

## Freshness, публикация и отказ

- Перед freeze проверять original/evidence hashes, точные market/asset identity и зависимости B5. Перед HTTP ROOT повторно валидирует тот же выбранный original: исходные `event_ts`/`received_ts`, `expires_ts` и уже принятый TTL. Любое истечение/несовпадение до HTTP снимает только B5 ценовое влияние и возвращает BASE; основной сигнал может идти обычным путём. После начала HTTP нельзя переключать план, original или карту и нельзя отправлять вторую карточку.
- Сохранённые часы сохраняют историческую пригодность на `t0`; `recorded_ts` не продлевает TTL и не превращает старый факт в текущий. Старый/поздний ACK не меняет frozen anchor.
- `UNKNOWN` остаётся UNKNOWN. Поздний SENT может быть связан только с точной прежней card/original/text hash и теми же часами через принятую late-ACK схему. Отсутствующий receipt, конкурирующая revision, другой card/origin, повторный ID или недоказанная связь дают fail-closed для B5 ссылки; не синтезировать ACK и не повышать UNKNOWN.
- Ошибка B5-подготовки до freeze — BASE fallback без ухудшения обычной доставки. Ошибка auxiliary retention после freeze/ACK не меняет уже отправленную карточку и не запускает повторную отправку; сохранить диагностику/неполноту согласно ROOT storage contract.
- По умолчанию путь недостижим: никаких изменений `allow_map_pair`, `apply_to_prices`, профиля, selection, admission, бюджета или registry. До отдельной общей сборки/fresh acceptance и письменного включения весь новый writer остаётся default-off; текущие карты и B5 adjustment выключены.

## Только будущая новая affected-группа

Один connected offline сценарий после реализации ROOT writer на exact 3cf-derived stage:

1. BASE/no-B5 контроль: обычный original, revision/key и текст побайтно прежние.
2. Явно ARTIFICIAL selected-B5: exact ordinary anchor + отдельная adjusted геометрия/dependencies → выбранный original/card/text hash → B5 pointer/summary/outcome links → согласованный SENT receipt; BASE остаётся доступен и не заменён.
3. Отрицательный контроль в том же сценарии: expiry до freeze или чужой card/original/late ACK; ожидаются BASE до HTTP либо неизменённый frozen result после HTTP, UNKNOWN не повышается и второй send отсутствует.

Проверять лишь новые writer/storage hooks и их связь с принятым reader. Ранее принятые 4/4/12 reader/B5 cases не повторять. Синтетический сценарий проверит механику, но не реальный сигнал, полезность B5, стоимость native reads, Telegram или deploy.

## Следующий шаг / открытая граница

ROOT на собственной свежей аренде может подключить эти уже принятые analytics APIs в `runtime/retained-capsules.mjs` и соответствующий store/caller, сохранив default-off и BASE fallback. Затем выполнить одну новую connected affected-группу, отдельно измерить дополнительные D1 reads/writes и проверить реальные ссылки/ACK только на допущенном естественном оригинале. Сейчас нет mounted writer, нового selected-B5 original или ACK; нет основания объявлять writer/storage, adjusted card, реальную доставку или production readiness принятыми.
