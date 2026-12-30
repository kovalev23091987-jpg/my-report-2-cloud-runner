import test from 'node:test';
import assert from 'node:assert/strict';
import {assertInput} from '../../contracts/index.mjs';
import {analyzePump} from '../../analytics/index.mjs';
import {input as makeInput,T,fact,zone} from '../analytics/fixtures.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {hasDecisionFactAvailabilityCaptureProof,liquidationMapAvailabilityObservations,stampDecisionFactAvailability} from '../../runtime/decision-fact-availability.mjs';
import {persistCanonicalAnalysisOriginal} from '../../runtime/analysis-original.mjs';
import {preparePumpPublication,revalidatePumpCard} from '../../runtime/worker.mjs';
import {createDelivery,textHash} from '../../runtime/delivery.mjs';

const recordFor=(input,recordId,recordType='SOURCE_FACT')=>input.decision_fact_availability.records.find(row=>row.record_type===recordType&&row.record_id===recordId);
async function mappedInput({expires_ts=T+30000}={}){
  const input=makeInput();input.mode='MANUAL';
  const mapZone=zone('UP_AT_TEN_PERCENT',123.2,124.5,{evidence_ref:'ARTIFICIAL_MAP_RECEIPT'});
  mapZone.venue='BINGX';mapZone.market_id=input.instrument.native_symbol;mapZone.price_comparability=null;
  mapZone.expires_ts=expires_ts;
  input.liquidations={status:'USABLE',reason:null,checked_sources:['ARTIFICIAL_MODEL'],
    coverage:{response_checked:true,evidence_ref:'ARTIFICIAL_MAP_RECEIPT',received_ts:T,source_ts:T,scope:'ARTIFICIAL_ONLY'},zones:[mapZone]};
  let captured=await stampDecisionFactAvailability(input,{facts_to_stamp:input.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const originalAnalysis=analyzePump(captured);
  assert.equal(originalAnalysis.liquidations.zones_up.length,1);
  const observations=await liquidationMapAvailabilityObservations(captured,{analysis:originalAnalysis});
  captured=await stampDecisionFactAvailability(captured,{facts_to_stamp:{},observations_to_stamp:observations,stage:'OPTIONAL_MERGE',clock:()=>T});
  return {input:captured,analysis:analyzePump(captured)};
}

test('initial capture uses the post-merge clock and does not change facts or analysis',async()=>{
  const original=makeInput(),before=JSON.stringify(original.facts),expected=analyzePump(original);
  const captured=await stampDecisionFactAvailability(original,{facts_to_stamp:original.facts,stage:'INITIAL_INPUT',clock:()=>T});
  assert.equal(captured.analysis_ts,T);
  assert.equal(captured.decision_fact_availability.run_id,original.run_id);
  assert.equal(captured.decision_fact_availability.instrument_id,original.instrument.instrument_id);
  assert.deepEqual(JSON.parse(JSON.stringify(captured.facts)),JSON.parse(before));
  assert.deepEqual(analyzePump(captured),expected,'research metadata must not change the analysis');
  assertInput(captured);
  assert.equal(captured.decision_fact_availability.records.length,Object.keys(original.facts).length);
  assert.ok(captured.decision_fact_availability.records.every(row=>row.status==='RECORDED'&&row.decision_first_seen_ms===T));
});

test('same fact keeps its first stamp and a distinct optional fact gets a later stamp',async()=>{
  const base=makeInput(),first=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const added=fact('trades',[{event_ts:T+1000,price:112,quantity_base:2}], 'USDT_PRICE_BASE_QUANTITY',T+1000);
  const merged={...first,facts:{...first.facts,trades:added}};
  const next=await stampDecisionFactAvailability(merged,{facts_to_stamp:{price:first.facts.price,trades:added},stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  assert.equal(recordFor(next,first.facts.price.fact_id).decision_first_seen_ms,T);
  assert.equal(recordFor(next,first.facts.price.fact_id).stage,'INITIAL_INPUT');
  assert.equal(recordFor(next,added.fact_id).decision_first_seen_ms,T+1000);
  assert.equal(recordFor(next,added.fact_id).stage,'OPTIONAL_MERGE');
  assert.equal(next.facts.price.received_ts,first.facts.price.received_ts);
  assert.equal(next.facts.trades.received_ts,T+1000);
  assertInput(next);
});

test('a different run gets a separate fact binding and backward clock movement removes eligibility',async()=>{
  const firstInput=makeInput(),first=await stampDecisionFactAvailability(firstInput,{facts_to_stamp:firstInput.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const otherInput={...makeInput(),run_id:'ARTIFICIAL_OTHER_RUN'};
  const other=await stampDecisionFactAvailability(otherInput,{facts_to_stamp:otherInput.facts,stage:'INITIAL_INPUT',clock:()=>T+1000});
  assert.notEqual(first.decision_fact_availability.run_id,other.decision_fact_availability.run_id);
  assert.equal(recordFor(first,first.facts.price.fact_id).decision_first_seen_ms,T);
  assert.equal(recordFor(other,other.facts.price.fact_id).decision_first_seen_ms,T+1000);
  const backwards=await stampDecisionFactAvailability({...first,facts:{...first.facts}},
    {facts_to_stamp:{price:first.facts.price},stage:'OPTIONAL_MERGE',clock:()=>T-1});
  assert.equal(recordFor(backwards,first.facts.price.fact_id).status,'UNKNOWN');
  assert.equal(recordFor(backwards,first.facts.price.fact_id).reason,'LOCAL_CLOCK_MOVED_BACKWARD');
});

test('same fact ID with conflicting evidence is retained as UNKNOWN, never retimestamped',async()=>{
  const input=makeInput(),first=await stampDecisionFactAvailability(input,{facts_to_stamp:input.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const conflict={...first.facts.price,evidence_ref:'ARTIFICIAL_CONFLICT'};
  const next=await stampDecisionFactAvailability({...first,facts:{...first.facts,price:conflict}},
    {facts_to_stamp:{price:conflict},stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  const row=recordFor(next,conflict.fact_id);
  assert.equal(row.status,'UNKNOWN');assert.equal(row.reason,'FACT_IDENTITY_CONFLICT');assert.equal(row.decision_first_seen_ms,null);
  assert.equal(next.facts.price.event_ts,conflict.event_ts);assert.equal(next.facts.price.received_ts,conflict.received_ts);
  assertInput(next);
});

test('same receipt-bound fact ID with changed source value cannot retain its earlier first-seen mark',async()=>{
  const input=makeInput(),first=await stampDecisionFactAvailability(input,{facts_to_stamp:input.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const changed={...first.facts.price,value:first.facts.price.value+1};
  const next=await stampDecisionFactAvailability({...first,facts:{...first.facts,price:changed}},
    {facts_to_stamp:{price:changed},stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  const row=recordFor(next,changed.fact_id);
  assert.equal(row.status,'UNKNOWN');assert.equal(row.reason,'FACT_IDENTITY_CONFLICT');assert.equal(row.decision_first_seen_ms,null);
});

test('future source clocks, invalid local clock, and cross-instrument facts fail closed',async()=>{
  const base=makeInput(),future={...base.facts.price,received_ts:T+1};
  const next=await stampDecisionFactAvailability({...base,facts:{...base.facts,price:future}},
    {facts_to_stamp:{price:future},stage:'INITIAL_INPUT',clock:()=>T});
  assert.equal(recordFor(next,future.fact_id).status,'UNKNOWN');
  assert.equal(recordFor(next,future.fact_id).reason,'SOURCE_RECEIVED_AFTER_DECISION');
  assert.equal(next.facts.price.received_ts,T+1);
  const invalid=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>NaN});
  assert.ok(invalid.decision_fact_availability.records.every(row=>row.status==='UNKNOWN'&&row.decision_first_seen_ms===null));
  const foreign={...base.facts.price,instrument_id:'ARTIFICIAL:OTHER'};
  await assert.rejects(stampDecisionFactAvailability({...base,facts:{...base.facts,price:foreign}},
    {facts_to_stamp:{price:foreign},stage:'INITIAL_INPUT',clock:()=>T}),/DECISION_FACT_INSTRUMENT_MISMATCH/);
});

test('same analysis-key replay returns the canonical saved sidecar and rejects fact conflicts',async()=>{
  const original=makeInput(),captured=await stampDecisionFactAvailability(original,{facts_to_stamp:original.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const analysis=analyzePump(captured),canonical=structuredClone(captured);
  const store=new MemoryStore(),fingerprint=await (await import('../../runtime/text-hash.mjs')).textHash(JSON.stringify(analysis));
  await store.set('pump:analysis:'+fingerprint,{analysis,input:canonical,saved_ts:T-1});
  const replay=await persistCanonicalAnalysisOriginal({store,analysis,input:captured,clock:()=>T});
  assert.deepEqual(replay.input.decision_fact_availability,canonical.decision_fact_availability);
  const tampered=structuredClone(canonical);tampered.decision_fact_availability.records[0].decision_first_seen_ms=T-1;
  await store.set('pump:analysis:'+fingerprint,{analysis,input:tampered,saved_ts:T-1});
  await assert.rejects(persistCanonicalAnalysisOriginal({store,analysis,input:captured,clock:()=>T}),/IMMUTABLE_ANALYSIS_AVAILABILITY_CONFLICT/);
  await store.set('pump:analysis:'+fingerprint,{analysis,input:canonical,saved_ts:T-1});
  const conflictFact={...captured.facts.price,value:captured.facts.price.value+1};
  const conflict=await stampDecisionFactAvailability({...captured,facts:{...captured.facts,price:conflictFact}},
    {facts_to_stamp:{price:conflictFact},stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  await assert.rejects(persistCanonicalAnalysisOriginal({store,analysis,input:conflict,clock:()=>T}),/IMMUTABLE_ANALYSIS_INPUT_CONFLICT/);
});

test('a tampered sidecar cannot become the first immutable original',async()=>{
  const base=makeInput(),captured=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const analysis=analyzePump(captured),forged=structuredClone(captured);
  forged.decision_fact_availability.records[0].decision_first_seen_ms=T-1000;
  await assert.rejects(persistCanonicalAnalysisOriginal({store:new MemoryStore(),analysis,input:forged,clock:()=>T}),
    /DECISION_FACT_AVAILABILITY_CAPTURE_REQUIRED/);
});

test('liquidation response and its exact zones share a receipt-bound decision first-seen without copying zone values into the sidecar',async()=>{
  const base=makeInput(),first=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const map={status:'PARTIAL',reason:'ONE_SIDED_PROVIDER_MAP',checked_sources:['SWOLECHARTS'],
    coverage:{response_checked:true,evidence_ref:'ARTIFICIAL_MAP_RECEIPT',source_ts:T-500,scope:'PROVIDER_RETURNED_BINS_ONLY'},
    zones:[{zone_id:'ARTIFICIAL_ZONE_1',source:'SWOLECHARTS',primary_provider:'SWOLECHARTS',venue:'AGGREGATED_CEX',market_id:'MODEL-1',
      lower:90,upper:91,event_ts:T-500,received_ts:T,expires_ts:T+30000,evidence_ref:'ARTIFICIAL_MAP_RECEIPT'}]};
  const input={...first,liquidations:map};
  const analysis={liquidations:{zones_up:[{zone_id:'ARTIFICIAL_ZONE_1',components:[{...map.zones[0]}]}],zones_down:[]}};
  const observations=await liquidationMapAvailabilityObservations(input,{analysis});
  assert.equal(observations.length,2);assert.equal(observations[0].record_type,'LIQUIDATION_MAP_RESPONSE');
  assert.equal(observations[0].record_id,'receipt:ARTIFICIAL_MAP_RECEIPT');
  const zoneObservation=observations.find(row=>row.record_type==='LIQUIDATION_ZONE');
  const next=await stampDecisionFactAvailability(input,{facts_to_stamp:{},observations_to_stamp:observations,stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  const row=recordFor(next,'receipt:ARTIFICIAL_MAP_RECEIPT','LIQUIDATION_MAP_RESPONSE');
  assert.equal(row.status,'RECORDED');assert.equal(row.decision_first_seen_ms,T+1000);
  assert.equal(row.source_binding_sha256.length,64);assert.equal(Object.hasOwn(row,'lower'),false);
  const zone=recordFor(next,zoneObservation.record_id,'LIQUIDATION_ZONE');
  assert.equal(zone.status,'RECORDED');assert.deepEqual(zone.parent_record_ids,['receipt:ARTIFICIAL_MAP_RECEIPT']);
  const changedInput={...next,liquidations:{...map,zones:[{...map.zones[0],lower:89}]}};
  const replay=await stampDecisionFactAvailability(changedInput,
    {facts_to_stamp:{},observations_to_stamp:await liquidationMapAvailabilityObservations(changedInput,{analysis}),
      stage:'PUBLICATION_PREFLIGHT',clock:()=>T+2000});
  assert.equal(recordFor(replay,'receipt:ARTIFICIAL_MAP_RECEIPT','LIQUIDATION_MAP_RESPONSE').status,'UNKNOWN');
  assert.equal(recordFor(replay,'receipt:ARTIFICIAL_MAP_RECEIPT','LIQUIDATION_MAP_RESPONSE').reason,'FACT_IDENTITY_CONFLICT');
  assert.equal(recordFor(replay,zoneObservation.record_id,'LIQUIDATION_ZONE').status,'UNKNOWN');
});

test('a selected zone cannot inherit a decision clock from an unrelated parent receipt',async()=>{
  const base=makeInput(),first=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const map={status:'PARTIAL',reason:null,checked_sources:['SWOLECHARTS'],
    coverage:{response_checked:true,evidence_ref:'PARENT_RECEIPT',received_ts:T},
    zones:[{zone_id:'ARTIFICIAL_UNPARENTED_ZONE',source:'SWOLECHARTS',primary_provider:'SWOLECHARTS',venue:'AGGREGATED_CEX',market_id:'MODEL-1',
      lower:90,upper:91,event_ts:T-500,received_ts:T,expires_ts:T+30000,evidence_ref:'UNRELATED_ZONE_RECEIPT'}]};
  const input={...first,liquidations:map},analysis={liquidations:{zones_up:[{zone_id:'ARTIFICIAL_UNPARENTED_ZONE',
    components:[{...map.zones[0]}]}],zones_down:[]}};
  const observations=await liquidationMapAvailabilityObservations(input,{analysis});
  const zoneObservation=observations.find(row=>row.record_type==='LIQUIDATION_ZONE');
  assert.deepEqual(zoneObservation.parent_record_ids,[]);
  const captured=await stampDecisionFactAvailability(input,{facts_to_stamp:{},observations_to_stamp:observations,
    stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  const row=recordFor(captured,zoneObservation.record_id,'LIQUIDATION_ZONE');
  assert.equal(row.status,'UNKNOWN');assert.equal(row.reason,'SOURCE_RECEIPT_PARENT_MISSING');
});

test('a selected zone inherits UNKNOWN when its parent receipt has conflicting clocks',async()=>{
  const cases=[
    {name:'source event conflict',mapEvent:T-500,zoneEvent:T-400,mapReceive:T,zoneReceive:T},
    {name:'receipt receive conflict',mapEvent:T-500,zoneEvent:T-500,mapReceive:T,zoneReceive:T+1},
  ];
  for(const [index,row] of cases.entries()){
    const base=makeInput(),first=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
    const receipt=`ARTIFICIAL_CONFLICTING_PARENT_${index}`;
    const mapZone=zone(`ARTIFICIAL_CONFLICTING_ZONE_${index}`,90,91,{evidence_ref:receipt,event_ts:row.zoneEvent,received_ts:row.zoneReceive});
    const input={...first,liquidations:{status:'PARTIAL',reason:null,event_ts:row.mapEvent,received_ts:row.mapReceive,
      checked_sources:['ARTIFICIAL_MODEL'],coverage:{response_checked:true,evidence_ref:receipt,source_ts:row.mapEvent,received_ts:row.mapReceive},zones:[mapZone]}};
    const analysis={liquidations:{zones_up:[{zone_id:mapZone.zone_id,components:[mapZone]}],zones_down:[]}};
    const observations=await liquidationMapAvailabilityObservations(input,{analysis});
    const captured=await stampDecisionFactAvailability(input,{facts_to_stamp:{},observations_to_stamp:observations,
      stage:'OPTIONAL_MERGE',clock:()=>T+1000});
    const parent=recordFor(captured,`receipt:${receipt}`,'LIQUIDATION_MAP_RESPONSE');
    const child=recordFor(captured,`zone:${await textHash(mapZone.zone_id)}`,'LIQUIDATION_ZONE');
    assert.equal(parent.status,'UNKNOWN',row.name);
    assert.equal(child.status,'UNKNOWN',row.name);
    assert.equal(child.reason,'SOURCE_RECEIPT_PARENT_UNQUALIFIED',row.name);
  }
});

test('missing map receipt stays unknown and an unchanged response is never restamped at publication',async()=>{
  const base=makeInput(),first=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const map={status:'ABSENT',reason:'NO_VERIFIED_LIQUIDATION_ROUTE',zones:[],checked_sources:[],coverage:{response_checked:false}};
  const input={...first,liquidations:map},observation=await liquidationMapAvailabilityObservations(input);
  const captured=await stampDecisionFactAvailability(input,{facts_to_stamp:{},observations_to_stamp:observation,stage:'OPTIONAL_MERGE',clock:()=>T+1000});
  const noReceipt=recordFor(captured,`run:${input.run_id}:NO_RECEIPT`,'LIQUIDATION_MAP_RESPONSE');
  assert.equal(noReceipt.status,'UNKNOWN');assert.equal(noReceipt.reason,'SOURCE_RECEIPT_PARENT_MISSING');
  const again=await stampDecisionFactAvailability(captured,{facts_to_stamp:{},observations_to_stamp:await liquidationMapAvailabilityObservations(captured),
    stage:'PUBLICATION_PREFLIGHT',clock:()=>T+2000});
  assert.equal(recordFor(again,noReceipt.record_id,'LIQUIDATION_MAP_RESPONSE').decision_first_seen_ms,null);
  assert.equal(recordFor(again,noReceipt.record_id,'LIQUIDATION_MAP_RESPONSE').reason,'SOURCE_RECEIPT_PARENT_MISSING');
  assert.equal(recordFor(again,noReceipt.record_id,'LIQUIDATION_MAP_RESPONSE').stage,'OPTIONAL_MERGE');
});

test('publication preflight stamps only fresh facts; revalidation does not rewrite the saved original',async()=>{
  const base=makeInput();base.mode='MANUAL';
  const captured=await stampDecisionFactAvailability(base,{facts_to_stamp:base.facts,stage:'INITIAL_INPUT',clock:()=>T});
  const analysis=analyzePump(captured),freshPrice=fact('price',112,'USDT_PER_BASE',T+1000),freshBook=fact('orderbook',captured.facts.orderbook.value,
    'USDT_PRICE_BASE_QUANTITY',T+1000),fresh={facts:{price:freshPrice,orderbook:freshBook}};
  const prepared=await preparePumpPublication({analysis,input:captured,sources:{getCore:async()=>fresh},clock:()=>T+1000});
  assert.equal(prepared.input.analysis_ts,T+1000);
  assert.equal(recordFor(prepared.input,captured.facts.price.fact_id).decision_first_seen_ms,T);
  assert.equal(recordFor(prepared.input,freshPrice.fact_id).decision_first_seen_ms,T+1000);
  assert.equal(recordFor(prepared.input,freshPrice.fact_id).stage,'PUBLICATION_PREFLIGHT');
  const withoutSidecar=structuredClone(prepared.input);delete withoutSidecar.decision_fact_availability;
  assert.deepEqual(prepared.analysis,analyzePump(withoutSidecar));
  const key='pump:analysis:ARTIFICIAL_ORIGINAL',store=new MemoryStore();
  await store.set(key,{analysis:prepared.analysis,input:prepared.input});
  const before=JSON.stringify(await store.get(key));
  await revalidatePumpCard({card:{mode:'MANUAL',expires_ts:T+60000,analysis:{...prepared.analysis,source_input_key:key}},store,
    sources:{getCore:async()=>fresh},clock:()=>T+2000});
  assert.equal(JSON.stringify(await store.get(key)),before,'ephemeral revalidation must not move first-seen clocks');
});

test('publication preparation preserves raw map and records why a zone fell inside ten percent at fresh P0',async()=>{
  const {input,analysis}=await mappedInput(),fresh={facts:{price:fact('price',112.5,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  const sourceMapSha256=await textHash(JSON.stringify(input.liquidations));
  const prepared=await preparePumpPublication({analysis,input,sources:{getCore:async()=>fresh},clock:()=>T+1000});
  assert.equal(prepared.accepted,true);
  assert.equal(prepared.analysis.liquidations.map_mode,'WITHOUT_MAP');
  assert.equal(prepared.input.liquidations.zones.length,0);
  assert.equal(prepared.input.publication_map_omission.schema,'PUMP_PUBLICATION_MAP_OMISSION_V1');
  assert.equal(prepared.input.publication_map_omission.reason,'MINIMUM_DISTANCE_BELOW_10_PERCENT_P0');
  assert.equal(prepared.input.publication_map_omission.reference_price,112.5);
  assert.equal(prepared.input.publication_map_omission.source_map_sha256,sourceMapSha256);
  assert.deepEqual(prepared.input.publication_map_omission.map_response_record_ids,['receipt:ARTIFICIAL_MAP_RECEIPT']);
  assert.equal(prepared.input.publication_map_omission.omitted_zone_record_ids.length,1);
  assert.equal(await hasDecisionFactAvailabilityCaptureProof(prepared.input),true);
  assert.deepEqual(analyzePump(prepared.input).liquidations.zones_up,[],'the persisted omission freezes the displayed map decision');
});

test('publication preflight keeps a valid map with exactly one Telegram timeout remaining',async()=>{
  const {input,analysis}=await mappedInput({expires_ts:T+16000});
  const fresh={facts:{price:fact('price',input.facts.price.value,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  const prepared=await preparePumpPublication({analysis,input,sources:{getCore:async()=>fresh},clock:()=>T+1000});
  assert.equal(prepared.analysis.liquidations.map_mode,'WITH_MAP');
  assert.equal(prepared.analysis.liquidations.zones_up.length,1);
  assert.equal(prepared.input.publication_map_omission,undefined);
});

test('publication omission stays frozen through a later card recheck',async()=>{
  const {input,analysis}=await mappedInput(),store=new MemoryStore(),preflightFacts={facts:{
    price:fact('price',112.5,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  const prepared=await preparePumpPublication({analysis,input,sources:{getCore:async()=>preflightFacts},clock:()=>T+1000});
  assert.equal(prepared.accepted,true);
  assert.equal(prepared.analysis.liquidations.map_mode,'WITHOUT_MAP');
  assert.equal(prepared.input.publication_map_omission.reason,'MINIMUM_DISTANCE_BELOW_10_PERCENT_P0');

  const key='pump:analysis:ARTIFICIAL_MAP_OMISSION_ROUNDTRIP';
  await store.set(key,{input:prepared.input,analysis:prepared.analysis,saved_ts:T+1000});
  const cardAnalysis={...prepared.analysis,source_input_key:key};
  const checked=await revalidatePumpCard({card:{analysis:cardAnalysis,mode:'MANUAL',expires_ts:T+60000},store,
    sources:{getCore:async()=>preflightFacts},clock:()=>T+2000});
  assert.equal(checked.valid,true);
  const rerun=analyzePump({...prepared.input,facts:{...prepared.input.facts,...preflightFacts.facts},analysis_ts:T+2000});
  assert.equal(rerun.liquidations.map_mode,'WITHOUT_MAP');
  assert.deepEqual(rerun.liquidations.zones_up,[]);
  assert.deepEqual(rerun.liquidations.zones_down,[]);
});

test('ordinary card without a map passes the actual worker recheck and local send',async()=>{
  const input=makeInput();input.mode='MANUAL';
  input.liquidations={status:'ABSENT',reason:'NO_VERIFIED_LIQUIDATION_ROUTE',zones:[],checked_sources:[],coverage:{response_checked:false}};
  const analysis=analyzePump(input),store=new MemoryStore(),key='pump:analysis:ARTIFICIAL_NO_MAP_WORKER_RECHECK',
    cardId='PUMP:'+'d'.repeat(64),recipient='ARTIFICIAL_NO_MAP_RECIPIENT',text=analysis.card_text;
  assert.equal(analysis.ready,true);assert.equal(analysis.liquidations.map_mode,'WITHOUT_MAP');
  await store.set(key,{input,analysis,saved_ts:T});
  const cardAnalysis={...analysis,source_input_key:key};
  await store.set('pump:card:'+cardId,{delivery_schema:'PUMP_DELIVERY_V2',card_id:cardId,text,text_hash:await textHash(text),recipient,mode:'MANUAL',
    analysis:cardAnalysis,created_ts:T,expires_ts:T+60000,state:'READY',message_id:null,owner:null,claim_until:null,send_started_ts:null,attempts:0});
  const fresh={facts:{price:fact('price',input.facts.price.value,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  let sends=0;
  const delivery=createDelivery({store,recipient,clock:()=>T+1000,send:async payload=>{
    sends++;return {ok:true,status:200,body:{ok:true,result:{message_id:123,chat:{id:recipient},text:payload.text}}};
  },revalidate:card=>revalidatePumpCard({card,store,sources:{getCore:async()=>fresh},clock:()=>T+1000})});
  const result=await delivery.dispatch(cardId),saved=await store.get('pump:card:'+cardId);
  assert.equal(result.state,'SENT');assert.equal(sends,1);assert.equal(saved.state,'SENT');
  assert.equal(saved.analysis.liquidations.map_mode,'WITHOUT_MAP');
  assert.doesNotMatch(saved.text,/ликвидац/i);
});

test('fresh P0 map recheck blocks stale Telegram text and persists the exact exclusion reason',async()=>{
  const {input,analysis}=await mappedInput(),store=new MemoryStore(),key='pump:analysis:ARTIFICIAL_MAP_RECHECK';
  await store.set(key,{input,analysis,saved_ts:T});
  const fresh={facts:{price:fact('price',112.5,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  const cardAnalysis={...analysis,source_input_key:key},cardId='PUMP:'+'a'.repeat(64),text='ARTIFICIAL CARD WITH MAP';let sends=0;
  await store.set('pump:card:'+cardId,{delivery_schema:'PUMP_DELIVERY_V2',card_id:cardId,text,text_hash:await textHash(text),recipient:'ARTIFICIAL',mode:'MANUAL',
    analysis:cardAnalysis,created_ts:T,expires_ts:T+60000,state:'READY',message_id:null,owner:null,claim_until:null,send_started_ts:null,attempts:0});
  const delivery=createDelivery({store,recipient:'ARTIFICIAL',clock:()=>T+1000,send:async()=>{sends++;return {ok:true};},
    revalidate:card=>revalidatePumpCard({card,store,sources:{getCore:async()=>fresh},clock:()=>T+1000})});
  const result=await delivery.dispatch(cardId),saved=await store.get('pump:card:'+cardId);
  assert.equal(result.state,'STALE');assert.equal(saved.reason,'PUBLICATION_MAP_SELECTION_CHANGED');
  assert.equal(saved.recheck_evidence.schema,'PUMP_PUBLICATION_RECHECK_EVIDENCE_V1');
  assert.equal(saved.recheck_evidence.map_decision.reference_price,112.5);
  assert.equal(saved.recheck_evidence.map_decision.status,'EXCLUDED');
  assert.equal(saved.recheck_evidence.map_decision.reason,'PUBLICATION_MAP_SELECTION_CHANGED');
  assert.equal(saved.recheck_evidence.map_decision.card_zone_record_ids.length,1);
  assert.equal(saved.recheck_evidence.map_decision.checked_zone_record_ids.length,0);
  assert.equal(sends,0);
});

test('recheck excludes a still-selected map that cannot stay fresh through Telegram send',async()=>{
  const {input,analysis}=await mappedInput({expires_ts:T+10000}),store=new MemoryStore(),key='pump:analysis:ARTIFICIAL_SHORT_MAP_LIFETIME';
  await store.set(key,{input,analysis,saved_ts:T});
  const fresh={facts:{price:fact('price',input.facts.price.value,'USDT_PER_BASE',T+1000),
    orderbook:fact('orderbook',input.facts.orderbook.value,'USDT_PRICE_BASE_QUANTITY',T+1000)}};
  const cardAnalysis={...analysis,source_input_key:key},cardId='PUMP:'+'b'.repeat(64),text='ARTIFICIAL SHORT-LIVED MAP';let sends=0;
  await store.set('pump:card:'+cardId,{delivery_schema:'PUMP_DELIVERY_V2',card_id:cardId,text,text_hash:await textHash(text),recipient:'ARTIFICIAL',mode:'MANUAL',
    analysis:cardAnalysis,created_ts:T,expires_ts:T+60000,state:'READY',message_id:null,owner:null,claim_until:null,send_started_ts:null,attempts:0});
  const delivery=createDelivery({store,recipient:'ARTIFICIAL',clock:()=>T+1000,send:async()=>{sends++;return {ok:true};},
    revalidate:card=>revalidatePumpCard({card,store,sources:{getCore:async()=>fresh},clock:()=>T+1000})});
  const result=await delivery.dispatch(cardId),saved=await store.get('pump:card:'+cardId);
  assert.equal(result.state,'STALE');assert.equal(saved.reason,'MAP_VALIDITY_TOO_SHORT_FOR_PUBLICATION');
  assert.equal(saved.recheck_evidence.map_decision.status,'EXCLUDED');
  assert.equal(saved.recheck_evidence.map_decision.reason,'MAP_VALIDITY_TOO_SHORT_FOR_PUBLICATION');
  assert.equal(saved.recheck_evidence.map_decision.checked_zone_record_ids.length,1);
  assert.equal(sends,0);
});
