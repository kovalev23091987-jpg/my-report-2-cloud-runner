import {BudgetRefusal} from './budget.mjs';
import {INPUT_SCHEMA,emptyMap,factUsable,positive,ownerInstrumentExcluded,ownerPublicationRefusal} from '../contracts/index.mjs';
import {START_PROFILE} from '../profile/start-v1.mjs';
import {automaticWindowOpen,textHash} from './delivery.mjs';
import {parseManualInput} from './manual-input.mjs';
import {createOutcomeJournal,createOutcomeWorkIndex} from './outcome-journal.mjs';
import {createWorkIndex} from './work-index.mjs';
import {productionRecord} from '../contracts/run-purpose.mjs';
import {candidatePriority,analysisQueueEvidence,queueWaveMetadata,queueWaveState,queueWatchActive} from './candidate-priority.mjs';
import {captureDecision} from './candidate-diagnostics.mjs';
import {PRODUCTION_PLAN} from './production-policy.mjs';

export const candidateAdmissionQuote=(sources,instrument,run_id)=>sources.quoteCandidateRouteCost?.({instrument,run_id})??null;
const instrumentKey=instrument=>instrument.instrument_id;
const symbolKey=text=>String(text??'').trim().toUpperCase().replace(/\s+/g,'').replace(/(?:[-/]?USDT)$/,'');
const MODEL_LEVEL_SNAPSHOT_ROW_MAX_BYTES=524288;
const globalBudgetReason=result=>[...(result.analysis?.reasons??[]),result.source_coverage?.reason,...Object.values(result.source_coverage?.facts??{}).map(f=>f.reason)].some(reason=>/PROTECTED_DAY|MONTH_EXHAUSTED|RUN_HTTP|RUN_MANUAL|PROVIDER_SECOND|PROVIDER_MINUTE|PROVIDER_BACKOFF|NATIVE_SQL|AUTOMATIC_WINDOW_CLOSED/.test(typeof reason==='string'?reason:reason?.code??''));
async function liquidationMapCoverage(input,analysis,{run_id,analysis_key,model_level_snapshot_capture=null}={}){
  const map=input?.liquidations??emptyMap(),diagnostic=input?.liquidation_map_diagnostic??null;
  const zones=Array.isArray(map.zones)?map.zones:[];
  const selected=analysis?.liquidations?.qualified_zone_count;
  const reason=diagnostic?.reason??map.reason??null;
  const receiptRows=[...(Array.isArray(map.receipts)?map.receipts:[]),...(map.candidate_receipt?[map.candidate_receipt]:[])].filter(row=>row&&typeof row==='object').map(row=>({
    receipt_id:row.receipt_id??null,request_started_ts:row.request_started_ts??null,received_ts:row.received_ts??null,
    http_status:row.http_status??row.status??null,body_bytes:row.body_bytes??null,cache_hit:row.cache_hit===true
  }));
  const receipts=[],receiptById=new Map();let receipt_id_conflict=false;
  for(const row of receiptRows){
    if(!row.receipt_id){receipts.push(row);continue;}
    const prior=receiptById.get(row.receipt_id);
    if(!prior){receiptById.set(row.receipt_id,row);receipts.push(row);continue;}
    if(JSON.stringify(prior)!==JSON.stringify(row)){receipt_id_conflict=true;receipts.push(row);}
  }
  const response_checked=diagnostic?.response_checked===true||map.coverage?.response_checked===true;
  const model_response_received=model_level_snapshot_capture?.response_received===true;
  const receipt_response_received=receipts.some(row=>Number.isSafeInteger(row.received_ts)&&row.received_ts>=0&&
    (!Number.isSafeInteger(row.request_started_ts)||row.received_ts>=row.request_started_ts));
  const omission=input?.publication_map_omission??null;
  const omitted=diagnostic?.state==='OMITTED_AFTER_REQUEST'&&omission!==null;
  const outcome=omitted?'OMITTED_AFTER_REQUEST':response_checked?(zones.some(zone=>zone?.usable===true)?'USABLE_ZONES':'NO_USABLE_ZONE'):'NOT_CHECKED';
  const instrument=input?.instrument??analysis?.instrument??{};
  const inputSha256=await textHash(JSON.stringify(input));
  return {schema:'PUMP_LIQUIDATION_COVERAGE_ROW_V1',row_id:await textHash(JSON.stringify([run_id??input?.run_id??null,analysis_key??null,instrument.instrument_id??null])),
    run_id:run_id??input?.run_id??null,analysis_key:analysis_key??null,instrument_id:instrument.instrument_id??null,
    asset_id:instrument.asset_id??null,native_symbol:instrument.native_symbol??null,original_input_sha256:inputSha256,
    row_state:response_checked?'CHECKED':'NOT_CHECKED',outcome,
    status:map.status??'NOT_CHECKED',reason,
    source_map_status:omitted?omission.source_map_status??null:null,source_map_reason:omitted?omission.source_map_reason??null:null,
    request_state:diagnostic?.state??'NOT_RECORDED',stage:diagnostic?.stage??null,
    response_received:response_checked||receipt_response_received||model_response_received,response_checked,
    evidence_ref:diagnostic?.evidence_ref??map.coverage?.evidence_ref??receipts[0]?.receipt_id??null,
    checked_sources:Array.isArray(map.checked_sources)?map.checked_sources:[],
    receipts,receipt_id_conflict,
    source_api_code:Number.isInteger(map.source_api_code)?map.source_api_code:null,
    model_intensity_unit:map.model_intensity_unit??null,
    model_level_snapshot:model_level_snapshot_capture?structuredClone(model_level_snapshot_capture):null,
    source_clocks:{source_ts:map.coverage?.source_ts??null,event_ts:map.coverage?.event_ts??null,
      received_ts:map.coverage?.received_ts??receipts[0]?.received_ts??(model_response_received?model_level_snapshot_capture.received_ts:null),expires_ts:map.coverage?.expires_ts??null,
      source_update_time_ms:map.source_clock?.update_time_ms??null},
    usable_zone_count:omitted&&Number.isSafeInteger(omission.source_usable_zone_count)?omission.source_usable_zone_count:zones.filter(zone=>zone?.usable===true).length,
    selected_zone_count:omitted&&Number.isSafeInteger(omission.source_selected_zone_count)?omission.source_selected_zone_count:Number.isSafeInteger(selected)?selected:null};
}

export function createPumpRunner({store,sources,analyzePump,evaluateOutcome,budget,delivery,profile=START_PROFILE,clock=Date.now,evidence_class='UNCLASSIFIED',run_purpose='UNCLASSIFIED',retained_features=null,native_tail=null,await_source_window=async()=>{},assess_source_evidence=()=>({eligible:true})}){
  if(!store?.atomic||!sources?.getCore||!analyzePump||!evaluateOutcome||!budget||!delivery)throw Error('PUMP_RUNNER_DEPENDENCIES_REQUIRED');
  const prequeueNear=(reported,change)=>(typeof reported==='number'&&reported>=profile.automatic_growth.day_pct*profile.prequeue_threshold_fraction)||(change!==null&&change>=profile.automatic_growth.short_pct*profile.prequeue_threshold_fraction);
  const manualResultKey=id=>'pump:manual-result:'+id;
  const observations=createOutcomeJournal({store,profile,clock,evidence_class,retained_features});
  const manualWork=createWorkIndex({store,kind:'manual',targetKey:id=>'pump:manual:'+id,completed:async job=>job.status==='COMPLETE'&&await store.get(manualResultKey(job.request_id))!==null});
  const outcomeWork=createOutcomeWorkIndex({store});
  async function enqueueManual(symbol,{request_id=crypto.randomUUID(),publish=true,context_symbol=null}={}){
    const parsed=parseManualInput(symbol,{context_symbol});if(parsed.status!=='PARSED')return parsed;
    const normalized=parsed.symbol;
    if(ownerInstrumentExcluded(normalized))return {status:'OWNER_ASSET_DELIVERY_EXCLUDED',symbol:normalized};
    if(typeof request_id!=='string'||!request_id||request_id.length>512||/[\u0000-\u001f]/.test(request_id))return {status:'REQUEST_ID_REQUIRED'};
    if(!(await manualWork.initialize()).ready)return {status:'QUEUE_MIGRATING',request_id};
    const job={request_id,symbol:normalized,publish,created_ts:clock(),status:'PENDING'};
    const accepted=await store.atomic('pump:manual:'+request_id,current=>({state:current??job,result:!current||current.symbol===normalized&&current.publish===publish}));
    if(!accepted)return {status:'REQUEST_ID_CONFLICT',request_id};
    const saved=await store.get('pump:manual:'+request_id);
    if(saved.status==='COMPLETE'){const result=await getManualResult(request_id);if(result===null)throw Error('SAVED_MANUAL_RESULT_MISSING');await manualWork.add(request_id);await manualWork.complete(request_id,{evidence_key:manualResultKey(request_id)});return {status:'COMPLETE',request_id,result};}
    await manualWork.add(request_id);
    return {status:'QUEUED',request_id};
  }
  async function claimManual(executor_owner,{native_ticket=null,request_id=null}={}){
    const db=native_ticket?native_tail.queuedManualStore(native_ticket):store;
    const work=native_ticket?createWorkIndex({store:db,kind:'manual',targetKey:id=>'pump:manual:'+id,completed:async saved=>saved.status==='COMPLETE'&&await db.get(manualResultKey(saved.request_id))!==null}):manualWork;
    // Native AUTO already selected one initialized pointer. Do not page four
    // rows or migrate another index while spending the completion envelope.
    const page=native_ticket?{ready:true,items:[{id:request_id}]}:await manualWork.page({limit:4});if(!page.ready)throw Error('WORK_INDEX_MIGRATING');
    for(const {id} of page.items){const existing=await db.get('pump:manual:'+id);if(existing?.status==='COMPLETE'){await work.complete(id,{evidence_key:manualResultKey(id)});continue;}
      const job=await db.atomic('pump:manual:'+id,current=>{
      if(current?.status!=='PENDING'&&!(current?.status==='PROCESSING'&&current.executor_owner!==executor_owner))return {state:current,result:null};
      return {state:{...current,status:'PROCESSING',executor_owner,started_ts:clock()},result:current};
    });if(job)return job;}return null;
  }
  async function finishManual(job,result,{native_ticket=null}={}){
    const db=native_ticket?native_tail.queuedManualStore(native_ticket):native_tail?native_tail.endStore():store;
    const work=native_tail?createWorkIndex({store:db,kind:'manual',targetKey:id=>'pump:manual:'+id,completed:async saved=>saved.status==='COMPLETE'&&await db.get(manualResultKey(saved.request_id))!==null}):manualWork;
    await db.set(manualResultKey(job.request_id),result);
    await db.atomic('pump:manual:'+job.request_id,current=>({state:{...current,status:'COMPLETE',completed_ts:clock()},result:true}));
    await work.complete(job.request_id,{evidence_key:manualResultKey(job.request_id)});
  }
  async function getManualResult(id){return store.get(manualResultKey(id));}

  async function updateDiscovery(catalog,run_id){
    const overview=await sources.getOverview({run_id,instruments:catalog.instruments,purpose:'DISCOVERY'});
    const now=clock(),slot=Math.floor(now/60000)*60000;
    const compact=overview.observations.map(o=>{const usable=factUsable(o.facts.price,now);return {id:o.instrument.instrument_id,last:usable?o.facts.price.value:null,event_ts:o.facts.price?.event_ts??null,reported_change_pct:usable?o.reported_change_pct??null:null,status:o.facts.price?.status??'ABSENT'};});
    const index=await store.get('pump:overview-index')??[],recent=index.filter(t=>t>=now-3600000&&t<slot),history=[];
    for(const ts of recent)history.push({ts,rows:await store.get('pump:overview:'+ts)??[]});
    await store.set('pump:overview:'+slot,compact);await store.set('pump:overview-index',[...recent,slot]);
    const active=await store.get('pump:active-instruments')??[];
    const priorQueueSnapshot=await store.get('pump:candidate-queue')??{},hydrated=new Map();
    // Migrate at most four old watch rows per ordinary invocation, using exact
    // saved PKs before any candidate admission or market request. No age guess:
    // a prior interrupted writer may have saved a newer wave than its queue row.
    const legacy=[...new Set([...active,...Object.keys(priorQueueSnapshot).filter(id=>priorQueueSnapshot[id].active_wave===true)])]
      .filter(id=>compact.some(row=>row.id===id)&&queueWaveState(priorQueueSnapshot[id]??{},now,profile)==='UNKNOWN')
      .sort((a,b)=>(priorQueueSnapshot[a]?.wave_probe_checked_ts??0)-(priorQueueSnapshot[b]?.wave_probe_checked_ts??0)||a.localeCompare(b)).slice(0,4);
    for(const id of legacy){const wave=await store.get('pump:wave:'+id);hydrated.set(id,{prior:JSON.stringify(priorQueueSnapshot[id]??null),metadata:queueWaveMetadata(wave,id,now,profile)});}
    await store.atomic('pump:candidate-queue',queue=>{
      queue??={};
      for(const row of compact){
        const prior=history.flatMap(snapshot=>snapshot.rows.filter(r=>r.id===row.id).map(r=>({...r,snapshot_ts:snapshot.ts}))).filter(r=>positive(r.last));
        const change=positive(row.last)&&prior.length?Math.max(...prior.map(p=>(row.last/p.last-1)*100)):null;
        const near=prequeueNear(row.reported_change_pct,change);
        if(!near&&!active.includes(row.id)&&!queue[row.id])continue;
        const observed=overview.observations.find(o=>o.instrument.instrument_id===row.id)?.facts?.price;
        let priorQueue=queue[row.id]??{};const probe=hydrated.get(row.id);
        if(probe&&JSON.stringify(queue[row.id]??null)===probe.prior)priorQueue={...priorQueue,...(probe.metadata??{}),wave_probe_checked_ts:now};
        const watch=queueWatchActive({...priorQueue,active_wave:priorQueue.active_wave===true||active.includes(row.id)},now,profile);
        const zones=['EXPIRED','NONE'].includes(queueWaveState(priorQueue,now,profile))?[]:priorQueue.entry_zones??[],usable=factUsable(observed,now)&&positive(observed.value);
        const distance=usable&&zones.length?Math.min(...zones.map(z=>observed.value<z.lower?100*(z.lower-observed.value)/observed.value:observed.value>z.upper?100*(observed.value-z.upper)/observed.value:0)):null;
        queue[row.id]={...priorQueue,instrument_id:row.id,first_seen:priorQueue.first_seen??now,last_seen:now,preliminary_growth:change,reported_day_growth:row.reported_change_pct,active_wave:watch,next_check_ts:priorQueue.next_check_ts??now,
          price_expires_ts:usable?observed.expires_ts:null,entry_distance_pct:distance,
          movement_event_ts:priorQueue.movement_event_ts??(near&&usable?row.event_ts:null)};
      }
      return {state:queue,result:true};
    });
    return overview.coverage;
  }
  async function selectAutomatic(catalog,diagnostics){
    const queue=await store.get('pump:candidate-queue')??{},now=clock();
    const candidates=Object.values(queue).filter(r=>(r.next_check_ts??0)<=now&&(queueWatchActive(r,now,profile)||prequeueNear(r.reported_day_growth,r.preliminary_growth)));
    const score=r=>candidatePriority(r,now,{profile}).score;
    // Light hints prioritize work; closed growth still requires CORE validation.
    const tier=r=>queueWatchActive(r,now,profile)||
      Number.isSafeInteger(r.price_expires_ts)&&r.price_expires_ts>=now&&(
        Number.isFinite(r.reported_day_growth)&&r.reported_day_growth>=profile.automatic_growth.day_pct||
        Number.isFinite(r.preliminary_growth)&&r.preliminary_growth>=profile.automatic_growth.short_pct)?1:0;
    candidates.sort((a,b)=>tier(b)-tier(a)||score(b)-score(a)||a.first_seen-b.first_seen);
    const picked=candidates.find(r=>catalog.instruments.some(i=>i.instrument_id===r.instrument_id&&!ownerInstrumentExcluded(i)&&assess_source_evidence(i).eligible));
    if(diagnostics){if(diagnostics.candidate_selection.length<4)diagnostics.candidate_selection.push(captureDecision(candidates,picked,now,profile));else diagnostics.candidate_selection_truncated=true;}
    return picked?catalog.instruments.find(i=>i.instrument_id===picked.instrument_id):null;
  }
  async function saveAnalysisOriginal(analysis,input,{model_level_snapshot=null}={}){
    const fingerprint=await textHash(JSON.stringify(analysis)),key='pump:analysis:'+fingerprint;
    const recorded_ts=clock(),modelBytes=model_level_snapshot?new TextEncoder().encode(JSON.stringify(model_level_snapshot)).byteLength:0;
    const modelRecord=model_level_snapshot?modelBytes<=MODEL_LEVEL_SNAPSHOT_ROW_MAX_BYTES?
      {schema:'PUMP_ROOT_BINGX_MODEL_LEVEL_SNAPSHOT_V1',state:'CAPTURED',recorded_ts,source:structuredClone(model_level_snapshot)}:
      {schema:'PUMP_ROOT_BINGX_MODEL_LEVEL_SNAPSHOT_V1',state:'CAPTURE_OMITTED_CAP',recorded_ts,reason:'ROOT_ANALYSIS_ROW_BYTE_CAP',
        projected_bytes:modelBytes,cap_bytes:MODEL_LEVEL_SNAPSHOT_ROW_MAX_BYTES,instrument_id:model_level_snapshot.instrument_id??null,
        asset_id:model_level_snapshot.asset_id??null,symbol:model_level_snapshot.symbol??null,
        receipt:structuredClone(model_level_snapshot.candidate_receipt??null),point_count:model_level_snapshot.point_count??null}:null;
    const saved=await store.atomic(key,current=>{
      if(retained_features&&current&&(JSON.stringify(current.analysis)!==JSON.stringify(analysis)||JSON.stringify(current.input)!==JSON.stringify(input)))throw Error('IMMUTABLE_ANALYSIS_INPUT_CONFLICT');
      let state=current??{analysis,input,saved_ts:recorded_ts,...(retained_features?{implementation_sha256:retained_features.implementation_sha256,evidence_class:retained_features.evidence_class}:{})};
      let snapshotState=modelRecord?'CAPTURED':'NOT_CAPTURED';
      if(current?.model_level_snapshot){
        const oldSource=current.model_level_snapshot.state==='CAPTURED'?current.model_level_snapshot.source:null;
        const newSource=modelRecord?.state==='CAPTURED'?modelRecord.source:null;
        snapshotState=newSource&&JSON.stringify(oldSource)===JSON.stringify(newSource)?'SAME_CAPTURE_ALREADY_RETAINED':'EXISTING_IMMUTABLE_CAPTURE_PRESERVED';
      }else if(modelRecord){
        state={...state,model_level_snapshot:modelRecord};
        if(modelRecord.state==='CAPTURE_OMITTED_CAP')snapshotState='CAPTURE_OMITTED_CAP';
      }
      return {state,result:{key,model_level_snapshot_state:snapshotState}};
    });
    return saved;
  }
  async function indexAnalysis(analysis,input,key,{native_ticket=null}={}){
    if(native_tail&&!native_ticket&&analysis.ready)throw new BudgetRefusal('DEFERRED_NATIVE_REQUIRED_INDEX');
    const db=native_ticket?native_tail.requiredStore(native_ticket):store;
    await db.set('pump:latest-analysis:'+instrumentKey(input.instrument),{analysis_key:key,analysis});
    const wave=analysis.next_wave??analysis.previous_wave??null;
    // Queue expiry and retained wave advance together. The active array is only
    // a derived hint and can safely lag this atomic pair after an interruption.
    await db.atomicPair(['pump:wave:'+instrumentKey(input.instrument),'pump:candidate-queue'],([currentWave,queue])=>{
      queue??={};const id=instrumentKey(input.instrument);
      if(input.mode!=='MANUAL'||queue[id])queue[id]={...(queue[id]??{first_seen:clock(),instrument_id:id}),last_checked_ts:clock(),next_check_ts:clock()+profile.candidate_recheck_ms,last_status:analysis.status,active_wave:Boolean(wave&&!['CANCELLED','EXPIRED'].includes(analysis.wave_state)&&(wave.expires_ts??0)>clock()),
        ...analysisQueueEvidence(analysis,input,profile),entry_zones:(analysis.plan?.entry_zones??[]).map(z=>({lower:z.lower,upper:z.upper}))};
      return {states:[wave??currentWave,queue],result:true};
    });
    await db.atomic('pump:active-instruments',current=>{
      const set=new Set(current??[]);if(wave&&analysis.wave_state!=='CANCELLED'&&(wave.expires_ts??0)>clock()){if(input.mode==='AUTO'||set.has(instrumentKey(input.instrument)))set.add(instrumentKey(input.instrument));}else set.delete(instrumentKey(input.instrument));
      return {state:[...set],result:true};
    });
    // Persist wave/latest/watch queue before fallible heavy feature projection.
    // Raw READY first; a heavy-projection refusal cannot lose its denominator.
    await observations.remember(analysis,input,key,{defer_index:!!native_tail,native_stage:native_ticket?native_tail.requiredToken(native_ticket):null});
    if(retained_features&&analysis.ready){
      const projected=await retained_features.remember(key);
      if(projected?.status!=='SAVED')throw Object.assign(new BudgetRefusal(projected?.status==='DEFERRED_NATIVE_PROJECTION'?'DEFERRED_NATIVE_PROJECTION':'RETAINED_PROJECTION_NOT_SAVED'),{projection:projected});
    }
  }
  async function checkInstrument(instrument,{run_id,mode,publish=true,assert_execution=async()=>{}}){
    if(ownerInstrumentExcluded(instrument))return {status:'OWNER_ASSET_DELIVERY_EXCLUDED',symbol:instrument.base,delivery:null};
    const evidence=assess_source_evidence(instrument);
    if(!evidence.eligible)return {status:'DEFERRED_SOURCE_EVIDENCE',source_coverage:{status:'NOT_CHECKED',reason:evidence.reason,asset_remains_in_discovery:true},delivery:null};
    native_tail?.noteCandidate();
    budget.setMode(mode);
    await assert_execution();
    const admitted=await budget.admitCandidate?.({http_upper_bound:PRODUCTION_PLAN.candidate_http_upper_bound,http_by_provider:PRODUCTION_PLAN.candidate_http_by_provider,candidate_id:instrument.instrument_id,source_cost_token:candidateAdmissionQuote(sources,instrument,run_id)});
    if(admitted?.allowed===false)return {status:'DEFERRED',source_coverage:{status:'NOT_CHECKED',reason:admitted.reason,detail:admitted.detail,...(admitted.surplus_limit?{surplus_limit:admitted.surplus_limit}:{})},delivery:null};
    let checked_result=null,failure_stage='SOURCE_WINDOW',native_ticket=null;
    try {
    // After catalog/discovery, wait BEFORE the fresh phase. Cold upper bound:
    // overview1 + day1 + price(primary/fallback)2 + candles/book2 + optional2
    // + forced delivery price/book2 =10 BingX attempts. Map/TG are separate.
    await await_source_window({provider:'BINGX',cost:10,deadline_ts:clock()+60001,before_wait:assert_execution});
    await assert_execution();
    failure_stage='SOURCE_OVERVIEW';
    const overview=await sources.getOverview({run_id,instruments:[instrument]});
    const overviewFacts=overview.observations?.[0]?.facts??{};
    failure_stage='DAY_GROWTH';
    const day=typeof sources.getDayGrowth==='function'?await sources.getDayGrowth({instrument,run_id,mode}):null;
    failure_stage='SOURCE_CORE';
    const core=await sources.getCore({instrument,run_id,mode,existing_facts:overviewFacts}),previous_wave=await store.get('pump:wave:'+instrumentKey(instrument));
    let input={schema_version:INPUT_SCHEMA,run_id,mode,run_purpose,analysis_ts:clock(),instrument,facts:{...overviewFacts,...core.facts,...(day?.facts??{})},liquidations:emptyMap(),previous_wave};
    failure_stage='ANALYTICS_INITIAL';
    let analysis=analyzePump(input,profile);
    if(analysis.ready){
      failure_stage='OPTIONAL_ENRICHMENT';
      await assert_execution();
      // Optional context shares one deadline; the liquidation map is requested
      // later, only after the refreshed publication plan passes preflight.
      const at=clock(),mandatoryUntil=Math.min(...['price','orderbook','candles'].map(key=>input.facts[key]?.expires_ts??0));
      const deadline_ts=Math.min(at+profile.liquidation_deadline_ms,at+Math.max(0,Math.floor((mandatoryUntil-at)/2)));
      const optional=await sources.getOptional({instrument,run_id,mode,facts:core.facts,deadline_ts,requested_kinds:['trades','funding']});
      input.facts={...input.facts,...optional.facts};
      failure_stage='ANALYTICS_FINAL';
      input.analysis_ts=clock();analysis=analyzePump(input,profile);
    }
    // Spend the existing DELIVERY price/book refresh before freezing the final
    // original. The one-use preparation is bound to that exact stored input.
    let preparation=null,model_level_snapshot=null,model_level_snapshot_capture=null;
    if(publish&&analysis.ready&&!ownerPublicationRefusal(analysis)&&(mode==='MANUAL'||analysis.automatic_eligible)&&delivery.preparePublication){
      failure_stage='PUBLICATION_PREFLIGHT';await assert_execution();
      preparation=await delivery.preparePublication({analysis,input,assert_execution});
      if(preparation&&!preparation.skipped){analysis=preparation.analysis;input=preparation.input;
        model_level_snapshot=preparation.model_level_snapshot??null;model_level_snapshot_capture=preparation.model_level_snapshot_capture??null;}
    }
    if(!input.liquidation_map_diagnostic&&input.liquidations?.status==='NOT_CHECKED'&&input.liquidations?.reason==='OPTIONAL_MAP_NOT_REQUESTED'){
      const refusal=ownerPublicationRefusal(analysis);
      const reason=!analysis.ready?'ANALYSIS_NOT_READY':!publish?'PUBLICATION_DISABLED':refusal?'PUBLICATION_REFUSED':
        mode==='AUTO'&&!analysis.automatic_eligible?'AUTOMATIC_CANDIDATE_NOT_ELIGIBLE':!delivery.preparePublication?'PUBLICATION_PREPARATION_UNAVAILABLE':
        preparation?.skipped?'PUBLICATION_PREPARATION_SKIPPED':'PUBLICATION_PREFLIGHT_RETURNED_NO_RESULT';
      input.liquidation_map_diagnostic={state:'NOT_REQUESTED',stage:'PUBLICATION_PREFLIGHT',reason,response_checked:false,evidence_ref:null};
    }
    // The immutable facts and plan must exist before publication. Derived
    // features, journal and candidate bookkeeping must not spend their TTL.
    failure_stage='SAVE_ORIGINAL';
    const original=await saveAnalysisOriginal(analysis,input,{model_level_snapshot});
    const analysis_key=original.key;let delivered=null,card_id=null,bookkeeping_error=null;
    if(model_level_snapshot_capture)model_level_snapshot_capture={...model_level_snapshot_capture,retention_state:original.model_level_snapshot_state};
    // The anchor's actual recorded_ts must precede the publication event.
    // Persist only its row now; derived work-index operations follow dispatch.
    failure_stage='JOURNAL_ANCHOR';
    if(analysis.ready&&native_tail)await native_tail.persistReady({analysis_key,analysis,input,
      remember:options=>observations.remember(analysis,input,analysis_key,options)});
    else if(analysis.ready)await observations.remember(analysis,input,analysis_key,{defer_index:true});
    try {
    failure_stage='PUBLICATION';
    const preflightRefused=preparation&&!preparation.skipped&&preparation.accepted!==true;
    const publicationRefusal=ownerPublicationRefusal(analysis);
    let native_claim_deferred=false;
    if(native_tail&&analysis.ready){
      try{native_ticket=native_tail.claimCandidate({analysis_key,may_send:publish&&!publicationRefusal&&!preflightRefused&&(mode==='MANUAL'||analysis.automatic_eligible)});}
      catch(error){
        if(!['NATIVE_SQL_QUERY_COUNT_PROTECTED','NATIVE_SQL_RUN_ENVELOPE_EXHAUSTED','NATIVE_STAGE_ACTUAL_ADMISSION_REQUIRED'].includes(error?.code)||store.usage().unknown_ops)throw error;
        native_claim_deferred=true;delivered={state:'DEFERRED',reason:error.code};
      }
    }
    if(preflightRefused)delivered={state:'STALE',reason:preparation.reason??'PUBLICATION_PREFLIGHT_REFUSED'};
    if(publish&&analysis.ready&&publicationRefusal)delivered={state:'SUPPRESSED',reason:publicationRefusal};
    if(!native_claim_deferred&&publish&&analysis.ready&&!publicationRefusal&&!preflightRefused&&(mode==='MANUAL'||analysis.automatic_eligible)){
      await assert_execution();
      const expires=Math.min(...['price','orderbook','candles'].map(key=>input.facts[key]?.expires_ts??0));
      if(expires>clock()){
        const card=await delivery.enqueue({...analysis,source_input_key:analysis_key},{mode,expires_ts:expires,update_kind:analysis.update_kind??null});
        card_id=card.card_id;
        try{
          delivered=await delivery.dispatch(card.card_id,{preparation_token:preparation?.preparation_token??null,native_stage:native_ticket?native_tail.requiredToken(native_ticket):null});
        }catch(error){
          const code=error?.code??'DELIVERY_DISPATCH_EXCEPTION';
          // A native SQL/CAS error can leave the durable state or cost unknown.
          // Preserve the original and let the existing fail-closed run path stop.
          if(store.usage?.().unknown_ops>0||/NATIVE_|STATE_CAS|STATE_PAIR/.test(code))throw error;
          // Keep the candidate and map row. Delivery reports whether dispatch
          // reached its durable send marker; only later receipt evidence can
          // confirm SENT. The map outcome is never inferred from this error.
          const possible=error?.send_attempted!==false;
          delivered={state:possible?'UNKNOWN':'ERROR',card_id,
            reason:possible?'DELIVERY_DISPATCH_EXCEPTION':'DELIVERY_DISPATCH_FAILED_BEFORE_SEND',error_code:code};
        }
      }else delivered={state:'STALE',reason:'MANDATORY_FACT_EXPIRED_BEFORE_PUBLICATION'};
    }
    } finally {
      try{failure_stage='ANALYSIS_INDEX';await indexAnalysis(analysis,input,analysis_key,{native_ticket});}
      catch(error){if(!delivered)throw error;bookkeeping_error=error.code??'POST_PUBLICATION_INDEX_FAILED';}
    }
    if(card_id&&native_tail)bookkeeping_error??='NATIVE_REGISTRATION_PENDING';
    else if(card_id&&!bookkeeping_error){try{
      const registration=await recordPublished(card_id,{analysis_registered:true});
      if(delivered?.reason?.startsWith('DELIVERY_DISPATCH_')&&registration?.terminal===true){
        delivered={state:registration.state,card_id,...(registration.message_id?{message_id:registration.message_id}:{}),
          ...(registration.state==='SENT'?{receipt_readback:true}:{reason:delivered.reason,error_code:delivered.error_code})};
      }
    }catch(error){bookkeeping_error=error.code??'POST_PUBLICATION_REGISTRATION_FAILED';}}
    const source_coverage={...(core.coverage&&typeof core.coverage==='object'?core.coverage:{status:'INCOMPLETE'}),
      // One candidate row lives inside the existing pump:run write; no extra D1 operation.
      liquidations:await liquidationMapCoverage(input,analysis,{run_id,analysis_key,model_level_snapshot_capture})};
    checked_result={analysis_key,analysis,delivery:delivered,source_coverage,...(bookkeeping_error?{bookkeeping_error}:{}),...(admitted?.candidate_quota?{candidate_quota:admitted.candidate_quota}:{})};
    return checked_result;
    } catch(error) {
      if(error&&typeof error==='object'){error.pump_candidate_admitted=admitted?.allowed===true;error.pump_candidate_failure_stage=failure_stage;}
      throw error;
    } finally {
      if(admitted?.surplus_grant_id){
        try{await budget.closeCandidate({candidate_id:instrument.instrument_id,surplus_grant_id:admitted.surplus_grant_id,native_stage:native_tail?.endToken()??null});}
        catch(error){if(!checked_result?.delivery)throw error;const reason=error.code??'POST_PUBLICATION_CANDIDATE_CLOSE_FAILED';checked_result.bookkeeping_error??=reason;checked_result.candidate_close_error=reason;}
      }
      if(native_ticket)await native_tail.finishCandidate(native_ticket,{card_id:checked_result?.delivery?.card_id??null,delivery_state:checked_result?.delivery?.state??null});
    }
  }
  async function recordPublished(card_id,{analysis_registered=false}={}){
    const card=await store.get('pump:card:'+card_id);if(!card)return null;
    // A prior executor may have stopped after the receipt and before indexing.
    // Recover only the journal from its original; never replace newer wave or
    // candidate state, retime facts, or send the terminal card again.
    if(!analysis_registered&&['SENT','UNKNOWN','ERROR','STALE'].includes(card.state)&&card.analysis?.source_input_key){
      const key=card.analysis.source_input_key,saved=await store.get(key);
      if(!saved?.analysis||!saved.input||key!=='pump:analysis:'+await textHash(JSON.stringify(saved.analysis)))throw Error('ORIGINAL_PUBLICATION_ANALYSIS_REQUIRED');
      const {source_input_key,...analysis}=card.analysis;
      if(JSON.stringify(analysis)!==JSON.stringify(saved.analysis))throw Error('ORIGINAL_PUBLICATION_ANALYSIS_CONFLICT');
      if(retained_features&&saved.analysis.ready)await retained_features.remember(key);
      await observations.remember(saved.analysis,saved.input,key);
    }
    if(['SENT','UNKNOWN','ERROR','STALE'].includes(card.state)){
      const registered=await observations.publication(card_id);
      if(registered?.status==='QUARANTINED')throw Object.assign(Error('PUBLICATION_JOURNAL_QUARANTINED'),{code:'PUBLICATION_JOURNAL_QUARANTINED'});
    }
    const terminal=['SENT','UNKNOWN','ERROR','STALE','SUPPRESSED'].includes(card.state);
    if(terminal)await delivery.acknowledge(card_id);
    return {card_id,state:card.state,terminal,...(card.state==='SENT'&&card.message_id?{message_id:String(card.message_id)}:{})};
  }
  async function repairNativeReference(reference,db,native_stage){
    const key=reference?.analysis_key,saved=typeof key==='string'?await db.get(key):null;
    if(!saved?.analysis||!saved.input||key!=='pump:analysis:'+await textHash(JSON.stringify(saved.analysis)))throw Error('NATIVE_RECOVERY_ORIGINAL_HASH_REQUIRED');
    const raw=createOutcomeJournal({store:db,profile,clock,evidence_class,retained_features:null});
    await raw.remember(saved.analysis,saved.input,key,{defer_index:false,ready_reference:reference});
    let card=null;
    const ids=reference.card_id?[reference.card_id]:[
      'PUMP:'+await textHash(saved.analysis.instrument.instrument_id+'|'+saved.analysis.wave_id+'|'+await textHash(saved.analysis.card_text)),
      'PUMP:'+await textHash(saved.analysis.instrument.instrument_id+'|'+saved.analysis.wave_id+'|'+await textHash(saved.analysis.card_text)+'|'+key)];
    for(const id of ids){const candidate=await db.get('pump:card:'+id);if(candidate?.analysis?.source_input_key===key){card=candidate;break;}}
    // Settle interrupted/expired saved work without any call to dispatch.
    // Cost delta versus F696 RECOVER_ONE: <=one singleAtomic plus one get,
    // <=11Q/11Rhint/10Whint. SOURCE/ROOT must include it in its frozen plan.
    if(card&&(card.state==='SENDING'&&Number.isSafeInteger(card.claim_until)&&card.claim_until<=clock()||
      ['READY','RETRYABLE'].includes(card.state)&&Number.isSafeInteger(card.expires_ts)&&card.expires_ts<=clock())){
      const cardKey='pump:card:'+card.card_id;
      await db.atomic(cardKey,current=>{
        if(!current)return {state:current,result:true};
        const at=clock();
        if(current.state==='SENDING'&&Number.isSafeInteger(current.claim_until)&&current.claim_until<=at){
          const possible=current.delivery_schema!=='PUMP_DELIVERY_V2'||Number.isSafeInteger(current.send_started_ts);
          return {state:{...current,state:possible?'UNKNOWN':'ERROR',owner:null,claim_until:null,
            updated_ts:at,reason:possible?'SENDER_INTERRUPTED_AFTER_POSSIBLE_SEND':'SENDER_INTERRUPTED_BEFORE_SEND'},result:true};
        }
        if(['READY','RETRYABLE'].includes(current.state)&&Number.isSafeInteger(current.expires_ts)&&current.expires_ts<=at)
          return {state:{...current,state:'STALE',updated_ts:at,reason:'CARD_EXPIRED_DURING_SAVED_RECOVERY'},result:true};
        return {state:current,result:true};
      });
      card=await db.get(cardKey);
      if(!card||card.analysis?.source_input_key!==key)throw Error('NATIVE_RECOVERY_CARD_READBACK_REQUIRED');
    }
    let registration=null;
    if(card&&['SENT','UNKNOWN','ERROR','STALE'].includes(card.state))registration=await raw.publication(card.card_id,{defer_heavy:true});
    else if(!card)registration=await raw.sync('pump:journal:'+saved.analysis.instrument.instrument_id+':'+saved.analysis.wave_id,{defer_heavy:true});
    if(registration?.status==='QUARANTINED')throw Error('NATIVE_RECOVERY_JOURNAL_QUARANTINED');
    if(!card&&!registration?.summary_record_id)return false;
    if(retained_features){
      const remembered=await retained_features.remember(key);
      if(remembered?.status!=='SAVED')return false;
      if(registration?.summary_record_id){
        const signal=await db.get(registration.signal_id),record=await db.get(registration.summary_record_id);
        const projected=await retained_features.record(signal,record);
        if(projected?.status!=='SAVED')return false;
      }
    }
    // The work reference is acknowledged only after raw required registration
    // and all requested feature projections have actually completed.
    if(card){
      if(!registration?.summary_record_id)return false;
      await delivery.acknowledge(card.card_id,{native_stage});
    }
    return true;
  }
  async function checkOutcomes({run_id,limit=20,native_stage=null}){
    const db=native_stage?store.withStage(native_stage):store;
    const stageOutcomeWork=native_stage?createOutcomeWorkIndex({store:db}):outcomeWork;
    const stageObservations=native_stage?createOutcomeJournal({store:db,profile,clock,evidence_class,retained_features,continuation_bounds:{fold_records:1}}):observations;

    if(!automaticWindowOpen(clock()))return [];
    budget.setMode('STATISTICS');
    const page=await stageOutcomeWork.page({limit}),results=[];if(!page.ready)return [{status:'DEFERRED',reason:'WORK_INDEX_MIGRATING'}];
    for(const {id:key} of page.items){
      if(store.admission&&typeof store.usage==='function'){const used=store.usage();if(used.rows_read+500>store.admission.max_rows_read||used.rows_written+30>store.admission.max_rows_written){results.push({status:'DEFERRED',reason:'STATISTICS_NATIVE_ENVELOPE_PROTECTED'});break;}}
      const signal=await db.get(key);if(!signal)throw Error('SAVED_OUTCOME_SIGNAL_MISSING');
      if(!productionRecord({origin:signal.origin})){
        const evidence_key='pump:work-exclusion:outcomes:'+await textHash(key);
        await db.set(evidence_key,{schema:'PUMP_OUTCOME_WORK_EXCLUSION_V1',signal_id:signal.signal_id,origin:signal.origin,reason:'TEST_OR_UNCLASSIFIED_ORIGIN_RETAINED_FOR_AUDIT'});
        await stageOutcomeWork.complete(key,{evidence_key});results.push({signal_id:signal.signal_id,status:'SKIPPED_NON_PRODUCTION',reason:'TEST_OR_UNCLASSIFIED_ORIGIN_RETAINED_FOR_AUDIT'});continue;
      }
      if(signal.deadline_ts>clock())continue;
      const saved=await db.get('pump:outcome:'+signal.signal_id);if(saved?.status==='HIT'||saved?.status==='MISS'){const evidence_key=await stageObservations.record(signal,saved);await stageOutcomeWork.complete(key,{evidence_key});continue;}
      const summary=budget.summary();if(summary.lanes.statistics>=summary.limits.lanes.statistics||summary.total>=summary.limits.http_per_run){results.push({status:'DEFERRED',reason:'STATISTICS_HTTP_BUDGET_EXHAUSTED'});break;}
      if(typeof sources.getOutcomeHistory!=='function'){results.push({signal_id:signal.signal_id,status:'UNKNOWN',reason:'OUTCOME_HISTORY_ROUTE_NOT_CONNECTED'});continue;}
      const history=await sources.getOutcomeHistory({instrument:signal.instrument,run_id,start_ts:signal.t0,end_ts:signal.deadline_ts});
      if(/BUDGET|RESERVE|EXHAUSTED|BACKOFF/.test(history.coverage?.reason??history.facts?.candles?.reason??'')){results.push({signal_id:signal.signal_id,status:'DEFERRED',reason:history.coverage?.reason??history.facts.candles.reason});break;}
      const outcome=evaluateOutcome({signal,candles:history.facts?.candles?.value??[],price_points:[],as_of_ts:clock()});
      await db.set('pump:outcome:'+signal.signal_id,outcome);const evidence_key=await stageObservations.record(signal,outcome);results.push(outcome);
      if(['HIT','MISS'].includes(outcome.status))await stageOutcomeWork.complete(key,{evidence_key});
    }
    if(native_stage)await stageObservations.catchUp({max_records:1,maturity_limit:1});
    return results;
  }
  function capacity(){
    if(native_tail&&!native_tail.canCheckCandidate())return false;
    const summary=budget.summary(),manual=summary.mode==='AUTO'?summary.limits.manual_http_run_reserve:0;
    const candidate=profile.core_http_upper_bound+(profile.optional_http_upper_bound??2)+(profile.map_http_upper_bound??1)+profile.delivery_http_reserve;
    const http=summary.total+candidate+manual<=summary.limits.http_per_run&&summary.lanes.hot+candidate+manual<=summary.limits.lanes.hot;
    if(!http)return false;
    if(store.admission&&typeof store.usage==='function'){const used=store.usage();return used.rows_read+profile.core_sql_upper_bound.rows_read+profile.delivery_sql_reserve.rows_read<=store.admission.max_rows_read&&used.rows_written+profile.core_sql_upper_bound.rows_written+profile.delivery_sql_reserve.rows_written<=store.admission.max_rows_written;}
    return true;
  }

  async function execute({mode='AUTO',symbol=null,run_id=crypto.randomUUID(),publish=true,request_id=crypto.randomUUID(),context_symbol=null}={}){
    if(mode==='AUTO'&&!automaticWindowOpen(clock()))return {status:'OUTSIDE_AUTOMATIC_WINDOW',run_id};
    native_tail?.beginRun({operation_mode:mode});
    let manual;if(mode==='MANUAL'){try{manual=await enqueueManual(symbol,{request_id,publish,context_symbol});}catch(error){if(store.usage?.().unknown_ops===0)native_tail?.endRun();throw error;}if(manual.status!=='QUEUED'){native_tail?.endRun();return manual;}}
    const owner=crypto.randomUUID();let claimed;
    try{claimed=await store.atomic('pump:executor',current=>{
      if(current?.owner&&current.expires_ts>clock())return {state:current,result:false};
      return {state:{owner,run_id,expires_ts:clock()+profile.executor_lease_ms},result:true};
    });
    }catch(error){if(store.usage?.().unknown_ops===0)native_tail?.endRun();throw error;}
    if(!claimed){native_tail?.endRun();return manual??{status:'EXECUTOR_BUSY',run_id};}
    const assert_execution=async()=>{
      const valid=await store.atomic('pump:executor',current=>{
        if(current?.owner!==owner||current.expires_ts<=clock())return {state:current,result:false};
        return {state:{...current,expires_ts:clock()+profile.executor_lease_ms},result:true};
      });
      if(!valid)throw Object.assign(Error('EXECUTOR_LEASE_EXPIRED'),{code:'EXECUTOR_LEASE_EXPIRED'});
    };
    const result={run_id,status:'COMPLETE',checked:[],manual:[],coverage:null,outcomes:[],delivery:[],errors:[],candidate_selection:[],candidate_selection_truncated:false};
    try{
      const sourceCatalog=await sources.getCatalog({run_id,purpose:mode==='AUTO'?'DISCOVERY':'CORE'}),catalog={...sourceCatalog,instruments:sourceCatalog.instruments.filter(i=>!ownerInstrumentExcluded(i))};result.catalog_coverage={...catalog.coverage,owner_delivery_excluded:sourceCatalog.instruments.filter(ownerInstrumentExcluded).map(i=>i.instrument_id),verified_crypto_count:sourceCatalog.instruments.length,delivery_eligible_verified_count:catalog.instruments.length};
      const evidence=catalog.instruments.map(assess_source_evidence),reasons={};
      for(const row of evidence)if(!row.eligible)reasons[row.reason]=(reasons[row.reason]??0)+1;
      result.source_evidence_coverage={eligible_for_deep_check:evidence.filter(r=>r.eligible).length,temporarily_deferred:evidence.filter(r=>!r.eligible).length,reason_counts:reasons,not_an_asset_exclusion:true,current_CORE_proven:false};
      if(result.source_evidence_coverage.temporarily_deferred){result.status='INCOMPLETE';result.errors.push({reason:'SOURCE_EVIDENCE_PENDING',count:result.source_evidence_coverage.temporarily_deferred});}
      if(!catalog.instruments.length){result.status='INCOMPLETE';result.errors.push(catalog.coverage.reason??'NO_VERIFIED_INSTRUMENTS');}
      const unresolved=(catalog.unqualified??[]).filter(row=>['CRYPTO_ASSET_IDENTITY_UNQUALIFIED','CATALOG_REGISTRY_IDENTITY_MISMATCH','MISSING_OR_DUPLICATE_NATIVE_SYMBOL','INVALID_CATALOG_ROW'].includes(row.reason));
      if(unresolved.length){result.status='INCOMPLETE';result.errors.push({reason:'UNIVERSE_QUALIFICATION_INCOMPLETE',unqualified:unresolved.length});}
      if(mode==='AUTO'&&catalog.instruments.length)result.coverage=await updateDiscovery(catalog,run_id);
      let job,queuedManualAttempts=0;
      for(;;){
        try{await assert_execution();}catch{result.status='INCOMPLETE';result.errors.push('EXECUTOR_LEASE_EXPIRED');break;}
        const pending=await manualWork.page({limit:1,advance:false});if(!pending.ready){result.status='INCOMPLETE';result.errors.push('WORK_INDEX_MIGRATING');break;}
        const queuedNative=!!native_tail&&mode==='AUTO',hasManual=queuedNative?pending.items.length>0:pending.scanned>0;
        if(queuedNative&&hasManual&&queuedManualAttempts>=1){result.status='INCOMPLETE';result.errors.push('QUEUED_MANUAL_CARRIED_ONE_PER_NATIVE_RUN');break;}
        budget.setMode(hasManual?'MANUAL':mode);
        if(!capacity()){result.status='INCOMPLETE';result.errors.push('RUN_RESOURCES_DEFERRED');break;}
        let manualTicket=null;
        if(queuedNative&&hasManual){
          try{manualTicket=native_tail.claimQueuedManual({request_id:pending.items[0].id});}
          catch(error){
            if(!['NATIVE_SQL_QUERY_COUNT_PROTECTED','NATIVE_SQL_RUN_ENVELOPE_EXHAUSTED','NATIVE_STAGE_ACTUAL_ADMISSION_REQUIRED'].includes(error?.code)||store.usage().unknown_ops>0)throw error;
            result.status='INCOMPLETE';result.errors.push('QUEUED_MANUAL_TAIL_DEFERRED');break;
          }
          queuedManualAttempts++;
        }
        try{
        job=queuedNative&&!hasManual?null:await claimManual(owner,{native_ticket:manualTicket,request_id:manualTicket?pending.items[0].id:null});
        if(job){
          const matches=catalog.instruments.filter(i=>symbolKey(i.native_symbol)===job.symbol||i.base.toUpperCase()===job.symbol);
          let answer;
          if(ownerInstrumentExcluded(job.symbol))answer={status:'OWNER_ASSET_DELIVERY_EXCLUDED',symbol:job.symbol};
          else if(matches.length!==1)answer={status:matches.length?'AMBIGUOUS_SYMBOL':'INSTRUMENT_NOT_QUALIFIED',symbol:job.symbol,candidates:matches.map(i=>i.native_symbol)};
          else try{answer=await checkInstrument(matches[0],{run_id,mode:'MANUAL',publish:job.publish,assert_execution});}catch(error){answer={status:'ERROR',reason:error.code??'MANUAL_ANALYSIS_ERROR'};}
          await finishManual(job,answer,{native_ticket:manualTicket});result.manual.push({request_id:job.request_id,result:answer});if(answer.bookkeeping_error)break;continue;
        }
        }finally{if(manualTicket)native_tail.releaseQueuedManual(manualTicket);}
        if(mode!=='AUTO'||!automaticWindowOpen(clock()))break;
        budget.setMode('AUTO');const instrument=await selectAutomatic(catalog,result);if(!instrument)break;
        try{const checked=await checkInstrument(instrument,{run_id,mode:'AUTO',publish,assert_execution});if(checked.status==='DEFERRED'&&!checked.analysis){result.status='INCOMPLETE';(result.deferred??=[]).push({instrument_id:instrument.instrument_id,...checked});result.errors.push('SOURCE_BUDGET_DEFERRED');break;}result.checked.push(checked);if(checked.bookkeeping_error)break;if(globalBudgetReason(checked)){result.status='INCOMPLETE';result.errors.push('SOURCE_BUDGET_DEFERRED');break;}}
        catch(error){
          const nativeKnown=typeof store.usage!=='function'||store.usage().unknown_ops===0;
          const failedAdmitted=nativeKnown&&error?.pump_candidate_admitted===true&&error?.pump_candidate_failure_stage!=='SOURCE_WINDOW'&&!(error instanceof BudgetRefusal)&&!/EXECUTOR|AUTOMATIC_WINDOW|PROTECTED_DAY|MONTH_EXHAUSTED|PROVIDER_SECOND|PROVIDER_MINUTE|PROVIDER_BACKOFF|NATIVE_SQL|SHARED_NATIVE|SOURCE_WINDOW/.test(error?.code??'');
          const stage=['SOURCE_WINDOW','SOURCE_OVERVIEW','DAY_GROWTH','SOURCE_CORE','ANALYTICS_INITIAL','OPTIONAL_ENRICHMENT','ANALYTICS_FINAL','PUBLICATION_PREFLIGHT','SAVE_ORIGINAL','JOURNAL_ANCHOR','PUBLICATION','ANALYSIS_INDEX'].includes(error?.pump_candidate_failure_stage)?error.pump_candidate_failure_stage:null;
          result.errors.push({instrument_id:instrument.instrument_id,reason:error?.code??'CANDIDATE_ERROR',...(stage?{failure_stage:stage}:{}),...(error instanceof Error?{error_type:['Error','TypeError','RangeError','SyntaxError'].includes(error.name)?error.name:'OTHER_ERROR'}:{}),failed_admitted_attempt:failedAdmitted});
          await store.atomic('pump:candidate-queue',queue=>{if(queue?.[instrument.instrument_id]){const at=clock();queue[instrument.instrument_id].next_check_ts=at+profile.candidate_recheck_ms;if(failedAdmitted)queue[instrument.instrument_id].last_failed_admitted_attempt_ts=at;}return {state:queue,result:true};});
        }
      }
      const bookkeeping_errors=[...result.checked,...result.manual.map(row=>row.result)].filter(row=>row.bookkeeping_error);
      if(bookkeeping_errors.length){result.status='INCOMPLETE';result.errors.push(...bookkeeping_errors.map(row=>({analysis_key:row.analysis_key,reason:row.bookkeeping_error,delivery_state:row.delivery?.state??null})));}
      if(native_tail){
        result.native_recovery=await native_tail.repairOne(repairNativeReference);
        if(automaticWindowOpen(clock()))result.outcomes=await native_tail.outcomeOne(token=>checkOutcomes({run_id,limit:1,native_stage:token}));
      }else if(!bookkeeping_errors.length) {
      // Repair a receipt-backed signal after a prior process stopped between
      // the durable SENT acknowledgement and outcome registration.
      const deliveryIds=await delivery.pending({limit:20});for(const id of deliveryIds)await recordPublished(id);
      await assert_execution();
      result.delivery=await delivery.drain();
      for(const item of result.delivery){
        const registration=await recordPublished(item.card_id);
        if(registration?.terminal){
          for(const candidate of [...result.checked,...result.manual.map(row=>row.result)]){
            if(candidate.delivery?.card_id!==item.card_id||!candidate.delivery.reason?.startsWith('DELIVERY_DISPATCH_'))continue;
            candidate.delivery={state:registration.state,card_id:item.card_id,...(registration.message_id?{message_id:registration.message_id}:{}),
              ...(registration.state==='SENT'?{receipt_readback:true}:{reason:candidate.delivery.reason,error_code:candidate.delivery.error_code})};
          }
        }
      }
      if(automaticWindowOpen(clock())){await observations.syncTerminal();result.outcomes=await checkOutcomes({run_id});}
      }
      const unresolvedDispatch=[...result.checked,...result.manual.map(row=>row.result)].filter(row=>row.delivery?.reason?.startsWith('DELIVERY_DISPATCH_'));
      if(unresolvedDispatch.length){result.status='INCOMPLETE';result.errors.push(...unresolvedDispatch.map(row=>({analysis_key:row.analysis_key,reason:'DELIVERY_DISPATCH_OUTCOME_UNRESOLVED',card_id:row.delivery.card_id??null})));}
      if(result.coverage?.status==='INCOMPLETE'||result.errors.length)result.status='INCOMPLETE';
      const ready=result.checked.filter(r=>r.analysis?.ready&&r.analysis.automatic_eligible).length;
      result.discovery_result=result.status==='INCOMPLETE'?'INCOMPLETE_COVERAGE_OR_RESOURCES':ready?'READY_IDEAS_FOUND':'NO_READY_IDEAS_IN_CHECKED_SCOPE';
      result.resources=budget.summary();result.end_run_write_attempted=true;await (native_tail?native_tail.endStore():store).set('pump:run:'+run_id,result);return manual?{...result,request_id:manual.request_id,manual_result:await getManualResult(manual.request_id)}:result;
    }catch(error){
      result.status='INCOMPLETE';result.errors.push(error?.code??'RUN_INTERRUPTED');
      if(store.usage?.().unknown_ops===0&&!result.end_run_write_attempted){result.end_run_write_attempted=true;await (native_tail?native_tail.endStore():store).set('pump:run:'+run_id,result);}
      throw error;
    }finally{
      await (native_tail?native_tail.endStore():store).atomic('pump:executor',current=>({state:current?.owner===owner?{owner:null,run_id,released_ts:clock()}:current,result:true}));
      native_tail?.endRun();
    }
  }
  return {execute,enqueueManual,getManualResult,checkInstrument,checkOutcomes,getSummary:observations.summary};
}
