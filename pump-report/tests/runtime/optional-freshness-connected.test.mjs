import test from 'node:test';
import assert from 'node:assert/strict';
import {input,T,instrument} from '../analytics/fixtures.mjs';
import {analyzePump,evaluateOutcome} from '../../analytics/index.mjs';
import {emptyMap} from '../../contracts/index.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {createDelivery} from '../../runtime/delivery.mjs';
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
    assert.deepEqual(events,['OPTIONAL','RECHECK','MAP']);assert.equal(mapCalls,1);assert.equal(sent.length,1);assert.ok(now<lastFreshFacts.orderbook.expires_ts);
    const saved=await store.get('pump:card:'+result.delivery.card_id);assert.equal(saved.text,sent[0].text);assert.equal(saved.receipt.text_hash,saved.text_hash);assert.equal(saved.receipt.message_id,'876');
    const recorded=await store.get(result.analysis_key);assert.equal(recorded.input.facts.price.value,112.1);assert.equal(recorded.input.facts.orderbook.event_ts,lastFreshFacts.orderbook.event_ts);assert.equal(recorded.input.facts.orderbook.expires_ts,lastFreshFacts.orderbook.expires_ts);assert.equal(original.facts.price.value,112,'fixture price was not changed');assert.equal(original.facts.orderbook.event_ts,T,'fixture clocks were not changed');assert.equal(original.facts.orderbook.expires_ts,T+15000);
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
});
