import test from 'node:test';
import assert from 'node:assert/strict';
import {assessBingxModelIntensityEvidence as assess} from '../../analytics/bingx-model-intensity.mjs';

const H = 'a'.repeat(64);
const base = () => ({
  schema: 'BINGX_MODEL_INTENSITY_CALIBRATION_INPUT_V1',
  snapshot_id: 'snap-1',
  instrument_id: 'BINGX:USDT_M:123:AAA-USDT',
  asset_id: 'BINGX_UNDERLYING:AAA',
  contract_id: '123',
  native_symbol: 'AAA-USDT',
  symbol: 'AAA-USDT',
  market_id: '123',
  venue: 'BINGX',
  market_type: 'PERPETUAL',
  quote: 'USDT',
  settle: 'USDT',
  model_id: 'BINGX_LIQUIDATION_LEVELS',
  model_version: 'levels-v1',
  scale_id: 'modelIntensity',
  p0: '100',
  source_current_price: '100.00',
  source_update_time_ms: 1000,
  received_ts: 1100,
  decision_cutoff_ts: 1200,
  source_expires_ts: 1600,
  p0_update_time_ms: 1000,
  p0_received_ts: 1100,
  p0_expires_ts: 1600,
  raw_evidence_ref: 'saved://map/1',
  raw_response_sha256: H,
  p0_evidence_ref: 'saved://price/1',
  p0_raw_sha256: H,
  bands: [
    {band_id: 'up-near', side: 'UP', lower: '110', upper: '115', intensity: '1.2'},
    {band_id: 'down-near', side: 'DOWN', lower: '85', upper: '90', intensity: '1.1'}
  ]
});
const positiveLabel = (snapshot = base(), bandId = 'up-near', overrides = {}) => ({
  label_id: 'event-1',
  independent_group_id: 'group-1',
  kind: 'FORCED_EXECUTION',
  snapshot_id: snapshot.snapshot_id,
  band_id: bandId,
  instrument_id: snapshot.instrument_id,
  native_symbol: snapshot.native_symbol,
  market_id: snapshot.market_id,
  model_id: snapshot.model_id,
  model_version: snapshot.model_version,
  scale_id: snapshot.scale_id,
  side: 'UP',
  lower: '110',
  upper: '115',
  window_start_ts: snapshot.decision_cutoff_ts,
  window_end_ts: 1800,
  event_ts: 1300,
  first_available_ts: 1350,
  received_ts: 1400,
  known_ts: 1450,
  mass_lower_bound_usdt: '150000',
  mass_unit: 'USDT',
  source_id: 'RAW_FORCED_EVENT_FEED',
  observation_basis: 'RAW_FORCED_EXECUTION_EVENTS',
  independent_of_model: true,
  synthetic: true,
  evidence_ref: 'saved://forced/1',
  raw_sha256: H,
  ...overrides
});
const negativeLabel = (snapshot = base(), bandId = 'up-near', overrides = {}) => ({
  label_id: 'coverage-1',
  independent_group_id: 'group-negative-1',
  kind: 'COMPLETE_NO_EVENT',
  snapshot_id: snapshot.snapshot_id,
  band_id: bandId,
  instrument_id: snapshot.instrument_id,
  native_symbol: snapshot.native_symbol,
  market_id: snapshot.market_id,
  model_id: snapshot.model_id,
  model_version: snapshot.model_version,
  scale_id: snapshot.scale_id,
  side: 'UP',
  lower: '110',
  upper: '115',
  window_start_ts: snapshot.decision_cutoff_ts,
  window_end_ts: 1800,
  coverage_start_ts: snapshot.decision_cutoff_ts,
  coverage_end_ts: 1800,
  coverage_complete: true,
  event_count: 0,
  first_available_ts: 1810,
  received_ts: 1820,
  known_ts: 1830,
  source_id: 'RAW_FORCED_EVENT_FEED',
  observation_basis: 'COMPLETE_RAW_EVENT_COVERAGE',
  independent_of_model: true,
  evidence_ref: 'saved://coverage/1',
  raw_sha256: H,
  ...overrides
});

test('missing, price-only, and OI-only evidence stay UNKNOWN; intensity is never USD or publishable', () => {
  const s = base();
  const result = assess({snapshot: s, evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
  assert.equal(result.status, 'HOLD_NO_INDEPENDENT_LIQUIDATION_LABELS');
  assert.equal(result.counts.unknown, 2);
  assert.equal(result.candidate_rows.every(row => row.independent_observation === null), true);
  assert.equal(result.geometry.candidate_bands[0].intensity_scale, 'modelIntensity');
  assert.equal(result.geometry.candidate_bands[0].magnitude_value, null);
  assert.equal(result.geometry.candidate_bands[0].magnitude_unit, null);
  for (const kind of ['PRICE_TOUCH', 'OPEN_INTEREST_CHANGE']) {
    const label = {...positiveLabel(s), kind};
    const q = assess({snapshot: s, labels: [label], evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
    assert.equal(q.counts.forced_execution, 0);
    assert.equal(q.counts.complete_no_event, 0);
    assert.equal(q.counts.unknown, 2);
  }
  assert.equal(result.publishable, false);
  assert.equal(result.large_class, null);
});

test('future and stale model clocks fail closed before any calibration row', () => {
  const cases = [
    [{source_update_time_ms: 1201}, 'SOURCE_UPDATE_AFTER_RECEIVE'],
    [{received_ts: 1201}, 'SOURCE_RECEIVED_AFTER_DECISION'],
    [{source_expires_ts: 1200}, 'SOURCE_STALE_AT_DECISION'],
    [{p0_received_ts: 1201}, 'P0_RECEIVED_AFTER_DECISION'],
    [{source_current_price:'100.01'}, 'P0_SOURCE_PRICE_NOT_EXACT'],
    [{raw_response_sha256:'not-a-sha256'}, 'RAW_PROVENANCE_REQUIRED']
  ];
  for (const [patch, reason] of cases) {
    const q = assess({snapshot: {...base(), ...patch}, evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
    assert.equal(q.reasons.includes(reason), true, reason);
    assert.equal(q.candidate_rows.length, 0);
    assert.equal(q.publishable, false);
  }
});

test('exact ten-percent edge and spacing pass on both sides; sub-boundary bands are rejected', () => {
  const s = base();
  s.bands = [
    {band_id: 'u0', side: 'UP', lower: '110', upper: '115', intensity: '1'},
    {band_id: 'u1', side: 'UP', lower: '125', upper: '126', intensity: '2'},
    {band_id: 'd0', side: 'DOWN', lower: '85', upper: '90', intensity: '3'},
    {band_id: 'd1', side: 'DOWN', lower: '70', upper: '75', intensity: '4'}
  ];
  let q = assess({snapshot: s, evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
  assert.deepEqual(q.geometry.candidate_bands.map(x => x.band_id), ['u0', 'u1', 'd0', 'd1']);
  s.bands.push(
    {band_id: 'u-edge-under', side: 'UP', lower: '109.99', upper: '114', intensity: '5'},
    {band_id: 'u-gap-under', side: 'UP', lower: '124.99', upper: '124.995', intensity: '6'},
    {band_id: 'd-edge-under', side: 'DOWN', lower: '85', upper: '90.01', intensity: '7'},
    {band_id: 'd-gap-under', side: 'DOWN', lower: '75.005', upper: '75.01', intensity: '8'}
  );
  q = assess({snapshot: s, evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
  const rejected = new Map(q.geometry.rejected_bands.map(x => [x.band_id, x.reason]));
  assert.equal(rejected.get('u-edge-under'), 'EDGE_BELOW_10_PERCENT_P0');
  assert.equal(rejected.get('d-edge-under'), 'EDGE_BELOW_10_PERCENT_P0');
  assert.equal(rejected.get('u-gap-under'), 'SPACING_BELOW_10_PERCENT_P0');
  assert.equal(rejected.get('d-gap-under'), 'SPACING_BELOW_10_PERCENT_P0');
});

test('four per side is a diagnostic bound; fifth is rejected without changing relative scale', () => {
  const s = base();
  s.bands = [
    ...[['u0','110','115'],['u1','125','126'],['u2','136','140'],['u3','150','155'],['u4','165','170']]
      .map(([band_id, lower, upper], i) => ({band_id, side:'UP', lower, upper, intensity:String(i + 1)})),
    ...[['d0','85','90'],['d1','70','75'],['d2','55','60'],['d3','40','45'],['d4','25','30']]
      .map(([band_id, lower, upper], i) => ({band_id, side:'DOWN', lower, upper, intensity:String(i + 1)}))
  ];
  const q = assess({snapshot: s, evaluation_as_of_ts: 1900, outcome_window_end_ts: 1800});
  assert.equal(q.geometry.candidate_bands.filter(x => x.side === 'UP').length, 4);
  assert.equal(q.geometry.candidate_bands.filter(x => x.side === 'DOWN').length, 4);
  assert.equal(q.geometry.rejected_bands.filter(x => x.reason === 'SIDE_LIMIT_4').length, 2);
  assert.ok(q.geometry.candidate_bands.every(x => x.intensity_scale === 'modelIntensity'));
});

test('duplicates dedupe and overlapping bands merge by max intensity, never sum', () => {
  const s = base();
  s.bands = [
    {band_id:'a', side:'UP', lower:'110', upper:'115', intensity:'1.2'},
    {band_id:'a', side:'UP', lower:'110.0', upper:'115.00', intensity:'1.20'},
    {band_id:'b', side:'UP', lower:'114', upper:'117', intensity:'2.5'}
  ];
  const q = assess({snapshot:s, evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  assert.equal(q.geometry.duplicates_removed, 1);
  assert.equal(q.geometry.merged_count, 1);
  assert.equal(q.geometry.candidate_bands.length, 1);
  assert.equal(q.geometry.candidate_bands[0].band_id, 'a+b');
  assert.equal(q.geometry.candidate_bands[0].lower, '110');
  assert.equal(q.geometry.candidate_bands[0].upper, '117');
  assert.equal(q.geometry.candidate_bands[0].intensity, '2.5');
  assert.equal(q.geometry.candidate_bands[0].intensity_semantics, 'MAX_COMPONENT_NOT_SUMMED');
  s.bands.push({band_id:'a', side:'UP', lower:'111', upper:'116', intensity:'1.2'});
  const conflict = assess({snapshot:s, evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  assert.deepEqual(conflict.reasons, ['BAND_ID_CONFLICT']);
});

test('independent execution evidence is admitted as a candidate label, never a large class or publication', () => {
  const s = base();
  const label = positiveLabel(s);
  const q = assess({snapshot:s, labels:[label], evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  const row = q.candidate_rows.find(x => x.band_id === 'up-near');
  assert.equal(row.independent_observation, 'FORCED_EXECUTION_VERIFIED');
  assert.equal(row.label_status, 'VERIFIED_INDEPENDENT_OBSERVATION');
  assert.equal(row.synthetic, true);
  assert.equal(row.event_mass_lower_bound_usdt, '150000');
  assert.equal(row.target_class, null);
  assert.equal(q.counts.forced_execution, 1);
  assert.equal(q.status, 'HOLD_CALIBRATION_AND_BLIND_VALIDATION_NOT_IMPLEMENTED');
  assert.equal(q.model_calibration_policy_ref, null);
  assert.equal(q.publishable, false);
  assert.equal(q.large_class, null);
  assert.equal(q.magnitude_value, null);
  assert.equal(q.magnitude_unit, null);
});

test('complete negative coverage is a label; partial coverage and late knowledge are not', () => {
  const s = base();
  const valid = negativeLabel(s);
  let q = assess({snapshot:s, labels:[valid], evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  assert.equal(q.candidate_rows.find(x => x.band_id === 'up-near').independent_observation, 'NO_FORCED_EVENT_FULL_COVERAGE_VERIFIED');
  const incomplete = negativeLabel(s, 'up-near', {label_id:'coverage-partial', coverage_complete:false});
  const late = negativeLabel(s, 'up-near', {label_id:'coverage-late', known_ts:2000});
  q = assess({snapshot:s, labels:[incomplete, late], evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  assert.equal(q.candidate_rows.find(x => x.band_id === 'up-near').independent_observation, null);
  assert.equal(q.candidate_rows.find(x => x.band_id === 'up-near').label_reason, 'LABEL_CLOCK_INVALID_OR_FUTURE');
});

test('mixed symbol or scale and late evidence never enter candidate rows', () => {
  const s = base();
  const wrongSymbol = positiveLabel(s, 'up-near', {native_symbol:'BBB-USDT'});
  const wrongScale = positiveLabel(s, 'up-near', {scale_id:'other-scale'});
  const future = positiveLabel(s, 'up-near', {known_ts:2000});
  for (const [label, expected] of [
    [wrongSymbol, 'LABEL_BINDING_MISMATCH'],
    [wrongScale, 'LABEL_BINDING_MISMATCH'],
    [future, 'LABEL_CLOCK_INVALID_OR_FUTURE']
  ]) {
    const q = assess({snapshot:s, labels:[label], evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
    const row = q.candidate_rows.find(x => x.band_id === 'up-near');
    assert.equal(row.independent_observation, null);
    assert.equal(row.label_reason, expected);
    assert.equal(q.publishable, false);
  }
});

test('same label id with conflicting independence metadata is rejected, not deduplicated', () => {
  const s = base();
  const good = positiveLabel(s);
  const changed = positiveLabel(s, 'up-near', {independent_of_model:false});
  const q = assess({snapshot:s, labels:[good, changed], evaluation_as_of_ts:1900, outcome_window_end_ts:1800});
  const row = q.candidate_rows.find(x => x.band_id === 'up-near');
  assert.equal(row.independent_observation, null);
  assert.equal(row.label_reason, 'DUPLICATE_LABEL_ID_CONFLICT');
  assert.equal(q.publishable, false);
});

test('wrong asset, contract, symbol, or market tuple cannot produce candidate rows', () => {
  for (const patch of [
    {asset_id:'BINGX_UNDERLYING:BBB'},
    {contract_id:'999'},
    {native_symbol:'BBB-USDT'},
    {symbol:'BBB-USDT'},
    {market_id:'999'}
  ]) {
    const q = assess({
      snapshot:{...base(), ...patch}, labels:[positiveLabel(base())],
      evaluation_as_of_ts:1900, outcome_window_end_ts:1800
    });
    assert.equal(q.status, 'HOLD_INVALID_SNAPSHOT');
    assert.ok(q.reasons.includes('SNAPSHOT_INSTRUMENT_TUPLE_MISMATCH'));
    assert.equal(q.candidate_rows.length, 0);
    assert.equal(q.publishable, false);
  }
});
