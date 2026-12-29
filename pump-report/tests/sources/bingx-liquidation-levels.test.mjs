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

function fixtureBroker(fetch_impl) {
  const requests = [], fetches = [];
  const broker = {async requestSignedRead(request) {
    requests.push(request);
    assert.equal(request.provider, 'BINGX');
    assert.equal(request.family, 'LIQUIDATIONS');
    assert.equal(request.purpose, 'CORE');
    assert.equal(request.candidate_id, instrument.instrument_id);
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
    assert.equal(target.searchParams.get('symbol'), instrument.native_symbol);
    assert.equal(target.searchParams.get('timestamp'), String(T));
    assert.match(target.searchParams.get('signature') ?? '', /^[a-f0-9]{64}$/);
    assert.equal(init.headers['X-BX-APIKEY'], apiKey);
    assert.equal(url.includes(apiKey), false);
    assert.equal(url.includes(apiSecret), false);
    return new Response(JSON.stringify(replies.get(target.pathname)), {status: 200, headers: {'content-type': 'application/json'}});
  };
  const harness = fixtureBroker(fetch_impl);
  const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T});
  const result = await adapter.read({instrument, deadline_ts: T + 5000});
  assert.equal(harness.requests.length, 2);
  assert.equal(harness.fetches.length, 2);
  assert.deepEqual(harness.requests.map(row => new URL(row.url).pathname), [
    '/openApi/swap/v1/quote/chartSymbols', '/openApi/swap/v1/liquidation/levels'
  ]);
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
    const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T});
    const result = await adapter.read({instrument, deadline_ts: T + 5000});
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
  const adapter = createBingxLiquidationLevelsAdapter({broker: harness.broker, credentials: {apiKey, apiSecret}, clock: () => T});
  const result = await adapter.read({instrument, deadline_ts: T + 5000});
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

test('pinned ordinary broker fails closed until a signed-safe identity path exists', async () => {
  let calls = 0;
  const adapter = createBingxLiquidationLevelsAdapter({
    broker: {async request() { calls++; throw new Error('ordinary broker must not receive signed URL'); }},
    credentials: {apiKey, apiSecret}, clock: () => T
  });
  const result = await adapter.read({instrument, deadline_ts: T + 5000});
  assert.equal(calls, 0);
  assert.equal(result.status, 'NOT_CHECKED');
  assert.equal(result.reason, 'BINGX_SIGNED_BROKER_IDENTITY_REQUIRED');
  assert.equal(result.raw, null);
});

test('missing environment-injected credentials do not build a request or call the broker', async () => {
  let calls = 0;
  const adapter = createBingxLiquidationLevelsAdapter({broker: {async requestSignedRead() { calls++; }}, clock: () => T});
  const result = await adapter.read({instrument, deadline_ts: T + 5000});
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
      broker: {async requestSignedRead() { calls++; }}, credentials: {apiKey, apiSecret}, clock: () => T
    });
    const result = await adapter.read({instrument: candidate, deadline_ts: T + 5000});
    assert.equal(calls, 0);
    assert.equal(result.status, 'NOT_CHECKED');
    assert.equal(result.reason, 'BINGX_FULL_INSTRUMENT_BINDING_REQUIRED');
  }
});
