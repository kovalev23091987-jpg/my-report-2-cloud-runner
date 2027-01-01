# BingX V2 liquidationMap: точечная проверка OpenAPI

**Результат: HOLD по схеме.** Выполнен один GET только к официальной статической документации: [developers.bingx.com/openapi.json](https://developers.bingx.com/openapi.json). Рыночную ручку не вызывал. Полный ответ: HTTP 200, `application/json`, OpenAPI 3.0.3 / BingX Open API 3.0.0, Last-Modified `Thu, 31 Dec 2026 01:28:29 GMT`, ETag `W/"6b35afbd-a3a8e"`, 670350 байт, raw-body SHA-256 `34412874cf6df4401d3d3c3da7a6ec39c3704b0ccdbb19337d0ebe0807cf5ee1`. Полное тело не копировалось в Git; этот digest и длина pin-ят проверенный ответ.

## Проверенный участок и пробел

В полном `paths` нет `/openApi/swap/v2/quote/liquidationMap`; нет и case-insensitive пути с `liquidationMap`. Найдены только связанные V1 операции:

- `/openApi/swap/v1/liquidation/heatmap`
- `/openApi/swap/v1/liquidation/levels`
- `/openApi/swap/v1/liquidation/statistics`

Поэтому из этого OpenAPI невозможно извлечь V2 параметры, response envelope/поля, поддержку/ошибку для неподдерживаемого symbol, rung price, long/short, единицу estimated volume, snapshot/update/refresh, route-specific auth или rate limit. Глобальное описание говорит, как подписывать authenticated запросы, но без operation entry оно не устанавливает auth этой ручки.

В ранее сохранённом официальном product notice объявленный V2 endpoint и estimated-volume map остаются контекстом, не схемой провода. Отсутствие operation в проверенном OpenAPI **не доказывает**, что endpoint не работает вне этой публикации. В рамках поручения поиск остановлен на этом пробеле; другие страницы и повторные запросы не делались.

Следующий нужный witness — опубликованная официальная V2 operation schema с exact-symbol support/error, rung price, side, explicit amount unit, snapshot/update/refresh semantics, auth и route limit. До появления этих байтов кодировать V2 карту или сумму нельзя.

**Основание проекта:** main `4877f6f65d73a083da996bdbcb293712faf4170d`; fresh guards 24/24, all4 PASS. Scope: один документальный GET. Без market/data/API вызовов, ключей, аккаунта, других страниц, тестов и runtime-изменений.
