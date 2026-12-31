import {createHash} from 'node:crypto';

export const LIQUIDATION_EVENT_LABEL_AUDIT_VERSION='pump-liquidation-event-label-audit-v1-20261231';

const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=512;
const time=v=>Number.isSafeInteger(v)&&v>0;
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const amount=v=>typeof v==='string'&&/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v)&&/[1-9]/.test(v);
const stable=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const unique=xs=>[...new Set(xs)];

function candidateIssues(record,asOf){
  const c=record?.candidate??{},m=c?.source_mapping??{},issues=[];
  if(!text(c.candidate_id)||!text(c.run_id)||!text(c.signal_id)||!text(c.wave_id)||!text(c.instrument_id)||
    !digest(c.analysis_sha256)||!digest(c.input_sha256)||c.analysis_key!=='pump:analysis:'+c.analysis_sha256||
    c.candidate_id!==createHash('sha256').update(`${c.run_id}|${c.analysis_key??''}`).digest('hex')||
    !text(c.asset_id)||!time(c.t0_ms)||!amount(c.reference_price)||
    !text(c.t0_evidence_ref)||!text(c.final_candidate_evidence_ref)||!text(c.reference_price_unit)||
    c.reference_price_unit!==m.price_unit||c.reference_price_unit_evidence_ref!==m.price_unit_evidence_ref)
    issues.push('CANDIDATE_BINDING_INVALID');
  if(!['OBSERVED','ARTIFICIAL_ONLY'].includes(record?.evidence_class))issues.push('EVIDENCE_CLASS_UNKNOWN');
  if(!time(record?.horizon_end_ms)||!time(c.t0_ms)||record.horizon_end_ms<=c.t0_ms)issues.push('LIQUIDATION_HORIZON_INVALID');
  const plan=record?.horizon_preregistration;
  if(!text(plan?.horizon_id)||!text(plan?.evidence_ref)||!digest(plan?.definition_sha256)||!time(plan?.registered_ts)||
    !time(c.t0_ms)||plan.registered_ts>c.t0_ms||plan.start_ts!==c.t0_ms||plan.end_ts!==record?.horizon_end_ms)
    issues.push('LIQUIDATION_HORIZON_NOT_PREREGISTERED');
  if(time(c.t0_ms)&&c.t0_ms>asOf)issues.push('CANDIDATE_AFTER_AS_OF');
  if(m.exact_mapping!==true||!text(m.source_id)||!text(m.venue)||!text(m.venue_instrument)||!text(m.canonical_instrument_id)||
    m.canonical_instrument_id!==c.instrument_id||!text(m.mapping_evidence_ref))issues.push('EXACT_INSTRUMENT_MAPPING_UNPROVEN');
  if(!text(m.contract_type)||!text(m.base_asset)||!text(m.quote_currency)||!text(m.settlement_currency)||!amount(m.contract_multiplier)||
    !text(m.contract_multiplier_unit)||!text(m.contract_multiplier_unit_evidence_ref))issues.push('VENUE_CONTRACT_DETAILS_UNPROVEN');
  if(!text(m.admission_evidence_ref))issues.push('SOURCE_ADMISSION_EVIDENCE_MISSING');
  if(!text(m.price_unit)||!text(m.price_unit_evidence_ref))issues.push('PRICE_UNIT_EVIDENCE_MISSING');
  if(!text(m.quantity_unit_evidence_ref)&&!text(m.notional_unit_evidence_ref))issues.push('SIZE_UNIT_EVIDENCE_MISSING');
  return issues;
}

function featureState(candidate){
  const facts=candidate?.features;
  if(!Array.isArray(facts)||!facts.length)return {state:'UNKNOWN',issues:['FEATURES_MISSING']};
  const issues=[];
  for(const f of facts){
    if(!text(f?.fact_id)||f.instrument_id!==candidate.instrument_id||!text(f?.evidence_ref)||!text(f?.identity_evidence_ref)||
      !time(f?.event_ts)||!time(f?.received_ts)||!time(f?.first_available_ms)||!time(f?.expires_ts)||
      f.event_ts>f.received_ts||f.received_ts>f.first_available_ms){issues.push('FEATURE_PROVENANCE_OR_CLOCK_INVALID');continue;}
    if(f.event_ts>candidate.t0_ms||f.received_ts>candidate.t0_ms||f.first_available_ms>candidate.t0_ms)issues.push('FEATURE_NOT_AVAILABLE_AT_CUTOFF');
    if(f.expires_ts<=candidate.t0_ms)issues.push('FEATURE_STALE_AT_CUTOFF');
  }
  return {state:issues.length?'UNKNOWN':'QUALIFIED_AS_OF_T0',issues:unique(issues)};
}

function coverageIssues(record,asOf){
  const c=record?.candidate??{},m=c.source_mapping??{},coverage=record?.coverage??{},horizonEnd=record?.horizon_end_ms,issues=[];
  if(!text(coverage.window_id))issues.push('COVERAGE_WINDOW_ID_MISSING');
  if(coverage.source_id!==m.source_id||coverage.venue!==m.venue||coverage.venue_instrument!==m.venue_instrument||
    coverage.canonical_instrument_id!==m.canonical_instrument_id||coverage.mapping_evidence_ref!==m.mapping_evidence_ref)
    issues.push('COVERAGE_INSTRUMENT_MAPPING_MISMATCH');
  if(!time(c.t0_ms)||!time(horizonEnd)||!time(coverage.window_start_ts)||coverage.window_start_ts>c.t0_ms||
    !time(coverage.complete_through_ts)||coverage.complete_through_ts<horizonEnd||coverage.complete_through_ts>asOf||asOf<horizonEnd)
    issues.push('COVERAGE_WINDOW_NOT_MATURED');
  if(coverage.complete!==true||coverage.completeness_status!=='SUPPORTED_COMPLETE'||coverage.loss_status!=='NONE'||coverage.truncated!==false||
    coverage.dropped_events!==0||coverage.cursor_complete!==true||!text(coverage.cursor_evidence_ref))
    issues.push('COVERAGE_INCOMPLETE_OR_LOSS_POSSIBLE');
  if(!text(coverage.completeness_evidence_ref)||!text(coverage.clock_evidence_ref)||!time(coverage.received_ts)||
    !time(coverage.first_available_ts)||!time(horizonEnd)||coverage.received_ts>coverage.first_available_ts||coverage.received_ts<horizonEnd||
    coverage.first_available_ts<horizonEnd||coverage.first_available_ts>asOf)
    issues.push('COVERAGE_PROVENANCE_OR_CLOCK_UNPROVEN');
  return unique(issues);
}

function eventIssues(event,record,asOf){
  const c=record?.candidate??{},m=c.source_mapping??{},issues=[];
  if(event?.event_kind!=='ACTUAL_FORCED_LIQUIDATION')issues.push('NON_EXECUTION_RECORD_NOT_A_LIQUIDATION_LABEL');
  if(event?.source_id!==m.source_id||event?.venue!==m.venue||event?.venue_instrument!==m.venue_instrument||
    event?.canonical_instrument_id!==m.canonical_instrument_id||event?.mapping_evidence_ref!==m.mapping_evidence_ref||
    event?.coverage_window_id!==record?.coverage?.window_id)
    issues.push('EVENT_INSTRUMENT_MAPPING_MISMATCH');
  if(!text(event?.source_sequence)&&!(text(event?.cursor_ref)&&text(event?.cursor_evidence_ref)))issues.push('EVENT_SEQUENCE_OR_CURSOR_UNPROVEN');
  if(!['LONG','SHORT'].includes(event?.liquidated_position_side))issues.push('LIQUIDATED_POSITION_SIDE_INVALID');
  if(!amount(event?.event_price))issues.push('EVENT_PRICE_INVALID');
  if(event?.event_price_semantics!=='EXECUTION_PRICE'||event?.price_unit!==m.price_unit||
    event?.price_unit_evidence_ref!==m.price_unit_evidence_ref||!text(m.price_unit_evidence_ref))
    issues.push('EVENT_PRICE_UNIT_UNQUALIFIED');
  const hasQuantity=event?.executed_quantity!==undefined||event?.quantity_unit!==undefined;
  const hasNotional=event?.actual_notional!==undefined||event?.notional_currency!==undefined;
  if(!hasQuantity&&!hasNotional)issues.push('ACTUAL_EXECUTED_SIZE_MISSING');
  if(hasQuantity&&(!amount(event.executed_quantity)||!text(m.quantity_unit)||event.quantity_unit!==m.quantity_unit||
    event.quantity_unit_evidence_ref!==m.quantity_unit_evidence_ref||!text(m.quantity_unit_evidence_ref)))issues.push('EXECUTED_QUANTITY_UNIT_UNQUALIFIED');
  if(hasNotional&&(!amount(event.actual_notional)||!text(m.notional_currency)||event.notional_currency!==m.notional_currency||
    event.notional_unit_evidence_ref!==m.notional_unit_evidence_ref||!text(m.notional_unit_evidence_ref)||
    event.actual_notional_semantics!=='SOURCE_REPORTED_EXECUTION_NOTIONAL'))issues.push('ACTUAL_NOTIONAL_UNIT_UNQUALIFIED');
  const key=text(event?.source_event_id)?event.source_event_id:text(event?.documented_dedupe_key)&&text(event?.dedupe_key_evidence_ref)?event.documented_dedupe_key:null;
  if(!key)issues.push('EVENT_DEDUPE_KEY_UNPROVEN');
  if(!text(event?.receipt_ref)||!digest(event?.source_payload_sha256)||!text(event?.clock_evidence_ref)||
    event?.event_clock_semantics!=='EXECUTION_TIME'||event?.receive_clock_semantics!=='LOCAL_RECEIVE_TIME'||
    event?.availability_clock_semantics!=='FIRST_AVAILABLE_TIME')issues.push('EVENT_CLOCK_OR_RECEIPT_PROOF_MISSING');
  if(!time(event?.event_ts)||!time(event?.received_ts)||!time(event?.first_available_ts)||
    event.event_ts>event.received_ts||event.received_ts>event.first_available_ts)issues.push('EVENT_CLOCK_CONFLICT');
  if(time(event?.event_ts)&&time(c.t0_ms)&&event.event_ts<=c.t0_ms)issues.push('EVENT_NOT_AFTER_T0');
  if(time(event?.event_ts)&&time(record?.horizon_end_ms)&&event.event_ts>record.horizon_end_ms)issues.push('EVENT_AFTER_HORIZON');
  if(time(event?.first_available_ts)&&event.first_available_ts>asOf)issues.push('EVENT_NOT_AVAILABLE_AS_OF');
  return {key:key?JSON.stringify([event.source_id,event.venue_instrument,key]):null,issues:unique(issues)};
}

function inspectRecord(record,asOf){
  const c=record?.candidate??{},issues=[...candidateIssues(record,asOf)],features=featureState(c),coverage=coverageIssues(record,asOf);
  const events=record?.events;
  if(!Array.isArray(events))issues.push('EVENT_LIST_REQUIRED');
  const seen=new Map(),valid=[];let duplicateEventReplays=0,eventIdConflicts=0;
  for(const event of Array.isArray(events)?events:[]){
    const checked=eventIssues(event,record,asOf),signature=stable(event);
    if(checked.issues.length)issues.push(...checked.issues);
    if(!checked.key)continue;
    const prior=seen.get(checked.key);
    if(prior!==undefined){
      if(prior===signature)duplicateEventReplays++;
      else {eventIdConflicts++;issues.push('SAME_EVENT_KEY_CONFLICT');}
      continue;
    }
    seen.set(checked.key,signature);
    if(!checked.issues.length)valid.push(event);
  }
  issues.push(...coverage);
  const hasBlocking=issues.some(x=>x!=='EXACT_DUPLICATE_EVENT_REPLAY');
  const complete=coverage.length===0&&events!==undefined;
  const status=hasBlocking||!complete?'CENSORED_UNKNOWN':valid.length?'STRUCTURAL_EVENTS_COMPLETE':'STRUCTURAL_NO_EVENT_COMPLETE';
  const evidenceClass=record?.evidence_class??'UNKNOWN';
  const labelStatus=evidenceClass==='ARTIFICIAL_ONLY'&&status!=='CENSORED_UNKNOWN'?'ARTIFICIAL_'+status:status;
  const rowStatus=status==='CENSORED_UNKNOWN'||features.state!=='QUALIFIED_AS_OF_T0'?'CENSORED_UNKNOWN':labelStatus;
  return {
    candidate_id:c.candidate_id??null,run_id:c.run_id??null,analysis_key:c.analysis_key??null,signal_id:c.signal_id??null,
    instrument_id:c.instrument_id??null,wave_id:c.wave_id??null,t0_ms:c.t0_ms??null,horizon_end_ms:record?.horizon_end_ms??null,
    label_status:labelStatus,row_status:rowStatus,
    evidence_class:evidenceClass,feature_state:features.state,feature_issues:features.issues,
    observed_event_count:valid.length,source_event_ids:valid.map(e=>e.source_event_id??e.documented_dedupe_key),
    duplicate_event_replays:duplicateEventReplays,event_id_conflicts:eventIdConflicts,
    large_zone_label:'UNRESOLVED_NO_LARGE_CUTOFF',training_eligible:false,external_provenance_authenticated:false,
    issues:unique([...issues,...features.issues])
  };
}

// Diagnostic schema check only. It never authenticates external evidence, fits a model,
// converts an event into a zone, or changes the owner publication geometry.
export function auditLiquidationEventLabels(records,{as_of_ms}={}){
  if(!time(as_of_ms))throw Error('LIQUIDATION_LABEL_AS_OF_REQUIRED');
  if(!Array.isArray(records))throw Error('LIQUIDATION_LABEL_RECORDS_REQUIRED');
  const candidates=records.map(record=>inspectRecord(record,as_of_ms));
  return {
    version:LIQUIDATION_EVENT_LABEL_AUDIT_VERSION,as_of_ms,candidates,
    status_counts:Object.fromEntries(['STRUCTURAL_EVENTS_COMPLETE','ARTIFICIAL_STRUCTURAL_EVENTS_COMPLETE','STRUCTURAL_NO_EVENT_COMPLETE','ARTIFICIAL_STRUCTURAL_NO_EVENT_COMPLETE','CENSORED_UNKNOWN'].map(k=>[k,candidates.filter(x=>x.row_status===k).length])),
    structurally_qualified_event_rows:candidates.filter(x=>['STRUCTURAL_EVENTS_COMPLETE','ARTIFICIAL_STRUCTURAL_EVENTS_COMPLETE'].includes(x.label_status)).reduce((n,x)=>n+x.observed_event_count,0),
    independent_liquidation_labels:0,model_fit_performed:false,model_update_allowed:false,publishable:false,
    external_provenance_authenticated:false,large_zone_labeling:'UNRESOLVED_NO_LARGE_CUTOFF'
  };
}
