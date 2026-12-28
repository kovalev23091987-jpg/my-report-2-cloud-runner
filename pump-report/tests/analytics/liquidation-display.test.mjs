import test from 'node:test';
import assert from 'node:assert/strict';
import {renderPumpCard} from '../../analytics/index.mjs';
import {selectUserNarrative} from '../../analytics/presentation.mjs';

const T=1800000000000;
function zone(id,lower,upper){return {zone_id:id,lower,upper,magnitude_value:125000,magnitude_unit:'USDT',components:[{}],source:'ARTIFICIAL_SOURCE',
  venue:'BINGX',basis_type:'OBSERVED_POSITION',event_ts:T-1000,limitations:[]};}
function card(map){return {instrument:{native_symbol:'ARTIFICIAL-USDT'},mode:'AUTO',run_purpose:'PRODUCTION',analysis_ts:T,reference_price:100,
  growth_proof:{status:'UNCONFIRMED'},plan:{entry_zones:[{lower:98,upper:99,basis_level:{kind:'HIGH',price:101},confirmation_status:'CONFIRMED_RECLAIM'}],
    exit_zone:{lower:110,upper:111,explanation:'confirmed target'},invalidation:{price:90}},
  findings:[],trade_context:null,user_narrative:{reasons:[],warning:null,limitation:null},liquidations:map};}
function noEmptyMapText(text){
  assert.doesNotMatch(text,/Карта ликвидаций недоступна|пригодных зон нет|Карта неполная|Охват карты/i);
}
function line(text,side){return text.split('\n').find(value=>value.startsWith('Ликвидации '+side+':'))??null;}

test('WITHOUT_MAP keeps the ordinary plan and prints no map explanation or empty side',()=>{
  const map={map_mode:'WITHOUT_MAP',status:'NOT_CHECKED',zones_up:[],zones_down:[],coverage:{status:'NOT_CHECKED'},rejected_zones:[{reason:'NOT_REQUESTED'}]};
  const before=structuredClone(map),text=renderPumpCard(card(map));
  noEmptyMapText(text);assert.match(text,/Покупка на откате/);assert.match(text,/Фиксация всей позиции/);assert.equal(line(text,'сверху'),null);assert.equal(line(text,'снизу'),null);assert.deepEqual(map,before);
});

test('PARTIAL map with zero selected zones stays silent while retaining its diagnostics',()=>{
  const map={map_mode:'WITH_MAP',status:'PARTIAL',zones_up:[],zones_down:[],coverage:{status:'INCOMPLETE',received:1,total:3},rejected_zones:[{zone_id:'ARTIFICIAL_REJECTED',reason:'CLOCK'}]};
  const before=structuredClone(map),text=renderPumpCard(card(map));
  noEmptyMapText(text);assert.equal(line(text,'сверху'),null);assert.equal(line(text,'снизу'),null);assert.deepEqual(map,before);
});

test('one populated side and two selected zones show only those zones',()=>{
  for(const [upCount,downCount,visibleSide,hiddenSide] of [[1,0,'сверху','снизу'],[0,1,'снизу','сверху'],[2,1,'сверху','']]){
    const map={map_mode:'WITH_MAP',status:'PARTIAL',zones_up:Array.from({length:upCount},(_,i)=>zone('ARTIFICIAL_UP_'+i,112+i,113+i)),
      zones_down:Array.from({length:downCount},(_,i)=>zone('ARTIFICIAL_DOWN_'+i,87-i,88-i)),coverage:{status:'INCOMPLETE'},rejected_zones:[]};
    const text=renderPumpCard(card(map));noEmptyMapText(text);
    if(visibleSide)assert.ok(line(text,visibleSide));
    if(hiddenSide)assert.equal(line(text,hiddenSide),null);
    assert.equal((line(text,'сверху')?.match(/ARTIFICIAL_SOURCE/g)??[]).length,upCount);
    assert.equal((line(text,'снизу')?.match(/ARTIFICIAL_SOURCE/g)??[]).length,downCount);
  }
});

test('four supplied zones per side render and trade sample text is hidden without mutating evidence',()=>{
  const findings=[{code:'ACTIVE_WAVE',text:'wave text',fact_ids:[]},{code:'TRADE_SAMPLE',text:'В полученной выборке сделок: покупки 200 USDT, продажи 100 USDT.',fact_ids:['ARTIFICIAL_TRADE']},
    {code:'TRADE_PRICE_RESPONSE',text:'В полученной выборке покупки и продажи: цена выросла.',fact_ids:['ARTIFICIAL_TRADE']}];
  const selected=selectUserNarrative({wave_state:'ACTIVE_WAVE',findings});
  assert.ok(findings.some(f=>f.code==='TRADE_SAMPLE'));assert.ok(findings.some(f=>f.code==='TRADE_PRICE_RESPONSE'));
  assert.ok(!selected.reasons.some(f=>['TRADE_SAMPLE','TRADE_PRICE_RESPONSE'].includes(f.code)));
  const map={map_mode:'WITH_MAP',status:'PARTIAL',zones_up:Array.from({length:4},(_,i)=>zone('ARTIFICIAL_UP_'+i,112+i*2,113+i*2)),
    zones_down:Array.from({length:4},(_,i)=>zone('ARTIFICIAL_DOWN_'+i,87-i*2,88-i*2)),coverage:{status:'INCOMPLETE'},rejected_zones:[]};
  const result=card(map);result.findings=findings;result.trade_context={buy_usdt:200,sell_usdt:100,coverage:{full_market_coverage:false}};
  result.user_narrative={reasons:[...findings],warning:null,limitation:null};
  const before={findings:structuredClone(result.findings),trade_context:structuredClone(result.trade_context),map:structuredClone(map)},text=renderPumpCard(result);
  noEmptyMapText(text);assert.ok(line(text,'сверху'));assert.ok(line(text,'снизу'));
  assert.equal((line(text,'сверху').match(/ARTIFICIAL_SOURCE/g)??[]).length,4);assert.equal((line(text,'снизу').match(/ARTIFICIAL_SOURCE/g)??[]).length,4);
  assert.doesNotMatch(text,/выборке сделок|покупки \d|продажи \d/i);assert.match(text,/Покупка на откате/);
  assert.deepEqual(result.findings,before.findings);assert.deepEqual(result.trade_context,before.trade_context);assert.deepEqual(result.liquidations,before.map);
});
