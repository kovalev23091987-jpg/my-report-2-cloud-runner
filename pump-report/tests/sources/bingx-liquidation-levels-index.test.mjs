import test from 'node:test';
import assert from 'node:assert/strict';
import {createPumpSources} from '../../sources/index.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';

const T = 1800000000123;
const instrument = {
  instrument_id: 'BINGX:USDT_M:101444:ESPORTS-USDT',
  asset_id: 'BINGX_UNDERLYING:ESPORTS',
  native_symbol: 'ESPORTS-USDT', native_contract_id: '101444',
  venue: 'BINGX', market_type: 'PERPETUAL', base: 'ESPORTS', quote: 'USDT', settle: 'USDT', margin: 'USDT',
  classification_status: 'VERIFIED_CRYPTO', identity_evidence_ref: 'SYNTHETIC_IDENTITY_REF'
};
const row = {symbol: instrument.native_symbol, updateTime: T - 1000, refreshSeconds: 60,
  currentPrice: '0.1700', intensityUnit: 'modelIntensity',
  points: [{price: '0.20', currentIntensity: '18.5', cumulativeLong: '10', cumulativeShort: '8.5'}]};
const credentials = {apiKey: 'SYNTHETIC_KEY', apiSecret: 'SYNTHETIC_SECRET'};

function entry(routes = [], candidate = instrument) {
  return {...structuredClone(candidate), native_contract_id: candidate.native_contract_id,
    family: 'USDT_M', liquidations: {routes}};
}

function setup({routes = [], candidate = instrument, credentials = null, signedResponse, signedError} = {}) {
  const calls = [];
  const broker = {
    async request(request) { throw new Error(`unexpected unsigned broker request: ${request.url}`); },
    async requestSignedRead(request) {
      calls.push(request);
      assert.equal(request.provider, 'BINGX');
      assert.equal(request.family, 'LIQUIDATIONS');
      assert.equal(request.method, 'GET');
      assert.equal(request.estimated_cost.http, 1);
      assert.equal(request.ttl_ms, 0);
      assert.equal(request.candidate_id, instrument.instrument_id);
      const url = new URL(request.url);
      assert.equal(url.pathname, '/openApi/swap/v1/liquidation/levels');
      assert.equal(url.searchParams.get('symbol'), instrument.native_symbol);
      assert.equal(url.pathname.includes('chartSymbols'), false);
      if (signedError) throw signedError;
      return signedResponse ?? {ok: true, status: 200, data: {code: 0, data: row},
        receipt_id: `SYNTHETIC_RECEIPT_${calls.length}`, request_started_ts: T - 20,
        received_ts: T, body_bytes: 256, cache_hit: false};
    }
  };
  const sources = createPumpSources({broker, identityRegistry: [entry(routes, candidate)], clock: () => T,
    profile: START_PROFILE, bingx_level_credentials: credentials});
  return {sources, calls};
}

test('default-off and incomplete exact identity or credentials stop before signed dispatch', async () => {
  const off = setup();
  const noRoute = await off.sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_OFF'});
  assert.equal(noRoute.status, 'NOT_CHECKED');
  assert.equal(noRoute.reason, 'NO_VERIFIED_LIQUIDATION_ROUTE');
  assert.equal(off.calls.length, 0);

  const wrongContract = {...instrument, instrument_id: 'BINGX:USDT_M:999:ESPORTS-USDT'};
  const mismatch = setup({candidate: wrongContract, credentials});
  const rejected = await mismatch.sources.getLiquidations({instrument: wrongContract, reference_price: 0.18, run_id: 'SYNTHETIC_MISMATCH'});
  assert.equal(rejected.status, 'NOT_CHECKED');
  assert.equal(rejected.reason, 'BINGX_FULL_INSTRUMENT_BINDING_REQUIRED');
  assert.equal(mismatch.calls.length, 0);

  const noCredentials = setup({credentials: {apiKey: 'SYNTHETIC_KEY'}});
  const held = await noCredentials.sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_NO_CREDENTIALS'});
  assert.equal(held.status, 'NOT_CHECKED');
  assert.equal(held.reason, 'BINGX_READ_CREDENTIALS_UNAVAILABLE');
  assert.equal(noCredentials.calls.length, 0);

  const noRun = setup({credentials});
  const unscoped = await noRun.sources.getLiquidations({instrument, reference_price: 0.18});
  assert.equal(unscoped.status, 'NOT_CHECKED');
  assert.equal(unscoped.reason, 'BINGX_RUN_SCOPE_ID_REQUIRED_OR_MISMATCH');
  assert.equal(noRun.calls.length, 0);
});

test('exact verified candidate gets one direct unqualified request; no manual route row; same-run coalescing', async () => {
  const {sources, calls} = setup({credentials});
  assert.deepEqual(entry().liquidations.routes, []);
  const a = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_A', deadline_ts: T + 5000});
  const b = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_A', deadline_ts: T + 5000});
  assert.equal(calls.length, 1);
  assert.equal(a.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(a.reason, 'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE');
  assert.deepEqual(a.points, row.points);
  assert.equal(a.model_intensity_unit, 'modelIntensity');
  assert.equal(a.absolute_magnitude_value, null);
  assert.equal(a.absolute_magnitude_unit, null);
  assert.equal(a.publishable, false);
  assert.equal(a.candidate_receipt.receipt_id, b.candidate_receipt.receipt_id);
  assert.deepEqual(a.coverage, {response_checked: true, evidence_ref: a.candidate_receipt.receipt_id});
  assert.equal(a.source_clock.update_time_ms, T - 1000);
  assert.equal(a.source_clock.received_ts, T);
  assert.equal(a.source_clock.refresh_window_ms, 60000);
  assert.equal(calls[0].run_id, 'SYNTHETIC_RUN_A');
  assert.equal(calls[0].purpose, 'CORE');
  assert.equal(sources.getCoverage().totals.map_checked, 1);
  assert.equal(sources.getCoverage().totals.map_usable, 0);

  await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_B', deadline_ts: T + 5000});
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !new URL(call.url).pathname.includes('chartSymbols')));
});

test('HTTP/API/malformed/missing/duplicate responses remain NOT_CHECKED with one dispatch and no retry', async () => {
  const cases = [
    {response: {ok: false, status: 403, data: null, receipt_id: 'SYNTHETIC_403',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_HTTP_403_FORBIDDEN'},
    {response: {ok: false, status: 429, data: null, receipt_id: 'SYNTHETIC_429',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_HTTP_429_RATE_LIMITED'},
    {response: {ok: true, status: 200, data: {code: 7001, data: []}, receipt_id: 'SYNTHETIC_API_ERROR',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_LEVELS_API_ERROR'},
    {response: {ok: true, status: 200, data: {code: 0, data: []}, receipt_id: 'SYNTHETIC_EMPTY',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_LEVELS_EMPTY_RESPONSE'},
    {response: {ok: true, status: 200, data: {code: 0, data: {...row, symbol: 'OTHER-USDT'}}, receipt_id: 'SYNTHETIC_MISSING',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_LEVELS_EXACT_SYMBOL_ROW_MISSING'},
    {response: {ok: true, status: 200, data: {code: 0, data: [row, {...row}]}, receipt_id: 'SYNTHETIC_DUP',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_LEVELS_DUPLICATE_EXACT_MATCH'},
    {response: {ok: true, status: 200, data: {code: 0, data: {symbol: instrument.native_symbol, points: {}}}, receipt_id: 'SYNTHETIC_MALFORMED',
      request_started_ts: T - 20, received_ts: T, body_bytes: 32, cache_hit: false}, reason: 'BINGX_LEVELS_MALFORMED_PAYLOAD'}
  ];
  for (const [index, item] of cases.entries()) {
    const {sources, calls} = setup({credentials, signedResponse: item.response});
    const result = await sources.getLiquidations({instrument, reference_price: 0.18,
      run_id: `SYNTHETIC_FAILURE_${index}`, deadline_ts: T + 5000});
    assert.equal(result.status, 'NOT_CHECKED');
    assert.equal(result.reason, item.reason);
    assert.equal(result.publishable, false);
    assert.equal(result.absolute_magnitude_value, null);
    assert.equal(calls.length, 1);
    assert.notEqual(result.status, 'UNSUPPORTED_CONFIRMED');
    if (item.reason === 'BINGX_LEVELS_API_ERROR') assert.equal(result.source_api_code, 7001);
    assert.equal(sources.getCoverage().totals.map_checked, 0);
  }
});
