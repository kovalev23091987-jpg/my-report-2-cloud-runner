# T-03 / T-05 ANA: сверка и честный пустой срез

`LEARN_ANALYTICS_20261221_V1` уже содержит диагностический `fit/predict`, отдельные price-response/OI задачи, расчёт H и запрет публикации. Донор локально сверён по `SHA256SUMS`; его зафиксированный лог показывает 8/8 PASS. Здесь код донора не копируется и старый suite не повторяется.

## T-03

Команда повторного расчёта архива:

```sh
python3 -B '/Users/mac/Downloads/MY_REPORT_2_TRANSFER_20261011 3/outputs/pump-audit-20261221/learning-v1/audit_windows.py' > pump-report/handoffs/analytics/LEARN_DIAGNOSTIC_T03_T05_20261228_V1/ARCHIVE_REPRO.json
```

Результат даёт 9 сохранённых сигналов/8 контрактов, 43 окон для обучения и 71 для сравнения; повторный SKYAI исключён из новой группы активов. M0–M3 сверяются с прежним замороженным протоколом с epsilon 1e-6 в `verify.py`.

Это ретроспективная разработка, не своевременные реальные прогнозы: first_available не доказан для всех 9, независимых будущих прогнозов 0. OI помечен NOT_CHECKED у 9, а не нулём; валидных пар 0, поэтому слепая OI ablation не запускается. Принятый learner API: `fit(rows, *, as_of_ms, task, target_version, window_ms, regime, variant='M1', allow_development=False, parent=None)` и `predict(model, row, *, allow_development=False)`. H остаётся UNKNOWN/непубликуемым без порога и независимого массового свидетельства. Реакция цены и касание не считаются принудительной ликвидацией.

## T-05

`T05_FREEZE.json` отделён от SHADOW_REGISTER и имеет ноль eligible rows. Это не нулевая доля покрытия: знаменатель неизвестен, поэтому coverage остаётся UNKNOWN_DENOMINATOR, решение INCONCLUSIVE. Известные учебные 43/71 и 14 known-asset окон уже использованы; они не становятся новым независимым срезом.

Coinalyze liquidation-history рассматривается только как возможный источник исторического факта принудительного закрытия: `l`/`s` и выбранная размерность должны быть связаны с exact instrument, side, coverage и clock evidence. До отдельной проверки SOURCE и допуска данных это не обучающая метка. Агрегат по минуте не задаёт точную ценовую карту. Никаких запросов к endpoint в этом пакете нет.

## Узкая проверка

```sh
python3 -B pump-report/handoffs/analytics/LEARN_DIAGNOSTIC_T03_T05_20261228_V1/test_t03_t05.py -v
```

Тест проверяет только числовую сверку, границу unknown/zero и пустой независимый T-05 holdout. Он не переобучает модель и не меняет ни один рабочий артефакт.
