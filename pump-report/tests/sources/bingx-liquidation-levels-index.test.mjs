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
const secondInstrument = {
  ...instrument, instrument_id: 'BINGX:USDT_M:101445:ZRO-USDT', asset_id: 'BINGX_UNDERLYING:ZRO',
  native_symbol: 'ZRO-USDT', native_contract_id: '101445', base: 'ZRO'
};
const row = {symbol: instrument.native_symbol, updateTime: T - 1000, refreshSeconds: 60,
  currentPrice: '0.1700', intensityUnit: 'modelIntensity',
  points: [{price: '0.20', currentIntensity: '18.5', cumulativeLong: '10', cumulativeShort: '8.5'}]};
const credentials = {apiKey: 'SYNTHETIC_KEY', apiSecret: 'SYNTHETIC_SECRET'};
const chartRow = symbol => ({symbol, chartSupport: {liquidationLevels: true}});

function entry(candidate = instrument, routes = []) {
  return {...structuredClone(candidate), native_contract_id: candidate.native_contract_id,
    family: 'USDT_M', liquidations: {routes}};
}

function setup({routes = [], candidates = [instrument], credentials: credentialBinding = null,
  chartResponse = null, chartError = null, levelResponse = null, levelError = null} = {}) {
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
      const url = new URL(request.url);
      if (url.pathname === '/openApi/swap/v1/quote/chartSymbols') {
        assert.equal(request.candidate_id, null);
        assert.equal(url.searchParams.has('symbol'), false);
        if (chartError) throw chartError;
        return chartResponse ?? {ok: true, status: 200,
          data: {code: 0, data: candidates.map(candidate => chartRow(candidate.native_symbol))},
          receipt_id: `SYNTHETIC_CHART_RECEIPT_${calls.length}`, request_started_ts: T - 20,
          received_ts: T, body_bytes: 256, cache_hit: false};
      }
      assert.equal(url.pathname, '/openApi/swap/v1/liquidation/levels');
      assert.equal(request.candidate_id, candidates.find(candidate => candidate.native_symbol === url.searchParams.get('symbol'))?.instrument_id);
      assert.equal(url.searchParams.get('symbol'), candidates.find(candidate => candidate.native_symbol === url.searchParams.get('symbol'))?.native_symbol);
      if (levelError) throw levelError;
      const responseData = typeof levelResponse === 'function'
        ? levelResponse(url.searchParams.get('symbol'))
        : levelResponse ?? {code: 0, data: {...row, symbol: url.searchParams.get('symbol')}};
      return {ok: true, status: 200, data: responseData,
        receipt_id: `SYNTHETIC_LEVEL_RECEIPT_${calls.length}`, request_started_ts: T - 20,
        received_ts: T, body_bytes: 256, cache_hit: false};
    }
  };
  const sources = createPumpSources({broker, identityRegistry: candidates.map(candidate => entry(candidate, routes)), clock: () => T,
    profile: START_PROFILE, bingx_level_credentials: credentialBinding});
  return {sources, calls};
}

const pathCounts = calls => calls.reduce((counts, request) => {
  const pathname = new URL(request.url).pathname;
  counts[pathname] = (counts[pathname] ?? 0) + 1;
  return counts;
}, {});

test('default-off and incomplete exact identity or credentials stop before signed dispatch', async () => {
  const off = setup();
  const noRoute = await off.sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_OFF'});
  assert.equal(noRoute.status, 'NOT_CHECKED');
  assert.equal(noRoute.reason, 'NO_VERIFIED_LIQUIDATION_ROUTE');
  assert.equal(off.calls.length, 0);

  const wrongContract = {...instrument, instrument_id: 'BINGX:USDT_M:999:ESPORTS-USDT'};
  const mismatch = setup({candidates: [wrongContract], credentials});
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

test('one shared capability lookup precedes one direct unqualified request per exact supported candidate', async () => {
  const {sources, calls} = setup({credentials});
  const a = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_A', deadline_ts: T + 5000});
  const b = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_A', deadline_ts: T + 5000});
  assert.deepEqual(pathCounts(calls), {
    '/openApi/swap/v1/quote/chartSymbols': 1,
    '/openApi/swap/v1/liquidation/levels': 1
  });
  assert.equal(a.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(a.reason, 'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE');
  assert.deepEqual(a.points, row.points);
  assert.equal(a.model_intensity_unit, 'modelIntensity');
  assert.equal(a.absolute_magnitude_value, null);
  assert.equal(a.absolute_magnitude_unit, null);
  assert.equal(a.publishable, false);
  assert.equal(a.candidate_receipt.receipt_id, b.candidate_receipt.receipt_id);
  assert.equal(a.capability.status, 'SUPPORTED');
  assert.equal(a.receipts.length, 2);
  assert.equal(a.coverage.response_checked, true);
  assert.equal(a.coverage.capability_evidence_ref, a.capability_receipt.receipt_id);
  assert.equal(a.source_clock.update_time_ms, T - 1000);
  assert.equal(a.source_clock.received_ts, T);
  assert.equal(a.source_clock.refresh_window_ms, 60000);
  assert.equal(calls.find(call => new URL(call.url).pathname.endsWith('/liquidation/levels')).run_id, 'SYNTHETIC_RUN_A');
  assert.equal(sources.getCoverage().totals.map_checked, 1);
  assert.equal(sources.getCoverage().totals.map_usable, 0);
  const persisted = sources.getCoverage().instruments[0].liquidations;
  assert.equal(persisted.capability.status, 'SUPPORTED');
  assert.equal(persisted.receipts.length, 2);

  const next = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_RUN_B', deadline_ts: T + 5000});
  assert.equal(next.status, 'CAPTURED_UNQUALIFIED');
  assert.deepEqual(pathCounts(calls), {
    '/openApi/swap/v1/quote/chartSymbols': 2,
    '/openApi/swap/v1/liquidation/levels': 2
  });
});

test('one global capability response is shared across candidates without duplicate queries', async () => {
  const {sources, calls} = setup({credentials, candidates: [instrument, secondInstrument]});
  const first = await sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_MULTI', deadline_ts: T + 5000});
  const second = await sources.getLiquidations({instrument: secondInstrument, reference_price: 0.18,
    run_id: 'SYNTHETIC_MULTI', deadline_ts: T + 5000});
  assert.equal(first.status, 'CAPTURED_UNQUALIFIED');
  assert.equal(second.status, 'CAPTURED_UNQUALIFIED');
  assert.deepEqual(pathCounts(calls), {
    '/openApi/swap/v1/quote/chartSymbols': 1,
    '/openApi/swap/v1/liquidation/levels': 2
  });
  assert.equal(new URL(calls[1].url).searchParams.get('symbol'), instrument.native_symbol);
  assert.equal(new URL(calls[2].url).searchParams.get('symbol'), secondInstrument.native_symbol);
});

test('only explicit empty or exact false capability is confirmed unsupported; failures and missing rows stay unchecked', async () => {
  const empty = setup({credentials, chartResponse: {ok: true, status: 200, data: {code: 0, data: []},
    receipt_id: 'SYNTHETIC_EMPTY_CATALOG', request_started_ts: T - 20, received_ts: T, body_bytes: 16, cache_hit: false}});
  const emptyResult = await empty.sources.getLiquidations({instrument, reference_price: 0.18, run_id: 'SYNTHETIC_EMPTY', deadline_ts: T + 5000});
  assert.equal(emptyResult.status, 'ABSENT');
  assert.equal(emptyResult.capability.status, 'UNSUPPORTED_CONFIRMED');
  assert.equal(emptyResult.reason, 'BINGX_CHART_SYMBOLS_EXPLICIT_EMPTY');
  assert.deepEqual(pathCounts(empty.calls), {'/openApi/swap/v1/quote/chartSymbols': 1});
  assert.equal(empty.sources.getCoverage().totals.map_checked, 1);

  const unsupportedRow = {...chartRow(instrument.native_symbol), chartSupport: {liquidationLevels: false}};
  const unsupported = setup({credentials, chartResponse: {ok: true, status: 200, data: {code: 0, data: [unsupportedRow]},
    receipt_id: 'SYNTHETIC_FALSE_FLAG', request_started_ts: T - 20, received_ts: T, body_bytes: 64, cache_hit: false}});
  const unsupportedResult = await unsupported.sources.getLiquidations({instrument, reference_price: 0.18,
    run_id: 'SYNTHETIC_FALSE', deadline_ts: T + 5000});
  assert.equal(unsupportedResult.capability.status, 'UNSUPPORTED_CONFIRMED');
  assert.deepEqual(pathCounts(unsupported.calls), {'/openApi/swap/v1/quote/chartSymbols': 1});

  const cases = [
    {label: 'lookup-error', chartError: Object.assign(new Error('synthetic 403'), {code: 'BINGX_HTTP_403_FORBIDDEN',
      receipt_id: 'SYNTHETIC_CHART_403', status: 403, request_started_ts: T - 20, received_ts: T}),
      reason: 'BINGX_HTTP_403_FORBIDDEN'},
    {label: 'missing-row', chartResponse: {ok: true, status: 200,
      data: {code: 0, data: [chartRow('OTHER-USDT')]}, receipt_id: 'SYNTHETIC_MISSING_ROW',
      request_started_ts: T - 20, received_ts: T, body_bytes: 64, cache_hit: false},
      reason: 'BINGX_CHART_SYMBOLS_EXACT_SYMBOL_ROW_MISSING'},
    {label: 'malformed', chartResponse: {ok: true, status: 200,
      data: {code: 0, data: [{symbol: instrument.native_symbol, chartSupport: {}}]}, receipt_id: 'SYNTHETIC_MALFORMED',
      request_started_ts: T - 20, received_ts: T, body_bytes: 64, cache_hit: false},
      reason: 'BINGX_CHART_SYMBOLS_MALFORMED_PAYLOAD'},
    {label: 'duplicate', chartResponse: {ok: true, status: 200,
      data: {code: 0, data: [chartRow(instrument.native_symbol), chartRow(instrument.native_symbol)]},
      receipt_id: 'SYNTHETIC_DUPLICATE', request_started_ts: T - 20, received_ts: T, body_bytes: 128, cache_hit: false},
      reason: 'BINGX_CHART_SYMBOLS_DUPLICATE_SYMBOL_ROW'}
  ];
  for (const item of cases) {
    const result = setup({credentials, chartResponse: item.chartResponse, chartError: item.chartError});
    const map = await result.sources.getLiquidations({instrument, reference_price: 0.18,
      run_id: `SYNTHETIC_${item.label}`, deadline_ts: T + 5000});
    assert.equal(map.status, 'NOT_CHECKED', item.label);
    assert.equal(map.reason, item.reason, item.label);
    assert.notEqual(map.capability.status, 'UNSUPPORTED_CONFIRMED', item.label);
    assert.equal(map.coverage.target_checked_in_this_page, false, item.label);
    assert.deepEqual(pathCounts(result.calls), {'/openApi/swap/v1/quote/chartSymbols': 1}, item.label);
    assert.equal(result.sources.getCoverage().totals.map_checked, 0, item.label);
  }
});
