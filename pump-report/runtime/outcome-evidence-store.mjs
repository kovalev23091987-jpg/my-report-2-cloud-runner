import {textHash} from './delivery.mjs';
import {productionRecord} from '../contracts/run-purpose.mjs';
import {plusTenPrice} from '../analytics/math.mjs';
import {readAuditPoint} from './saved-statistics-audit.mjs';
import {SAVED_CAPSULE_AUDIT_BOUNDS} from '../analytics/saved-capsule-audit.mjs';

export const OUTCOME_EVIDENCE_HEAD_KEY='pump:research-evidence-version:v1:head';
export const OUTCOME_EVIDENCE_BATCH_LIMIT=40;
const EVIDENCE='pump:research-evidence-version:v1:evidence:';
const CONFLICT='pump:research-evidence-version:v1:conflict:';
const VERSION='pump:research-evidence-version:v1:version:';
const REVOKED='pump:research-evidence-version:v1:revoked:';
const ROLLBACK='pump:research-evidence-version:v1:rollback:';
const HORIZON_MS=14_400_000,MAX_CHAIN=256;
const MAX_SOURCE_RECORD_BYTES=SAVED_CAPSULE_AUDIT_BOUNDS.read_value_bytes;
const MAX_SOURCE_BATCH_BYTES=SAVED_CAPSULE_AUDIT_BOUNDS.read_bytes;
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=512;
const time=v=>Number.isSafeInteger(v)&&v>0;
const publicationState=p=>p?.state==='SENT'&&/^[1-9][0-9]*$/.test(String(p.message_id??''))&&text(p.receipt_ref)?'SENT':
  ['UNSENT','UNKNOWN'].includes(p?.state)?p.state:'UNKNOWN';
const stable=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const same=(a,b)=>stable(a)===stable(b);
const digest=v=>textHash(stable(v));
const evidenceKey=id=>EVIDENCE+id;
const conflictKey=id=>CONFLICT+id;
const versionKey=id=>VERSION+id;
const revokedKey=id=>REVOKED+id;
const rollbackKey=id=>ROLLBACK+id;

const versionEvidenceRef=x=>({evidence_id:x.evidence_id,record_id:x.record_id,record_sha256:x.record_sha256,
  instrument_id:x.instrument_id,asset_id:x.asset_id,wave_id:x.wave_id,t0:x.t0,deadline_ts:x.deadline_ts,
  outcome_status:x.outcome_status,publication_state:x.publication_state,label_domain:x.label_domain,maturity_ts:x.maturity_ts,
  evidence_class:x.evidence_class,run_purpose:x.run_purpose});

function evidenceFor(row,as_of_ts,clock_proof,payload_sha256){
  if(!productionRecord(row))return {status:'EXCLUDED',reason:'NON_OBSERVED_PRODUCTION_RECORD'};
  const {origin,outcome,record_id,recorded_ts}=row??{};
  if(!text(record_id)||!text(origin?.signal_id)||!text(origin?.wave_id)||!text(origin?.instrument_id)||!text(origin?.asset_id)||
    !time(origin?.t0)||!Number.isFinite(origin?.reference_price)||origin.reference_price<=0||!time(recorded_ts)||!time(as_of_ts))
    throw Error('RESEARCH_OUTCOME_ORIGIN_UNQUALIFIED');
  if(!clock_proof)return {status:'EXCLUDED',reason:'SUMMARY_RECORD_FIRST_AVAILABILITY_NOT_PROVEN'};
  const proofKeys=['schema','record_id','recorded_ts','payload_sha256','state','available_by_ts','basis'].sort().join('|');
  if(Object.keys(clock_proof).sort().join('|')!==proofKeys||clock_proof.schema!=='PUMP_SUMMARY_RECORD_CLOCK_PROOF_V1'||
    clock_proof.record_id!==record_id||clock_proof.recorded_ts!==recorded_ts||clock_proof.payload_sha256!==payload_sha256)
    throw Error('RESEARCH_SUMMARY_RECORD_CLOCK_PROOF_MISMATCH');
  if(clock_proof.state==='PENDING')return {status:'NOT_MATURE',reason:'SUMMARY_RECORD_AVAILABILITY_PROOF_PENDING'};
  if(clock_proof.state!=='COMPLETE'||clock_proof.basis!=='POST_COMMIT_CLOCK_SAMPLE'||!time(clock_proof.available_by_ts)||
    clock_proof.available_by_ts<recorded_ts)throw Error('RESEARCH_SUMMARY_RECORD_CLOCK_PROOF_MISMATCH');
  if(!outcome)return {status:'NOT_MATURE',reason:'OUTCOME_NOT_AVAILABLE'};
  const deadline=origin.t0+HORIZON_MS;
  if(outcome.signal_id!==origin.signal_id||outcome.wave_id!==origin.wave_id||outcome.t0!==origin.t0||
    outcome.reference_price!==origin.reference_price||outcome.deadline_ts!==deadline||outcome.target_price!==plusTenPrice(origin.reference_price)||
    !['HIT','MISS','UNKNOWN'].includes(outcome.status))throw Error('RESEARCH_OUTCOME_BINDING_INVALID');
  if(clock_proof.available_by_ts>as_of_ts||outcome.coverage?.covered_until_ts>as_of_ts)
    return {status:'NOT_MATURE',reason:'RECORD_OR_COVERAGE_NOT_AVAILABLE_AT_AS_OF'};
  if(clock_proof.available_by_ts<deadline||as_of_ts<deadline||!time(outcome.coverage?.covered_until_ts)||outcome.coverage.covered_until_ts<deadline)
    return {status:'NOT_MATURE',reason:'FOUR_HOUR_OUTCOME_NOT_MATURE'};
  if(outcome.status==='HIT'){
    const exact=time(outcome.hit_ts)&&outcome.hit_ts>=origin.t0&&outcome.hit_ts<=deadline;
    const interval=time(outcome.hit_interval?.start_ts)&&time(outcome.hit_interval?.end_ts)&&outcome.hit_interval.start_ts>=origin.t0&&outcome.hit_interval.end_ts>outcome.hit_interval.start_ts&&outcome.hit_interval.end_ts<=deadline;
    if(!exact&&!interval)throw Error('RESEARCH_HIT_PROOF_UNBOUND');
  }
  if(outcome.status==='MISS'&&outcome.coverage?.complete!==true&&!(outcome.coverage?.no_hit_period_covered===true&&outcome.coverage?.no_hit_basis==='ENCLOSING_CLOSED_MINUTE_BARS_ALL_HIGHS_BELOW_TARGET'))
    throw Error('RESEARCH_MISS_COVERAGE_UNBOUND');
  return {status:'MATURE',evidence:{schema:'PUMP_RESEARCH_OUTCOME_EVIDENCE_REF_V1',evidence_id:origin.signal_id,record_id,
    record_sha256:null,instrument_id:origin.instrument_id,asset_id:origin.asset_id,wave_id:origin.wave_id,t0:origin.t0,deadline_ts:deadline,
    outcome_status:outcome.status,publication_state:publicationState(row.publication),label_domain:'PRICE_PLUS_10_PERCENT_WITHIN_4H',evidence_class:origin.evidence_class,run_purpose:origin.run_purpose,
    maturity_ts:clock_proof.available_by_ts,liquidation_label:false,model_fit_performed:false}};
}

function usage(store){
  if(typeof store.usage!=='function')return null;
  const u=store.usage();return u&&['requests','rows_read','rows_written','unknown_ops'].every(k=>Number.isSafeInteger(u[k]))?u:null;
}
function usageDelta(before,after){
  return before&&after?Object.fromEntries(['requests','rows_read','rows_written','unknown_ops'].map(k=>[k,after[k]-before[k]])):null;
}

export function createOutcomeEvidenceStore({store}={}){
  if(!store?.get||!store?.atomic)throw Error('OUTCOME_EVIDENCE_STORE_REQUIRED');
  const ancestorVersion=async(start,id)=>{
    let cursor=start,visited=0;
    while(cursor){
      if(cursor===id)return true;
      if(++visited>MAX_CHAIN)throw Error('RESEARCH_VERSION_CHAIN_BOUND_EXCEEDED');
      const version=await store.get(versionKey(cursor));
      if(!version||version.version_id!==cursor)throw Error('RESEARCH_VERSION_CHAIN_CORRUPT');
      cursor=version.parent_version_id;
    }
    return false;
  };
  const versionSuffixToAncestor=async(start,target)=>{
    const suffix=[];let cursor=start,visited=0;
    while(cursor){
      if(cursor===target)return suffix;
      if(++visited>MAX_CHAIN)throw Error('RESEARCH_VERSION_CHAIN_BOUND_EXCEEDED');
      const version=await store.get(versionKey(cursor));
      if(!version||version.version_id!==cursor)throw Error('RESEARCH_VERSION_CHAIN_CORRUPT');
      suffix.push(cursor);cursor=version.parent_version_id;
    }
    throw Error('RESEARCH_ROLLBACK_TARGET_NOT_ANCESTOR');
  };
  const versionForBatch=async(start,batch_id)=>{
    let cursor=start,visited=0;
    while(cursor){
      if(++visited>MAX_CHAIN)throw Error('RESEARCH_VERSION_CHAIN_BOUND_EXCEEDED');
      const version=await store.get(versionKey(cursor));
      if(!version||version.version_id!==cursor)throw Error('RESEARCH_VERSION_CHAIN_CORRUPT');
      if(version.batch_id===batch_id)return version;
      cursor=version.parent_version_id;
    }
    return null;
  };
  const chainLength=async(start)=>{
    let cursor=start,count=0;
    while(cursor){
      if(++count>MAX_CHAIN)throw Error('RESEARCH_VERSION_CHAIN_BOUND_EXCEEDED');
      const version=await store.get(versionKey(cursor));
      if(!version||version.version_id!==cursor)throw Error('RESEARCH_VERSION_CHAIN_CORRUPT');
      cursor=version.parent_version_id;
    }
    return count;
  };
  async function recordConflict(evidence_id,record_hashes){
    const hashes=[...new Set(record_hashes)].sort(),conflict={schema:'PUMP_RESEARCH_OUTCOME_CONFLICT_V1',evidence_id,record_hashes:hashes};
    const conflict_id=await digest(conflict),ck=conflictKey(evidence_id);
    await store.atomic(ck,current=>{
      const refs=[...new Set([...(current?.record_hashes??[]),...hashes])].sort();
      const ids=[...new Set([...(current?.conflict_ids??[]),conflict_id])].sort();
      return {state:{schema:conflict.schema,evidence_id,record_hashes:refs.slice(0,16),conflict_ids:ids.slice(0,16),
        overflow:refs.length>16||ids.length>16||current?.overflow===true},result:true};
    });
  }
  async function observeRows(rows,{as_of_ts,source_bytes=0,before_usage=null,clock_proofs=new Map()}={}){
    if(!Array.isArray(rows)||rows.length>OUTCOME_EVIDENCE_BATCH_LIMIT||!time(as_of_ts)||!Number.isSafeInteger(source_bytes)||source_bytes<0||source_bytes>MAX_SOURCE_BATCH_BYTES)
      throw Error('RESEARCH_EVIDENCE_BATCH_BOUND_REQUIRED');
    if(!(clock_proofs instanceof Map))throw Error('RESEARCH_EVIDENCE_CLOCK_PROOF_MAP_REQUIRED');
    const before=before_usage??usage(store),validated=[];
    for(const row of rows){
      const payload={origin:row?.origin,publication:row?.publication,outcome:row?.outcome??null};
      const sourceHash=await textHash(JSON.stringify(payload));
      if(row?.record_id!=='pump:summary-record:'+sourceHash)throw Error('RESEARCH_SUMMARY_RECORD_HASH_MISMATCH');
      const result=evidenceFor(row,as_of_ts,clock_proofs.get(row.record_id)??null,sourceHash);
      if(result.status==='MATURE'){
        result.evidence.record_sha256=await textHash(JSON.stringify({schema:'PUMP_RESEARCH_SOURCE_COMMITMENT_V1',record_id:row.record_id,
          recorded_ts:row.recorded_ts,available_by_ts:clock_proofs.get(row.record_id).available_by_ts,payload_sha256:sourceHash}));
        validated.push({status:'MATURE',evidence:result.evidence});
      }else validated.push({status:result.status,reason:result.reason,evidence_id:row?.origin?.signal_id??null,record_id:row?.record_id??null});
    }
    const results=[];
    for(const validation of validated){
      if(validation.status!=='MATURE'){results.push(validation);continue;}
      const item=validation.evidence;
      const key=evidenceKey(item.evidence_id),existing=await store.get(key);
      if(!existing){
        const allocation=await store.atomic(key,current=>current?{state:current,result:same(current,item)?'REPLAY':'RACE_CONFLICT'}:{state:item,result:'CAPTURED'});
        const after=await store.get(key);
        if(after?.record_sha256===item.record_sha256&&allocation==='CAPTURED')results.push({status:'CAPTURED',evidence_id:item.evidence_id,record_id:item.record_id});
        else if(after?.record_sha256===item.record_sha256&&allocation==='REPLAY')results.push({status:'REPLAY',evidence_id:item.evidence_id,record_id:item.record_id});
        else {
          await recordConflict(item.evidence_id,[after?.record_sha256,item.record_sha256].filter(Boolean));
          results.push({status:'CONFLICT',evidence_id:item.evidence_id,record_id:item.record_id});
        }
        continue;
      }
      if(existing.record_sha256===item.record_sha256){results.push({status:'REPLAY',evidence_id:item.evidence_id,record_id:item.record_id});continue;}
      await recordConflict(item.evidence_id,[existing.record_sha256,item.record_sha256]);
      results.push({status:'CONFLICT',evidence_id:item.evidence_id,record_id:item.record_id});
    }
    return {status:results.some(x=>x.status==='CONFLICT')?'CONFLICT_RECORDED':'CAPTURE_COMPLETE',items:results,
      captured:results.filter(x=>x.status==='CAPTURED').length,replays:results.filter(x=>x.status==='REPLAY').length,
      not_mature:results.filter(x=>x.status==='NOT_MATURE').length,excluded:results.filter(x=>x.status==='EXCLUDED').length,
      conflicts:results.filter(x=>x.status==='CONFLICT').length,source_bytes_processed:source_bytes,native_usage_delta:usageDelta(before,usage(store))};
  }
  async function observeBatch(record_ids,{as_of_ts}={}){
    if(!Array.isArray(record_ids)||record_ids.length>OUTCOME_EVIDENCE_BATCH_LIMIT||!time(as_of_ts)||record_ids.some(id=>!text(id)))
      throw Error('RESEARCH_EVIDENCE_BATCH_BOUND_REQUIRED');
    const before=usage(store),rows=[],clock_proofs=new Map();let source_bytes=0,blocked=null;
    for(let index=0;index<record_ids.length;index++){
      const record_id=record_ids[index],remaining=MAX_SOURCE_BATCH_BYTES-source_bytes;
      if(remaining<1){blocked={index,record_id,reason:'AUDIT_POINT_PAGE_BYTES_EXCEEDED'};break;}
      let loaded;
      try{loaded=await readAuditPoint({store,key:record_id,max_bytes:MAX_SOURCE_RECORD_BYTES,max_total_bytes:remaining,with_meta:true,with_clock_proof:true});}
      catch(error){
        if(['AUDIT_POINT_BYTES_EXCEEDED','AUDIT_POINT_PAGE_BYTES_EXCEEDED'].includes(error?.message)){
          blocked={index,record_id,reason:error.message};break;
        }
        throw error;
      }
      if(!loaded||loaded.value?.record_id!==record_id){blocked={index,record_id,reason:'RESEARCH_SUMMARY_RECORD_MISSING_OR_MISMATCHED'};break;}
      source_bytes+=loaded.bytes+(loaded.clock_proof_bytes??0);rows.push(loaded.value);clock_proofs.set(record_id,loaded.clock_proof);
    }
    const result=await observeRows(rows,{as_of_ts,source_bytes,before_usage:before,clock_proofs});
    return {...result,status:blocked?(rows.length?'PARTIAL_SOURCE_BATCH':'SOURCE_RECORD_BLOCKED'):result.status,
      source_scan:{records_read:rows.length,bytes_read:source_bytes,has_more:Boolean(blocked),
        resume_from_index:blocked?.index??null,resume_after_record_id:blocked&&blocked.index>0?record_ids[blocked.index-1]:null,
        blocked_record_id:blocked?.record_id??null,blocked_reason:blocked?.reason??null,
        max_record_bytes:MAX_SOURCE_RECORD_BYTES,max_batch_bytes:MAX_SOURCE_BATCH_BYTES}};
  }
  async function observeJournalRecord(row,{as_of_ts,clock_proof=null}={}){
    if(!row||!text(row.record_id)||!time(as_of_ts))throw Error('RESEARCH_COMMITTED_SUMMARY_RECORD_REQUIRED');
    const source_bytes=new TextEncoder().encode(JSON.stringify(row)).byteLength+(clock_proof?new TextEncoder().encode(JSON.stringify(clock_proof)).byteLength:0);
    if(source_bytes>MAX_SOURCE_RECORD_BYTES)return {status:'SOURCE_BYTES_BLOCKED',items:[{status:'SOURCE_RECORD_BYTES_EXCEEDED',record_id:row.record_id}],
      captured:0,replays:0,not_mature:0,excluded:0,conflicts:0,source_bytes_processed:0,
      source_scan:{mode:'IN_MEMORY_COMMITTED_JOURNAL_WRITE',records_read:0,bytes_processed:source_bytes,has_more:true,resume_from_index:0,resume_after_record_id:null,
        blocked_record_id:row.record_id,blocked_reason:'AUDIT_POINT_BYTES_EXCEEDED',max_record_bytes:MAX_SOURCE_RECORD_BYTES,max_batch_bytes:MAX_SOURCE_BATCH_BYTES},
      native_usage_delta:null};
    return observeRows([row],{as_of_ts,source_bytes,before_usage:usage(store),clock_proofs:new Map([[row.record_id,clock_proof]])});
  }
  async function prepareNextVersion({batch_id,evidence_ids,as_of_ts}={}){
    if(!text(batch_id)||!Array.isArray(evidence_ids)||evidence_ids.length<1||evidence_ids.length>OUTCOME_EVIDENCE_BATCH_LIMIT||!time(as_of_ts))throw Error('RESEARCH_VERSION_BATCH_BOUND_REQUIRED');
    const before=usage(store),ids=[...new Set(evidence_ids)];
    if(ids.length!==evidence_ids.length)throw Error('RESEARCH_VERSION_DUPLICATE_EVIDENCE_ID');
    if(ids.some(id=>!text(id)))throw Error('RESEARCH_VERSION_EVIDENCE_ID_INVALID');
    const evidence=[];
    for(const id of ids){
      if(await store.get(conflictKey(id)))throw Error('RESEARCH_EVIDENCE_CONFLICT_QUARANTINED');
      const row=await store.get(evidenceKey(id));
      if(!row||row.evidence_id!==id||row.schema!=='PUMP_RESEARCH_OUTCOME_EVIDENCE_REF_V1')throw Error('RESEARCH_EVIDENCE_NOT_CAPTURED');
      evidence.push(row);
    }
    if(evidence.some(x=>x.deadline_ts>as_of_ts||x.maturity_ts>as_of_ts))throw Error('RESEARCH_AS_OF_PRECEDES_MATURITY');
    evidence.sort((a,b)=>a.evidence_id.localeCompare(b.evidence_id));
    const batch_sha256=await digest(evidence.map(x=>({evidence_id:x.evidence_id,record_id:x.record_id,record_sha256:x.record_sha256,outcome_status:x.outcome_status})));
    const head=await store.get(OUTCOME_EVIDENCE_HEAD_KEY),parent=head?.version_id??null;
    if(head&&head.schema!=='PUMP_RESEARCH_EVIDENCE_HEAD_V1')throw Error('RESEARCH_ROLLBACK_IN_PROGRESS');
    const prior=await versionForBatch(parent,batch_id);
    if(prior){
      if(prior.batch_sha256!==batch_sha256)throw Error('RESEARCH_BATCH_ID_CONFLICT');
      return {status:'ALREADY_IN_CHAIN',version:prior,native_usage_delta:usageDelta(before,usage(store))};
    }
    if(await chainLength(parent)>=MAX_CHAIN)throw Error('RESEARCH_VERSION_CHAIN_BOUND_EXCEEDED');
    const body={schema:'PUMP_RESEARCH_EVIDENCE_VERSION_V1',parent_version_id:parent,batch_id,batch_sha256,
      evidence_count:evidence.length,evidence_refs:evidence.map(versionEvidenceRef),
      created_ts:Math.max(...evidence.map(x=>x.maturity_ts)),resolved_price_outcomes:evidence.filter(x=>x.outcome_status!=='UNKNOWN').length,
      unknown_price_outcomes:evidence.filter(x=>x.outcome_status==='UNKNOWN').length,liquidation_labels:0,model_fit_performed:false,
      model_update_allowed:false,publishable:false,version_kind:'RESEARCH_EVIDENCE_ONLY'};
    const version_id=await digest(body),version={...body,version_id};
    return {status:'PREPARED',version,native_usage_delta:usageDelta(before,usage(store))};
  }
  async function commitNextVersion(version){
    const before=usage(store);
    if(!version||version.schema!=='PUMP_RESEARCH_EVIDENCE_VERSION_V1'||!text(version.version_id)||!Array.isArray(version.evidence_refs)||version.evidence_refs.length<1||version.evidence_refs.length>OUTCOME_EVIDENCE_BATCH_LIMIT)
      throw Error('RESEARCH_VERSION_CANDIDATE_INVALID');
    const {version_id,...body}=version;
    if(await digest(body)!==version_id)throw Error('RESEARCH_VERSION_HASH_MISMATCH');
    const versionKeys=['schema','parent_version_id','batch_id','batch_sha256','evidence_count','evidence_refs','created_ts','resolved_price_outcomes',
      'unknown_price_outcomes','liquidation_labels','model_fit_performed','model_update_allowed','publishable','version_kind','version_id'];
    if(Object.keys(version).sort().join('|')!==versionKeys.sort().join('|')||!text(version.batch_id)||version.parent_version_id!==null&&!text(version.parent_version_id)||
      version.evidence_count!==version.evidence_refs.length||!time(version.created_ts)||
      version.evidence_refs.some((ref,i)=>!text(ref?.evidence_id)||i>0&&version.evidence_refs[i-1].evidence_id>=ref.evidence_id))
      throw Error('RESEARCH_VERSION_CONTENT_INVALID');
    const expected_batch_sha256=await digest(version.evidence_refs.map(x=>({evidence_id:x.evidence_id,record_id:x.record_id,record_sha256:x.record_sha256,outcome_status:x.outcome_status})));
    const trainable=version.evidence_refs.filter(x=>x.outcome_status!=='UNKNOWN').length;
    const max_maturity=Math.max(...version.evidence_refs.map(x=>x.maturity_ts));
    if(version.batch_sha256!==expected_batch_sha256||version.resolved_price_outcomes!==trainable||version.unknown_price_outcomes!==version.evidence_refs.length-trainable||
      version.created_ts!==max_maturity||version.evidence_refs.some(x=>x.label_domain!=='PRICE_PLUS_10_PERCENT_WITHIN_4H'||!['HIT','MISS','UNKNOWN'].includes(x.outcome_status)||
        !['SENT','UNSENT','UNKNOWN'].includes(x.publication_state)||
        x.evidence_class!=='OBSERVED'||x.run_purpose!=='PRODUCTION'||!time(x.maturity_ts)||!time(x.t0)||x.deadline_ts!==x.t0+HORIZON_MS||
        !text(x.evidence_id)||!text(x.record_id)||!text(x.record_sha256)||!text(x.instrument_id)||!text(x.asset_id)||!text(x.wave_id))||
      version.liquidation_labels!==0||version.model_fit_performed!==false||version.model_update_allowed!==false||version.publishable!==false||version.version_kind!=='RESEARCH_EVIDENCE_ONLY')
      throw Error('RESEARCH_VERSION_CONTENT_INVALID');
    for(const ref of version.evidence_refs){
      if(await store.get(conflictKey(ref.evidence_id)))throw Error('RESEARCH_EVIDENCE_CONFLICT_QUARANTINED');
      const stored=await store.get(evidenceKey(ref.evidence_id));
      if(!stored||!same(versionEvidenceRef(stored),ref))throw Error('RESEARCH_VERSION_EVIDENCE_CHANGED');
    }
    if(version.parent_version_id!==null){const parent=await store.get(versionKey(version.parent_version_id));if(!parent||parent.version_id!==version.parent_version_id)throw Error('RESEARCH_VERSION_PARENT_MISSING');}
    if(await store.get(revokedKey(version_id)))throw Error('RESEARCH_VERSION_REVOKED');
    await store.atomic(versionKey(version_id),current=>{
      if(current&&!same(current,version))throw Error('RESEARCH_VERSION_IMMUTABLE_CONFLICT');
      return {state:current??version,result:true};
    });
    const head=await store.get(OUTCOME_EVIDENCE_HEAD_KEY);
    if(head&&head.schema!=='PUMP_RESEARCH_EVIDENCE_HEAD_V1'&&head.schema!=='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1')throw Error('RESEARCH_VERSION_HEAD_INVALID');
    if(head?.version_id===version_id||await ancestorVersion(head?.version_id??null,version_id))
      return {status:'ALREADY_ACCEPTED',version_id,native_usage_delta:usageDelta(before,usage(store))};
    await store.atomic(OUTCOME_EVIDENCE_HEAD_KEY,current=>{
      if(current?.schema==='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1')throw Error('RESEARCH_ROLLBACK_IN_PROGRESS');
      if(current&&current.schema!=='PUMP_RESEARCH_EVIDENCE_HEAD_V1')throw Error('RESEARCH_VERSION_HEAD_INVALID');
      if((current?.version_id??null)!==version.parent_version_id)throw Error('RESEARCH_VERSION_HEAD_MOVED');
      return {state:{schema:'PUMP_RESEARCH_EVIDENCE_HEAD_V1',version_id,revision:(current?.revision??0)+1},result:true};
    });
    return {status:'ACTIVATED_RESEARCH_VERSION',version_id,native_usage_delta:usageDelta(before,usage(store))};
  }
  async function rollbackTo({target_version_id,expected_current_version_id,rollback_id}={}){
    const before=usage(store);
    if(!text(target_version_id)||!text(expected_current_version_id)||!text(rollback_id))throw Error('RESEARCH_ROLLBACK_BINDING_REQUIRED');
    let head=await store.get(OUTCOME_EVIDENCE_HEAD_KEY);
    if(head?.version_id===target_version_id){
      const event=await store.get(rollbackKey(await digest(rollback_id)));
      const expectedSuffix=await versionSuffixToAncestor(expected_current_version_id,target_version_id);
      const replay=event?.schema==='PUMP_RESEARCH_VERSION_ROLLBACK_V1'&&event.rollback_id===rollback_id&&event.to_version_id===target_version_id&&
        event.from_version_id===expected_current_version_id&&same(event.revoked_version_ids,expectedSuffix);
      return {status:replay?'ALREADY_ROLLED_BACK':'ALREADY_AT_TARGET',version_id:target_version_id,native_usage_delta:usageDelta(before,usage(store))};
    }
    const fenceMatches=head?.schema==='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1'&&head.rollback_id===rollback_id&&
      head.from_version_id===expected_current_version_id&&head.to_version_id===target_version_id;
    if(head?.schema==='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1'&&!fenceMatches)throw Error('RESEARCH_ROLLBACK_IN_PROGRESS');
    if(!fenceMatches){
      if(head?.schema!=='PUMP_RESEARCH_EVIDENCE_HEAD_V1'||head.version_id!==expected_current_version_id)throw Error('RESEARCH_ROLLBACK_HEAD_MOVED');
    }
    const revoked_version_ids=await versionSuffixToAncestor(expected_current_version_id,target_version_id);
    const target=await store.get(versionKey(target_version_id));
    if(!target||target.version_id!==target_version_id)throw Error('RESEARCH_ROLLBACK_TARGET_MISSING');
    const event={schema:'PUMP_RESEARCH_VERSION_ROLLBACK_V1',rollback_id,from_version_id:expected_current_version_id,
      to_version_id:target_version_id,revoked_version_ids};
    const eventKey=rollbackKey(await digest(rollback_id));
    if(!fenceMatches){
      await store.atomic(OUTCOME_EVIDENCE_HEAD_KEY,current=>{
        if(current?.schema==='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1'&&current.rollback_id===rollback_id&&
          current.from_version_id===expected_current_version_id&&current.to_version_id===target_version_id)return {state:current,result:true};
        if(current?.schema!=='PUMP_RESEARCH_EVIDENCE_HEAD_V1'||current.version_id!==expected_current_version_id)throw Error('RESEARCH_ROLLBACK_HEAD_MOVED');
        return {state:{schema:'PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1',from_version_id:expected_current_version_id,
          to_version_id:target_version_id,rollback_id,revision:current.revision??0},result:true};
      });
    }
    await store.atomic(eventKey,current=>{
      if(current&&!same(current,event))throw Error('RESEARCH_ROLLBACK_ID_CONFLICT');
      return {state:current??event,result:true};
    });
    for(const version_id of revoked_version_ids){
      const revoked={schema:'PUMP_RESEARCH_VERSION_REVOKED_V1',version_id,rollback_id,target_version_id};
      await store.atomic(revokedKey(version_id),current=>{
        if(current&&!same(current,revoked))throw Error('RESEARCH_REVOKE_CONFLICT');
        return {state:current??revoked,result:true};
      });
    }
    const completed=await store.atomic(OUTCOME_EVIDENCE_HEAD_KEY,current=>{
      if(current?.schema==='PUMP_RESEARCH_EVIDENCE_HEAD_V1'&&current.version_id===target_version_id)return {state:current,result:'ALREADY'};
      if(current?.schema!=='PUMP_RESEARCH_VERSION_ROLLBACK_FENCE_V1'||current.rollback_id!==rollback_id||
        current.from_version_id!==expected_current_version_id||current.to_version_id!==target_version_id)throw Error('RESEARCH_ROLLBACK_HEAD_MOVED');
      return {state:{schema:'PUMP_RESEARCH_EVIDENCE_HEAD_V1',version_id:target_version_id,revision:(current.revision??0)+1},result:'ROLLED_BACK'};
    });
    return {status:completed==='ALREADY'?'ALREADY_ROLLED_BACK':'ROLLED_BACK',version_id:target_version_id,revoked_version_id:expected_current_version_id,
      retained_version_ids:[target_version_id,expected_current_version_id],native_usage_delta:usageDelta(before,usage(store))};
  }
  return {observeBatch,observeJournalRecord,prepareNextVersion,commitNextVersion,rollbackTo,readHead:()=>store.get(OUTCOME_EVIDENCE_HEAD_KEY),readVersion:id=>store.get(versionKey(id))};
}
