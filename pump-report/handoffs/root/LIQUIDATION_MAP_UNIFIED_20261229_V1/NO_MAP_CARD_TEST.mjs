import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePump} from '../../../analytics/index.mjs';
import {input,zone} from '../../../tests/analytics/fixtures.mjs';
const mapCopy=/Карта ликвидаций недоступна|Ликвидации (сверху|снизу):/;

test('no qualified large zone leaves the ordinary signal intact and prints no map explanation',()=>{
  const x=input();x.liquidations={status:'NOT_CHECKED_BUDGET',reason:'ARTIFICIAL_BUDGET_HOLD',zones:[],coverage:null};
  const a=analyzePump(x);
  assert.equal(a.ready,true);assert.ok(a.plan.entry_zones.length>0);assert.ok(a.card_text.includes('Покупка на откате'));assert.ok(a.card_text.includes('Фиксация всей позиции'));
  assert.equal(a.liquidations.map_mode,'WITHOUT_MAP');assert.equal(a.liquidations.zones_up.length,0);assert.equal(a.liquidations.zones_down.length,0);assert.doesNotMatch(a.card_text,mapCopy);
});

test('relative or opaque magnitude is not presented as a large liquidation zone',()=>{
  const x=input();const z=zone('RELATIVE_ONLY',126,128,{magnitude_value:42,magnitude_unit:'RELATIVE_INTENSITY',relative_scale:{scale_id:'ARTIFICIAL_SCALE',model_version:'1'}});
  x.liquidations={status:'USABLE',reason:null,zones:[z],coverage:{scope:'ARTIFICIAL_ONLY'}};
  const a=analyzePump(x);
  assert.equal(a.ready,true);assert.equal(a.liquidations.map_mode,'WITHOUT_MAP');assert.equal(a.liquidations.zones_up.length,0);assert.doesNotMatch(a.card_text,mapCopy);
  assert.ok(a.liquidations.rejected_zones.some(r=>r.reason==='ZONE_MAGNITUDE_NOT_ABSOLUTE_OR_UNKNOWN'));
});

test('a single qualified large zone prints only its existing side and no empty opposite side',()=>{
  const x=input();x.liquidations={status:'USABLE',reason:null,zones:[zone('LARGE_UP',126,128)],coverage:{scope:'ARTIFICIAL_ONLY'}};
  const a=analyzePump(x);
  assert.equal(a.ready,true);assert.equal(a.liquidations.map_mode,'WITH_MAP');assert.equal(a.liquidations.zones_up.length,1);assert.equal(a.liquidations.zones_down.length,0);
  assert.match(a.card_text,/Ликвидации сверху:/);assert.doesNotMatch(a.card_text,/Ликвидации снизу:|Карта ликвидаций недоступна/);
});
