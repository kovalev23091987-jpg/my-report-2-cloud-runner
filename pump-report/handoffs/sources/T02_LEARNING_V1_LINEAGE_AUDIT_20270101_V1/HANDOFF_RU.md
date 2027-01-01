# T-02 learning-v1 lineage audit

**Результат:** 43 train и 71 compare примеров подтверждены только как агрегированные ретроспективные price windows. Пригодных liquidation-training пар нет.

## Подсчёт

| Группа | Родительские записи | Контракты | Примеры | Состав |
|---|---:|---:|---:|---|
| Train, card day 2026-12-19 MSK | 3 | 3 | 43 | HANA 15, MMT 14, SKYAI 14 |
| Compare, card day 2026-12-20 MSK | 5 использованных из 6 | 5 | 71 | CYS 14, EGLD 15, POWER 14, RESOLV 14, USELESS 14 |

Вторая запись SKYAI в SOURCE6 относится к отдельной волне, но тот же тикер уже входит в train. Её 14 потенциальных окон исключены из compare. В пакете нет таблицы отдельных окон: сохранены parent snapshot SHA, ссылки на value_json и агрегаты по активу. Поэтому проверена lineage до родительской записи, но не построчная lineage каждого из 114 сгенерированных окон.

## Пригодность данных

- 9 родительских анализов имеют READY, AUTO, run_purpose=PRODUCTION; свечи и price structure сохранены как наблюдаемые данные. Цель пакета — движение цены за следующие 15 минут от R0, с 75 предшествующими минутными барами.
- Во всех 9 родительских снимках OI имеет NOT_CHECKED / OPTIONAL_KIND_NOT_REQUESTED. Пригодных OI-пар: **0**. Funding во всех 9 отмечен STALE. Карта ликвидаций во всех 9 — WITHOUT_MAP; фактических liquidation-event, независимых size/concentration labels и доказанных first_available — **0**. Не трактовать отсутствие наблюдения как нулевой размер.
- SOURCE0, SOURCE3 и SOURCE6 несут по три точные native записи. Их SHA и JSON pointers перечислены в HANDOFF.json. Все parent source facts имеют received clocks, но архив не доказывает, что они были доступны к каждому историческому окну.
- CYS и POWER: candle series заканчивается на 60 секунд позже price structure; совпадают 304 точные минуты из 305. Сопоставлять по instrument и minute timestamp. Индексное соединение смещает ряд.
- Два card days разделены на 45,606,328 ms, больше заданного 4h embargo. Однако feature windows длиной 75 минут перекрываются внутри инструмента; 114 окон не означают 114 независимых pump waves.
- Минутные свечи получены позже parent decisions и включают бары, из которых собраны последующие price targets. Это retrospective development reconstruction, не leakage-free point-in-time validation и не метка ликвидации.
- IDOL относится к отдельному архивному T-02 контексту, не входит в 43/71. Принятый T-02 handoff подтверждает для 10 строк включая IDOL: 0 first-available proofs, 0 OI pairs, 0 independent size labels; самостоятельная запись dispatch для IDOL не доказана.

## Входы и границы

SHA256SUMS проверен: **8/8 OK**. Каталог содержит WINDOW_RESULT.json с агрегатами, но не содержит row-level sample table. audit_windows.py и check_cases.py прочитаны, не запускались. CHECKS.json помечен DEV_AND_SYNTHETIC_ONLY; его cases не добавляют реальные наблюдения.

Аудит выполнил 0 provider/market/API calls, 0 tests, 0 SQL/D1 и 0 Telegram/Cloudflare/deploy действий. WINDOW_PLAN.native_IO=0. Текущие материалы годятся только для development price-window анализа; права на исторические captures этим пакетом заново не квалифицированы. Модель не активирована, production/public effect отсутствует.

## Следующий вход для liquidation learning

Нужны новый independently admitted capture с точным instrument identity и доказанными receive/first-available clocks, а также квалифицированная OI-пара и отдельный event или абсолютный size witness, если целевая метка должна говорить о ликвидациях. Цена или OI сами по себе такой меткой не становятся.

## Доказательства

- Текущий main при чтении: 4877f6f65d73a083da996bdbcb293712faf4170d; перед записью прошли all24 и all4.
- Input package: outputs/pump-audit-20261221/learning-v1/SHA256SUMS, SHA256 f4ec33b13804d98cd52dc86e1a87fbdde125ce95b65bc869d5c35fa8a9fada8f.
- Parent inputs: SOURCE0 7478ffb290858535823127f80343c8e73af46ec47891aad8ee12e00ebf17e1c8; SOURCE3 b096724fdc579c0b5d6fe46538f971a54143d630381a632d670c306bcba06149; SOURCE6 0c89865eb07d79e8583243be51d76fe0fdb48a6391c83e9d69b98ff3ebf1a12b.
- Existing T-02 reconciliation: pump-report/handoffs/sources/T02_DIRECT_LEVELS_RECONCILIATION_20261229_V1/HANDOFF.json, blob SHA c5f4d72ed9f6c861a28db2195d6456fc267d6f9b. It records the 10-row matrix SHA ca7d1f824eb4db159ba8e9cab9188dc0ef18ea97a705b6648282e26b30c900c0; direct readback of its referenced standalone matrix path returned 404 at this main, so this handoff relies on the embedded row keys and retained source files.
