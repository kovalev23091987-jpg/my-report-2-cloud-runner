# Coinpred: черновик вопроса оператору

**Статус:** UNSENT / NO_IO. Черновик для владельца; не отправлен. Аккаунт и API-ключ не создавались, условия не принимались, вызовов endpoint не было.

## Готовый текст на английском

**Subject:** Clarification on liquidation-map units, reuse rights, Free quota, and contract mapping

Hello Coinpred team,

We are evaluating the documented `GET /api/v1/markets/liquidation-map` for a small set of BingX USDT-M perpetual contracts. Before any API request, could you please confirm:

1. What are the exact units and quote basis of `totalLong`, `totalShort`, and the values in `bins[]`? Are these USD, USDT, base-asset quantities, or another measure? Please also clarify the unit and basis of `step` and whether the values are model estimates.
2. May we retain these responses for internal research and model training, and may we show a materially transformed result in a private Telegram card delivered only to the account owner? Please state any attribution, retention, or other conditions.
3. Is `liquidation-map` included in the recurring Free plan quota described as 20 calls/day? Does one request consume one call, and are there per-symbol limits or other restrictions?
4. Is there an authoritative exact mapping from a WEEX USDT-M symbol to a BingX USDT-M contract, including venue, contract ID, underlying/base, and quote? If so, please point us to the source or supported-symbol crosswalk.

We will keep this route disabled until the units, exact contract identity, quota, and permitted reuse are clear. We are not requesting or sending credentials.

Thank you.

## Основание и границы

Ранее просмотренные официальные страницы: [Developer Center](https://coinpred.com/developers/) и [Terms](https://coinpred.com/terms/). В Developer Center указана Free-квота «20 calls/day». Для карты остаются UNKNOWN: единица long/short/bin values, явное право хранить/обучать/показывать derived private Telegram output и точный WEEX→BingX crosswalk. Маршрут остаётся HOLD; модельная карта не считается фактической ликвидационной меткой.

Предыдущая фиксация: `pump-report/handoffs/sources/COINPRED_T02_DOCS_HOLD_20261230_V1/HANDOFF.json`, SHA-256 `7c46355bc6b2e2c2d2017c5e38aa3095caf08cfa07116191083e339181f61b4b`. Это сообщение не отправлялось; никакого сетевого или provider I/O в этой задаче не было.
