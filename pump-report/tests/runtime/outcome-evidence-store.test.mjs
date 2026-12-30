import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {MemoryStore} from '../../runtime/store.mjs';
import {createOutcomeEvidenceStore} from '../../runtime/outcome-evidence-store.mjs';
import {createOutcomeJournal} from '../../runtime/outcome-journal.mjs';
import {readAuditPoint,summaryRecordClockProofKey} from '../../runtime/saved-statistics-audit.mjs';
import {textHash} from '../../runtime/delivery.mjs';
import {plusTenPrice} from '../../analytics/math.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';

const T=1_800_000_000_000,HORIZON=14_400_000;
const evidenceRef=id=>'pump:research-evidence-version:v1:evidence:'+id;
const conflictRef=id=>'pump:research-evidence-version:v1:conflict:'+id;
const versionRef=id=>'pump:research-evidence-version:v1:version:'+id;
const stable=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);

// Every record below is synthetic test material. It exercises provenance gates;
// it is not a provider receipt, production history, or independent label.
async function syntheticSummary(id,{status='HIT',t0=T,recorded_ts=t0+HORIZON}={}){
  const origin={signal_id:'signal:'+id,wave_id:'wave:'+id,instrument_id:'BINGX:USDT_M:synthetic:'+id+'-USDT',
    asset_id:id,t0,reference_price:100,evidence_class:'OBSERVED',run_purpose:'PRODUCTION'};
  const deadline=t0+HORIZON;
  const outcome={signal_id:origin.signal_id,wave_id:origin.wave_id,t0,reference_price:100,target_price:plusTenPrice(100),deadline_ts:deadline,
    status,hit_ts:status==='HIT'?t0+60_000:null,hit_interval:null,
    coverage:{complete:status==='MISS',covered_until_ts:deadline,
      no_hit_period_covered:status==='MISS',no_hit_basis:status==='MISS'?'ENCLOSING_CLOSED_MINUTE_BARS_ALL_HIGHS_BELOW_TARGET':null}};
  const publication={state:'SENT',message_id:'1000',receipt_ref:'synthetic-receipt:'+id,event_id:'synthetic-publication:'+id};
  const payload={origin,publication,outcome};
  const hash=await textHash(JSON.stringify(payload));
  return {record_id:'pump:summary-record:'+hash,recorded_ts,...payload};
}
async function rekeySummary(row){row.record_id='pump:summary-record:'+await textHash(JSON.stringify({origin:row.origin,publication:row.publication,outcome:row.outcome}));return row;}
const batchRows=async ids=>Promise.all(ids.map((id,i)=>syntheticSummary(id,{status:i%2?'MISS':'HIT'})));
async function clockProof(row){return {schema:'PUMP_SUMMARY_RECORD_CLOCK_PROOF_V1',record_id:row.record_id,recorded_ts:row.recorded_ts,
  payload_sha256:await textHash(JSON.stringify({origin:row.origin,publication:row.publication,outcome:row.outcome??null})),state:'COMPLETE',
  available_by_ts:row.recorded_ts,basis:'POST_COMMIT_CLOCK_SAMPLE'};}
async function persistRows(store,rows){for(const row of rows){const proof=await clockProof(row);await store.atomicPair([row.record_id,summaryRecordClockProofKey(row.record_id)],([current,oldProof])=>{
  if(current&&JSON.stringify(current)!==JSON.stringify(row))throw Error('SYNTHETIC_SOURCE_ROW_CONFLICT');
  if(oldProof&&JSON.stringify(oldProof)!==JSON.stringify(proof))throw Error('SYNTHETIC_SOURCE_CLOCK_CONFLICT');
  return {states:[current??row,oldProof??proof],result:true};
});}return rows.map(row=>row.record_id);}

class OneHeadInterruptionStore extends MemoryStore{
  constructor(){super();this.interrupt=false;}
  async atomic(key,change){
    if(this.interrupt&&key==='pump:research-evidence-version:v1:head'){
      this.interrupt=false;
      throw Error('CONTROLLED_STOP_BEFORE_HEAD_ACK');
    }
    return super.atomic(key,change);
  }
}

class PauseAfterRevocationStore extends MemoryStore{
  constructor(){super();this.pause_key=null;this.entered=null;this.release=null;}
  pauseRevocation(key){this.pause_key=key;this.entered=new Promise(resolve=>{this.signalEntered=resolve;});this.release=new Promise(resolve=>{this.signalRelease=resolve;});}
  async atomic(key,change){const result=await super.atomic(key,change);if(key===this.pause_key){this.pause_key=null;this.signalEntered();await this.release;}return result;}
}

class FailAfterRevocationStore extends MemoryStore{
  constructor(){super();this.fail_key=null;}
  async atomic(key,change){const result=await super.atomic(key,change);if(key===this.fail_key){this.fail_key=null;throw Error('CONTROLLED_STOP_AFTER_REVOKE');}return result;}
}

class FailClockProofOnceStore extends MemoryStore{
  constructor(){super();this.fail=true;}
  async atomic(key,change){if(this.fail&&key.startsWith('pump:summary-record-clock:v1:')){this.fail=false;throw Error('CONTROLLED_STOP_BEFORE_CLOCK_PROOF_ACK');}return super.atomic(key,change);}
}

class BarrierClockPairStore extends MemoryStore{
  constructor(){super();this.arrived=0;this.ready=new Promise(resolve=>{this.release=resolve;});}
  async atomicPair(keys,change){const result=await super.atomicPair(keys,change);
    if(keys.some(key=>key.startsWith('pump:summary-record-clock:v1:'))&&result?.clock_proof?.state==='PENDING'){
      if(++this.arrived===2)this.release();await this.ready;
    }
    return result;
  }
}

test('synthetic matured records capture in two bounded batches; exact replays preserve one immutable version per batch',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const firstRows=await batchRows(['A','B']),firstIds=await persistRows(store,firstRows);
  const first=await evidence.observeBatch(firstIds,{as_of_ts:T+HORIZON});
  assert.equal(first.status,'CAPTURE_COMPLETE');
  assert.equal(first.captured,2);
  assert.equal(first.native_usage_delta,null);
  assert.equal((await store.get(evidenceRef('signal:A'))).publication_state,'SENT');
  const replay=await evidence.observeBatch(firstIds,{as_of_ts:T+HORIZON});
  assert.equal(replay.replays,2);
  assert.deepEqual((await store.get(evidenceRef('signal:A'))).liquidation_label,false);
  assert.equal((await store.get(evidenceRef('signal:A'))).model_fit_performed,false);

  await assert.rejects(evidence.prepareNextVersion({batch_id:'too-early',evidence_ids:['signal:A'],as_of_ts:T+HORIZON-1}),/RESEARCH_AS_OF_PRECEDES_MATURITY/);
  const candidate1=await evidence.prepareNextVersion({batch_id:'batch-1',evidence_ids:['signal:B','signal:A'],as_of_ts:T+HORIZON});
  const candidate1Replay=await evidence.prepareNextVersion({batch_id:'batch-1',evidence_ids:['signal:A','signal:B'],as_of_ts:T+HORIZON});
  assert.equal(candidate1.version.version_id,candidate1Replay.version.version_id,'interruption after prepare reproduces the same hash');
  assert.equal((await evidence.commitNextVersion(candidate1.version)).status,'ACTIVATED_RESEARCH_VERSION');
  assert.equal((await evidence.prepareNextVersion({batch_id:'batch-1',evidence_ids:['signal:A','signal:B'],as_of_ts:T+HORIZON})).status,'ALREADY_IN_CHAIN');

  const secondRows=await batchRows(['C']),secondIds=await persistRows(store,secondRows);
  await evidence.observeBatch(secondIds,{as_of_ts:T+HORIZON});
  const candidate2=await evidence.prepareNextVersion({batch_id:'batch-2',evidence_ids:['signal:C'],as_of_ts:T+HORIZON});
  assert.equal(candidate2.version.parent_version_id,candidate1.version.version_id);
  assert.equal((await evidence.commitNextVersion(candidate2.version)).status,'ACTIVATED_RESEARCH_VERSION');
  const head=await evidence.readHead();
  assert.equal(head.version_id,candidate2.version.version_id);
  assert.equal(head.revision,2);
  assert.equal((await store.get(versionRef(candidate1.version.version_id))).version_id,candidate1.version.version_id);
  assert.equal((await store.get(versionRef(candidate2.version.version_id))).version_id,candidate2.version.version_id);
});

test('outcome capture excludes legacy rows without an availability proof and rejects a changed stored timestamp',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const legacy=await syntheticSummary('legacy-clock');await store.set(legacy.record_id,legacy);
  const excluded=await evidence.observeBatch([legacy.record_id],{as_of_ts:T+HORIZON});
  assert.equal(excluded.excluded,1);
  assert.equal(excluded.items[0].reason,'SUMMARY_RECORD_FIRST_AVAILABILITY_NOT_PROVEN');

  const row=await syntheticSummary('changed-clock');await persistRows(store,[row]);
  await store.set(row.record_id,{...row,recorded_ts:row.recorded_ts-1});
  await assert.rejects(evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON}),/RESEARCH_SUMMARY_RECORD_CLOCK_PROOF_MISMATCH/);

  const late=await syntheticSummary('late-proof');await persistRows(store,[late]);
  const lateProof=await store.get(summaryRecordClockProofKey(late.record_id));
  await store.set(summaryRecordClockProofKey(late.record_id),{...lateProof,available_by_ts:T+HORIZON+100});
  const earlyCut=await evidence.observeBatch([late.record_id],{as_of_ts:T+HORIZON+50});
  assert.equal(earlyCut.not_mature,1,'an outcome cannot enter before the post-commit availability upper bound');
  assert.equal(earlyCut.items[0].reason,'RECORD_OR_COVERAGE_NOT_AVAILABLE_AT_AS_OF');
});

test('bounded SQL point read fetches the exact clock companion in the same statement',async()=>{
  const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE pump_report_state_v1(state_key TEXT PRIMARY KEY,value_json TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,updated_ts INTEGER NOT NULL)');
  const row=await syntheticSummary('clock-sql'),proof=await clockProof(row),rowJson=JSON.stringify(row),proofJson=JSON.stringify(proof),
    rowBytes=new TextEncoder().encode(rowJson).byteLength,proofBytes=new TextEncoder().encode(proofJson).byteLength,calls=[];
  const put=db.prepare('INSERT INTO pump_report_state_v1(state_key,value_json,revision,updated_ts) VALUES(?1,?2,0,0)');
  put.run(row.record_id,rowJson);put.run(summaryRecordClockProofKey(row.record_id),proofJson);
  const store={query:async(sql,args)=>{calls.push({sql,args});return {results:db.prepare(sql).all(...args)};}};
  const loaded=await readAuditPoint({store,key:row.record_id,max_bytes:524288,max_total_bytes:rowBytes+proofBytes,with_meta:true,with_clock_proof:true});
  assert.equal(calls.length,1);
  assert.equal(calls[0].args[3],summaryRecordClockProofKey(row.record_id));
  assert.deepEqual(loaded.clock_proof,proof);
  assert.equal(loaded.bytes+loaded.clock_proof_bytes,rowBytes+proofBytes);
  await assert.rejects(readAuditPoint({store,key:row.record_id,max_bytes:524288,max_total_bytes:rowBytes+proofBytes-1,with_meta:true,with_clock_proof:true}),
    /AUDIT_POINT_PAGE_BYTES_EXCEEDED/);
  const bounded= db.prepare(calls[1].sql).all(...calls[1].args)[0];
  assert.equal(bounded.value_json,null,'when the row plus companion would exceed the remaining cap, neither JSON value leaves SQL');
  assert.equal(bounded.clock_proof_json,null);
  await assert.rejects(readAuditPoint({store,key:row.record_id,max_bytes:rowBytes+proofBytes-1,max_total_bytes:2_000_000,with_meta:true,with_clock_proof:true}),
    /AUDIT_POINT_BYTES_EXCEEDED/);
  const recordBounded=db.prepare(calls[2].sql).all(...calls[2].args)[0];
  assert.equal(recordBounded.value_json,null,'the per-record envelope also applies before SQL returns JSON');
  assert.equal(recordBounded.clock_proof_json,null);
  db.close();
});

test('post-commit availability proof resumes after the row is saved but the proof ACK is interrupted',async()=>{
  const store=new FailClockProofOnceStore(),journal=createOutcomeJournal({store,profile:START_PROFILE,clock:()=>T+HORIZON,
    research_evidence_enabled:true,evidence_class:'OBSERVED'}),row=await syntheticSummary('clock-resume');
  await assert.rejects(journal.record(row,row.outcome,{defer_heavy:true}),/CONTROLLED_STOP_BEFORE_CLOCK_PROOF_ACK/);
  const pending=await store.get(summaryRecordClockProofKey(row.record_id));assert.equal(pending.state,'PENDING');
  await journal.record(row,row.outcome,{defer_heavy:true});
  const complete=await store.get(summaryRecordClockProofKey(row.record_id));
  assert.equal(complete.state,'COMPLETE');assert.equal(complete.basis,'POST_COMMIT_CLOCK_SAMPLE');
  assert.equal((await journal.captureResearchEvidenceBatch([row.record_id],{as_of_ts:T+HORIZON})).replays,1);
});

test('concurrent journal replays share the first post-commit availability proof',async()=>{
  const store=new BarrierClockPairStore(),journal=createOutcomeJournal({store,profile:START_PROFILE,clock:()=>T+HORIZON,
    research_evidence_enabled:true,evidence_class:'OBSERVED'}),row=await syntheticSummary('clock-race');
  const ids=await Promise.all([journal.record(row,row.outcome,{defer_heavy:true}),journal.record(row,row.outcome,{defer_heavy:true})]);
  assert.equal(ids[0],ids[1]);
  const proof=await store.get(summaryRecordClockProofKey(ids[0]));
  assert.equal(proof.state,'COMPLETE');assert.equal(proof.basis,'POST_COMMIT_CLOCK_SAMPLE');
});

test('conflicting matured rows are quarantined and cannot enter the next research version',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const original=await syntheticSummary('X',{status:'HIT'}),conflict=await syntheticSummary('X',{status:'MISS'});
  await persistRows(store,[original,conflict]);
  assert.equal((await evidence.observeBatch([original.record_id],{as_of_ts:T+HORIZON})).captured,1);
  const result=await evidence.observeBatch([conflict.record_id],{as_of_ts:T+HORIZON});
  assert.equal(result.status,'CONFLICT_RECORDED');
  assert.equal((await store.get(conflictRef('signal:X'))).record_hashes.length,2);
  await assert.rejects(evidence.prepareNextVersion({batch_id:'blocked',evidence_ids:['signal:X'],as_of_ts:T+HORIZON}),/RESEARCH_EVIDENCE_CONFLICT_QUARANTINED/);
});

test('a stopped head activation resumes from the immutable candidate and replay accepts only one head',async()=>{
  const store=new OneHeadInterruptionStore(),evidence=createOutcomeEvidenceStore({store});
  const rows=await batchRows(['R']),ids=await persistRows(store,rows);await evidence.observeBatch(ids,{as_of_ts:T+HORIZON});
  const prepared=await evidence.prepareNextVersion({batch_id:'resume',evidence_ids:['signal:R'],as_of_ts:T+HORIZON});
  store.interrupt=true;
  await assert.rejects(evidence.commitNextVersion(prepared.version),/CONTROLLED_STOP_BEFORE_HEAD_ACK/);
  assert.equal((await store.get(versionRef(prepared.version.version_id))).version_id,prepared.version.version_id);
  assert.equal(await evidence.readHead(),null,'prepared immutable version does not become active before the head CAS');
  assert.equal((await evidence.commitNextVersion(prepared.version)).status,'ACTIVATED_RESEARCH_VERSION');
  assert.equal((await evidence.readHead()).revision,1);
});

test('rollback preserves the version chain and rejects reactivation of the revoked head',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const rows1=await batchRows(['old']),rows2=await batchRows(['new']),ids1=await persistRows(store,rows1);
  await evidence.observeBatch(ids1,{as_of_ts:T+HORIZON});
  const v1=(await evidence.prepareNextVersion({batch_id:'old',evidence_ids:['signal:old'],as_of_ts:T+HORIZON})).version;
  await evidence.commitNextVersion(v1);
  await persistRows(store,rows2);await evidence.observeBatch(rows2.map(row=>row.record_id),{as_of_ts:T+HORIZON});
  const v2=(await evidence.prepareNextVersion({batch_id:'new',evidence_ids:['signal:new'],as_of_ts:T+HORIZON})).version;
  await evidence.commitNextVersion(v2);
  const rollback=await evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'operator-review-1'});
  assert.equal(rollback.status,'ROLLED_BACK');
  assert.equal((await evidence.readHead()).version_id,v1.version_id);
  assert.equal((await store.get(versionRef(v2.version_id))).version_id,v2.version_id,'rollback keeps immutable history');
  assert.equal((await evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'operator-review-1'})).status,'ALREADY_ROLLED_BACK');
  assert.equal((await evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'different-request'})).status,'ALREADY_AT_TARGET');
  await assert.rejects(evidence.commitNextVersion(v2),/RESEARCH_VERSION_REVOKED/);
});

test('rollback fence blocks a prepared child during the revocation-to-head window',async()=>{
  const store=new PauseAfterRevocationStore(),evidence=createOutcomeEvidenceStore({store});
  const add=async(id,batch)=>{const [row]=await batchRows([id]);await persistRows(store,[row]);await evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON});
    return (await evidence.prepareNextVersion({batch_id:batch,evidence_ids:[row.origin.signal_id],as_of_ts:T+HORIZON})).version;};
  const v1=await add('race-old','race-1');await evidence.commitNextVersion(v1);
  const v2=await add('race-current','race-2');await evidence.commitNextVersion(v2);
  const v3=await add('race-child','race-3');
  store.pauseRevocation('pump:research-evidence-version:v1:revoked:'+v2.version_id);
  const rollback=evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'race-rollback'});
  await store.entered;
  await assert.rejects(evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'competing-rollback'}),/RESEARCH_ROLLBACK_IN_PROGRESS/);
  await assert.rejects(evidence.prepareNextVersion({batch_id:'during-rollback',evidence_ids:v3.evidence_refs.map(ref=>ref.evidence_id),as_of_ts:T+HORIZON}),
    /RESEARCH_ROLLBACK_IN_PROGRESS/);
  await assert.rejects(evidence.commitNextVersion(v3),/RESEARCH_ROLLBACK_IN_PROGRESS/);
  store.signalRelease();
  assert.equal((await rollback).status,'ROLLED_BACK');
  assert.equal((await evidence.readHead()).version_id,v1.version_id);
});

test('rollback resumes with the same id after interruption behind its fence',async()=>{
  const store=new FailAfterRevocationStore(),evidence=createOutcomeEvidenceStore({store});
  const add=async(id,batch)=>{const [row]=await batchRows([id]);await persistRows(store,[row]);await evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON});
    return (await evidence.prepareNextVersion({batch_id:batch,evidence_ids:[row.origin.signal_id],as_of_ts:T+HORIZON})).version;};
  const v1=await add('resume-old','resume-1');await evidence.commitNextVersion(v1);
  const v2=await add('resume-current','resume-2');await evidence.commitNextVersion(v2);
  const rollbackArgs={target_version_id:v1.version_id,expected_current_version_id:v2.version_id,rollback_id:'resume-after-revoke'};
  store.fail_key='pump:research-evidence-version:v1:revoked:'+v2.version_id;
  await assert.rejects(evidence.rollbackTo(rollbackArgs),/CONTROLLED_STOP_AFTER_REVOKE/);
  assert.equal((await evidence.readHead()).schema,'PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1');
  assert.equal((await evidence.rollbackTo(rollbackArgs)).status,'ROLLED_BACK');
  assert.equal((await evidence.readHead()).version_id,v1.version_id);
  assert.equal((await evidence.rollbackTo(rollbackArgs)).status,'ALREADY_ROLLED_BACK');
});

test('rollback to an older ancestor revokes every skipped descendant',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const add=async(id,batch)=>{const [row]=await batchRows([id]);await persistRows(store,[row]);await evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON});
    return (await evidence.prepareNextVersion({batch_id:batch,evidence_ids:[row.origin.signal_id],as_of_ts:T+HORIZON})).version;};
  const v1=await add('suffix-1','suffix-b1');await evidence.commitNextVersion(v1);
  const v2=await add('suffix-2','suffix-b2');await evidence.commitNextVersion(v2);
  const v3=await add('suffix-3','suffix-b3');await evidence.commitNextVersion(v3);
  const rolled=await evidence.rollbackTo({target_version_id:v1.version_id,expected_current_version_id:v3.version_id,rollback_id:'suffix-rollback'});
  assert.equal(rolled.status,'ROLLED_BACK');
  assert.equal((await store.get('pump:research-evidence-version:v1:revoked:'+v2.version_id)).target_version_id,v1.version_id);
  await assert.rejects(evidence.commitNextVersion(v2),/RESEARCH_VERSION_REVOKED/);
  assert.equal((await evidence.readHead()).version_id,v1.version_id);
});

test('journal integration is opt-in and forwards bounded research operations without changing normal summary behavior',async()=>{
  const store=new MemoryStore(),disabled=createOutcomeJournal({store,profile:START_PROFILE,clock:()=>T});
  assert.throws(()=>disabled.captureResearchEvidenceBatch([],{as_of_ts:T}),/RESEARCH_EVIDENCE_NOT_ENABLED/);
  assert.equal((await disabled.summary()).independent_waves,0);
  assert.equal(await store.get('pump:research-evidence-version:v1:head'),null,'default-off journal creates no research version state');
  const offSource=await syntheticSummary('default-off-write'),offRecordId=await disabled.record(offSource,offSource.outcome,{defer_heavy:true});
  assert.equal(await store.get(summaryRecordClockProofKey(offRecordId)),null,'default-off ordinary journal does not add research clock writes');
  const journal=createOutcomeJournal({store,profile:START_PROFILE,clock:()=>T+HORIZON,research_evidence_enabled:true,evidence_class:'OBSERVED'});
  const source=await syntheticSummary('journal');
  await journal.record(source,source.outcome,{defer_heavy:true});
  const capture=await journal.captureResearchEvidenceBatch([source.record_id],{as_of_ts:T+HORIZON});
  assert.equal(capture.replays,1,'the direct batch path reuses the evidence captured from the exact journal write');
  const version=await journal.prepareResearchVersion({batch_id:'journal-v1',evidence_ids:['signal:journal'],as_of_ts:T+HORIZON});
  assert.equal((await journal.commitResearchVersion(version.version)).status,'ACTIVATED_RESEARCH_VERSION');
  assert.equal((await journal.readResearchVersionHead()).version_id,version.version.version_id);
});

test('an incomplete horizon is retained as not mature and an invalid version body is rejected',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const row=await syntheticSummary('young',{recorded_ts:T+HORIZON-1});await persistRows(store,[row]);
  const notMature=await evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON-1});
  assert.equal(notMature.not_mature,1);
  assert.equal(await store.get(evidenceRef('signal:young')),null);
  const future=await syntheticSummary('future',{recorded_ts:T+HORIZON+1});await persistRows(store,[future]);
  assert.equal((await evidence.observeBatch([future.record_id],{as_of_ts:T+HORIZON})).not_mature,1,'future record availability cannot leak into an earlier as-of');
  const delayed=await syntheticSummary('delayed',{recorded_ts:T+HORIZON+100});await persistRows(store,[delayed]);
  assert.equal((await evidence.observeBatch([delayed.record_id],{as_of_ts:T+HORIZON+100})).captured,1);
  await assert.rejects(evidence.prepareNextVersion({batch_id:'as-of-before-record',evidence_ids:['signal:delayed'],as_of_ts:T+HORIZON+99}),/RESEARCH_AS_OF_PRECEDES_MATURITY/);
  const rows=await batchRows(['valid']),ids=await persistRows(store,rows);await evidence.observeBatch(ids,{as_of_ts:T+HORIZON});
  const candidate=(await evidence.prepareNextVersion({batch_id:'good',evidence_ids:['signal:valid'],as_of_ts:T+HORIZON})).version;
  const forged={...candidate,resolved_price_outcomes:99};
  forged.version_id=await textHash(stable(Object.fromEntries(Object.entries(forged).filter(([k])=>k!=='version_id'))));
  await assert.rejects(evidence.commitNextVersion(forged),/RESEARCH_VERSION_CONTENT_INVALID/);
});

test('publication state stays attached to price evidence without implying delivery',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  for(const publication of [{state:'UNSENT'},{state:'UNKNOWN'},{state:'SENT',message_id:'1001',receipt_ref:'receipt:sent'}]){
    const row=await syntheticSummary(publication.state.toLowerCase());row.publication=publication;
    await rekeySummary(row);await persistRows(store,[row]);
    const captured=await evidence.observeBatch([row.record_id],{as_of_ts:T+HORIZON});
    assert.equal(captured.captured,1,'status remains archived for audit');
    const prepared=(await evidence.prepareNextVersion({batch_id:'publication-'+publication.state,evidence_ids:[row.origin.signal_id],as_of_ts:T+HORIZON})).version;
    assert.equal(prepared.evidence_refs[0].publication_state,publication.state);
    if(publication.state==='SENT'){
      const forged={...prepared,evidence_refs:prepared.evidence_refs.map(ref=>({...ref,publication_state:'UNKNOWN'}))};
      forged.batch_sha256=await textHash(stable(forged.evidence_refs.map(ref=>({evidence_id:ref.evidence_id,record_id:ref.record_id,
        record_sha256:ref.record_sha256,outcome_status:ref.outcome_status}))));
      delete forged.version_id;forged.version_id=await textHash(stable(forged));
      await assert.rejects(evidence.commitNextVersion(forged),/RESEARCH_VERSION_EVIDENCE_CHANGED/);
    }
  }
});

test('oversized source records stop at the existing byte caps and preserve an explicit resume position',async()=>{
  const store=new MemoryStore(),evidence=createOutcomeEvidenceStore({store});
  const oversize=await syntheticSummary('over-single');oversize.publication.extra='x'.repeat(525_000);await rekeySummary(oversize);await persistRows(store,[oversize]);
  const single=await evidence.observeBatch([oversize.record_id],{as_of_ts:T+HORIZON});
  assert.equal(single.status,'SOURCE_RECORD_BLOCKED');
  assert.equal(single.source_scan.blocked_reason,'AUDIT_POINT_BYTES_EXCEEDED');
  assert.equal(single.source_scan.resume_after_record_id,null);
  assert.equal(await store.get(evidenceRef('signal:over-single')),null);

  const rows=[];
  for(let i=0;i<5;i++){
    const row=await syntheticSummary('page-'+i);row.publication.extra='y'.repeat(470_000);await rekeySummary(row);rows.push(row);
  }
  await persistRows(store,rows);
  const page=await evidence.observeBatch(rows.map(row=>row.record_id),{as_of_ts:T+HORIZON});
  assert.equal(page.status,'PARTIAL_SOURCE_BATCH');
  assert.equal(page.source_scan.records_read,4);
  assert.equal(page.source_scan.blocked_record_id,rows[4].record_id);
  assert.equal(page.source_scan.resume_after_record_id,rows[3].record_id);
  assert.equal(page.captured,4);
  assert.equal(await store.get(evidenceRef('signal:page-4')),null);
  const resumed=await evidence.observeBatch(rows.slice(page.source_scan.resume_from_index).map(row=>row.record_id),{as_of_ts:T+HORIZON});
  assert.equal(resumed.status,'CAPTURE_COMPLETE');
  assert.equal(resumed.captured,1);
  assert.equal((await store.get(evidenceRef('signal:page-4'))).record_id,rows[4].record_id);
});
