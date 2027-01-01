import test from 'node:test';
import assert from 'node:assert/strict';
import {input as fixture,T,MINUTE,instrument as template,zone} from './fixtures.mjs';
import {createFact,emptyMap} from '../../contracts/index.mjs';
import {analyzePump,evaluateOutcome} from '../../analytics/index.mjs';
import {createPumpRunner} from '../../runtime/runner.mjs';
import {createDelivery,textHash} from '../../runtime/delivery.mjs';
import {createOutcomeWorkIndex} from '../../runtime/outcome-journal.mjs';
import {preparePumpPublication} from '../../runtime/worker.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {createUnifiedBudget} from '../../runtime/budget.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';

const DAY=Date.parse('2026-10-25T09:00:00Z'); // Entirely artificial; 12:00 Moscow.
function harness({count=1,start=DAY,weak=[],lowGrowth=[],map=[],unknown=false,dayGrowth=25,preflight=false}={}){
  let now=start;const store=new MemoryStore(),calls=[],sends=[],models=new Map();
  const instruments=Array.from({length:count},(_,i)=>({...template,instrument_id:'ARTIFICIAL:E:I'+i,asset_id:'ARTIFICIAL:E:A'+i,native_symbol:'COIN'+i+'-USDT',base:'COIN'+i}));
  function reset(at=now){for(const [i,instrument] of instruments.entries()){
    const scale=weak.includes(i)?0.4:1,raw=fixture(),price=v=>100+(v-100)*scale;
    const rows=raw.facts.candles.value.map(r=>({...r,open_ts:r.open_ts+at-T,close_ts:r.close_ts+at-T,open:price(r.open),high:price(r.high),low:price(r.low),close:price(r.close)})); if(lowGrowth.includes(i)){ for(const row of rows.slice(60,106)){row.open+=2.5;row.high+=2.5;row.low+=2.5;row.close+=2.5;} const bridge=rows[106]; bridge.open=rows[105].close; bridge.high=Math.max(bridge.open,bridge.close)+0.1; bridge.low=Math.min(bridge.open,bridge.close)-0.1; }
    models.set(instrument.instrument_id,{rows,price:rows.at(-1).close,dayGrowth:lowGrowth.includes(i)||weak.includes(i)?5:dayGrowth});}}
  reset();
  const fact=(ins,kind,value,unit,event_ts=now)=>createFact({fact_id:'ARTIFICIAL:E:'+ins.instrument_id+':'+kind+':'+now,instrument_id:ins.instrument_id,kind,value,unit,event_ts,received_ts:now,
    expires_ts:now+(kind==='orderbook'?15000:kind==='price'||kind==='ticker_24h'?30000:90000),source:'ARTIFICIAL_E_FIXTURE',primary_provider:'ARTIFICIAL_E_FIXTURE',venue:'BINGX',status:'USABLE',origin:'OBSERVED',evidence_ref:'ARTIFICIAL_NOT_NATIVE'});
  const sources={
    async getCatalog(){calls.push({kind:'catalog',at:now});return {instruments,unqualified:[],coverage:{status:'COMPLETE',evidence:'ARTIFICIAL'}};},
    async getOverview({instruments:requested}){calls.push({kind:'overview',at:now});return {coverage:{status:'COMPLETE'},observations:requested.map(ins=>{const m=models.get(ins.instrument_id);return {instrument:ins,reported_change_pct:m.dayGrowth,facts:{price:fact(ins,'price',m.price,'USDT_PER_BASE'),ticker_24h:fact(ins,'ticker_24h',{open:m.price/(1+m.dayGrowth/100),last:m.price},'USDT_ROLLING_24H')}};})};},
    async getCore({instrument:ins,force_refresh=false}){const m=models.get(ins.instrument_id);if(force_refresh)m.price+=0.1;calls.push({kind:'core',instrument:ins.instrument_id,force_refresh,price:m.price,at:now});return {facts:{price:fact(ins,'price',m.price,'USDT_PER_BASE'),
      candles:fact(ins,'candles',structuredClone(m.rows),'OHLC_USDT_VOLUME_BASE',m.rows.at(-1).close_ts),orderbook:fact(ins,'orderbook',{asks:[[m.price+0.1,1000],[m.price+0.2,1000]],bids:[[m.price-0.1,1000],[m.price-0.2,1000]]},'USDT_PRICE_BASE_QUANTITY')},coverage:{status:'COMPLETE',facts:{}}};},
    async getOptional(){calls.push({kind:'optional',at:now});return {facts:{}};},
    async getLiquidations({instrument:ins,reference_price}){calls.push({kind:'map',instrument:ins.instrument_id,reference_price,at:now});const i=instruments.findIndex(candidate=>candidate.instrument_id===ins.instrument_id);return map.includes(i)?{status:'PARTIAL',zones:[zone('ARTIFICIAL_E_MAP',125,126,{asset_id:ins.asset_id,venue:'BINGX',market_id:ins.native_symbol,price_comparability:null,basis_type:'EXTERNAL_MODEL',model_id:'ARTIFICIAL_E_MODEL',model_version:'1',price_currency:'USDT',magnitude_value:100000,magnitude_unit:'USDT',event_ts:now,received_ts:now,expires_ts:now+120000})],coverage:{scope:'ARTIFICIAL'}}:emptyMap('NOT_CHECKED_BUDGET','ARTIFICIAL_MAP_BUDGET_EXHAUSTED');},
    async getOutcomeHistory(){calls.push({kind:'outcome_history',at:now});return {facts:{candles:{value:[]}}};}
  };
  const budget=createUnifiedBudget({store,run_id:'ARTIFICIAL_E_BUDGET',mode:'AUTO',clock:()=>now,policies:{},protected_reserves:{http_by_provider:{},delivery_http:0,outcomes_http:0},admission:null});
  const delivery=createDelivery({store,recipient:'ARTIFICIAL_E_CHAT',clock:()=>now,...(preflight?{prepare:context=>preparePumpPublication({...context,sources,clock:()=>now})}:{}),revalidate:async card=>({valid:Boolean(await store.get(card.analysis.source_input_key))}),send:async payload=>{
    sends.push({...payload,at:now});if(unknown)throw Error('ARTIFICIAL_ACK_LOST');return {ok:true,status:200,body:{ok:true,result:{message_id:100+sends.length,chat:{id:'ARTIFICIAL_E_CHAT'}}}};}});
  const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget,delivery,clock:()=>now});
  function advance(minutes,price=112){const previous=now;now+=minutes*MINUTE;for(const model of models.values()){
    for(let t=previous;t<now;t+=MINUTE){const open=model.rows.at(-1).close;model.rows.push({open_ts:t,close_ts:t+MINUTE,closed:true,open,high:Math.max(open,price)+0.1,low:Math.min(open,price)-0.1,close:price,volume_base:300,turnover_quote:null});}
    model.price=price;}}
  return {runner,delivery,store,sources,budget,instruments,models,calls,sends,clock:()=>now,setClock:t=>{now=t;},reset,advance};
}
const signalKey=a=>'pump:signal:'+a.instrument.instrument_id+':'+a.wave_id;
function assertArtificialExcluded(summary,label){
  assert.equal(summary.independent_waves,0,`${label}: artificial rows stay outside production summary`);
  assert.deepEqual(summary.publication_counts,{sent:0,unsent:0,unknown:0},`${label}: synthetic publications are excluded`);
  assert.equal(summary.cohorts.length,0,`${label}: no synthetic production cohort`);
  assert.ok(summary.excluded_records_by_purpose?.UNCLASSIFIED>0,`${label}: exclusion is recorded as UNCLASSIFIED`);
}
async function dueSignal(f){
  const key='pump:signal:ARTIFICIAL_E_DUE',t0=f.clock()-5*60*MINUTE;
  const origin={instrument_id:f.instruments[0].instrument_id,asset_id:f.instruments[0].asset_id,signal_id:key,wave_id:'ARTIFICIAL_E_DUE',t0,reference_price:100,rules_version:'ARTIFICIAL',profile_version:'ARTIFICIAL',mode:'AUTO',map_mode:'NO_MAP',evidence_class:'ARTIFICIAL',ready:true};
  await f.store.set(key,{...origin,instrument:f.instruments[0],origin,publication:{state:'UNKNOWN'},map_mode:'WITHOUT_MAP',deadline_ts:t0+4*60*MINUTE});
  await f.store.set('pump:outcomes-pending',[key]);
}

test('E01 real runner checks three ready candidates without a fixed-two ceiling',async()=>{
  const f=harness({count:3}),r=await f.runner.execute({mode:'AUTO',run_id:'E01'});assert.equal(r.checked.length,3);assert.equal(r.checked.filter(x=>x.analysis.ready).length,3);assert.equal(f.sends.length,3);
  assert.equal(new Set(r.checked.map(x=>x.analysis.instrument.instrument_id)).size,3);assert.equal(f.budget.summary().total,0,'sources are in-memory artificial facts, no provider attempt');
  assertArtificialExcluded(await f.runner.getSummary(),'E01');
});
test('E02 manual below every automatic threshold uses the real core and can publish a qualified plan',async()=>{
  const f=harness({lowGrowth:[0]}),r=await f.runner.execute({mode:'MANUAL',symbol:'COIN0',request_id:'E02',run_id:'E02'}),a=r.manual_result.analysis;
  assert.equal(a.current_threshold_passed,false);assert.equal(a.automatic_eligible,false);assert.equal(a.ready,true,JSON.stringify(a.reasons));assert.equal(r.manual_result.delivery.state,'SENT');assert.equal(f.sends.length,1);
  assertArtificialExcluded(await f.runner.getSummary(),'E02');
});
test('E03 retained wave survives a five-minute retreat below thresholds and preserves published original t0/P0',async()=>{
  const f=harness(),first=await f.runner.execute({mode:'AUTO',run_id:'E03_FIRST'}),a=first.checked[0].analysis,original=await f.store.get(signalKey(a));
  f.advance(5,105);f.models.get(f.instruments[0].instrument_id).dayGrowth=5;
  const second=await f.runner.execute({mode:'AUTO',run_id:'E03_SECOND'}),b=second.checked[0].analysis,saved=await f.store.get(signalKey(b));
  assert.equal(b.current_threshold_passed,false);assert.equal(b.automatic_eligible,true);assert.equal(b.ready,true,JSON.stringify(b.reasons));assert.equal(b.wave_id,a.wave_id);assert.equal(b.next_wave.expires_ts,a.next_wave.expires_ts);assert.equal(b.reference_price,105);
  assert.equal(saved.origin.t0,original.origin.t0);assert.equal(saved.origin.reference_price,original.origin.reference_price);assert.equal(saved.origin.map_mode,original.origin.map_mode);assert.equal(saved.deadline_ts,original.deadline_ts);assert.equal(f.sends.length,1);assertArtificialExcluded(await f.runner.getSummary(),'E03');
});
test('E04 no-map budget absence remains nonblocking through core, stored text, dispatch and receipt',async()=>{
  const f=harness(),r=await f.runner.execute({mode:'AUTO',run_id:'E04'}),a=r.checked[0].analysis,id=r.checked[0].delivery.card_id,card=await f.store.get('pump:card:'+id);
  assert.equal(a.ready,true);assert.equal(a.liquidations.map_mode,'WITHOUT_MAP');assert.equal(card.state,'SENT');assert.equal(card.text,f.sends[0].text);assert.equal(card.text_hash,f.sends[0].text_hash);assert.equal(card.receipt.message_id,'101');assert.doesNotMatch(card.text,/Ликвидации сверху|Ликвидации снизу|Карта ликвидаций|Охват карты|пригодных зон нет/);
  assertArtificialExcluded(await f.runner.getSummary(),'E04');
});
test('E05 AUTO and statistics make zero source calls outside the Moscow daytime window',async()=>{
  for(const time of ['2026-10-25T06:59:00Z','2026-10-25T17:00:00Z','2026-10-25T23:00:00Z']){
    const f=harness({start:Date.parse(time)});await dueSignal(f);const r=await f.runner.execute({mode:'AUTO',run_id:'E05'});assert.equal(r.status,'OUTSIDE_AUTOMATIC_WINDOW');assert.deepEqual(await f.runner.checkOutcomes({run_id:'E05_STATS'}),[]);assert.equal(f.calls.length,0);assert.equal(f.sends.length,0);assert.equal((await f.store.get('pump:outcomes-pending')).length,1,'mature work remains pending for the day window');
  }
});
test('E06 a manual night request may publish but cannot trigger automatic outcome collection',async()=>{
  const f=harness({start:Date.parse('2026-10-25T23:00:00Z')});await dueSignal(f);const r=await f.runner.execute({mode:'MANUAL',symbol:'COIN0',request_id:'E06',run_id:'E06'});
  assert.equal(r.manual_result.delivery.state,'SENT');assert.equal(f.sends.length,1);assert.equal(f.calls.filter(c=>c.kind==='outcome_history').length,0);assert.deepEqual(r.outcomes,[]);
  assertArtificialExcluded(await f.runner.getSummary(),'E06');
});
test('E07 possible-send UNKNOWN is durable and never retried by the same or a later run',async()=>{
  const f=harness({unknown:true}),first=await f.runner.execute({mode:'AUTO',run_id:'E07_FIRST'}),id=first.checked[0].delivery.card_id;
  assert.equal(first.checked[0].delivery.state,'UNKNOWN');await f.delivery.dispatch(id);await f.runner.execute({mode:'AUTO',run_id:'E07_SECOND'});assert.equal(f.sends.length,1);assert.equal((await f.store.get('pump:card:'+id)).state,'UNKNOWN');
  assertArtificialExcluded(await f.runner.getSummary(),'E07');
});
test('E08 stale evening card is not sent at night and morning analysis recalculates a new wave',async()=>{
  const evening=Date.parse('2026-10-25T16:59:00Z'),f=harness({start:evening,preflight:true}),r=await f.runner.checkInstrument(f.instruments[0],{run_id:'E08_EVENING',mode:'AUTO',publish:false}),a=r.analysis;
  assert.equal(f.calls.filter(c=>c.kind==='map').length,0,'publish:false must not prepare an optional map');
  const old=await f.delivery.enqueue({...a,source_input_key:r.analysis_key},{mode:'AUTO',expires_ts:evening+15000});
  f.setClock(Date.parse('2026-10-25T17:01:00Z'));assert.equal((await f.delivery.dispatch(old.card_id)).state,'STALE');assert.equal(f.sends.length,0);
  const morning=Date.parse('2026-10-26T07:00:00Z');f.setClock(morning);f.reset(morning);const result=await f.runner.execute({mode:'AUTO',run_id:'E08_MORNING'}),b=result.checked[0].analysis;
  assert.equal(b.ready,true);assert.equal(b.analysis_ts,morning);assert.notEqual(b.wave_id,a.wave_id);assert.notEqual(result.checked[0].delivery.card_id,old.card_id);assert.equal(f.sends.length,1);assert.equal((await f.store.get('pump:card:'+old.card_id)).state,'STALE');
  const signal=await f.store.get(signalKey(b)),card=await f.store.get('pump:card:'+result.checked[0].delivery.card_id);
  assert.equal(signal.origin.t0,morning);assert.equal(signal.origin.reference_price,b.reference_price);assert.equal(card.state,'SENT');assert.equal(card.receipt.message_id,'101');
  const forced=f.calls.find(c=>c.kind==='core'&&c.instrument===b.instrument.instrument_id&&c.force_refresh),mapCall=f.calls.find(c=>c.kind==='map'&&c.instrument===b.instrument.instrument_id);
  assert.ok(forced);assert.ok(mapCall);assert.ok(f.calls.indexOf(forced)<f.calls.indexOf(mapCall));assert.equal(mapCall.reference_price,forced.price);
});
test('E09 REQUIREMENT possible-send UNKNOWN must register the immutable original for separate outcome tracking',async()=>{
  const f=harness({unknown:true}),r=await f.runner.execute({mode:'AUTO',run_id:'E09'}),a=r.checked[0].analysis,signal=await f.store.get(signalKey(a));
  assert.ok(signal,'UNKNOWN card must retain its immutable original');assert.equal(signal.t0,a.analysis_ts);assert.equal(signal.reference_price,a.reference_price);const work=await createOutcomeWorkIndex({store:f.store}).page({limit:40,advance:false}),workHead=await f.store.get('pump:work-index:v1:outcomes:head'),memberHash=await textHash(signal.signal_id),member=await f.store.get('pump:work-index:v1:outcomes:member:'+memberHash),exclusion=await f.store.get('pump:work-exclusion:outcomes:'+memberHash);assert.equal(work.ready,true);assert.equal(workHead.count,1,'fresh outcome work index must append one signal');assert.equal(member?.id,signal.signal_id);assert.equal(member?.seq,1);assert.equal(member?.status,'DONE','synthetic outcome work is consumed with an exclusion receipt');assert.equal(exclusion?.schema,'PUMP_OUTCOME_WORK_EXCLUSION_V1');assert.equal(exclusion?.reason,'TEST_OR_UNCLASSIFIED_ORIGIN_RETAINED_FOR_AUDIT');
  const summary=await f.runner.getSummary(),journal=await f.store.get('pump:journal:'+a.instrument.instrument_id+':'+a.wave_id);
  assertArtificialExcluded(summary,'E09');
  assert.equal(journal.frozen_anchor.immutable,true);assert.equal(journal.frozen_anchor.origin.t0,a.analysis_ts);assert.equal(journal.frozen_anchor.origin.reference_price,a.reference_price);assert.equal(signal.publication.state,'UNKNOWN');assert.equal(f.sends.length,1);
});
test('E10 REQUIREMENT a terminal never-sent wave must register first READY as a separate UNSENT original',async()=>{
  const f=harness(),first=await f.runner.execute({mode:'AUTO',run_id:'E10_FIRST',publish:false}),a=first.checked[0].analysis;assert.equal(a.ready,true);assert.equal(await f.store.get(signalKey(a)),null,'active never-sent wave is not prematurely counted');
  f.advance(241,112);const expired=await f.runner.execute({mode:'AUTO',run_id:'E10_EXPIRED',publish:false});assert.equal(expired.checked[0].analysis.wave_state,'EXPIRED');assert.ok((await f.store.get('pump:wave:'+a.instrument.instrument_id)).expires_ts<=f.clock());const signal=await f.store.get(signalKey(a));
  assert.ok(signal,'ROOT_DEFECT_2: terminal never-sent FIRST_READY original is absent');assert.equal(signal.t0,a.analysis_ts);assert.equal(signal.reference_price,a.reference_price);assert.equal(f.sends.length,0);
  const journal=await f.store.get('pump:journal:'+a.instrument.instrument_id+':'+a.wave_id);
  assertArtificialExcluded(await f.runner.getSummary(),'E10');assert.equal(signal.publication.state,'UNSENT');
  assert.equal(journal.frozen_anchor.selection.kind,'FIRST_READY');assert.equal(journal.frozen_anchor.origin.t0,a.analysis_ts);assert.equal(journal.frozen_anchor.origin.reference_price,a.reference_price);assert.equal(journal.frozen_anchor.immutable,true);
});
test('E11 SENT manual/auto and partial-map/no-map originals retain distinct modes and map states',async()=>{
  const f=harness({count:2,lowGrowth:[1],map:[1],preflight:true}),auto=await f.runner.execute({mode:'AUTO',run_id:'E11_AUTO'});assert.equal(auto.checked.length,1);
  const manual=await f.runner.execute({mode:'MANUAL',symbol:'COIN1',request_id:'E11_MANUAL',run_id:'E11_MANUAL'});
  const manualInstrument=f.instruments[1].instrument_id,manualRefresh=f.calls.find(c=>c.kind==='core'&&c.instrument===manualInstrument&&c.force_refresh),manualMap=f.calls.find(c=>c.kind==='map'&&c.instrument===manualInstrument);
  assert.ok(manualRefresh);assert.ok(manualMap);assert.ok(f.calls.indexOf(manualRefresh)<f.calls.indexOf(manualMap));assert.equal(f.calls.filter(c=>c.kind==='map'&&c.instrument===manualInstrument).length,1);assert.equal(manualMap.reference_price,manualRefresh.price);
  const a=await f.store.get(signalKey(auto.checked[0].analysis)),m=await f.store.get(signalKey(manual.manual_result.analysis));
  assert.equal(a.origin.mode,'AUTO');assert.equal(a.origin.map_mode,'NO_MAP');assert.equal(m.origin.mode,'MANUAL');assert.equal(m.origin.map_mode,'PARTIAL_MAP');
});
