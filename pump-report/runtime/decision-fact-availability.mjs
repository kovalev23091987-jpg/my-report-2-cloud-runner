import {DECISION_FACT_AVAILABILITY_RECORD_TYPES,DECISION_FACT_AVAILABILITY_SCHEMA,DECISION_FACT_AVAILABILITY_STAGES,assertDecisionFactAvailability,validTime} from '../contracts/index.mjs';
import {textHash} from './text-hash.mjs';

const sourceBinding=(fact,kind,fact_sha256)=>({fact_id:fact.fact_id,kind,instrument_id:fact.instrument_id,
  asset_id:fact.asset_id??null,market_type:fact.market_type??null,quote:fact.quote??null,settle:fact.settle??null,
  source:fact.source??null,primary_provider:fact.primary_provider??null,venue:fact.venue??null,
  identity_evidence_ref:fact.identity_evidence_ref??null,
  evidence_ref:fact.evidence_ref??null,event_ts:fact.event_ts??null,received_ts:fact.received_ts??null,
  expires_ts:fact.expires_ts??null,unit:fact.unit??null,status:fact.status??null,origin:fact.origin??null,
  reason:fact.reason??null,coverage:fact.coverage??null,fact_sha256});

const unknown=(record,reason,stage)=>({...record,decision_first_seen_ms:null,status:'UNKNOWN',reason,stage});
const recordKey=record=>`${record.record_type}\u0000${record.record_id}`;
const capturedInputs=new WeakMap();
const captureSnapshot=input=>JSON.stringify({run_id:input.run_id,instrument_id:input.instrument?.instrument_id,analysis_ts:input.analysis_ts,
  facts:input.facts,liquidations:input.liquidations,publication_map_omission:input.publication_map_omission??null,
  decision_fact_availability:input.decision_fact_availability});
export async function hasDecisionFactAvailabilityCaptureProof(input){
  const expected=input&&capturedInputs.get(input);
  return typeof expected==='string'&&expected===await textHash(captureSnapshot(input));
}
export function sameDecisionFactAvailabilityBindings(left,right){
  const project=value=>value?.schema===DECISION_FACT_AVAILABILITY_SCHEMA&&Array.isArray(value.records)
    ?{schema:value.schema,run_id:value.run_id,instrument_id:value.instrument_id,
      records:[...value.records].sort((a,b)=>{
        const x=recordKey(a),y=recordKey(b);return x<y?-1:x>y?1:0;
      })}:null;
  const a=project(left?.decision_fact_availability),b=project(right?.decision_fact_availability);
  return a!==null&&b!==null&&JSON.stringify(a)===JSON.stringify(b);
}

// The whole normalized map result is bound by digest. Every position/zone in
// that result shares the response's first-seen time; no zone is fabricated as
// a provider fact. Source-specific clocks remain inside the hashed input.
export async function liquidationMapAvailabilityObservations(input,{analysis=null}={}){
  const map=input?.liquidations;
  if(!map||typeof map!=='object'||Array.isArray(map)||!input.run_id||!input.instrument?.instrument_id)return [];
  const coverage=map.coverage&&typeof map.coverage==='object'?map.coverage:{};
  const responseRows=Array.isArray(coverage.source_responses)?coverage.source_responses:[];
  const receipts=new Set();
  for(const row of responseRows)if(typeof row?.evidence_ref==='string'&&row.evidence_ref)receipts.add(row.evidence_ref);
  for(const ref of [coverage.evidence_ref,coverage.receipt_id])if(typeof ref==='string'&&ref)receipts.add(ref);
  const map_sha256=await textHash(JSON.stringify(map));
  const sourceBinding={schema:'PUMP_LIQUIDATION_MAP_BINDING_V1',run_id:input.run_id,
    instrument_id:input.instrument.instrument_id,map_sha256};
  const ids=[...receipts].sort();
  const observations=[];
  if(!ids.length)observations.push({record_type:'LIQUIDATION_MAP_RESPONSE',record_id:`run:${input.run_id}:NO_RECEIPT`,kind:'liquidations',
    source_binding:sourceBinding,received_ts:null,event_ts:null,receipt_parent_matched:false,parent_record_ids:[]});
  for(const receipt_id of ids){
    const zones=(Array.isArray(map.zones)?map.zones:[]).filter(zone=>zone?.evidence_ref===receipt_id);
    const rows=responseRows.filter(row=>row?.evidence_ref===receipt_id);
    const direct=coverage.evidence_ref===receipt_id||coverage.receipt_id===receipt_id;
    const times=[...zones.map(zone=>zone.received_ts),...rows.flatMap(row=>[row?.received_ts,row?.coverage?.received_ts])]
      .concat(direct?[map.received_ts,coverage.received_ts]:[])
      .filter(value=>value!==null&&value!==undefined);
    const uniqueTimes=[...new Set(times)];
    const receiveTs=uniqueTimes.length===1?uniqueTimes[0]:null;
    const events=[...zones.map(zone=>zone.event_ts),...rows.flatMap(row=>[row?.event_ts,row?.source_ts,row?.coverage?.event_ts,row?.coverage?.source_ts])]
      .concat(direct?[map.event_ts,coverage.source_ts]:[])
      .filter(value=>value!==null&&value!==undefined);
    const uniqueEvents=[...new Set(events)];
    observations.push({record_type:'LIQUIDATION_MAP_RESPONSE',record_id:`receipt:${receipt_id}`,kind:'liquidations',
      source_binding:{...sourceBinding,receipt_id},received_ts:receiveTs,event_ts:uniqueEvents.length===1?uniqueEvents[0]:null,
      receipt_parent_matched:true,receipt_clock_conflict:uniqueTimes.length>1,receipt_event_conflict:uniqueEvents.length>1,parent_record_ids:[]});
  }
  const selectedZones=[...(analysis?.liquidations?.zones_up??[]),...(analysis?.liquidations?.zones_down??[])];
  for(const zone of selectedZones){
    const components=Array.isArray(zone?.components)&&zone.components.length?zone.components:[zone];
    const componentRefs=components.map(component=>component?.evidence_ref).filter(value=>typeof value==='string'&&value);
    const parent_record_ids=[...new Set(componentRefs.filter(ref=>receipts.has(ref)).map(ref=>`receipt:${ref}`))].sort();
    const receives=components.map(component=>component?.received_ts).filter(value=>value!==null&&value!==undefined);
    const events=components.map(component=>component?.event_ts).filter(value=>value!==null&&value!==undefined);
    const zoneKey=await textHash(String(zone?.zone_id??''));
    observations.push({record_type:'LIQUIDATION_ZONE',record_id:`zone:${zoneKey}`,kind:'liquidation_zone',
      source_binding:{schema:'PUMP_LIQUIDATION_SELECTED_ZONE_BINDING_V1',run_id:input.run_id,
        instrument_id:input.instrument.instrument_id,map_sha256,zone},received_ts:receives.length?receives:null,event_ts:events.length?events:null,
      receipt_parent_matched:components.length>0&&componentRefs.length===components.length&&parent_record_ids.length===new Set(componentRefs).size,
      receipt_clock_conflict:new Set(receives).size>1,parent_record_ids});
  }
  return observations;
}

// Capture the local decision graph's post-merge observation point. This is not
// provider first availability and must never be backfilled into old originals.
export async function stampDecisionFactAvailability(input,{facts_to_stamp,observations_to_stamp=[],stage,clock=Date.now}={}){
  if(!input||typeof input!=='object'||typeof input.run_id!=='string'||!input.run_id||
    typeof input.instrument?.instrument_id!=='string'||!input.instrument.instrument_id||
    !facts_to_stamp||typeof facts_to_stamp!=='object'||Array.isArray(facts_to_stamp)||
    !Array.isArray(observations_to_stamp)||
    !DECISION_FACT_AVAILABILITY_STAGES.includes(stage)||typeof clock!=='function')
    throw Error('DECISION_FACT_AVAILABILITY_INPUT_REQUIRED');

  if(input.decision_fact_availability!==undefined)assertDecisionFactAvailability(input);
  const rows=new Map((input.decision_fact_availability?.records??[]).map(record=>[recordKey(record),{...record}]));
  const pending=[];
  for(const [kind,fact] of Object.entries(facts_to_stamp)){
    if(!fact||typeof fact!=='object'||typeof fact.fact_id!=='string'||!fact.fact_id)continue;
    if(fact.instrument_id!==input.instrument.instrument_id)throw Error('DECISION_FACT_INSTRUMENT_MISMATCH');
    const factDigest=await textHash(JSON.stringify(fact));
    const bindingDigest=await textHash(JSON.stringify(sourceBinding(fact,kind,factDigest)));
    const row={record_type:'SOURCE_FACT',record_id:fact.fact_id,kind,parent_record_ids:[],source_binding_sha256:bindingDigest};
    const prior=rows.get(recordKey(row));
    if(prior){
      if(prior.kind!==kind||prior.source_binding_sha256!==bindingDigest){
        rows.set(recordKey(row),unknown(prior,'FACT_IDENTITY_CONFLICT',stage));
      }
      continue;
    }
    pending.push({...row,fact,receipt_parent_matched:true,received_ts:fact.received_ts,event_ts:fact.event_ts});
  }
  for(const observation of observations_to_stamp){
    if(!observation||typeof observation!=='object'||Array.isArray(observation)||
      !DECISION_FACT_AVAILABILITY_RECORD_TYPES.includes(observation.record_type)||typeof observation.record_id!=='string'||!observation.record_id||
      typeof observation.kind!=='string'||!observation.kind||!observation.source_binding)throw Error('DECISION_FACT_AVAILABILITY_OBSERVATION_INVALID');
    if(observation.instrument_id&&observation.instrument_id!==input.instrument.instrument_id)throw Error('DECISION_FACT_INSTRUMENT_MISMATCH');
    const bindingDigest=await textHash(JSON.stringify(observation.source_binding));
    const parent_record_ids=Array.isArray(observation.parent_record_ids)?[...new Set(observation.parent_record_ids)].sort():[];
    const row={record_type:observation.record_type,record_id:observation.record_id,kind:observation.kind,parent_record_ids,source_binding_sha256:bindingDigest};
    const prior=rows.get(recordKey(row));
    if(prior){
      if(prior.kind!==row.kind||prior.source_binding_sha256!==bindingDigest)rows.set(recordKey(row),unknown(prior,'FACT_IDENTITY_CONFLICT',stage));
      continue;
    }
    pending.push({...row,fact:null,receipt_parent_matched:observation.receipt_parent_matched===true,
      receipt_clock_conflict:observation.receipt_clock_conflict===true,receipt_event_conflict:observation.receipt_event_conflict===true,
      received_ts:observation.received_ts,event_ts:observation.event_ts});
  }

  // Sample only after source facts have already been merged and their compact
  // identity bindings have been formed, immediately before the consumer runs.
  const at=clock();
  for(const {record_type,record_id,kind,parent_record_ids,source_binding_sha256,fact,receipt_parent_matched,receipt_clock_conflict,
    receipt_event_conflict,received_ts,event_ts} of pending){
    let reason=null;
    if(!validTime(at))reason='DECISION_CLOCK_UNQUALIFIED';
    else if(!receipt_parent_matched)reason='SOURCE_RECEIPT_PARENT_MISSING';
    else if(receipt_clock_conflict)reason='SOURCE_RECEIVE_TIME_CONFLICT';
    else if(receipt_event_conflict)reason='SOURCE_EVENT_TIME_CONFLICT';
    else if(Array.isArray(received_ts)?(!received_ts.length||received_ts.some(value=>!validTime(value))):!validTime(received_ts))reason='SOURCE_RECEIVE_TIME_UNQUALIFIED';
    else if(Array.isArray(received_ts)?received_ts.some(value=>value>at):received_ts>at)reason='SOURCE_RECEIVED_AFTER_DECISION';
    else if(Array.isArray(event_ts)?event_ts.some(value=>!validTime(value)||value>at):event_ts!==null&&event_ts!==undefined&&(!validTime(event_ts)||event_ts>at))reason='SOURCE_EVENT_AFTER_DECISION';
    const record={record_type,record_id,kind,parent_record_ids,decision_first_seen_ms:reason?null:at,status:reason?'UNKNOWN':'RECORDED',reason,
      stage,source_binding_sha256};
    rows.set(recordKey(record),record);
  }
  // A selected zone is only available when every exact source response that
  // supports it has a qualified first-seen record. Matching receipt strings
  // alone cannot rehabilitate a conflicting or otherwise UNKNOWN parent.
  for(const [id,record] of rows){
    if(record.record_type!=='LIQUIDATION_ZONE'||!record.parent_record_ids.length)continue;
    const parents=record.parent_record_ids.map(parentId=>rows.get(`LIQUIDATION_MAP_RESPONSE\u0000${parentId}`));
    if(parents.some(parent=>!parent))rows.set(id,unknown(record,'SOURCE_RECEIPT_PARENT_MISSING',stage));
    else if(parents.some(parent=>parent.status!=='RECORDED'))rows.set(id,unknown(record,'SOURCE_RECEIPT_PARENT_UNQUALIFIED',stage));
  }
  for(const [id,record] of rows){
    if(record.status==='RECORDED'&&record.decision_first_seen_ms>at)
      rows.set(id,unknown(record,'LOCAL_CLOCK_MOVED_BACKWARD',stage));
  }
  const next={...input,analysis_ts:at,decision_fact_availability:{schema:DECISION_FACT_AVAILABILITY_SCHEMA,
    run_id:input.run_id,instrument_id:input.instrument.instrument_id,records:[...rows.values()]}};
  assertDecisionFactAvailability(next);
  capturedInputs.set(next,await textHash(captureSnapshot(next)));
  return next;
}
