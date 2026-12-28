import assert from 'node:assert/strict';
import {readSavedOutcome} from './candidate/runtime/saved-outcome.mjs';
import {textHash} from './candidate/runtime/text-hash.mjs';
import {plusTenPrice} from './candidate/analytics/math.mjs';

const t0=1798470000000, observed=t0+14400000+1000;
const analysis={ready:true,analysis_ts:t0,run_id:'fixture-run',mode:'AUTO',wave_id:'fixture-wave',
  instrument:{instrument_id:'BINGX:USDT_M:100:BTC-USDT',asset_id:'BTC'},reference_price:100,
  rules_version:'rules-v1',profile_version:'profile-v1',run_purpose:'PRODUCTION',liquidations:{map_mode:'WITHOUT_MAP'}};
const analysis_key='pump:analysis:'+await textHash(JSON.stringify(analysis));
const signal_id='pump:signal:'+analysis.instrument.instrument_id+':'+analysis.wave_id;
const journal_key='pump:journal:'+analysis.instrument.instrument_id+':'+analysis.wave_id;
const origin={instrument_id:analysis.instrument.instrument_id,asset_id:analysis.instrument.asset_id,wave_id:analysis.wave_id,
  signal_id,t0,reference_price:analysis.reference_price,rules_version:analysis.rules_version,
  profile_version:analysis.profile_version,mode:analysis.mode,map_mode:'NO_MAP',evidence_class:'OBSERVED',
  run_purpose:'PRODUCTION',ready:true};
const baseSignal={...origin,origin,instrument:analysis.instrument,analysis_key,map_mode:'WITHOUT_MAP',deadline_ts:t0+14400000};
const journal={frozen_anchor:{immutable:true,analysis_id:analysis_key,analysis_sha256:analysis_key.slice(-64),origin}};
const baseOutcome={signal_id,wave_id:analysis.wave_id,mode:analysis.mode,map_mode:'WITHOUT_MAP',rules_version:analysis.rules_version,
  t0,reference_price:analysis.reference_price,target_price:plusTenPrice(analysis.reference_price),deadline_ts:t0+14400000,
  status:'HIT',hit_ts:t0+60000,hit_interval:null,drawdown_before_hit_pct:null,drawdown_total_pct:null,
  coverage:{complete:true,covered_until_ts:t0+14400000},reasons:[],scenario_outcome:null};
async function revision(signal,outcome,overrides={}){
  const path={first_hit_after_invalidation:{start_ts:t0+300000,end_ts:t0+360000}};
  const scenario={status:'PRICE_SCENARIO_ONLY',price_evidence:{version:'PRICE_SCENARIO_EVIDENCE_V2'}};
  const evidence_sha256=await textHash('synthetic-but-bound-evidence');
  const baseline_sha256=await textHash(JSON.stringify(outcome));
  const details={path,scenario};
  const revision_id=await textHash(JSON.stringify([signal.analysis_key,baseline_sha256,evidence_sha256]));
  return {schema:'PUMP_SETTLED_OUTCOME_PATH_V1',revision_id,analysis_key:signal.analysis_key,signal_id:signal.signal_id,
    baseline_sha256,evidence_sha256,source_receipt_id:'fixture-receipt',baseline_status:outcome.status,
    observed_ts:t0+14400000+500,...details,details_sha256:await textHash(JSON.stringify(details)),...overrides};
}
async function read({outcome=baseOutcome,signalExtra={},now=observed}={}){
  const signal={...structuredClone(baseSignal),...structuredClone(signalExtra)};
  const rows=new Map([[analysis_key,{analysis:structuredClone(analysis),input:{instrument:analysis.instrument,mode:analysis.mode,
    run_id:analysis.run_id,analysis_ts:t0,run_purpose:'PRODUCTION'},evidence_class:'OBSERVED'}],
    [journal_key,structuredClone(journal)],[signal_id,signal],['pump:outcome:'+signal_id,structuredClone(outcome)]]);
  let reads=0;
  const before=JSON.stringify([...rows]);
  const view=await readSavedOutcome({store:{get:async key=>{reads++;return rows.get(key);}},analysis_key,clock:()=>now});
  assert.equal(reads,4,'path reuse must keep the original four reads');
  assert.equal(view.native_PK_reads,4);
  assert.equal(JSON.stringify([...rows]),before,'reader must not mutate persisted rows');
  return view;
}
const base=await read();
assert.equal(base.status,'RESULT');assert.equal(base.outcome.status,'HIT');assert.equal('path_revision' in base,false);
const goodRevision=await revision(baseSignal,baseOutcome);
const attached=await read({signalExtra:{latest_outcome_path:goodRevision}});
assert.equal(attached.status,'RESULT');assert.equal(attached.outcome.status,'HIT');
assert.deepEqual(attached.outcome,base.outcome);assert.deepEqual(attached.path_revision,goodRevision);
const miss={...baseOutcome,status:'MISS',hit_ts:null,coverage:{complete:true,covered_until_ts:t0+14400000},reasons:[]};
const missRevision=await revision(baseSignal,miss);
const missView=await read({outcome:miss,signalExtra:{latest_outcome_path:missRevision}});
assert.equal(missView.status,'RESULT');assert.equal(missView.outcome.status,'MISS');
assert.deepEqual(missView.outcome,miss);assert.deepEqual(missView.path_revision,missRevision);
const unknown={...baseOutcome,status:'UNKNOWN',hit_ts:null,reasons:['INSUFFICIENT_HISTORY_COVERAGE']};
const unknownSignal={...baseSignal,latest_outcome_path:await revision(baseSignal,unknown)};
const unknownView=await read({outcome:unknown,signalExtra:{latest_outcome_path:unknownSignal.latest_outcome_path}});
assert.equal(unknownView.status,'RESULT');assert.equal(unknownView.outcome.status,'UNKNOWN');assert.equal('path_revision' in unknownView,false);
const foreign={...goodRevision,signal_id:'pump:signal:foreign'};
assert.equal('path_revision' in await read({signalExtra:{latest_outcome_path:foreign}}),false);
const tampered={...goodRevision,path:{first_hit_after_invalidation:{start_ts:t0+1,end_ts:t0+2}}};
assert.equal('path_revision' in await read({signalExtra:{latest_outcome_path:tampered}}),false);
const future=await revision(baseSignal,baseOutcome,{observed_ts:observed+1});
assert.equal('path_revision' in await read({signalExtra:{latest_outcome_path:future}}),false);
const oversizedScenario={status:'PRICE_SCENARIO_ONLY',blob:'x'.repeat(17000)};
const oversizedDetails={path:goodRevision.path,scenario:oversizedScenario};
const oversized={...goodRevision,scenario:oversizedScenario,details_sha256:await textHash(JSON.stringify(oversizedDetails))};
assert.equal('path_revision' in await read({signalExtra:{latest_outcome_path:oversized}}),false);
console.log(JSON.stringify({status:'PASS',cases:8,reads_per_case:4,canonical_status_preserved:true,unknown_not_promoted:true,foreign_tamper_future_oversize_rejected:true,rows_unchanged:true}));
