import test from 'node:test';
import assert from 'node:assert/strict';
import {createOutcomeJournal} from '../../runtime/outcome-journal.mjs';
import {MemoryStore} from '../../runtime/store.mjs';
import {textHash} from '../../runtime/delivery.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';
import {T,MINUTE} from '../analytics/fixtures.mjs';

const H=14400000,AGG='pump:materialized-summary:production-v3';
const waveKey=(s)=>'pump:materialized-wave:production-v3:'+JSON.stringify([s.origin.instrument_id,s.origin.wave_id]);
function signal(){
  const origin={instrument_id:'CONTROLLED:LEARNING:I1',asset_id:'CONTROLLED:LEARNING:A1',wave_id:'CONTROLLED:LEARNING:W1',signal_id:'CONTROLLED:LEARNING:S1',t0:T,reference_price:100,rules_version:'CONTROLLED:R1',profile_version:'CONTROLLED:P1',mode:'AUTO',map_mode:'NO_MAP',evidence_class:'OBSERVED',run_purpose:'PRODUCTION',ready:true};
  return {origin,publication:{state:'UNKNOWN',message_id:null,receipt_ref:null}};
}
function hit(s){return {signal_id:s.origin.signal_id,wave_id:s.origin.wave_id,t0:s.origin.t0,reference_price:s.origin.reference_price,
  rules_version:s.origin.rules_version,mode:s.origin.mode,map_mode:'WITHOUT_MAP',target_price:110,deadline_ts:T+H,status:'HIT',hit_ts:T+2*MINUTE,
  hit_interval:null,coverage:{complete:false},reasons:[],drawdown_total_pct:null,drawdown_before_hit_pct:null,hit_after_invalidation:null};}
function journal(store,clock){return createOutcomeJournal({store,clock,profile:START_PROFILE,evidence_class:'OBSERVED'});}

class StopBeforeMaterializedPairStore extends MemoryStore{
  constructor(){super();this.stop_next_fold=false;}
  async atomicPair(keys,change){
    if(this.stop_next_fold&&keys.includes(AGG)&&keys.some(k=>k.startsWith('pump:materialized-wave:production-v3:'))){
      this.stop_next_fold=false;
      throw Error('CONTROLLED_STOP_AFTER_RECEIPT_BEFORE_FOLD');
    }
    return super.atomicPair(keys,change);
  }
}

async function exercise({interrupt}){
  let now=T+MINUTE;const store=new StopBeforeMaterializedPairStore(),s=signal();
  const retainedV2={schema:'TEST_ONLY_RETAINED_V2',revision:7,records:['UNCHANGED']};
  await store.set('pump:materialized-summary:production-v2',retainedV2);
  const first=journal(store,()=>now);
  await first.record(s,null,{defer_heavy:true});
  await first.record(s,null,{defer_heavy:true}); // exact replay: one append-only member
  let view=await journal(store,()=>now).catchUp({max_records:1,maturity_limit:0});
  assert.equal(view.source_cursor,1);
  assert.equal(view.source_records_at_boundary,1);
  const waveBefore=await store.get(waveKey(s));
  assert.equal(waveBefore.event_revision,1);

  now=T+2*MINUTE;
  await journal(store,()=>now).record(s,hit(s),{defer_heavy:true}); // second answer batch
  const headBeforeFold=await store.get('pump:summary-ordered-head:v1');
  assert.equal(headBeforeFold.count,2);
  if(interrupt){
    store.stop_next_fold=true;
    await assert.rejects(journal(store,()=>now).catchUp({max_records:1,maturity_limit:0}),/CONTROLLED_STOP_AFTER_RECEIPT_BEFORE_FOLD/);
    const source=await store.get('pump:summary-ordered-head:v1');
    const pendingId=await store.get('pump:summary-ordered:v1:0000000000000002');
    const row=await store.get(pendingId.id);
    const receipt=await store.get('pump:materialized-record:production-v3:'+row.record_id.slice(-64));
    assert.equal(source.count,2);
    assert.equal((await store.get(AGG)).source_cursor,1);
    assert.equal((await store.get(waveKey(s))).event_revision,1);
    assert.equal(receipt.record_id,row.record_id); // calculated identity is durable; the fold is not yet accepted
  }

  view=await journal(store,()=>now).catchUp({max_records:1,maturity_limit:0}); // fresh instance resumes the same bounded cursor
  assert.equal(view.source_cursor,2);
  assert.equal(view.source_records_at_boundary,2);
  assert.equal((await store.get(waveKey(s))).event_revision,2);
  await journal(store,()=>now).record(s,hit(s),{defer_heavy:true}); // repeated second-batch answer is idempotent
  view=await journal(store,()=>now).catchUp({max_records:1,maturity_limit:0});
  assert.equal(view.source_cursor,2);
  assert.equal(view.source_records_at_boundary,2);

  now=T+H;
  view=await journal(store,()=>now).summary();
  assert.equal(view.status,'CURRENT');
  assert.equal(view.independent_waves,1);
  assert.equal(view.mature_outcomes.hit,1);
  assert.equal(view.mature_outcomes.miss,0);
  assert.equal(view.mature_outcomes.unknown,0);
  assert.equal(view.source_cursor,2);
  const wave=await store.get(waveKey(s)),aggregate=await store.get(AGG);
  assert.equal(wave.event_revision,2);
  assert.equal(aggregate.records_applied,2);
  assert.equal([...store.rows.keys()].filter(k=>k.startsWith('pump:materialized-record:production-v3:')).length,2);
  assert.deepEqual(await store.get('pump:materialized-summary:production-v2'),retainedV2);
  assert.equal((await store.get('pump:summary-ordered-head:v1')).count,2);
  return {digest:await textHash(JSON.stringify({aggregate,wave})),view,aggregate,wave};
}

test('two answer batches, exact replay, stop before atomic fold, restart, and maturity preserve one deterministic accepted wave',async(t)=>{
  const continuous=await exercise({interrupt:false});
  const resumed=await exercise({interrupt:true});
  assert.equal(resumed.digest,continuous.digest);
  assert.deepEqual(resumed.aggregate,continuous.aggregate);
  assert.deepEqual(resumed.wave,continuous.wave);
  assert.equal(resumed.view.independent_waves,1);
  assert.equal(resumed.view.mature_outcomes.hit,1);
  t.diagnostic('resumed_and_continuous_final_sha256='+resumed.digest);
});

test('conflicting origin for an existing wave stops before changing the accepted cursor and wave',async()=>{
  let now=T+MINUTE;const store=new MemoryStore(),s=signal();
  await journal(store,()=>now).record(s,null,{defer_heavy:true});
  await journal(store,()=>now).catchUp({max_records:1,maturity_limit:0});
  const beforeAggregate=await store.get(AGG),beforeWave=await store.get(waveKey(s));
  const conflict={...s,origin:{...s.origin,reference_price:101}};
  await journal(store,()=>now).record(conflict,null,{defer_heavy:true});
  await assert.rejects(journal(store,()=>now).catchUp({max_records:1,maturity_limit:0}),/IMMUTABLE_WAVE_ORIGIN_CONFLICT/);
  assert.deepEqual(await store.get(AGG),beforeAggregate);
  assert.deepEqual(await store.get(waveKey(s)),beforeWave);
});
