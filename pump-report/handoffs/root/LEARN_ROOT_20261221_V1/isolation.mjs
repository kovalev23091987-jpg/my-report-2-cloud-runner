import assert from 'node:assert/strict';
import {input as artificialInput,T,instrument} from '../../../.private/root-ordinary-fix-20261221-v1/next/tests/analytics/fixtures.mjs';
import {analyzePump,evaluateOutcome} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/analytics/index.mjs';
import {createPumpSources} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/sources/index.mjs';
import {createUnifiedBudget,createRequestBroker} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/budget.mjs';
import {MemoryStore} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/store.mjs';
import {createDelivery} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/delivery.mjs';
import {createPumpRunner} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/runner.mjs';
import {START_PROFILE} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/profile/start-v1.mjs';

// Entirely artificial market values. This proves component wiring, not native
// provider meaning, quota, prices, production storage or Telegram delivery.
function assembled({dayGrowth=26.6,onFetch=null}={}){
  const raw=artificialInput(),store=new MemoryStore(),calls=[],sent=[];
  const policies={BINGX:{version:'ARTIFICIAL',evidence_ref:'ARTIFICIAL',allowed_hosts:['open-api.bingx.com'],allowed_paths:['/openApi/swap/*'],project_daily_cap:900,project_monthly_cap:27900,per_minute_cap:100}};
  const budget=createUnifiedBudget({store,run_id:'ARTIFICIAL_RUN',mode:'AUTO',clock:()=>T,policies,protected_reserves:{http_by_provider:{BINGX:0},delivery_http:0,outcomes_http:0},admission:{provider_policy_version:'ARTIFICIAL',expires_ts:T+100000}});
  const broker=createRequestBroker({store,budget,clock:()=>T,fetch_impl:async url=>{
    const kind=new URL(url).pathname.split('/').at(-1);calls.push(kind);if(onFetch)await onFetch({kind,store});let data;
    if(kind==='contracts')data=[{symbol:'TEST-USDT',asset:'TEST',currency:'USDT',contractId:'ARTIFICIAL_TEST',status:1}];
    else if(kind==='ticker')data=[{symbol:'TEST-USDT',lastPrice:'112',openPrice:String(112/(1+dayGrowth/100)),priceChangePercent:String(dayGrowth),closeTime:T,quoteVolume:'100000'}];
    else if(kind==='price')data=[{symbol:'TEST-USDT',price:'112',time:T}];
    else if(kind==='depth')data={T,bidsCoin:raw.facts.orderbook.value.bids,asksCoin:raw.facts.orderbook.value.asks};
    else if(kind==='klines')data=raw.facts.candles.value.map(r=>({time:r.open_ts,open:r.open,close:r.close,high:r.high,low:r.low,volume:r.volume_base}));
    else throw Error('Unexpected artificial route '+kind);
    return new Response(JSON.stringify({code:0,data}),{status:200,headers:{'content-type':'application/json'}});
  }});
  const entry={instrument,native_contract_id:'ARTIFICIAL_TEST',qualifications:{candles:{time:{semantics:'OPEN_TIME',evidence_ref:'ARTIFICIAL_ONLY'},volume:{unit:'BASE_ASSET',evidence_ref:'ARTIFICIAL_ONLY'}},orderbook:{fields:'COIN',unit:'BASE_ASSET',evidence_ref:'ARTIFICIAL_ONLY'},ticker_24h:{window:'ROLLING_24H',evidence_ref:'ARTIFICIAL_ONLY'}}};
  const sources=createPumpSources({broker,identityRegistry:[entry],clock:()=>T,profile:START_PROFILE});
  const delivery=createDelivery({store,clock:()=>T,recipient:'ARTIFICIAL_RECIPIENT',revalidate:async card=>({valid:Boolean(await store.get(card.analysis.source_input_key))}),send:async payload=>{sent.push(payload);return {ok:true,status:200,http_started_ts:T,http_ack_received_ts:T,http_clock_basis:'CALL_TO_FETCH_AND_PARSED_ACK_NOT_WIRE_TIMESTAMP',body:{ok:true,result:{message_id:123,chat:{id:'ARTIFICIAL_RECIPIENT'}}}};}});
  const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget,delivery,run_purpose:'PRODUCTION',evidence_class:'ARTIFICIAL',profile:START_PROFILE,clock:()=>T});
  return {runner,store,calls,sent,budget};
}

const registry=createReviewedNativeScopeRegistry(BINGX_IDENTITY_REGISTRY);
const ids=[...new Set(JSON.parse(fs.readFileSync('READ_ACK.json')).rows.filter(r=>r.N).map(r=>r.c0_1))];
const contracts=ids.map(instrument_id=>registry.resolve({instrument_id}).instrument);
function setup(make,instruments=contracts){
 const store=new MemoryStore(),ops=[],calls=[];
 for(const m of ['get','set','atomic','atomicPair']){
   const fn=store[m].bind(store);
   store[m]=async(...args)=>{ops.push([m,args[0]]);return await fn(...args);};
 }
 let t=T,mode='FULL';
 const src={
   getCatalog:async()=>{calls.push('catalog');return {instruments,coverage:{status:'USABLE'}};},
   getOverview:async({instruments:all})=>{calls.push('overview');return {coverage:{status:'USABLE'},
    observations:all.map(instrument=>({instrument,reported_change_pct:contracts.indexOf(instrument)%2?17:31,
     facts:{price:{kind:'price',status:'USABLE',value:11,unit:'USDT',instrument_id:instrument.instrument_id,
      event_ts:t-10,received_ts:t-1,expires_ts:t+20000}}}))};},
   getCore:async()=>{calls.push('core');return {facts:{},coverage:{status:'INCOMPLETE'}};}
 };
 const runner=make({store,sources:src,analyzePump,evaluateOutcome:assert.fail,clock:()=>t,
   assess_source_evidence:i=>({eligible:i!==contracts.at(-1),reason:'ARTIFICIAL_MISSING'}),
   budget:{summary:()=>({total:mode==='FULL'?RESOURCE_LIMITS.http_per_run:0,lanes:{hot:0},limits:RESOURCE_LIMITS,mode:'AUTO'}),
     setMode(){},admitCandidate:async()=>mode==='DENY'?{allowed:false,reason:'PROTECTED_DAY_RESERVE',detail:'WHOLE_CANDIDATE_PLANNED_ALLOCATION'}:{allowed:true}},
   delivery:{pending:async()=>[],drain:async()=>[]}});
 return {calls,ops,store,run:async(n,m)=>{t=T+n*slot;mode=m;
    return runner.execute({mode:'AUTO',run_id:'ARTIFICIAL_'+n,publish:false});}};
}

const ctx={reference_event_ts:T-1,reference_evidence_ref:'ARTIFICIAL_P0',spread:null,spread_evidence_ref:null,range:null};
function zone(id,lo,hi=lo,extra={}){
  return {zone_id:id,asset_id:instrument.asset_id,source:'ARTIFICIAL_MODEL',primary_provider:'ARTIFICIAL_PROVIDER',
    venue:'OTHER_VENUE',market_id:'ARTIFICIAL_PERP',lower:lo,upper:hi,
    liquidated_side:lo>100?'SHORT':'LONG',event_ts:T-45000,received_ts:T,expires_ts:T+90000,
    basis_type:'EXTERNAL_MODEL',model_id:'ARTIFICIAL_MODEL',model_version:'v1',
    price_currency:'USDT',price_comparability:{status:'VERIFIED',evidence_ref:'ARTIFICIAL_MAPPING',
      from_market_id:'ARTIFICIAL_PERP',to_instrument_id:instrument.instrument_id,
      from_currency:'USDT',to_currency:'USDT',multiplier:1,event_ts:T-1000,expires_ts:T+90000},
    magnitude_value:100000,magnitude_unit:'USDT',magnitude_basis:'QUALIFIED_FUTURE_ZONE_NOTIONAL',
    magnitude_evidence_ref:'ARTIFICIAL_SIZE_'+id,position_ids:[],usable:true,
    evidence_ref:'ARTIFICIAL_ZONE_'+id,limitations:[],coverage:{scope:'ARTIFICIAL_ONLY'},...extra};
}
function select(zones,ref=100,normal=1,context=ctx){
  let all;
  const map=selectZones({status:'USABLE',zones},instrument,ref,normal,T,profile,context,rows=>{all=rows});
  return {map,all};
}
function assess(map,ref=100){return assessPublicationMap({liquidations:map,instrument,reference_price:ref,analysis_ts:T},{at:T,profile});}
function ready(){
  const a=analyzePump(input());
  assert.equal(a.ready,true,'ARTIFICIAL baseline must remain READY');
  return a;
}
function card(a,zones){
  const {map}=select(zones,a.reference_price);
  const r={...a,liquidations:map};
  return {map,assessment:assess(map,a.reference_price),text:renderCompactPumpCard(r,profile)};
}
// Frozen installed code, synthetic local inputs only. No real fetch or send.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {RESOURCE_LIMITS} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/budget.mjs';
import {PRODUCTION_PLAN as plan} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/production-policy.mjs';
import {PROVIDER_POLICIES,PROTECTED_HTTP as held} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/provider-policy.mjs';
import {NATIVE_POLICY} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/native-budget.mjs';
import {NATIVE_TAIL_PLANS} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/native-tail-guard.mjs';
import {CAPSULE_BOUNDS as bounds} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/analytics/feature-capsule-v2.mjs';
import {selectZones,assessPublicationMap} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/analytics/zones.mjs';
import {renderCompactPumpCard} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/analytics/compact-card.mjs';
import {createReviewedNativeScopeRegistry} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/registry/native-reviewed550.mjs';
import {BINGX_IDENTITY_REGISTRY} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/registry/index.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const bundle=fs.readFileSync('ORDINARY_122.json');
assert.equal(sha(bundle),'9fc84b1d4573f920ab1b2fad121ca88cad728832d3f5dcfe52c5c591fc376f2b');
const modules=JSON.parse(bundle).modules;
assert.equal(Object.keys(modules).length,122);
for(const [path,value] of Object.entries(modules)){
  assert.equal(sha(fs.readFileSync('narrow/'+path)),sha(value),path);
  assert(!value.includes('LEARN_DIAGNOSTIC_V1'));
}
const slot=300000,input=artificialInput,profile=START_PROFILE;
function own(){
 const z=zone('SIM_OWN',130,135,{instrument_id:instrument.instrument_id,
  primary_provider:'BINGX',venue:'BINGX',market_id:instrument.instrument_id,source:'BINGX_OWN_LIQUIDATION_MODEL',
  model_id:'SIM_INTERNAL',model_version:'1',basis_type:'OWN_BINGX_MODEL',price_comparability:null,
  magnitude_value:null,magnitude_unit:null,magnitude_evidence_ref:null,magnitude_basis:null,event_ts:T-10});
 z.own_bingx={schema:'PUMP_BINGX_OWN_ZONE_EVIDENCE_V1',publishable:true,model_id:z.model_id,
  model_version:z.model_version,instrument_id:z.instrument_id,liquidated_side:z.liquidated_side,
  event_ts:z.event_ts,received_ts:z.received_ts,expires_ts:z.expires_ts,
  threshold_evidence_ref:'SIM_THRESHOLD',independent_mass_evidence_ref:'SIM_MASS',
  independent_calibration_evidence_ref:'SIM_CALIBRATION',cohort_epoch_evidence_ref:'SIM_EPOCH',
  official_rules_evidence_ref:'SIM_RULES',quantity_floor_base_decimal:'1000',threshold_lower_usdt_decimal:'130',
  threshold_upper_usdt_decimal:'135',minimum_notional_usdt_decimal:'130000'};
 return z;
}
const a=ready(),saved=JSON.stringify(a);
assert.equal(a.reference_price,112);
const routes=[];
const external=zone('SIM_EXT',160,165,{event_ts:T-10});
for(const [label,zones] of [['ordinary',[]],['own',[own()]],['external',[external]],['combined',[own(),external]]]){
 const {map,assessment,text}=card(a,zones);
 assert.equal(map.zones_up.length,zones.length,JSON.stringify(map.rejected_zones));
 assert.equal(text.includes('Наш расчёт'),zones.some(z=>z.zone_id==='SIM_OWN'),label+text);
 assert.equal(text.includes('Из источников'),zones.includes(external),label+text);
 if(zones.length)assert.equal(assessment.valid,true);
 assert.equal(saved,JSON.stringify(a));
 routes.push({label,rows:zones.length,sha256:sha(text),evidence:'ARTIFICIAL_ONLY'});
}
const weak=own();
weak.own_bingx.independent_mass_evidence_ref=null;
assert.equal(card(a,[weak]).text,card(a,[]).text);
assert.equal(card(a,[zone('near',120,145)]).map.zones_up.length,0);
assert.deepEqual(select([zone('a',110,115),zone('b',125,130),zone('c',85,90),zone('d',70,75)]).map.zones_up.length,2);
assert.equal(select([zone('a',110,115),zone('b',124.999,130)]).map.zones_up.length,1);
assert.equal(select([zone('a',85,90),zone('b',70,75.001)]).map.zones_down.length,1);
const cap = RESOURCE_LIMITS,provider=PROVIDER_POLICIES.BINGX;
const reserve=Object.values(held.http_by_provider).reduce((a,b)=>a+b,0)+held.delivery_http+held.outcomes_http;
const planned=Math.floor((cap.project_http_day-reserve)*plan.planned_load_fraction);
assert.deepEqual([reserve,planned,plan.manual_checks,cap.manual_http_run_reserve],[102,638,3,24]);
function windowCheck(n){
 const times=Array.from({length:n+1+2+2},(_,i)=>T+1000*i);
 return {requests:times.length,within_minute:times.length<=provider.per_minute_cap,
   within_second:times.every((t,i)=>!i||t-times[i-1]>=1000),live_admission:false};
}
assert(windowCheck(5).within_minute&&!windowCheck(6).within_minute);
assert.equal(provider.per_second_cap,1);
assert.equal(plan.candidate_http_upper_bound,12);
assert.equal(plan.candidate_http_by_provider.BINGX,10);
const budget={limits:cap,reserve,planned,provider:{day:provider.project_daily_cap,month:provider.project_monthly_cap,
 second:provider.per_second_cap,minute:provider.per_minute_cap}, per_hour:plan.future_candidates,
 telegram_day:plan.telegram_daily_cap,telegram_month:plan.telegram_monthly_cap,native:NATIVE_POLICY,
 finish:NATIVE_TAIL_PLANS.RUN_AUTO,delivery:NATIVE_TAIL_PLANS.CANDIDATE_SEND,paired:NATIVE_TAIL_PLANS.CANDIDATE_MAP_PAIR,
 cases:[windowCheck(5),windowCheck(6)],current_remaining:null,unknown_released:0,additional_live_io:0,admitted:false};
function observe(final,enabled){
 if(!enabled)return null;
 // Isolated, post-finalization projection. No access to delivery queue or ledger.
 const reduced={instrument:final.instrument.instrument_id,cut:final.analysis_ts,wave:final.wave_id,
     mode:final.mode,plan_digest:sha(JSON.stringify(final.plan)),evidence:'ARTIFICIAL',learning:'NO_AUTHENTICATED_75M'};
 assert(Buffer.byteLength(JSON.stringify(reduced))<=bounds.bytes&&Object.keys(reduced).length<=bounds.features);
 return reduced;
}
async function exercise(enabled){
 // Replay identical ids so the input proof references inside the plan match as well.
 let serial=0;
 Object.defineProperty(globalThis.crypto,'randomUUID',{configurable:true,value:()=> '01010101-2222-4333-8444-'+String(++serial).padStart(12,'0')});
 const clock=performance.now(),f=assembled(),ops=[];
 for(const m of ['get','atomic','set','atomicPair']){
  const fn=f.store[m].bind(f.store);
  f.store[m]=async(...args)=>{ops.push(m);return await fn(...args)};
 }
 const request={mode:'MANUAL',symbol:'TEST',request_id:'ARTIFICIAL_MANUAL'};
 const run=await f.runner.execute(request);
 const finalized=performance.now();
 const result=run.manual_result;
 assert.equal(result.delivery.state,'SENT');
 assert.equal(result.analysis.ready,true);
 const projected=observe(structuredClone(result.analysis),enabled);
 const observerDone=performance.now();
 const card=await f.store.get('pump:card:'+result.delivery.card_id);
 assert.equal(card.text_hash,sha(card.text));assert.equal(card.receipt.text_hash,card.text_hash);
 assert.equal(card.receipt.message_id,'123');assert.equal(card.text,f.sent[0].text);
 assert.equal(run.outcomes[0]?.status,'SKIPPED_NON_PRODUCTION');
 const repetitions=await f.runner.execute(request);
 assert.equal(f.sent.length,1);
 const sim=setup(createPumpRunner),queue=[];
 for(const [n,mode] of [[0,'FULL'],[1,'DENY'],[2,'ALLOW']]){
  const r=await sim.run(n,mode);
  queue.push({review:r.queue_review,deferred:r.deferred,selection:r.candidate_selection,outcome:r.outcomes});
 }
 return {elapsed_ms:{first_finalized:finalized-clock,post:observerDone-finalized,total:performance.now()-clock},
  projected,signature:{text_hash:card.text_hash,plan:sha(JSON.stringify(result.analysis.plan)),sends:f.sent.length,
   queue:sha(JSON.stringify(queue)),queueOps:sha(JSON.stringify(sim.ops)),manualStore:ops,
   calls:f.calls,synthetic_ack:card.receipt.message_id,dedup:repetitions.manual_result?.delivery?.state??null,
   outcome:run.outcomes.map(z=>z.status)}};
}
let off=await exercise(false),on=await exercise(true);
assert.deepEqual(on.signature,off.signature);
assert(off.projected===null&&on.projected);
console.log(JSON.stringify({artifact:sha(bundle),modules:122,mode:'AFTER_FINALIZATION_OFFLINE_ONLY',
  routes,budget,bounds,clock_ms:{off:off.elapsed_ms,on:on.elapsed_ms},equality:off.signature,project:on.projected,
  zero_added_store_operations:true,real_send:0,real_data_reads:0}));
