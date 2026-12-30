import test from 'node:test';
import assert from 'node:assert/strict';
import {createPumpSources} from '../../sources/index.mjs';
import {normalizeSwoleMap} from '../../sources/liquidations.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';

// Synthetic-only adapter fixtures. They validate local provenance handling, not provider evidence.
const T = 1800000000123;
const instrument = {instrument_id: 'BINGX:USDT_M:101:TEST-USDT', asset_id: 'BINGX_UNDERLYING:TEST',
  venue: 'BINGX', native_symbol: 'TEST-USDT', market_type: 'PERPETUAL', base: 'TEST', quote: 'USDT', settle: 'USDT',
  classification_status: 'VERIFIED_CRYPTO', identity_evidence_ref: 'FIXTURE_IDENTITY_NOT_NATIVE'};
const entry = {instrument, native_contract_id: 'FIXTURE_TEST', qualifications: {}, liquidations: {routes: []}};
const route = {provider: 'SWOLECHARTS', symbol: 'TEST', asset_id: instrument.asset_id,
  identity_evidence_ref: 'FIXTURE_MAP_IDENTITY_NOT_NATIVE', model_evidence_ref: 'FIXTURE_MODEL_NOT_NATIVE',
  venue: 'AGGREGATED_CEX', market_id: 'SWOLE:TEST', price_quote: 'USDT'};
const profile = {freshness_ms: {model_map: 1000}};

test('failed source facts bind a real receipt and keep deterministic no-receipt fallback', async () => {
  const errors = [
    Object.assign(new Error('rate limited'), {code: 'SOURCE_RATE_LIMITED', receipt_id: 'receipt-a', received_ts: T - 10}),
    Object.assign(new Error('rate limited'), {code: 'SOURCE_RATE_LIMITED', receipt_id: 'receipt-b', received_ts: T - 5}),
  ];
  const sources = createPumpSources({identityRegistry: [entry], profile: START_PROFILE, clock: () => T,
    broker: {async request() { throw errors.shift(); }}});
  const first = (await sources.getCore({instrument, only_facts: ['price']})).facts.price;
  const second = (await sources.getCore({instrument, only_facts: ['price']})).facts.price;
  assert.notEqual(first.fact_id, second.fact_id);
  assert.equal(first.evidence_ref, 'receipt-a');
  assert.equal(second.evidence_ref, 'receipt-b');

  const noReceipt = createPumpSources({identityRegistry: [entry], profile: START_PROFILE, clock: () => T,
    broker: {async request() { throw Object.assign(new Error('rate limited'), {code: 'SOURCE_RATE_LIMITED'}); }}});
  const absentA = (await noReceipt.getCore({instrument, only_facts: ['price']})).facts.price;
  const absentB = (await noReceipt.getCore({instrument, only_facts: ['price']})).facts.price;
  assert.equal(absentA.evidence_ref, null);
  assert.equal(absentA.fact_id, absentB.fact_id);
});

test('Swole ABSENT and STALE outcomes retain only source-provided clocks and receipt', () => {
  const received = T - 100;
  const absent = normalizeSwoleMap({coin: 'TEST', has_data: false, as_of: T - 500},
    {route, instrument, received_ts: received, now: T, profile, receipt_id: 'map-absent'});
  assert.equal(absent.status, 'ABSENT');
  assert.equal(absent.event_ts, T - 500);
  assert.equal(absent.received_ts, received);
  assert.equal(absent.expires_ts, T + 500);
  assert.equal(absent.evidence_ref, 'map-absent');
  assert.equal(absent.coverage.source_ts, T - 500);
  assert.equal(absent.coverage.evidence_ref, 'map-absent');

  const unknownClock = normalizeSwoleMap({coin: 'TEST', has_data: false},
    {route, instrument, received_ts: received, now: T, profile, receipt_id: 'map-no-time'});
  assert.equal(unknownClock.event_ts, null);
  assert.equal(unknownClock.received_ts, received);
  assert.equal(unknownClock.expires_ts, null);
  assert.equal(unknownClock.evidence_ref, 'map-no-time');

  const stale = normalizeSwoleMap({coin: 'TEST', has_data: true, estimated: true, model_version: 'fixture-v1',
    as_of: T - 1001}, {route, instrument, received_ts: received, now: T, profile, receipt_id: 'map-stale'});
  assert.equal(stale.status, 'STALE');
  assert.equal(stale.event_ts, T - 1001);
  assert.equal(stale.received_ts, received);
  assert.equal(stale.expires_ts, T - 1);
  assert.equal(stale.evidence_ref, 'map-stale');
  assert.equal(stale.coverage.source_ts, T - 1001);
  assert.equal(stale.coverage.evidence_ref, 'map-stale');

  assert.throws(() => normalizeSwoleMap({coin: 'TEST', has_data: false, as_of: T + 1},
    {route, instrument, received_ts: received, now: T, profile, receipt_id: 'map-future'}),
  error => error.code === 'LIQUIDATION_SOURCE_CLOCK_FUTURE');
});

test('an empty exact-route list reports NOT_CHECKED and spends no provider request', async () => {
  let calls = 0;
  const sources = createPumpSources({identityRegistry: [entry], profile: START_PROFILE, clock: () => T,
    broker: {async request() { calls++; throw Error('NO_REQUEST_EXPECTED'); }}});
  const result = await sources.getLiquidations({instrument, reference_price: 1, deadline_ts: T + 1000});
  assert.equal(result.status, 'NOT_CHECKED');
  assert.equal(result.reason, 'NO_VERIFIED_LIQUIDATION_ROUTE');
  assert.deepEqual(result.checked_sources, []);
  assert.equal(calls, 0);
});
