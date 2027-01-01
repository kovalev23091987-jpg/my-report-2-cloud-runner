import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import {analyzePump} from '../../analytics/index.mjs';
import {evaluateOutcome} from '../../analytics/outcome.mjs';
import {FEATURE_CAPSULE_VERSION,prepareFeatureCapsule,readFeatureCapsule,prepareOutcomeCapsule,projectProtectedReferences,capsuleDigest,CAPSULE_BOUNDS} from '../../analytics/feature-capsule.mjs';
import {TRADE_BASE_QUANTITY_UNIT,TRADE_QUOTE_NOTIONAL_UNIT,createFact} from '../../contracts/index.mjs';
import {input,fact,T,MINUTE} from './fixtures.mjs';

const output=new URL('../../handoffs/analytics/package-v/',import.meta.url),implementation_sha256='a'.repeat(64);
const save=async(name,value)=>writeFile(new URL(name,output),JSON.stringify(value,null,2)+'\n');
function fixture(unit=TRADE_QUOTE_NOTIONAL_UNIT){
  const x=input();x.run_id='ARTIFICIAL_V_CAPSULE';x.run_purpose='ACCEPTANCE_TEST';
  for(const row of x.facts.candles.value.slice(-5))row.volume_base=3000;
  x.facts.trades=fact('trades',[{trade_id:'V-B',event_ts:T-1000,price:112,notional_quote:50,quantity_base:2,aggressor_side:'BUY'},
    {trade_id:'V-S',event_ts:T,price:113,notional_quote:70,quantity_base:1,aggressor_side:'SELL'}],unit);
  x.facts.trades.coverage={scope:'RETURNED_RECENT_SAMPLE_ONLY',base_quantity_qualified:unit===TRADE_BASE_QUANTITY_UNIT,quote_notional_qualified:unit===TRADE_QUOTE_NOTIONAL_UNIT,notional_quote_unit:'USDT',raw_private_body:'DO_NOT_PROJECT_THIS_MARKER'};
  return x;
}
async function prepared(x=fixture()){
  const analysis=analyzePump(x);assert.equal(analysis.ready,true,JSON.stringify(analysis.reasons));
  const analysis_key='pump:analysis:'+await capsuleDigest(analysis);
  const p=await prepareFeatureCapsule({analysis,input:x,analysis_key,implementation_sha256,recorded_ts:T+5000,evidence_class:'ARTIFICIAL'});
  return {x,analysis,analysis_key,p};
}
const byName=c=>Object.fromEntries(c.features.map(f=>[f.name,f]));

test('V01 actual ready analysis produces immutable versioned scalar snapshot with original clocks and exact hash reader',async()=>{
  const {x,analysis,analysis_key,p}=await prepared(),before=structuredClone({x,analysis});
  assert.equal(p.key,'pump:feature-capsule:v2:'+await capsuleDigest(analysis));
  assert.equal(p.capsule.schema,FEATURE_CAPSULE_VERSION);assert.equal(p.capsule.analysis_key,analysis_key);
  assert.equal(p.capsule.input_sha256,await capsuleDigest(x));assert.equal(p.capsule.original_plan_sha256,await capsuleDigest(analysis.plan));
  const r=await readFeatureCapsule(p),f=byName(r);
  assert.equal(f.wave_state.value,analysis.wave_state);assert.equal(f.plan_minimum_potential_pct.value,analysis.plan.potential_pct.minimum);
  assert.equal(f.current_volume_counter.value,analysis.activity.current_volume);assert.equal(f.current_to_impulse_volume_ratio.value,analysis.activity.current_to_impulse_volume_ratio);
  assert.equal(f.trade_first_price.value,analysis.trade_context.price_response.first_price);
  assert.equal(f.trade_first_price.known_ts,T);assert.equal(f.trade_first_price.source_event_ts,T);assert.equal(f.trade_first_price.received_ts,T);
  assert.equal(p.capsule.recorded_ts,T+5000);assert.equal(p.capsule.origin.t0,T);assert.equal(p.capsule.origin.evidence_class,'ARTIFICIAL');
  assert.equal(r.probability.value_pct,null);assert.equal(r.external_provenance_authenticated,false);
  assert.equal(p.capsule.retention.approved_delete_ttl_ms,null);assert.equal(p.capsule.retention.originals_required,true);
  assert.deepEqual({x,analysis},before);r.plan.entry_zones[0].lower=0;assert.equal(p.capsule.plan.entry_zones[0].lower,analysis.plan.entry_zones[0].lower);
  await save('artificial-feature-capsule.json',p);
});

test('V02 unavailable and future sources remain explicit null with reason, never zero or retrospective knowledge',async()=>{
  const a=await prepared(),f=byName(a.p.capsule);
  assert.equal(f.open_interest.value,null);assert.ok(f.open_interest.absence_reason);assert.equal(f.funding_rate.value,null);
  assert.equal(f.growth_24h_pct.value,null);assert.equal(f.growth_24h_pct.absence_reason,'EXACT_WINDOW_UNAVAILABLE');
  assert.equal(f.map_nearest_up_distance_pct.value,null);assert.equal(f.map_nearest_up_distance_pct.absence_reason,'NO_QUALIFIED_UPPER_MAP_ZONE');
  const x=fixture();x.facts.trades.received_ts=T+1;const b=await prepared(x),future=byName(b.p.capsule);
  assert.equal(future.trade_buy_usdt.value,null);assert.equal(future.trade_buy_usdt.absence_reason,'ORIGINAL_SOURCE_CLOCK_OR_EVIDENCE_UNBOUND');assert.equal(future.trade_buy_usdt.known_ts,null);
  await readFeatureCapsule(b.p);await save('artificial-null-provenance.json',{absent:f.open_interest,window:f.growth_24h_pct,no_map:f.map_nearest_up_distance_pct,future:future.trade_buy_usdt});
});

test('V03 capsule preserves T selected-unit semantics and Q price-response provenance without raw executions or BASE invention',async()=>{
  const q=await prepared(),b=await prepared(fixture(TRADE_BASE_QUANTITY_UNIT)),qs=q.p.capsule,bs=b.p.capsule;
  assert.equal(qs.trade_sample.unit,TRADE_QUOTE_NOTIONAL_UNIT);assert.equal(qs.trade_sample.amount_basis,'OBSERVED_USDT_QUOTE_NOTIONAL');assert.equal(qs.trade_sample.base_quantity_qualified,false);assert.equal(qs.trade_sample.quote_divided_by_price,false);
  assert.equal(bs.trade_sample.amount_basis,'OBSERVED_PRICE_TIMES_BASE_QUANTITY');assert.equal(bs.trade_sample.base_quantity_qualified,true);
  for(const [p,a]of [[q.p,q.analysis],[b.p,b.analysis]]){
    const f=byName((await readFeatureCapsule(p)));
    assert.equal(f.trade_buy_usdt.value,a.trade_context.buy_usdt);assert.equal(f.trade_netflow_usdt.value,a.trade_context.netflow_usdt);
    assert.equal(f.trade_first_to_last_return_pct.value,a.trade_context.price_response.first_to_last_return_pct);
    assert.equal(p.capsule.trade_sample.full_market_coverage,false);assert.equal(p.capsule.trade_sample.absorption_proven,false);assert.equal(p.capsule.trade_sample.causation_proven,false);
  }
  assert.equal(qs.source_facts.find(f=>f.kind==='trades').coverage.quote_notional_qualified,true);
  assert.doesNotMatch(JSON.stringify(qs),/DO_NOT_PROJECT_THIS_MARKER|V-B|V-S|quantity_base|relative_return|market_context|benchmark/);
  assert.ok(qs.features.length<=CAPSULE_BOUNDS.features);assert.ok(Buffer.byteLength(JSON.stringify(qs))<=CAPSULE_BOUNDS.bytes);
});

test('V04 digest/schema/feature whitelist/clock validation prevents altered or future feature snapshots from entering the v2 reader',async()=>{
  const {p,analysis,x}=await prepared();
  const altered=structuredClone(p.capsule);altered.features[0].value='CHANGED';await assert.rejects(readFeatureCapsule({capsule:altered,sha256:p.sha256}),/DIGEST_MISMATCH/);
  for(const mutate of [c=>c.schema='pump-initial-features-v1',c=>c.features[0].known_ts=T+1,c=>c.features[0].name='relative_return_btc_pct',c=>c.features.push({...c.features[0]})]){
    const c=structuredClone(p.capsule);mutate(c);await assert.rejects(readFeatureCapsule({capsule:c,sha256:await capsuleDigest(c)}));
  }
  await assert.rejects(prepareFeatureCapsule({analysis,input:x,analysis_key:'pump:analysis:'+'0'.repeat(64),implementation_sha256,recorded_ts:T}),/CONTENT_HASH_REQUIRED/);
  const changed=structuredClone(x);changed.instrument.asset_id='OTHER';await assert.rejects(prepareFeatureCapsule({analysis,input:changed,analysis_key:p.capsule.analysis_key,implementation_sha256,recorded_ts:T}),/BINDING_MISMATCH/);
  const reordered=structuredClone(x);reordered.instrument=Object.fromEntries(Object.entries(x.instrument).reverse());const r=await prepareFeatureCapsule({analysis,input:reordered,analysis_key:p.capsule.analysis_key,implementation_sha256,recorded_ts:T});assert.equal(r.capsule.origin.t0,T);
});

async function labelled(){
  const a=await prepared(),o=a.p.capsule.origin,signal={signal_id:o.signal_id,wave_id:o.wave_id,t0:o.t0,reference_price:o.reference_price,rules_version:o.rules_version,mode:o.mode,map_mode:'WITHOUT_MAP',plan:a.analysis.plan,analysis_key:a.analysis_key};
  const candles=Array.from({length:240},(_,i)=>({open_ts:T+i*MINUTE,close_ts:T+(i+1)*MINUTE,closed:true,open:i?112:102,high:i?119:112,low:i?99:101.6,close:i?112:102.2,volume_base:1,turnover_quote:null}));
  const outcome=evaluateOutcome({signal,candles,price_points:[{event_ts:T+2*MINUTE,price:124}],as_of_ts:T+240*MINUTE});
  return {...a,signal,outcome};
}

test('V05 per-wave numeric drawdown and entry-area lower bound survive compact outcome revisions while UNKNOWN stays unknown',async()=>{
  const {p,signal,outcome}=await labelled(),before=structuredClone({p,signal,outcome});assert.equal(outcome.status,'HIT');assert.equal(typeof outcome.drawdown_total_pct,'number');
  assert.equal(typeof outcome.scenario_outcome.entry_area_excursion.below_area_pct_lower_bound,'number');
  const pub={state:'UNKNOWN',possible_send:true,card_id:'ARTIFICIAL_V_CARD',event_ts:T+1000,recorded_ts:T+2000};
  const r=await prepareOutcomeCapsule({feature_capsule:p.capsule,feature_sha256:p.sha256,outcome,publication:pub,recorded_ts:T+240*MINUTE,summary_record_id:'pump:summary-record:ARTIFICIAL_V'});
  assert.equal(r.sha256,await capsuleDigest(r.capsule));assert.equal(r.capsule.label.status,'HIT');
  assert.equal(r.capsule.label.drawdown_total_pct,outcome.drawdown_total_pct);assert.equal(r.capsule.label.drawdown_before_hit_pct,outcome.drawdown_before_hit_pct);
  assert.deepEqual(r.capsule.scenario.entry_area_excursion,outcome.scenario_outcome.entry_area_excursion);
  assert.equal(r.capsule.scenario.execution_proven,false);assert.equal(r.capsule.scenario.user_profit,null);assert.equal(r.capsule.publication.state,'UNKNOWN');
  const pending=await prepareOutcomeCapsule({feature_capsule:p.capsule,feature_sha256:p.sha256,recorded_ts:T});assert.equal(pending.capsule.label.status,'UNKNOWN');assert.equal(pending.capsule.label.drawdown_total_pct,null);assert.notEqual(pending.key,r.key);
  const sent=await prepareOutcomeCapsule({feature_capsule:p.capsule,feature_sha256:p.sha256,recorded_ts:T,publication:{state:'SENT',message_id:'0'}});assert.equal(sent.capsule.publication.state,'UNKNOWN');
  assert.deepEqual({p,signal,outcome},before);await save('artificial-outcome-capsules.json',{pending,hit:r});
});

test('V06 changed original origin or unsupported HIT/MISS cannot be silently copied into a label capsule',async()=>{
  const {p,outcome}=await labelled(),args={feature_capsule:p.capsule,feature_sha256:p.sha256,recorded_ts:T+240*MINUTE};
  const variants=[];
  for(const [key,value]of [['t0',T+1],['reference_price',1],['wave_id','OTHER'],['rules_version','OTHER'],['deadline_ts',T+1],['target_price',1]]){
    await assert.rejects(prepareOutcomeCapsule({...args,outcome:{...outcome,[key]:value}}),/ORIGIN_MISMATCH/);variants.push(key);
  }
  await assert.rejects(prepareOutcomeCapsule({...args,outcome:{...outcome,hit_ts:null,hit_interval:null}}),/HIT_PROOF_UNBOUND/);
  await assert.rejects(prepareOutcomeCapsule({...args,outcome:{...outcome,status:'MISS',coverage:{complete:false}}}),/MISS_COVERAGE_UNBOUND/);
  await save('origin-rejection-variants.json',{result:'PASS_NEW_V_ONLY',variants:[...variants,'HIT_WITHOUT_PROOF','MISS_WITHOUT_COVERAGE']});
});

test('V07 actual UNKNOWN/publication/original/hash/pending-summary edges remain protected even after horizon and cursor advancement',async()=>{
  const {p,analysis,x,analysis_key,signal}=await labelled(),card={card_id:'ARTIFICIAL_V_CARD',state:'UNKNOWN',analysis:{source_input_key:analysis_key},receipt:{state:'UNKNOWN'}};
  const journal={analyses:[{analysis_id:analysis_key},{analysis_id:'pump:analysis:'+'b'.repeat(64)}],frozen_anchor:{analysis_id:analysis_key},terminal:{state:'EXPIRED'},publications:[{state:'UNKNOWN',possible_send:true,card_id:card.card_id,receipt_ref:'pump:card:'+card.card_id+'#receipt'}]};
  const summary='pump:summary-record:ARTIFICIAL_V',args={analysis_key,analysis,input:x,card,journal,signal,summary_head:{count:1000,source_cursor:1000,pending:{id:summary}},ordered_items:[{id:summary}],members:[{id:summary}],summary_records:[{record_id:summary,origin:p.capsule.origin,publication:{receipt_ref:'pump:card:'+card.card_id+'#receipt'}}],external_audit_refs:['ARTIFICIAL_EXTERNAL_UNRESOLVED'],owner_original_refs:['pump:card:ARTIFICIAL_OWNER_PROTECTED']};
  const frozen=structuredClone(args),r=await projectProtectedReferences(args),to=new Set(r.edges.map(e=>e.to));
  for(const id of [analysis_key,'pump:analysis:'+'b'.repeat(64),'pump:card:'+card.card_id,'pump:card:'+card.card_id+'#receipt',signal.signal_id,'pump:outcome:'+signal.signal_id,summary,'ARTIFICIAL_EXTERNAL_UNRESOLVED','pump:card:ARTIFICIAL_OWNER_PROTECTED','ARTIFICIAL_ONLY'])assert.ok(to.has(id),id);
  assert.equal(r.delete_allowed,false);assert.equal(r.approved_delete_ttl_ms,null);assert.equal(r.inventory_complete_for_global_cleanup,false);assert.equal(r.archive_reader_verified,false);
  for(const reason of ['UNRESOLVED_POSSIBLE_SEND','PENDING_SUMMARY_ALLOCATION','OWNER_PROTECTED_ACCEPTANCE_ORIGINAL','CURSOR_IS_NOT_GC_WATERMARK'])assert.ok(r.reasons.includes(reason));
  assert.deepEqual(args,frozen);await save('artificial-protected-references.json',r);
});

test('V08 oversized or invalid reference input fails closed and prior T/S implementations stay byte exact',async()=>{
  const {x,analysis,analysis_key}=await prepared(),args={analysis_key,analysis,input:x};
  await assert.rejects(projectProtectedReferences({...args,journal:{analyses:Array.from({length:65},()=>({analysis_id:analysis_key}))}}),/BOUND/);
  await assert.rejects(projectProtectedReferences({...args,external_audit_refs:Array.from({length:65},(_,i)=>'ARTIFICIAL:'+i)}),/BOUND/);
  await assert.rejects(projectProtectedReferences({...args,analysis_key:'pump:analysis:'+'0'.repeat(64)}),/CONTENT_HASH_REQUIRED/);
  const before=JSON.parse(await readFile(new URL('before-proofs.json',output),'utf8'));
  const results=[];
  for(const [path,proof]of Object.entries(before)){
    const bytes=await readFile(path),sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');assert.equal(sha,proof.sha256,path);results.push({path,sha256:sha});
  }
  await save('protected-prior-files-integrity.json',{result:'PASS',files:results,old_test_runs:0,new_native_IO:0});
});

function bingxModelSnapshotInput(points=[
  {price:'0.15000',currentIntensity:'7.250',cumulativeLong:'10.00',cumulativeShort:null},
  {price:'0.17000',currentIntensity:'1.000',cumulativeLong:'0',cumulativeShort:'0'},
  {price:'0.20000',currentIntensity:'18.500',cumulativeLong:null,cumulativeShort:'8.500'}
]){
  const x=fixture();x.analysis_ts=T+2000;
  const receipt={receipt_id:'ARTIFICIAL_BINGX_RECEIPT_1',request_started_ts:T+900,received_ts:T+1000,http_status:200,body_bytes:420,cache_hit:false};
  const raw={symbol:x.instrument.native_symbol,currentPrice:'0.1700',updateTime:T,refreshSeconds:60,intensityUnit:'modelIntensity',points:structuredClone(points)};
  const snapshot={schema:'BINGX_MODEL_LIQUIDATION_LEVELS_CAPTURE_V1',status:'CAPTURED_UNQUALIFIED',
    reason:'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE',instrument_id:x.instrument.instrument_id,asset_id:x.instrument.asset_id,
    symbol:x.instrument.native_symbol,venue:'BINGX',basis_type:'EXTERNAL_MODEL',model_intensity_unit:'modelIntensity',
    source_current_price:'0.1700',absolute_magnitude_value:null,absolute_magnitude_unit:null,publishable:false,
    candidate_receipt:receipt,source_clock:{update_time_raw:T,update_time_ms:T,received_ts:T+1000,age_ms_at_receive:1000,
      refresh_seconds_raw:60,refresh_window_ms:60000,inside_source_refresh_window:true},points:structuredClone(points),point_count:points.length,
    receipts:[receipt],raw:{liquidation_levels:raw},raw_basis:'BROKER_PARSED_JSON_PAYLOAD; EXACT_WIRE_BYTES_NOT_EXPOSED_BY_CURRENT_BROKER'};
  return {input:x,snapshot};
}
async function prepareModelSnapshot({input:x,snapshot}){
  const analysis=analyzePump(x);assert.equal(analysis.ready,true,JSON.stringify(analysis.reasons));
  const analysis_key='pump:analysis:'+await capsuleDigest(analysis);
  const p=await prepareFeatureCapsule({analysis,input:x,analysis_key,implementation_sha256,recorded_ts:T+5000,evidence_class:'ARTIFICIAL',bingx_model_snapshot:snapshot});
  return {x,snapshot,analysis,analysis_key,p};
}

test('V09 BingX model-level snapshot preserves exact parsed points and receipt, rejects bad binding, and omits over-cap rows whole',async()=>{
  const sourceInput=bingxModelSnapshotInput(),before=structuredClone(sourceInput.input),{analysis_key,p}=await prepareModelSnapshot(sourceInput);
  const snapshot=p.capsule.model_level_snapshot,read=await readFeatureCapsule(p),body=structuredClone(snapshot);delete body.source_snapshot_sha256;
  assert.equal(snapshot.status,'CAPTURED');assert.equal(snapshot.capture_ts,T+1000);assert.equal(snapshot.source_clock.update_time_raw,T);
  assert.deepEqual(snapshot.receipt,sourceInput.snapshot.candidate_receipt);assert.deepEqual(snapshot.points,sourceInput.snapshot.points);
  assert.deepEqual(snapshot.raw_parsed_json,sourceInput.snapshot.raw.liquidation_levels);
  assert.equal(snapshot.points[0].price,'0.15000');assert.equal(snapshot.points[0].cumulativeLong,'10.00');assert.equal(snapshot.points[0].cumulativeShort,null);
  assert.equal(snapshot.points[1].price,'0.17000');assert.equal(snapshot.points[1].cumulativeLong,'0');assert.equal(snapshot.points[1].cumulativeShort,'0');
  assert.equal(snapshot.points[2].price,'0.20000');assert.equal(snapshot.points[2].cumulativeLong,null);assert.equal(snapshot.points[2].cumulativeShort,'8.500');
  assert.equal(snapshot.points[2].currentIntensity,'18.500');
  assert.equal(snapshot.analysis_key,analysis_key);assert.equal(snapshot.input_sha256,await capsuleDigest(sourceInput.input));
  assert.equal(snapshot.source_snapshot_sha256,await capsuleDigest(body));assert.equal(p.sha256,await capsuleDigest(p.capsule));
  assert.deepEqual(read.model_level_snapshot,snapshot);assert.equal(read.features.some(f=>f.name==='model_level_snapshot'),false);assert.deepEqual(sourceInput.input,before);

  for(const mutate of [s=>s.venue='OTHER',s=>s.model_intensity_unit='USD',
    s=>s.candidate_receipt.received_ts=T+6000,s=>s.points[2].currentIntensity=18.5,
    s=>s.points[0].cumulativeLong=null,s=>s.points[2].cumulativeShort=null,
    s=>s.points[1].cumulativeLong='0.00',s=>s.points[2].unexpected='1']){
    const invalid=bingxModelSnapshotInput();mutate(invalid.snapshot);
    await assert.rejects(prepareModelSnapshot(invalid),/BINGX_MODEL_LEVEL_SNAPSHOT_QUALIFICATION_REQUIRED/);
  }
  const futurePrepare=bingxModelSnapshotInput();
  futurePrepare.snapshot.candidate_receipt.received_ts=T+2500;
  futurePrepare.snapshot.source_clock.received_ts=T+2500;
  futurePrepare.snapshot.source_clock.age_ms_at_receive=2500;
  await assert.rejects(prepareModelSnapshot(futurePrepare),/BINGX_MODEL_LEVEL_SNAPSHOT_QUALIFICATION_REQUIRED/);
  const altered=structuredClone(p.capsule);altered.model_level_snapshot.points[2].price='0.20001';
  await assert.rejects(readFeatureCapsule({capsule:altered,sha256:await capsuleDigest(altered)}),/FEATURE_MODEL_LEVEL_RAW_PROJECTION_MISMATCH/);
  const futureOfDecision=structuredClone(p.capsule),futureSnapshot=futureOfDecision.model_level_snapshot;
  futureSnapshot.capture_ts=T+2500;futureSnapshot.receipt.received_ts=T+2500;
  futureSnapshot.source_clock.received_ts=T+2500;futureSnapshot.source_clock.age_ms_at_receive=2500;
  const {source_snapshot_sha256,...futureSnapshotBody}=futureSnapshot;
  futureSnapshot.source_snapshot_sha256=await capsuleDigest(futureSnapshotBody);
  await assert.rejects(readFeatureCapsule({capsule:futureOfDecision,sha256:await capsuleDigest(futureOfDecision)}),/FEATURE_MODEL_LEVEL_SNAPSHOT_BINDING_INVALID/);

  const huge=Array.from({length:2000},(_,i)=>({price:String(i+1)+'.'+('1'.repeat(70)),
    currentIntensity:'2'.repeat(80),cumulativeLong:null,cumulativeShort:'4'.repeat(80)}));
  const oversized=await prepareModelSnapshot(bingxModelSnapshotInput(huge)),omitted=oversized.p.capsule.model_level_snapshot;
  assert.equal(omitted.status,'CAPTURE_OMITTED_CAP');assert.equal(omitted.reason,'MODEL_SNAPSHOT_BYTE_CAP');
  assert.equal(omitted.points,null);assert.equal(omitted.raw_parsed_json,null);assert.equal(omitted.point_count,huge.length);
  assert.ok(omitted.projected_bytes>omitted.cap_bytes);await readFeatureCapsule(oversized.p);
  const moderate=Array.from({length:250},(_,i)=>({price:String(i+1)+'.'+('1'.repeat(30)),
    currentIntensity:'2'.repeat(30),cumulativeLong:null,cumulativeShort:'4'.repeat(30)}));
  const featureCap=await prepareModelSnapshot(bingxModelSnapshotInput(moderate)),featureOmission=featureCap.p.capsule.model_level_snapshot;
  assert.ok(featureOmission.projected_bytes<524288);
  assert.equal(featureOmission.status,'CAPTURE_OMITTED_CAP');assert.equal(featureOmission.reason,'FEATURE_CAPSULE_BYTE_CAP');
  assert.equal(featureOmission.points,null);assert.equal(featureOmission.raw_parsed_json,null);await readFeatureCapsule(featureCap.p);
  const next=await prepareModelSnapshot(bingxModelSnapshotInput());
  assert.equal(next.p.capsule.model_level_snapshot.status,'CAPTURED');
});

test('V10 causal availability uses only bound original receipt clocks, keeps UNKNOWN distinct, and preserves capsule bounds',async()=>{
  const sourceFact=(original,kind,{event_ts=T-100,received_ts=T-50,cache_hit=false,receipt_id='ARTIFICIAL_RECEIPT_'+kind,status=original.status,value=original.value,unit=original.unit,evidence_ref=receipt_id}={})=>
    createFact({...structuredClone(original),fact_id:`pump-report-sources-v1:${original.instrument_id}:${kind}:${receipt_id}`,instrument_id:original.instrument_id,
      kind,value,unit,event_ts,received_ts,expires_ts:status==='ABSENT'?null:Math.max(T+90000,received_ts),source:'BINGX_OFFICIAL_PUBLIC_API',
      primary_provider:'BINGX',venue:'BINGX',status,origin:'OBSERVED',evidence_ref,cache_hit});
  const preparedFor=async(x)=>{
    const analysis=analyzePump(x);assert.equal(analysis.ready,true,JSON.stringify(analysis.reasons));
    const analysis_key='pump:analysis:'+await capsuleDigest(analysis);
    const p=await prepareFeatureCapsule({analysis,input:x,analysis_key,implementation_sha256,recorded_ts:T+5000,evidence_class:'ARTIFICIAL'});
    return {analysis,analysis_key,p,read:await readFeatureCapsule(p)};
  };
  const x=input();
  x.facts.price=sourceFact(x.facts.price,'price',{event_ts:T-200,received_ts:T-100});
  x.facts.candles=sourceFact(x.facts.candles,'candles',{event_ts:T-1,received_ts:T});
  x.facts.orderbook=sourceFact(x.facts.orderbook,'orderbook',{event_ts:T-30,received_ts:T-20});
  const current=await preparedFor(x),causal=current.p.capsule.causal_availability;
  assert.equal(current.p.capsule.causal_availability_revision,'original-receipt-first-available-r1');
  assert.equal(CAPSULE_BOUNDS.bytes,65536);assert.ok(Buffer.byteLength(JSON.stringify(current.p.capsule))<=CAPSULE_BOUNDS.bytes);
  const sourceById=Object.fromEntries(causal.source_facts.map(f=>[f.fact_id,f]));
  assert.equal(sourceById[x.facts.price.fact_id].first_available_ms,T-100);
  assert.equal(sourceById[x.facts.price.fact_id].source_event_ts,T-200);
  assert.equal(sourceById[x.facts.candles.fact_id].first_available_ms,T);
  assert.equal(sourceById[x.facts.candles.fact_id].availability_status,'AVAILABLE');
  const featureByName=Object.fromEntries(causal.features.map(f=>[f.name,f]));
  assert.equal(featureByName.wave_state.source_event_ts,T-1);
  assert.equal(featureByName.wave_state.original_received_ts,T);
  assert.equal(featureByName.wave_state.first_available_ms,T);
  assert.equal(featureByName.wave_state.availability_status,'AVAILABLE');
  assert.equal(current.read.features.some(f=>f.name==='first_available_ms'||Object.hasOwn(f,'first_available_ms')),false);
  assert.equal(Object.hasOwn(current.read,'first_resolved_label'),false);

  const cached=input();
  cached.facts.price=sourceFact(cached.facts.price,'price',{event_ts:T-200,received_ts:T-100,cache_hit:true});
  cached.facts.candles=sourceFact(cached.facts.candles,'candles',{event_ts:T-40,received_ts:T-30});
  cached.facts.orderbook=sourceFact(cached.facts.orderbook,'orderbook',{event_ts:T-30,received_ts:T-20});
  const cachedResult=await preparedFor(cached),cachedRow=cachedResult.p.capsule.causal_availability.source_facts.find(f=>f.fact_id===cached.facts.price.fact_id);
  assert.equal(cachedRow.cache_hit,true);assert.equal(cachedRow.first_available_ms,T-100);

  const after=input();
  after.facts.price=sourceFact(after.facts.price,'price',{event_ts:T-100,received_ts:T-90});
  after.facts.candles=sourceFact(after.facts.candles,'candles',{event_ts:T-40,received_ts:T-30});
  after.facts.orderbook=sourceFact(after.facts.orderbook,'orderbook',{event_ts:T-30,received_ts:T-20});
  after.facts.open_interest=sourceFact(createFact({fact_id:'ARTIFICIAL:open_interest',instrument_id:after.instrument.instrument_id,kind:'open_interest',value:42,
    unit:'USDT',event_ts:T-20,received_ts:T-10,expires_ts:T+90000,source:'ARTIFICIAL_FIXTURE',primary_provider:'ARTIFICIAL',venue:'BINGX',status:'USABLE',origin:'OBSERVED',evidence_ref:'ARTIFICIAL_ONLY'}),
      'open_interest',{event_ts:T-20,received_ts:T+1});
  const afterResult=await preparedFor(after),afterSource=afterResult.p.capsule.causal_availability.source_facts.find(f=>f.fact_id===after.facts.open_interest.fact_id);
  const afterFeature=afterResult.p.capsule.causal_availability.features.find(f=>f.name==='open_interest');
  assert.equal(afterSource.first_available_ms,null);assert.equal(afterSource.availability_status,'UNKNOWN');
  assert.equal(afterSource.availability_reason,'RECEIVED_AFTER_DECISION_CUTOFF');
  assert.equal(afterFeature.first_available_ms,null);assert.equal(afterFeature.availability_status,'UNKNOWN');

  const absent=input();
  absent.facts.price=sourceFact(absent.facts.price,'price',{event_ts:T-100,received_ts:T-90});
  absent.facts.candles=sourceFact(absent.facts.candles,'candles',{event_ts:T-40,received_ts:T-30});
  absent.facts.orderbook=sourceFact(absent.facts.orderbook,'orderbook',{event_ts:T-30,received_ts:T-20});
  absent.facts.funding=sourceFact(createFact({fact_id:'ARTIFICIAL:funding',instrument_id:absent.instrument.instrument_id,kind:'funding',value:null,unit:'RATE_FRACTION',
    event_ts:null,received_ts:T-10,expires_ts:null,source:'ARTIFICIAL_FIXTURE',primary_provider:'ARTIFICIAL',venue:'BINGX',status:'ABSENT',origin:'OBSERVED',evidence_ref:null}),
      'funding',{event_ts:null,received_ts:T-10,status:'ABSENT',value:null,evidence_ref:null,receipt_id:'NO_RECEIPT'});
  const absentResult=await preparedFor(absent),absentSource=absentResult.p.capsule.causal_availability.source_facts.find(f=>f.fact_id===absent.facts.funding.fact_id);
  assert.equal(absentSource.original_received_ts,T-10);assert.equal(absentSource.first_available_ms,null);
  assert.equal(absentSource.availability_status,'UNKNOWN');assert.equal(absentSource.availability_reason,'ORIGINAL_RECEIPT_ID_BINDING_UNPROVEN');

  const fractional=input();
  fractional.facts.price=sourceFact(fractional.facts.price,'price',{event_ts:T-100,received_ts:T-90});
  fractional.facts.candles=sourceFact(fractional.facts.candles,'candles',{event_ts:T-40,received_ts:T-30});
  fractional.facts.orderbook=sourceFact(fractional.facts.orderbook,'orderbook',{event_ts:T-30,received_ts:T-20});
  fractional.facts.open_interest=sourceFact(fractional.facts.price,'open_interest',{event_ts:T-20,received_ts:T-10});
  fractional.facts.open_interest.received_ts=T-9.5;
  const fractionalResult=await preparedFor(fractional),fractionalSource=fractionalResult.p.capsule.causal_availability.source_facts.find(f=>f.fact_id===fractional.facts.open_interest.fact_id);
  assert.equal(fractionalSource.first_available_ms,null);assert.equal(fractionalSource.availability_reason,'ORIGINAL_RECEIVE_CLOCK_NOT_INTEGER');

  const model=bingxModelSnapshotInput();model.snapshot.candidate_receipt.cache_hit=true;
  const modelPrepared=await prepareModelSnapshot(model),modelProjection=modelPrepared.p.capsule.model_level_snapshot;
  assert.equal(modelProjection.first_available_ms,model.snapshot.candidate_receipt.received_ts);
  assert.notEqual(modelProjection.first_available_ms,modelProjection.source_clock.update_time_ms);
  assert.equal(modelProjection.first_available_basis,'ORIGINAL_RECEIPT_RECEIVED_TS');
  assert.equal(modelProjection.receipt.cache_hit,true);assert.equal(modelProjection.semantic_class,'MODEL_INPUT_ONLY;PRICE_TOUCH_IS_NOT_LIQUIDATION_EVENT');
  assert.equal(modelProjection.publishable,false);assert.equal(modelProjection.absolute_magnitude_value,null);assert.equal(modelProjection.absolute_magnitude_unit,null);
  await readFeatureCapsule(modelPrepared.p);

  const huge=Array.from({length:2000},(_,i)=>({price:String(i+1)+'.'+('1'.repeat(70)),currentIntensity:'2'.repeat(80),cumulativeLong:null,cumulativeShort:'4'.repeat(80)}));
  const capped=await prepareModelSnapshot(bingxModelSnapshotInput(huge)),omitted=capped.p.capsule.model_level_snapshot;
  assert.equal(CAPSULE_BOUNDS.bytes,65536);assert.ok(Buffer.byteLength(JSON.stringify(capped.p.capsule))<=CAPSULE_BOUNDS.bytes);
  assert.equal(omitted.status,'CAPTURE_OMITTED_CAP');assert.equal(omitted.points,null);assert.equal(omitted.raw_parsed_json,null);
  assert.equal(omitted.first_available_ms,omitted.receipt.received_ts);
});
