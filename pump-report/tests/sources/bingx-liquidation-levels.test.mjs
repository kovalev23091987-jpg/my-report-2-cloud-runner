import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {buildBingxSignedReadRequest, createBingxLiquidationLevelsAdapter} from '../../sources/bingx-liquidation-levels.mjs';

const T = 1798529163000;
const instrument = {instrument_id: 'BINGX:USDT_M:101444:ESPORTS-USDT', asset_id: 'BINGX_UNDERLYING:ESPORTS',
  native_symbol: 'ESPORTS-USDT', native_contract_id: '101444', venue: 'BINGX', market_type: 'PERPETUAL',
  base: 'ESPORTS', quote: 'USDT', settle: 'USDT', margin: 'USDT'};
const apiKey = 'SYNTHETIC_TEST_KEY_DO_NOT_USE';
const apiSecret = 'SYNTHETIC_TEST_SECRET_DO_NOT_USE';
const RUN_A = 'SYNTHETIC_RUN_A';
const RUN_B = 'SYNTHETIC_RUN_B';
const runExpires = T + 120000;

function fixtureBroker(fetch_impl) {
  const requests = [], fetches = [];
  const broker = {async requestSignedRead(request) {
    requests.push(request);
    assert.equal(request.provider, 'BINGX');
    assert.equal(request.family, 'LIQUIDATIONS');
    assert.equal(request.purpose, 'CORE');
    assert.ok(request.candidate_id === null || typeof request.candidate_id === 'string');
    assert.ok(typeof request.run_id === 'string');
    assert.equal(request.estimated_cost.http, 1);
    assert.equal(request.ttl_ms, 0);
    assert.equal(request.method, 'GET');
    assert.equal('body' in request, false);
    const response = await fetch_impl(request.url, {method: request.method, headers: request.headers});
    fetches.push({url: request.url, init: {method: request.method, headers: request.headers}});
    const data = await response.json();
    return {ok: response.ok, status: response.status, data, receipt_id: `SYNTHETIC_RECEIPT_${requests.length}`,
      request_started_ts: T - 25, received_ts: T, body_bytes: JSON.stringify(data).length, cache_hit: false};
  }};
  return {broker, requests, fetches};
}

test('signed BingX model-level read preserves exact model payload and source clocks through broker', async () => {
  const chartPayload = {code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {liquidationLevels: true}}]};
  const levelsPayload = {code: 0, data: {symbol: instrument.native_symbol, updateTime: T - 1000, refreshSeconds: 60,
    currentPrice: '0.17', intensityUnit: 'modelIntensity', points: [{price: '0.20', currentIntensity: '18.5', cumulativeLong: '10', cumulativeShort: '8.5'}]}};
  const replies = new Map([
    ['/openApi/swap/v1/quote/chartSymbols', chartPayload],
    ['/openApi/swap/v1/liquidation/levels', levelsPayload]
  ]);
  const fetch_impl = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.hostname, 'open-api.bingx.com');
    if (target.pathname.endsWith('/chartSymbols')) assert.equal(target.searchParams.has('symbol'), false);
    else assert.equal(target.searchParams.get('symbol'), instrument.native_symbol);
    assert.equal(target.searchParams.get('timestamp'), String(T));
    assert.match(target.searchParams.get('signature') ?? '', /^[a-f0-9]{64}$/);
    assert.equal(init.headers['X-BX-APIKEY'], apiKey);
    assert.equal(url.includes(apiKey), false);
    assert.equal(url.includes(apiSecret), false);
    return new Response(JSON.stringify(replies.get(target.pathname)), {status: 200, headers: {'content-type': 'application/json'}});
  };
  const harness = fixtureBroker(fetch_impl);
  const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
    run_id: RUN_A, run_expires_ts: runExpires});
  const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  assert.equal(harness.requests.length, 2);
  assert.equal(harness.fetches.length, 2);
  assert.deepEqual(harness.requests.map(row => new URL(row.url).pathname), [
    '/openApi/swap/v1/quote/chartSymbols', '/openApi/swap/v1/liquidation/levels'
  ]);
  assert.equal(new URL(harness.requests[0].url).searchParams.has('symbol'), false);
  assert.equal(new URL(harness.requests[1].url).searchParams.get('symbol'), instrument.native_symbol);
  for (const request of harness.requests) {
    assert.equal(request.cache_key.includes(apiKey), false);
    assert.equal(request.cache_key.includes(apiSecret), false);
    assert.equal(request.cache_key.includes(new URL(request.url).searchParams.get('signature')), false);
  }
  assert.equal(result.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(result.reason, 'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE');
  assert.equal(result.model_intensity_unit, 'modelIntensity');
  assert.equal(result.absolute_magnitude_value, null);
  assert.equal(result.absolute_magnitude_unit, null);
  assert.equal(result.publishable, false);
  assert.equal(JSON.stringify(result).includes(apiKey), false);
  assert.equal(JSON.stringify(result).includes(apiSecret), false);
  assert.deepEqual(result.points, levelsPayload.data.points);
  assert.equal(result.source_clock.update_time_raw, T - 1000);
  assert.equal(result.source_clock.received_ts, T);
  assert.equal(result.source_clock.age_ms_at_receive, 1000);
  assert.equal(result.source_clock.refresh_seconds_raw, 60);
  assert.equal(result.source_clock.inside_source_refresh_window, true);
  assert.deepEqual(result.receipts.map(row => row.receipt_id), ['SYNTHETIC_RECEIPT_1', 'SYNTHETIC_RECEIPT_2']);
  const signed = await buildBingxSignedReadRequest({kind: 'liquidation_levels', symbol: instrument.native_symbol,
    timestamp: T, apiKey, apiSecret});
  const signedUrl = new URL(signed.url), signature = signedUrl.searchParams.get('signature');
  signedUrl.searchParams.delete('signature');
  const query = [...signedUrl.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
  assert.equal(signature, createHmac('sha256', apiSecret).update(query).digest('hex'));
});

test('exact chartSymbols false or unknown support stays NOT_CHECKED and does not request levels', async () => {
  for (const [support, reason] of [[false, 'BINGX_EXACT_SYMBOL_LEVELS_UNSUPPORTED'], [undefined, 'BINGX_EXACT_SYMBOL_LEVELS_SUPPORT_UNKNOWN']]) {
    const chart = {code: 0, data: [{symbol: instrument.native_symbol,
      chartSupport: support === undefined ? {} : {liquidationLevels: support}}]};
    const fetch_impl = async () => new Response(JSON.stringify(chart), {status: 200, headers: {'content-type': 'application/json'}});
    const harness = fixtureBroker(fetch_impl);
    const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
      run_id: RUN_A, run_expires_ts: runExpires});
    const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
    assert.equal(harness.requests.length, 1);
    assert.equal(harness.fetches.length, 1);
    assert.equal(result.status, 'NOT_CHECKED');
    assert.equal(result.reason, reason);
    assert.equal(result.absolute_magnitude_value, null);
    assert.equal(result.raw.liquidation_levels, undefined);
  }
});

test('missing source time and refresh remain null, not zero or freshness', async () => {
  const chart = {code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {liquidationLevels: true}}]};
  const levels = {code: 0, data: {symbol: instrument.native_symbol, intensityUnit: 'modelIntensity', points: []}};
  const replies = new Map([
    ['/openApi/swap/v1/quote/chartSymbols', chart],
    ['/openApi/swap/v1/liquidation/levels', levels]
  ]);
  const fetch_impl = async url => new Response(JSON.stringify(replies.get(new URL(url).pathname)), {status: 200,
    headers: {'content-type': 'application/json'}});
  const harness = fixtureBroker(fetch_impl);
  const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
    run_id: RUN_A, run_expires_ts: runExpires});
  const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  assert.equal(result.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(harness.fetches.length, 2);
  assert.equal(result.source_clock.update_time_raw, null);
  assert.equal(result.source_clock.update_time_ms, null);
  assert.equal(result.source_clock.age_ms_at_receive, null);
  assert.equal(result.source_clock.refresh_seconds_raw, null);
  assert.equal(result.source_clock.refresh_window_ms, null);
  assert.equal(result.source_clock.inside_source_refresh_window, null);
  assert.equal(result.point_count, 0);
  assert.equal(result.publishable, false);
});

test('source currentPrice is kept as its exact decimal string or qualified null', async t => {
  const chart = {code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {liquidationLevels: true}}]};
  const cases = [
    {label: 'exact decimal', currentPrice: '0.1700', expected: '0.1700', qualification: 'EXACT_POSITIVE_DECIMAL_STRING', reason: null},
    {label: 'missing', currentPrice: undefined, expected: null, qualification: 'MISSING', reason: 'BINGX_SOURCE_CURRENT_PRICE_MISSING'},
    {label: 'invalid number', currentPrice: 0.17, expected: null, qualification: 'INVALID', reason: 'BINGX_SOURCE_CURRENT_PRICE_INVALID_DECIMAL_STRING'},
    {label: 'zero price', currentPrice: '0', expected: null, qualification: 'INVALID', reason: 'BINGX_SOURCE_CURRENT_PRICE_INVALID_DECIMAL_STRING'}
  ];
  for (const sample of cases) await t.test(sample.label, async () => {
    const data = {symbol: instrument.native_symbol, updateTime: T - 1000, refreshSeconds: 60,
      intensityUnit: 'modelIntensity', points: [{price: '0.20', currentIntensity: '1'}]};
    if (sample.currentPrice !== undefined) data.currentPrice = sample.currentPrice;
    const levels = {code: 0, data};
    const fetch_impl = async url => new Response(JSON.stringify(new URL(url).pathname.endsWith('/chartSymbols') ? chart : levels),
      {status: 200, headers: {'content-type': 'application/json'}});
    const harness = fixtureBroker(fetch_impl);
    const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
      run_id: RUN_A, run_expires_ts: runExpires});
    const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
    assert.equal(result.status, 'CAPTURED_UNQUALIFIED');
    assert.equal(result.source_current_price, sample.expected);
    assert.equal(result.source_current_price_qualification, sample.qualification);
    assert.equal(result.source_current_price_reason, sample.reason);
    assert.deepEqual(result.raw.liquidation_levels, levels);
    assert.equal(result.model_intensity_unit, 'modelIntensity');
    assert.equal(result.absolute_magnitude_value, null);
    assert.equal(result.publishable, false);
    assert.equal(harness.fetches.length, 2);
  });
});

test('pinned ordinary broker fails closed until a signed-safe identity path exists', async () => {
  let calls = 0;
  const adapter = createBingxLiquidationLevelsAdapter({
    broker: {async request() { calls++; throw new Error('ordinary broker must not receive signed URL'); }},
    credentials: {apiKey, apiSecret}, clock: () => T, run_id: RUN_A, run_expires_ts: runExpires
  });
  const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  assert.equal(calls, 0);
  assert.equal(result.status, 'NOT_CHECKED');
  assert.equal(result.reason, 'BINGX_SIGNED_BROKER_IDENTITY_REQUIRED');
  assert.equal(result.raw, null);
});

test('missing environment-injected credentials do not build a request or call the broker', async () => {
  let calls = 0;
  const adapter = createBingxLiquidationLevelsAdapter({broker: {async requestSignedRead() { calls++; }}, clock: () => T,
    run_id: RUN_A, run_expires_ts: runExpires});
  const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  assert.equal(calls, 0);
  assert.equal(result.status, 'NOT_CHECKED');
  assert.equal(result.reason, 'BINGX_READ_CREDENTIALS_UNAVAILABLE');
});

test('contract id, base, venue and quote mismatch fail closed before broker', async () => {
  const mismatches = [
    {...instrument, instrument_id: 'BINGX:USDT_M:101445:ESPORTS-USDT'},
    {...instrument, instrument_id: 'BINGX:USDT_M:101444:OTHER-USDT'},
    {...instrument, asset_id: 'BINGX_UNDERLYING:OTHER'},
    {...instrument, base: 'OTHER'},
    {...instrument, native_contract_id: '101445'},
    {...instrument, venue: 'OTHER'}
  ];
  for (const candidate of mismatches) {
    let calls = 0;
    const adapter = createBingxLiquidationLevelsAdapter({
      broker: {async requestSignedRead() { calls++; }}, credentials: {apiKey, apiSecret}, clock: () => T,
      run_id: RUN_A, run_expires_ts: runExpires
    });
    const result = await adapter.read({instrument: candidate, run_id: RUN_A, deadline_ts: T + 5000});
    assert.equal(calls, 0);
    assert.equal(result.status, 'NOT_CHECKED');
    assert.equal(result.reason, 'BINGX_FULL_INSTRUMENT_BINDING_REQUIRED');
  }
});

test('one global chart capability is shared only within one unexpired run', async t => {
  const secondInstrument = {...instrument, instrument_id: 'BINGX:USDT_M:101445:OTHER-USDT',
    asset_id: 'BINGX_UNDERLYING:OTHER', native_symbol: 'OTHER-USDT', base: 'OTHER', native_contract_id: '101445'};
  const chartPayload = {code: 0, data: [instrument, secondInstrument].map(row => ({symbol: row.native_symbol,
    chartSupport: {liquidationLevels: true}}))};
  const fetch_impl = async url => {
    const target = new URL(url);
    if (target.pathname.endsWith('/chartSymbols')) {
      assert.equal(target.searchParams.has('symbol'), false);
      return new Response(JSON.stringify(chartPayload), {status: 200});
    }
    const symbol = target.searchParams.get('symbol');
    assert.ok([instrument.native_symbol, secondInstrument.native_symbol].includes(symbol));
    return new Response(JSON.stringify({code: 0, data: {symbol, updateTime: T - 1000, refreshSeconds: 60,
      intensityUnit: 'modelIntensity', points: [{price: '1', currentIntensity: '1'}]}}), {status: 200});
  };
  const harness = fixtureBroker(fetch_impl);
  const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
    run_id: RUN_A, run_expires_ts: runExpires});
  const first = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  const second = await adapter.read({instrument: secondInstrument, run_id: RUN_A, deadline_ts: T + 5000});
  const repeated = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
  assert.equal(harness.fetches.length, 3);
  assert.equal(harness.fetches.filter(x => new URL(x.url).pathname.endsWith('/chartSymbols')).length, 1);
  assert.equal(harness.fetches.filter(x => new URL(x.url).pathname.endsWith('/liquidation/levels')).length, 2);
  assert.equal(first.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(second.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(first.capability_receipt.receipt_id, second.capability_receipt.receipt_id);
  assert.equal(first.capability_receipt.receipt_id, repeated.capability_receipt.receipt_id);
  assert.notEqual(first.candidate_receipt.receipt_id, second.candidate_receipt.receipt_id);
  assert.equal(repeated.candidate_receipt.receipt_id, first.candidate_receipt.receipt_id);
  assert.equal(first.receipts.length, 2);
  assert.equal(second.receipts.length, 2);

  const nextRunHarness = fixtureBroker(fetch_impl);
  const nextRun = createBingxLiquidationLevelsAdapter({broker: nextRunHarness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
    run_id: RUN_B, run_expires_ts: runExpires});
  const next = await nextRun.read({instrument, run_id: RUN_B, deadline_ts: T + 5000});
  assert.equal(next.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(nextRunHarness.fetches.length, 2);
  assert.equal(nextRunHarness.fetches.filter(x => new URL(x.url).pathname.endsWith('/chartSymbols')).length, 1);
  assert.equal(nextRunHarness.requests.length, 2);

  await t.test('run-id mismatch and expiry return NOT_CHECKED with no broker call', async () => {
    let now = T;
    let calls = 0;
    const isolatedBroker = {async requestSignedRead() { calls++; throw new Error('unexpected broker call'); }};
    const isolated = createBingxLiquidationLevelsAdapter({broker: isolatedBroker, credentials: {apiKey, apiSecret}, clock: () => now,
      run_id: RUN_A, run_expires_ts: T + 2000});
    const mismatch = await isolated.read({instrument, run_id: RUN_B, deadline_ts: T + 1000});
    assert.equal(mismatch.status, 'NOT_CHECKED');
    assert.equal(mismatch.reason, 'BINGX_RUN_SCOPE_ID_REQUIRED_OR_MISMATCH');
    now = T + 2000;
    const expired = await isolated.read({instrument, run_id: RUN_A, deadline_ts: T + 3000});
    assert.equal(expired.status, 'NOT_CHECKED');
    assert.equal(expired.reason, 'BINGX_RUN_SCOPE_EXPIRED');
    assert.equal(calls, 0);
  });
});

test('global capability unknown, duplicate or unsupported stops before any levels request', async () => {
  const cases = [
    [{code: 0, data: []}, 'BINGX_GLOBAL_CHART_SYMBOL_EXACT_MATCH_UNKNOWN'],
    [{code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {liquidationLevels: true}},
      {symbol: instrument.native_symbol, chartSupport: {liquidationLevels: true}}]}, 'BINGX_CHART_SYMBOL_DUPLICATE_EXACT_MATCH'],
    [{code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {liquidationLevels: false}}]}, 'BINGX_EXACT_SYMBOL_LEVELS_UNSUPPORTED'],
    [{code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {}}]}, 'BINGX_EXACT_SYMBOL_LEVELS_SUPPORT_UNKNOWN']
  ];
  for (const [chart, reason] of cases) {
    const fetch_impl = async () => new Response(JSON.stringify(chart), {status: 200});
    const harness = fixtureBroker(fetch_impl);
    const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T,
      run_id: RUN_A, run_expires_ts: runExpires});
    const result = await adapter.read({instrument, run_id: RUN_A, deadline_ts: T + 5000});
    assert.equal(result.status, 'NOT_CHECKED');
    assert.equal(result.reason, reason);
    assert.equal(harness.fetches.length, 1);
    assert.equal(new URL(harness.fetches[0].url).pathname.endsWith('/chartSymbols'), true);
    assert.equal(result.capability_receipt.receipt_id, 'SYNTHETIC_RECEIPT_1');
  }
});
