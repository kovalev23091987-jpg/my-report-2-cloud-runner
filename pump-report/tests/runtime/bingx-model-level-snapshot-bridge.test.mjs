import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePumpPublication} from '../../runtime/worker.mjs';
import {createPumpRunner} from '../../runtime/runner.mjs';
import {createRetainedCapsuleWriter} from '../../runtime/retained-capsules.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {analyzePump,evaluateOutcome} from '../../analytics/index.mjs';
import {capsuleDigest,featureCapsuleKey,readFeatureCapsule} from '../../analytics/feature-capsule.mjs';
import {input,instrument,T} from '../analytics/fixtures.mjs';

const implementation_sha256='a'.repeat(64);
const rawBasis='BROKER_PARSED_JSON_PAYLOAD; EXACT_WIRE_BYTES_NOT_EXPOSED_BY_CURRENT_BROKER';

function modelSnapshot({invalidClock=false,invalidReceipt=false,extraPoints=[]}={}){
  const receipt={receipt_id:'ARTIFICIAL_BINGX_MODEL_RECEIPT',request_started_ts:invalidReceipt?null:T+900,received_ts:T+1000,
    http_status:invalidReceipt?null:200,body_bytes:420,cache_hit:false};
  const points=[
    {price:'110',currentIntensity:'7.25',cumulativeLong:'10',cumulativeShort:null},
    {price:'112',currentIntensity:'1',cumulativeLong:'0',cumulativeShort:'0'},
    {price:'120',currentIntensity:'18.5',cumulativeLong:null,cumulativeShort:'8.5'},
    ...extraPoints
  ];
  const raw={symbol:instrument.native_symbol,currentPrice:'112',updateTime:invalidClock?null:T,refreshSeconds:60,
    intensityUnit:'modelIntensity',points:structuredClone(points)};
  return {schema:'BINGX_MODEL_LIQUIDATION_LEVELS_CAPTURE_V1',status:'CAPTURED_UNQUALIFIED',
    reason:'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE',instrument_id:instrument.instrument_id,asset_id:instrument.asset_id,
    symbol:instrument.native_symbol,venue:'BINGX',basis_type:'EXTERNAL_MODEL',model_intensity_unit:'modelIntensity',
    source_current_price:'112',absolute_magnitude_value:null,absolute_magnitude_unit:null,publishable:false,
    candidate_receipt:receipt,source_clock:{update_time_raw:invalidClock?null:T,update_time_ms:invalidClock?null:T,
      received_ts:T+1000,age_ms_at_receive:invalidClock?null:1000,refresh_seconds_raw:60,refresh_window_ms:60000,
      inside_source_refresh_window:invalidClock?null:true},points,point_count:points.length,receipts:[receipt],
    raw:{liquidation_levels:raw},raw_basis:rawBasis};
}

async function runBridge({snapshot=modelSnapshot(),run_id='ARTIFICIAL_BINGX_MODEL_BRIDGE'}={}){
  const original=input();original.run_id=run_id;original.run_purpose='ACCEPTANCE_TEST';
  let now=T+2000,mapCalls=0,sendCalls=0;
  const store=new MemoryStore();
  const freshFacts=structuredClone(original.facts);
  for(const key of ['price','orderbook']){
    freshFacts[key].event_ts=now;freshFacts[key].received_ts=now;freshFacts[key].expires_ts=now+30000;
  }
  const sources={
    async getOverview(){return {observations:[{instrument,facts:{price:structuredClone(original.facts.price)}}],coverage:{status:'USABLE'}};},
    async getDayGrowth(){return {facts:{},coverage:{status:'NOT_CHECKED'}};},
    async getCore(args){return {facts:args.force_refresh?{price:structuredClone(freshFacts.price),orderbook:structuredClone(freshFacts.orderbook)}:structuredClone(original.facts),coverage:{status:'USABLE'}};},
    async getOptional(){return {facts:{},coverage:{status:'NOT_CHECKED'}};},
    async getLiquidations(){mapCalls++;return structuredClone(snapshot);}
  };
  const delivery={
    preparePublication:args=>preparePumpPublication({...args,sources,clock:()=>now}),
    async enqueue(analysis){assert.deepEqual(analysis.liquidations.zones_up,[]);assert.deepEqual(analysis.liquidations.zones_down,[]);return {card_id:'ARTIFICIAL_MODEL_CARD'};},
    async dispatch(){sendCalls++;return {state:'SENT',card_id:'ARTIFICIAL_MODEL_CARD'};}
  };
  const retained_features=createRetainedCapsuleWriter({store,implementation_sha256,evidence_class:'ARTIFICIAL'});
  const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget:{setMode(){}},delivery,
    clock:()=>now,evidence_class:'ARTIFICIAL',run_purpose:'ACCEPTANCE_TEST',retained_features});
  const result=await runner.checkInstrument(instrument,{run_id,mode:'MANUAL',publish:true});
  return {result,store,mapCalls,sendCalls};
}

test('model-only BingX response is retained privately and never enters liquidation zones or map coverage',async()=>{
  const {result,store,mapCalls,sendCalls}=await runBridge();
  assert.equal(result.analysis.ready,true);assert.equal(result.delivery.state,'SENT');
  assert.equal(mapCalls,1);assert.equal(sendCalls,1);
  assert.equal(result.analysis.liquidations.map_mode,'WITHOUT_MAP');
  assert.deepEqual(result.analysis.liquidations.zones_up,[]);assert.deepEqual(result.analysis.liquidations.zones_down,[]);
  assert.equal(result.source_coverage.liquidations.row_state,'NOT_CHECKED');
  assert.equal(result.source_coverage.liquidations.outcome,'NOT_CHECKED');
  assert.equal(result.source_coverage.liquidations.response_received,true);
  assert.equal(result.source_coverage.liquidations.response_checked,false);
  assert.equal(result.source_coverage.liquidations.source_clocks.received_ts,T+1000);
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.response_received,true);
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.state,'CAPTURED_UNQUALIFIED');
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.unit,'modelIntensity');
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.publishable,false);
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.absolute_magnitude_value,null);
  const saved=await store.get(result.analysis_key);
  assert.equal(saved.input.liquidations.status,'NOT_CHECKED');
  assert.equal(saved.input.liquidation_map_diagnostic.response_checked,false);
  assert.equal(saved.input.model_level_snapshot,undefined);
  assert.equal(saved.model_level_snapshot.state,'CAPTURED');
  assert.equal(saved.model_level_snapshot.source.candidate_receipt.receipt_id,'ARTIFICIAL_BINGX_MODEL_RECEIPT');
  const capsuleKey=featureCapsuleKey(await capsuleDigest(saved.analysis)),retained=await store.get(capsuleKey);
  const view=await readFeatureCapsule(retained);
  assert.equal(view.model_level_snapshot.status,'CAPTURED');
  assert.equal(view.model_level_snapshot.unit,'modelIntensity');
  assert.equal(view.model_level_snapshot.publishable,false);
  assert.equal(view.model_level_snapshot.absolute_magnitude_value,null);
  assert.equal(view.model_level_snapshot.receipt.receipt_id,'ARTIFICIAL_BINGX_MODEL_RECEIPT');
});

test('optional model snapshot with unusable source clock is preserved as private original but omitted from feature learning',async()=>{
  const {result,store,mapCalls,sendCalls}=await runBridge({snapshot:modelSnapshot({invalidClock:true}),run_id:'ARTIFICIAL_BINGX_MODEL_BAD_CLOCK'});
  assert.equal(result.analysis.ready,true);assert.equal(result.delivery.state,'SENT');
  assert.equal(mapCalls,1);assert.equal(sendCalls,1);
  assert.equal(result.analysis.liquidations.map_mode,'WITHOUT_MAP');
  const saved=await store.get(result.analysis_key);
  assert.equal(saved.model_level_snapshot.state,'CAPTURED');
  assert.equal(saved.model_level_snapshot.source.source_clock.update_time_ms,null);
  const retained=await store.get(featureCapsuleKey(await capsuleDigest(saved.analysis)));
  const view=await readFeatureCapsule(retained);
  assert.equal(view.model_level_snapshot,undefined);
});

test('model capture without a complete HTTP receipt does not claim that a response was received',async()=>{
  const {result,store,mapCalls,sendCalls}=await runBridge({snapshot:modelSnapshot({invalidReceipt:true}),run_id:'ARTIFICIAL_BINGX_MODEL_BAD_RECEIPT'});
  assert.equal(result.analysis.ready,true);assert.equal(result.delivery.state,'SENT');
  assert.equal(mapCalls,1);assert.equal(sendCalls,1);
  assert.equal(result.source_coverage.liquidations.response_received,false);
  assert.equal(result.source_coverage.liquidations.response_checked,false);
  assert.equal(result.source_coverage.liquidations.evidence_ref,null);
  assert.equal(result.source_coverage.liquidations.model_level_snapshot.response_received,false);
  const saved=await store.get(result.analysis_key);
  assert.equal(saved.model_level_snapshot.state,'CAPTURED');
  const retained=await store.get(featureCapsuleKey(await capsuleDigest(saved.analysis)));
  const view=await readFeatureCapsule(retained);
  assert.equal(view.model_level_snapshot,undefined);
});

test('model receipt received after the final signal timestamp is omitted without blocking the ordinary signal',async()=>{
  const future=modelSnapshot();
  future.candidate_receipt.received_ts=T+2500;
  future.source_clock.received_ts=T+2500;
  future.source_clock.age_ms_at_receive=2500;
  const {result,store,mapCalls,sendCalls}=await runBridge({snapshot:future,run_id:'ARTIFICIAL_BINGX_MODEL_FUTURE_RECEIPT'});
  assert.equal(result.analysis.ready,true);assert.equal(result.delivery.state,'SENT');
  assert.equal(mapCalls,1);assert.equal(sendCalls,1);
  assert.equal(result.source_coverage.liquidations.response_received,true);
  assert.equal(result.source_coverage.liquidations.response_checked,false);
  const saved=await store.get(result.analysis_key);
  assert.equal(saved.model_level_snapshot.state,'CAPTURED');
  assert.equal(saved.model_level_snapshot.source.candidate_receipt.received_ts,T+2500);
  const retained=await store.get(featureCapsuleKey(await capsuleDigest(saved.analysis)));
  const view=await readFeatureCapsule(retained);
  assert.equal(view.model_level_snapshot,undefined);
});
