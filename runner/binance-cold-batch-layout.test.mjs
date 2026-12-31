import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveBinanceColdBatchDirectories as resolve} from './binance-cold-batch-layout.mjs';
const btc={market:'spot',symbol:'BTCUSDT',month:'2026-06'},eth={...btc,symbol:'ETHUSDT'};
test('distinct symbols and markets cannot share modern archive paths',()=>{
 assert.deepEqual(resolve({storage_layout:'MARKET_SYMBOL_MONTH',archives:[btc,eth,{...btc,market:'usd_m_futures'}]}),['spot/BTCUSDT/2026-06','spot/ETHUSDT/2026-06','usd_m_futures/BTCUSDT/2026-06']);
});
test('legacy collision is refused before files are read or written',()=>{
 assert.throws(()=>resolve({archives:[btc,eth]}),/LEGACY_MULTI_SYMBOL_PATH_COLLISION/);
 assert.deepEqual(resolve({archives:[btc,{...btc,month:'2026-07'}]}),['spot/2026-06','spot/2026-07']);
});
test('duplicate identities, path injection, unknown layouts and excess batches refuse',()=>{
 for(const input of [{storage_layout:'MARKET_SYMBOL_MONTH',archives:[btc,btc]},{archives:[{...btc,symbol:'../BTCUSDT'}]},{archives:[{...btc,month:'2026-13'}]},{archives:[{...btc,market:'../spot'}]},{storage_layout:'OTHER',archives:[btc]},{archives:Array(613).fill(btc)}])assert.throws(()=>resolve(input));
});

test('empty batch returns an empty list', () => {
  assert.deepEqual(resolve({archives: []}), [])
})

test('612 distinct records keep input order and 613 exceed the limit', () => {
  const archives = Array.from({length: 613}, (_, i) => ({
    ...btc, symbol: 'TEST' + i + 'USDT'
  }))
  const plan = records => resolve({storage_layout: 'MARKET_SYMBOL_MONTH', archives: records})
  const allowed = archives.slice(0, 612)
  assert.deepEqual(plan(allowed), allowed.map(r => 'spot/' + r.symbol + '/2026-06'))
  assert.throws(() => plan(archives), {message: 'BOUNDED_EXPLICIT_BATCH_LAYOUT_REQUIRED'})
})

test('calendar and symbol length limits are inclusive', () => {
  const records = [
    {...btc, month: '2000-01', symbol: 'ABUSDT'},
    {...btc, month: '2099-12', symbol: 'A'.repeat(24) + 'USDT'}
  ]
  assert.deepEqual(resolve({archives: records}), ['spot/2000-01', 'spot/2099-12'])
  for (const change of [{month:'1999-12'}, {month:'2100-01'}, {month:'2026-00'},
                        {symbol:'AUSDT'}, {symbol:'A'.repeat(25) + 'USDT'}]) {
    assert.throws(() => resolve({archives: [{...btc, ...change}]}),
      {message: 'EXACT_BATCH_MARKET_SYMBOL_CALENDAR_REQUIRED'})
  }
})

test('a duplicate identity takes precedence over a legacy path collision', () => {
  for (const storage_layout of ['MARKET_SYMBOL_MONTH', 'MARKET_MONTH_SINGLE_SYMBOL']) {
    assert.throws(() => resolve({storage_layout, archives: [btc, {...btc}]}),
      {message: 'DUPLICATE_BATCH_ARCHIVE_IDENTITY'})
  }
})

test('missing or non-array archives fail before record validation', () => {
  for (const input of [undefined, null, {}, {archives: btc}, {archives: 'BTCUSDT'}]) {
    assert.throws(() => resolve(input), {message: 'BOUNDED_EXPLICIT_BATCH_LAYOUT_REQUIRED'})
  }
})

test('malformed records fail even after a valid record', () => {
  for (const invalid of [null, {}, {...eth, symbol: 'ethUSDT'},
                         {...eth, month: '2026-6'}, {...eth, market: 'futures'}]) {
    assert.throws(() => resolve({archives: [btc, invalid]}),
      {message: 'EXACT_BATCH_MARKET_SYMBOL_CALENDAR_REQUIRED'})
  }
})

test('legacy layout keeps spot and futures separate in the same month', () => {
  const archives = [btc, {...btc, market: 'usd_m_futures'}]
  for (const storage_layout of [undefined, 'MARKET_MONTH_SINGLE_SYMBOL']) {
    assert.deepEqual(resolve({archives, storage_layout}),
      ['spot/2026-06', 'usd_m_futures/2026-06'])
  }
})

test('legacy collisions are detected across non-adjacent records', () => {
  const archives = [btc, {...btc, month: '2026-07'}, eth]
  assert.throws(() => resolve({archives}), {message: 'LEGACY_MULTI_SYMBOL_PATH_COLLISION'})
})

test('retrying a rejected batch with symbol directories preserves frozen inputs', () => {
  const archives = Object.freeze([Object.freeze({...eth}), Object.freeze({...btc})])
  assert.throws(() => resolve({archives}), {message: 'LEGACY_MULTI_SYMBOL_PATH_COLLISION'})
  const input = Object.freeze({archives, storage_layout: 'MARKET_SYMBOL_MONTH'})
  const expected = ['spot/ETHUSDT/2026-06', 'spot/BTCUSDT/2026-06']
  assert.deepEqual(resolve(input), expected)
  assert.deepEqual(resolve(input), expected)
})
