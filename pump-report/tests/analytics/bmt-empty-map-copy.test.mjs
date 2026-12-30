import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePump,renderPumpCard} from '../../analytics/index.mjs';
import {input,fact,zone,T} from './fixtures.mjs';

const mapCopy=/Ликвидации сверху|Ликвидации снизу|Карта ликвидаций|Карта неполная|Охват карты|пригодных зон нет/;
const tradeCopy=/В полученной выборке|Только выборка, не весь рынок|покупки \d|продажи \d/;
function addTradeSample(x){
  x.facts.trades=fact('trades',[
    {trade_id:'BUY',event_ts:T-1000,price:112,quantity_base:2,aggressor_side:'BUY'},
    {trade_id:'SELL',event_ts:T,price:112,quantity_base:1,aggressor_side:'SELL'}
  ],'USDT_PRICE_BASE_QUANTITY');
  return x;
}

test('empty map and geometry-rejected candidates add no map copy while preserving internal unknown/rejection',()=>{
  const noMap=analyzePump(addTradeSample(input()));
  assert.equal(noMap.ready,true);
  assert.equal(noMap.liquidations.map_mode,'WITHOUT_MAP');
  assert.doesNotMatch(noMap.card_text,mapCopy);
  assert.doesNotMatch(noMap.card_text,tradeCopy);
  assert.ok(noMap.findings.some(f=>f.code==='TRADE_SAMPLE'));
  assert.ok(noMap.findings.some(f=>f.code==='TRADE_PRICE_RESPONSE'));
  assert.ok(noMap.trade_context);
  const conflicting=structuredClone(noMap);conflicting.liquidations.zones_up=[zone('STALE_UP',125,126)];
  assert.doesNotMatch(renderPumpCard(conflicting),mapCopy);

  const rejected=input();
  rejected.liquidations={status:'PARTIAL',reason:'ARTIFICIAL_PARTIAL',zones:[zone('TOO_NEAR',120,121)],coverage:{scope:'ARTIFICIAL_ONLY'}};
  const empty=analyzePump(rejected);
  assert.equal(empty.ready,true);
  assert.equal(empty.liquidations.map_mode,'WITHOUT_MAP');
  assert.equal(empty.liquidations.zones_up.length+empty.liquidations.zones_down.length,0);
  assert.ok(empty.liquidations.rejected_zones.some(z=>z.reason==='MINIMUM_DISTANCE_BELOW_10_PERCENT_P0'));
  assert.doesNotMatch(empty.card_text,mapCopy);
  assert.equal(empty.plan.potential_pct.minimum>=10,true);
});

test('qualified one-sided and two-sided map copy includes only populated selected sides',()=>{
  const one=input();
  one.liquidations={status:'PARTIAL',reason:'ARTIFICIAL_PARTIAL',zones:[zone('DOWN',85,86)],coverage:{scope:'ARTIFICIAL_ONLY'}};
  const lower=analyzePump(one);
  assert.equal(lower.ready,true);
  assert.equal(lower.liquidations.zones_up.length,0);
  assert.equal(lower.liquidations.zones_down.length,1);
  assert.match(lower.card_text,/Ликвидации снизу:/);
  assert.doesNotMatch(lower.card_text,/Ликвидации сверху:|Карта неполная|Охват карты|пригодных зон нет/);
  assert.match(lower.card_text,/85–86/);
  assert.ok(lower.liquidations.rejected_zones.length===0);

  const both=input();
  both.liquidations={status:'USABLE',zones:[zone('UP',125,126),zone('DOWN',85,86)],coverage:{scope:'ARTIFICIAL_ONLY'}};
  const a=analyzePump(both);
  assert.equal(a.ready,true);
  assert.equal(a.liquidations.zones_up.length,1);
  assert.equal(a.liquidations.zones_down.length,1);
  assert.match(a.card_text,/Ликвидации сверху:/);
  assert.match(a.card_text,/Ликвидации снизу:/);
  assert.match(a.card_text,/125–126/);
  assert.match(a.card_text,/85–86/);
  assert.doesNotMatch(a.card_text,/Карта неполная|Охват карты|пригодных зон нет/);
});
