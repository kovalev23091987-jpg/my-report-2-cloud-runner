import test from 'node:test';
import assert from 'node:assert/strict';
import {input,T,instrument,zone} from '../analytics/fixtures.mjs';
import {analyzePump,evaluateOutcome} from '../../analytics/index.mjs';
import {emptyMap} from '../../contracts/index.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {createDelivery,textHash} from '../../runtime/delivery.mjs';
import {createPumpRunner} from '../../runtime/runner.mjs';
import {preparePumpPublication,revalidatePumpCard} from '../../runtime/worker.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';

// Artificial prices and clock only. Exercise the real runner, engine, immutable
// outbox and publication recheck; no provider, native SQL or Telegram IO.
test('map follows optional enrichment and fresh publication preflight',async()=>{
  for(const mapFails of [false,true]){
    let now=T,lastFreshFacts=null,mapCalls=0,guardChecks=0;const original=input(),store=new MemoryStore(),events=[],sent=[];
    const sources={
      async getOverview(){return {observations:[{instrument,facts:{price:structuredClone(original.facts.price)}}]};},
      async getCore(args){
        const facts=structuredClone(original.facts);
        if(args.force_refresh){events.push('RECHECK');now+=2000;facts.price.value+=0.1;for(const key of ['price','orderbook']){facts[key].event_ts=now;facts[key].received_ts=now;facts[key].expires_ts=now+START_PROFILE.freshness_ms[key];}lastFreshFacts={price:facts.price,orderbook:facts.orderbook,candles:facts.candles};return {facts:{price:facts.price,orderbook:facts.orderbook}};}
        return {facts,coverage:{status:'USABLE'}};
      },
      async getLiquidations(args){events.push('MAP');mapCalls++;assert.equal(guardChecks,5,'execution fence was checked immediately before map');const at=now,mandatoryUntil=Math.min(...['price','orderbook','candles'].map(key=>lastFreshFacts[key]?.expires_ts??0));assert.equal(args.reference_price,lastFreshFacts.price.value);assert.equal(args.deadline_ts,Math.min(at+START_PROFILE.liquidation_deadline_ms,at+Math.max(0,Math.floor((mandatoryUntil-at)/2))));now=args.deadline_ts;if(mapFails)throw Object.assign(Error('ARTIFICIAL_TIMEOUT'),{code:'SOURCE_DEADLINE_EXPIRED'});return emptyMap('TIMEOUT','ARTIFICIAL_TIMEOUT');},
      async getOptional(args){events.push('OPTIONAL');assert.equal(args.deadline_ts,T+7500);now=args.deadline_ts;return {facts:{},coverage:{status:'NOT_CHECKED',reason:'SOURCE_DEADLINE_EXPIRED'}};}
    };
    const budget={setMode(){},summary(){throw Error('UNEXPECTED_WHOLE_RUN');}};
    const delivery=createDelivery({store,clock:()=>now,recipient:'ARTIFICIAL',prepare:args=>preparePumpPublication({...args,sources,clock:()=>now}),revalidate:(card,context)=>revalidatePumpCard({card,store,sources,clock:()=>now,prepared_input:context?.prepared_input??null}),send:async payload=>{sent.push(payload);return {ok:true,status:200,body:{ok:true,result:{message_id:876,chat:{id:'ARTIFICIAL'}}}};}});
    const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget,delivery,clock:()=>now});
    const result=await runner.checkInstrument(instrument,{run_id:'ARTIFICIAL_OPTIONAL_BOUND_'+mapFails,mode:'MANUAL',publish:true,assert_execution:async()=>{guardChecks++;}});
    assert.equal(result.analysis.ready,true,JSON.stringify(result.analysis.reasons));assert.equal(result.analysis.reference_price,lastFreshFacts.price.value);assert.equal(result.delivery.state,'SENT');
    assert.equal(result.source_coverage.liquidations.status,'TIMEOUT');
    assert.equal(result.source_coverage.liquidations.request_state,mapFails?'GETTER_ERROR':'GETTER_RETURNED');
    assert.equal(result.source_coverage.liquidations.reason,mapFails?'SOURCE_DEADLINE_EXPIRED':'ARTIFICIAL_TIMEOUT');
    assert.equal(result.source_coverage.liquidations.row_state,'NOT_CHECKED');
    assert.equal(result.source_coverage.liquidations.outcome,'NOT_CHECKED');
    assert.equal(result.source_coverage.liquidations.run_id,'ARTIFICIAL_OPTIONAL_BOUND_'+mapFails);
    assert.equal(result.source_coverage.liquidations.analysis_key,result.analysis_key);
    assert.equal(result.source_coverage.liquidations.instrument_id,instrument.instrument_id);
    assert.match(result.source_coverage.liquidations.row_id,/^[a-f0-9]{64}$/);
    assert.deepEqual(events,['OPTIONAL','RECHECK','MAP']);assert.equal(mapCalls,1);assert.equal(sent.length,1);assert.ok(now<lastFreshFacts.orderbook.expires_ts);
    const saved=await store.get('pump:card:'+result.delivery.card_id);assert.equal(saved.text,sent[0].text);assert.equal(saved.receipt.text_hash,saved.text_hash);assert.equal(saved.receipt.message_id,'876');
    const recorded=await store.get(result.analysis_key);assert.equal(recorded.input.facts.price.value,112.1);assert.equal(recorded.input.facts.orderbook.event_ts,lastFreshFacts.orderbook.event_ts);assert.equal(recorded.input.facts.orderbook.expires_ts,lastFreshFacts.orderbook.expires_ts);assert.equal(original.facts.price.value,112,'fixture price was not changed');assert.equal(original.facts.orderbook.event_ts,T,'fixture clocks were not changed');assert.equal(original.facts.orderbook.expires_ts,T+15000);
    assert.equal(result.source_coverage.liquidations.original_input_sha256,await textHash(JSON.stringify(recorded.input)));
    assert.equal(recorded.input.liquidation_map_diagnostic.state,result.source_coverage.liquidations.request_state);
    assert.equal(recorded.input.liquidation_map_diagnostic.reason,result.source_coverage.liquidations.reason);
    assert.doesNotMatch(sent[0].text,/ARTIFICIAL_TIMEOUT|SOURCE_DEADLINE_EXPIRED/);
  }
});

test('map request is skipped when publication preflight refresh fails',async()=>{
  const sourceInput=input(),analysis=analyzePump(sourceInput);let mapCalls=0;
  await assert.rejects(()=>preparePumpPublication({analysis,input:sourceInput,clock:()=>T,sources:{
    async getCore(){throw Object.assign(Error('ARTIFICIAL_REFRESH_FAILED'),{code:'ARTIFICIAL_REFRESH_FAILED'});},
    async getLiquidations(){mapCalls++;return emptyMap();}
  }}),/ARTIFICIAL_REFRESH_FAILED/);
  assert.equal(mapCalls,0);
});

test('map request is skipped when refreshed price changes the publication plan',async()=>{
  const sourceInput=input(),analysis=analyzePump(sourceInput);let mapCalls=0;
  const changed=structuredClone(sourceInput.facts.price);changed.value*=1.5;
  const result=await preparePumpPublication({analysis,input:sourceInput,clock:()=>T,sources:{
    async getCore(){return {facts:{price:changed,orderbook:sourceInput.facts.orderbook}};},
    async getLiquidations(){mapCalls++;return emptyMap();}
  }});
  assert.equal(result.accepted,false);assert.equal(mapCalls,0);
});

test('map deadline exhaustion is durably recorded without a source request',async()=>{
  const sourceInput=input(),analysis=analyzePump(sourceInput);let mapCalls=0;
  const facts=structuredClone(sourceInput.facts);facts.price.expires_ts=T;facts.orderbook.expires_ts=T;
  const result=await preparePumpPublication({analysis,input:sourceInput,clock:()=>T,sources:{
    async getCore(){return {facts:{price:facts.price,orderbook:facts.orderbook}};},
    async getLiquidations(){mapCalls++;return emptyMap('TIMEOUT','SHOULD_NOT_RUN');}
  }});
  assert.equal(result.accepted,true);assert.equal(mapCalls,0);
  assert.deepEqual(result.input.liquidation_map_diagnostic,{state:'NOT_REQUESTED',stage:'PUBLICATION_PREFLIGHT',reason:'LIQUIDATION_DEADLINE_UNAVAILABLE',response_checked:false,evidence_ref:null});
});

test('publish:false leaves the candidate ready without requesting a map',async()=>{
  const sourceInput=input();let mapCalls=0,now=T;
  const sources={
    async getOverview(){return {observations:[{instrument,facts:{price:sourceInput.facts.price}}]};},
    async getCore(){return {facts:sourceInput.facts,coverage:{status:'USABLE'}};},
    async getOptional(){return {facts:{},coverage:{status:'NOT_CHECKED'}};},
    async getLiquidations(){mapCalls++;return emptyMap('TIMEOUT','ARTIFICIAL_TIMEOUT');}
  };
  const store=new MemoryStore(),delivery=createDelivery({store,clock:()=>now,recipient:'ARTIFICIAL',prepare:args=>preparePumpPublication({...args,sources,clock:()=>now}),revalidate:card=>revalidatePumpCard({card,store,sources,clock:()=>now}),send:async()=>{throw Error('UNEXPECTED_SEND');}});
  const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget:{setMode(){},summary(){return {total:0};}},delivery,clock:()=>now});
  const result=await runner.checkInstrument(instrument,{run_id:'ARTIFICIAL_PUBLISH_FALSE_MAP',mode:'MANUAL',publish:false});
  assert.equal(result.analysis.ready,true);assert.equal(mapCalls,0);
  assert.equal(result.source_coverage.liquidations.row_state,'NOT_CHECKED');
  assert.equal(result.source_coverage.liquidations.reason,'PUBLICATION_DISABLED');
});

async function runCoverageCandidate({run_id,mapResult,store=new MemoryStore(),dispatchFault=null}){
  const now=()=>T,sourceInput=input(),sent=[];let mapCalls=0;
  const sources={
    async getCatalog(){return {instruments:[instrument],coverage:{status:'USABLE'}};},
    async getOverview(){return {observations:[{instrument,facts:{price:sourceInput.facts.price}}]};},
    async getCore(){return {facts:sourceInput.facts,coverage:{status:'USABLE'}};},
    async getOptional(){return {facts:{},coverage:{status:'NOT_CHECKED'}};},
    async getLiquidations(){mapCalls++;if(mapResult instanceof Error)throw mapResult;return structuredClone(mapResult);}
  };
  const delivery=createDelivery({store,clock:now,recipient:'ARTIFICIAL',prepare:args=>preparePumpPublication({...args,sources,clock:now}),
    revalidate:(card,context)=>revalidatePumpCard({card,store,sources,clock:now,prepared_input:context?.prepared_input??null}),
    send:async payload=>{sent.push(payload);if(dispatchFault==='AFTER_POSSIBLE_SEND')throw Error('ARTIFICIAL_ACK_LOST');return {ok:true,status:200,body:{ok:true,result:{message_id:876,chat:{id:'ARTIFICIAL'}}}};}});
  if(dispatchFault==='BEFORE_SEND'||dispatchFault==='AFTER_POSSIBLE_SEND'){
    const actual=delivery.dispatch.bind(delivery);let thrown=false;
    delivery.dispatch=async(...args)=>{
      if(thrown)return actual(...args);
      thrown=true;
      if(dispatchFault==='BEFORE_SEND')throw Object.assign(Error('ARTIFICIAL_PRE_SEND_FAILURE'),{code:'ARTIFICIAL_PRE_SEND_FAILURE',send_attempted:false});
      await actual(...args);
      throw Object.assign(Error('ARTIFICIAL_POST_SEND_FAILURE'),{code:'ARTIFICIAL_POST_SEND_FAILURE',send_attempted:true});
    };
  }
  const budget={setMode(){},summary(){return {total:0,mode:'MANUAL',lanes:{hot:0,statistics:0},limits:{http_per_run:164,lanes:{hot:164},manual_http_run_reserve:3}};}};
  const runner=createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget,delivery,clock:now});
  const result=await runner.execute({mode:'MANUAL',symbol:instrument.native_symbol,run_id,request_id:'SYNTHETIC_REQUEST_'+run_id,publish:true});
  return {result,saved:await store.get('pump:run:'+run_id),store,delivery,mapCalls,sent};
}

test('dispatch readback exception keeps candidate map coverage and never resends',async()=>{
  const base=new MemoryStore();
  const store=new Proxy(base,{get(target,key){
    if(key==='get')return async stateKey=>{
      const value=await target.get(stateKey);
      if(stateKey.startsWith('pump:card:')&&value?.state==='SENT')throw Object.assign(Error('ARTIFICIAL_CARD_READBACK_UNAVAILABLE'),{code:'ARTIFICIAL_CARD_READBACK_UNAVAILABLE'});
      return value;
    };
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  const checkedMap={status:'ABSENT',reason:'SYNTHETIC_SOURCE_NO_MAP',zones:[],checked_sources:['BINGX'],coverage:{response_checked:true,
    evidence_ref:'SYNTHETIC_DISPATCH_EXCEPTION_MAP',source_ts:T-1000,event_ts:T-1000,received_ts:T,expires_ts:T+60000}};
  const run=await runCoverageCandidate({run_id:'SYNTHETIC_DISPATCH_EXCEPTION_COVERAGE',mapResult:checkedMap,store});
  const answer=run.saved.manual[0].result,row=answer.source_coverage.liquidations;
  assert.equal(run.sent.length,1,'the only HTTP send happened before the receipt readback failed');
  assert.equal(answer.delivery.state,'UNKNOWN');assert.equal(answer.delivery.reason,'DELIVERY_DISPATCH_EXCEPTION');
  assert.equal(answer.bookkeeping_error,'ARTIFICIAL_CARD_READBACK_UNAVAILABLE');
  assert.equal(row.row_state,'CHECKED');assert.equal(row.outcome,'NO_USABLE_ZONE');assert.equal(row.status,'ABSENT');
  assert.equal(row.reason,'SYNTHETIC_SOURCE_NO_MAP');assert.equal(row.evidence_ref,'SYNTHETIC_DISPATCH_EXCEPTION_MAP');
  assert.equal(row.analysis_key,answer.analysis_key);
  const original=await base.get(row.analysis_key);
  assert.equal(row.original_input_sha256,await textHash(JSON.stringify(original.input)));
  const card=await base.get('pump:card:'+answer.delivery.card_id);assert.equal(card.state,'SENT');
  await run.delivery.drain();
  assert.equal(run.sent.length,1,'the terminal card is not sent again after the exception');
});

test('dispatch exceptions before and after the send marker stay distinct and preserve the map row',async()=>{
  const mapResult={status:'ABSENT',reason:'SYNTHETIC_SOURCE_NO_MAP',zones:[],checked_sources:['BINGX'],coverage:{response_checked:true,
    evidence_ref:'SYNTHETIC_DISPATCH_FAULT_MAP',source_ts:T-1000,event_ts:T-1000,received_ts:T,expires_ts:T+60000}};
  const before=await runCoverageCandidate({run_id:'SYNTHETIC_DISPATCH_BEFORE_SEND',mapResult,dispatchFault:'BEFORE_SEND'});
  const beforeAnswer=before.saved.manual[0].result;
  assert.equal(before.sent.length,1,'drain makes one first send after the injected pre-send failure');
  assert.equal(beforeAnswer.delivery.state,'SENT');assert.equal(beforeAnswer.delivery.receipt_readback,true);
  assert.equal(beforeAnswer.source_coverage.liquidations.outcome,'NO_USABLE_ZONE');
  assert.equal(before.saved.status,'COMPLETE');

  const after=await runCoverageCandidate({run_id:'SYNTHETIC_DISPATCH_AFTER_SEND',mapResult,dispatchFault:'AFTER_POSSIBLE_SEND'});
  const afterAnswer=after.saved.manual[0].result;
  assert.equal(after.sent.length,1,'the possible send is not repeated by drain');
  assert.equal(afterAnswer.delivery.state,'UNKNOWN');assert.equal(afterAnswer.delivery.reason,'DELIVERY_DISPATCH_EXCEPTION');
  assert.equal(afterAnswer.source_coverage.liquidations.outcome,'NO_USABLE_ZONE');
  assert.equal(after.saved.status,'INCOMPLETE');
  const afterCard=await after.store.get('pump:card:'+afterAnswer.delivery.card_id);
  assert.equal(afterCard.state,'UNKNOWN');assert.equal(afterCard.message_id,null);assert.equal(Object.hasOwn(afterCard,'receipt'),false);
});

test('final run retains exact per-candidate map row for checked empty, no-route and identity-error outcomes',async()=>{
  const checked={status:'ABSENT',reason:'SOURCE_REPORTS_NO_MAP',zones:[],checked_sources:['BINGX'],coverage:{response_checked:true,
    evidence_ref:'SYNTHETIC_EMPTY_MAP_RECEIPT',source_ts:T-1000,event_ts:T-1000,received_ts:T,expires_ts:T+60000}};
  const a=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_A',mapResult:checked});
  const b=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_A',mapResult:checked});
  const row=a.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(a.mapCalls,1);assert.equal(a.sent.length,1);assert.equal(a.saved.status,'COMPLETE');
  assert.equal(row.row_state,'CHECKED');assert.equal(row.outcome,'NO_USABLE_ZONE');assert.equal(row.status,'ABSENT');
  assert.equal(row.run_id,'SYNTHETIC_COVERAGE_A');assert.equal(row.instrument_id,instrument.instrument_id);
  assert.equal(row.evidence_ref,'SYNTHETIC_EMPTY_MAP_RECEIPT');assert.deepEqual(row.checked_sources,['BINGX']);
  assert.deepEqual(row.source_clocks,{source_ts:T-1000,event_ts:T-1000,received_ts:T,expires_ts:T+60000,source_update_time_ms:null});
  assert.equal(row.usable_zone_count,0);assert.equal(row.selected_zone_count,0);
  assert.equal(row.original_input_sha256,await textHash(JSON.stringify((await a.store.get(row.analysis_key)).input)));
  assert.equal(row.row_id,b.saved.manual[0].result.source_coverage.liquidations.row_id,'same exact run and original are idempotently identified');
  assert.doesNotMatch(a.sent[0].text,/SOURCE_REPORTS_NO_MAP/);

  const otherRun=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_B',mapResult:checked});
  assert.notEqual(row.row_id,otherRun.saved.manual[0].result.source_coverage.liquidations.row_id,'different runs stay separate');

  const noRoute=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_NO_ROUTE',mapResult:{status:'NOT_CHECKED',reason:'NO_VERIFIED_LIQUIDATION_ROUTE',zones:[],checked_sources:[]}});
  const noRouteRow=noRoute.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(noRouteRow.row_state,'NOT_CHECKED');assert.equal(noRouteRow.outcome,'NOT_CHECKED');
  assert.equal(noRouteRow.reason,'NO_VERIFIED_LIQUIDATION_ROUTE');assert.equal(noRouteRow.status,'NOT_CHECKED');
  assert.notEqual(noRouteRow.status,'UNSUPPORTED');assert.equal(noRouteRow.response_received,false);assert.deepEqual(noRouteRow.receipts,[]);

  const pending=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_REQUEST_PENDING',mapResult:{status:'NOT_CHECKED',reason:'ARTIFICIAL_RESPONSE_PENDING',
    checked_sources:['BINGX'],receipts:[{receipt_id:'SYNTHETIC_STARTED_NO_RESPONSE',request_started_ts:T-20,received_ts:null,http_status:null,body_bytes:null,cache_hit:false}]}});
  const pendingRow=pending.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(pendingRow.response_received,false);assert.equal(pendingRow.response_checked,false);
  assert.equal(pendingRow.evidence_ref,'SYNTHETIC_STARTED_NO_RESPONSE');assert.equal(pendingRow.receipts.length,1);

  const http403=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_403',mapResult:{status:'NOT_CHECKED',reason:'BINGX_HTTP_403_FORBIDDEN',
    checked_sources:['BINGX'],receipts:[{receipt_id:'SYNTHETIC_403_RECEIPT',request_started_ts:T-20,received_ts:T,http_status:403,body_bytes:91,cache_hit:false,secret:'NEVER_COPY'}]}});
  const http403Row=http403.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(http403Row.row_state,'NOT_CHECKED');assert.equal(http403Row.reason,'BINGX_HTTP_403_FORBIDDEN');
  assert.equal(http403Row.response_received,true);assert.equal(http403Row.response_checked,false);
  assert.equal(http403Row.evidence_ref,'SYNTHETIC_403_RECEIPT');
  assert.deepEqual(http403Row.receipts,[{receipt_id:'SYNTHETIC_403_RECEIPT',request_started_ts:T-20,received_ts:T,http_status:403,body_bytes:91,cache_hit:false}]);
  assert.doesNotMatch(http403.sent[0].text,/BINGX_HTTP_403_FORBIDDEN/);

  const identity=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_IDENTITY',mapResult:Object.assign(Error('ARTIFICIAL_IDENTITY_REJECTION'),{code:'LIQUIDATION_ASSET_MAPPING_UNQUALIFIED'})});
  const identityRow=identity.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(identityRow.row_state,'NOT_CHECKED');assert.equal(identityRow.reason,'LIQUIDATION_ASSET_MAPPING_UNQUALIFIED');
  assert.equal(identityRow.response_received,false);assert.equal(identityRow.response_checked,false);
  assert.doesNotMatch(identity.sent[0].text,/LIQUIDATION_ASSET_MAPPING_UNQUALIFIED/);

  const thrown=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_THROWN_HTTP',mapResult:Object.assign(Error('ARTIFICIAL_HTTP_403'),{
    code:'BINGX_HTTP_403_FORBIDDEN',receipt_id:'SYNTHETIC_THROWN_RECEIPT',request_started_ts:T-21,received_ts:T,
    status:403,body_bytes:92,cache_hit:false})});
  const thrownRow=thrown.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(thrownRow.response_received,true);assert.equal(thrownRow.response_checked,false);
  assert.equal(thrownRow.evidence_ref,'SYNTHETIC_THROWN_RECEIPT');
  assert.deepEqual(thrownRow.receipts,[{receipt_id:'SYNTHETIC_THROWN_RECEIPT',request_started_ts:T-21,received_ts:T,
    http_status:403,body_bytes:92,cache_hit:false}]);

  const omittedMap={status:'USABLE',reason:null,checked_sources:['BINGX'],coverage:{response_checked:true,
    evidence_ref:'SYNTHETIC_OMITTED_RECEIPT',source_ts:T,event_ts:T,received_ts:T,expires_ts:T+10000},
    zones:[zone('SYNTHETIC_OMITTED_ZONE',130,131,{asset_id:instrument.asset_id,venue:'BINGX',market_id:instrument.instrument_id,
      source:'BINGX_MODEL',primary_provider:'BINGX',model_id:'SYNTHETIC_MODEL',model_version:'1',event_ts:T,received_ts:T,
      expires_ts:T+10000,price_currency:'USDT'})]};
  const omitted=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_OMITTED',mapResult:omittedMap});
  const omittedRow=omitted.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(omittedRow.row_state,'CHECKED');assert.equal(omittedRow.outcome,'OMITTED_AFTER_REQUEST');
  assert.equal(omittedRow.source_map_status,'USABLE');assert.equal(omittedRow.usable_zone_count,1);
  assert.equal(omittedRow.selected_zone_count,1);assert.equal(omittedRow.evidence_ref,'SYNTHETIC_OMITTED_RECEIPT');
  assert.equal(omitted.saved.manual[0].result.analysis.liquidations.map_mode,'WITHOUT_MAP');

  const conflict=await runCoverageCandidate({run_id:'SYNTHETIC_COVERAGE_RECEIPT_CONFLICT',mapResult:{status:'ABSENT',
    reason:'SOURCE_REPORTS_NO_MAP',zones:[],checked_sources:['BINGX'],coverage:{response_checked:true},
    receipts:[{receipt_id:'SYNTHETIC_CONFLICT_RECEIPT',request_started_ts:T-20,received_ts:T,http_status:200,body_bytes:500,cache_hit:false}],
    candidate_receipt:{receipt_id:'SYNTHETIC_CONFLICT_RECEIPT',request_started_ts:T-20,received_ts:T+1,http_status:200,body_bytes:500,cache_hit:false}}});
  const conflictRow=conflict.saved.manual[0].result.source_coverage.liquidations;
  assert.equal(conflictRow.receipt_id_conflict,true);assert.equal(conflictRow.receipts.length,2);
});
