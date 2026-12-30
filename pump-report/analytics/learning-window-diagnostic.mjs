import {createHash} from 'node:crypto';

export const LEARNING_WINDOW_DIAGNOSTIC_VERSION='pump-learning-window-diagnostic-v2-20261230';
export const MINUTE_MS=60_000;
export const FEATURE_MINUTES=75;
export const TARGET_MINUTES=15;
const MAX_ROWS=4096,MAX_BYTES=32_000_000;
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=512;
const time=v=>Number.isSafeInteger(v)&&v>0;
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const stable=v=>v&&typeof v==='object'?Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const hash=v=>createHash('sha256').update(stable(v)).digest('hex');
const countIssues=rows=>Object.fromEntries([...new Set(rows.flatMap(r=>r.issues))].sort().map(k=>[k,rows.filter(r=>r.issues.includes(k)).length]));
const identityFields=['instrument_id','asset_id','venue','market_type','native_symbol','base','quote','settle'];
const identityOf=v=>Object.fromEntries(identityFields.map(k=>[k,v?.[k]??null]));
const identityValid=v=>identityFields.every(k=>text(v?.[k]));
const identityKey=v=>stable(identityOf(v));
const windowKey=w=>JSON.stringify([w.identity?.instrument_id,w.wave_id,w.cutoff_ms]);

function bounded(value,maxRows=MAX_ROWS){
  if(!Array.isArray(value)||value.length>maxRows)throw Error('LEARNING_INPUT_BOUND_EXCEEDED');
  let encoded;try{encoded=JSON.stringify(value);}catch{throw Error('LEARNING_JSON_INPUT_REQUIRED');}
  if(new TextEncoder().encode(encoded).byteLength>MAX_BYTES)throw Error('LEARNING_INPUT_BOUND_EXCEEDED');
}
function barValid(bar,expectedOpen,identity){
  if(!bar||bar.open_ts!==expectedOpen||bar.close_ts!==expectedOpen+MINUTE_MS||bar.closed!==true)return false;
  if(![bar.open,bar.high,bar.low,bar.close].every(finite)||bar.low<=0||bar.high<Math.max(bar.open,bar.close)||bar.low>Math.min(bar.open,bar.close))return false;
  for(const k of ['instrument_id','asset_id','venue','market_type','native_symbol','base','quote','settle'])if(bar[k]!==undefined&&bar[k]!==identity[k])return false;
  return true;
}
function clockIssues(s,cutoff,asOf,kind){
  const out=[];
  if(!time(s?.event_ts)||!time(s?.received_ts)||!time(s?.expires_ts)||s.event_ts>s.received_ts||s.received_ts>s.expires_ts)out.push(kind+'_CLOCK_INVALID');
  if(time(s?.received_ts)&&s.received_ts>asOf)out.push(kind+'_RECEIVED_AFTER_AS_OF');
  else if(kind==='FEATURE'){
    if(s.event_ts>cutoff||s.received_ts>cutoff)out.push('FEATURE_AFTER_CUTOFF');
    if(s.expires_ts<=cutoff)out.push('FEATURE_STALE_AT_CUTOFF');
  }else if(s.event_ts<=cutoff)out.push('TARGET_NOT_AFTER_CUTOFF');
  if(s?.first_available_ms===null||s?.first_available_ms===undefined)out.push(kind+'_FIRST_AVAILABLE_UNPROVEN');
  else if(!time(s.first_available_ms)||!time(s.received_ts)||s.first_available_ms<s.received_ts)out.push(kind+'_AVAILABILITY_CLOCK_INVALID');
  else if(s.first_available_ms>asOf)out.push(kind+'_FIRST_AVAILABLE_AFTER_AS_OF');
  else if(kind==='FEATURE'&&s.first_available_ms>cutoff)out.push('FEATURE_NOT_AVAILABLE_AT_CUTOFF');
  return out;
}
function decisionFirstSeenIssues(w,cutoff,asOf){
  const d=w?.decision_first_seen;
  if(!d||typeof d!=='object'||d.schema!=='decision-first-seen-v1'||!time(d.first_seen_ms)||!text(d.evidence_ref))return ['DECISION_FIRST_SEEN_UNPROVEN'];
  if(d.original_ref!==w.original_ref||d.analysis_key!==w.analysis_key||d.analysis_sha256!==w.analysis_sha256)return ['DECISION_FIRST_SEEN_BINDING_MISMATCH'];
  const out=[];
  if(d.first_seen_ms>cutoff)out.push('DECISION_FIRST_SEEN_AFTER_CUTOFF');
  if(d.first_seen_ms>asOf)out.push('DECISION_FIRST_SEEN_AFTER_AS_OF');
  return out;
}
function median(xs){const a=[...xs].sort((x,y)=>x-y),m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;}
function priceResponse(feature,target){
  const ranges=[];for(let i=0;i<60;i+=5){const g=feature.slice(i,i+5);ranges.push(Math.max(...g.map(x=>x.high))-Math.min(...g.map(x=>x.low)));}
  const r0=median(ranges),impulse=feature[74].close-feature[59].close;
  if(!finite(r0)||r0<=0)return {label:null,reason:'NON_POSITIVE_R0'};
  if(impulse===0)return {label:null,reason:'FLAT_IMPULSE'};
  const aligned=Math.sign(impulse)*(target[14].close-feature[74].close);
  return {label:aligned>=r0?'CONTINUATION':aligned<=-r0?'REVERSAL':'MIDDLE',label_kind:'PRICE_RESPONSE_NOT_LIQUIDATION',r0,aligned_move:aligned};
}
function classifyOiSnapshot(fact,identity,cutoff,asOf){
  const status=fact?.status;
  if(!fact||['NOT_CHECKED','NOT_REQUESTED','UNKNOWN','UNSUPPORTED','MISSING'].includes(status)||status!=='USABLE')return {state:'UNKNOWN',reason:status??'FACT_MISSING'};
  const ids=identityFields.every(k=>fact[k]===undefined||fact[k]===identity[k]);
  const c=fact.coverage??{};
  if(!ids||fact.origin!=='OBSERVED'||c.complete!==true||!text(fact.unit)||!text(fact.unit_evidence_ref)||!text(fact.evidence_ref)||
    !time(fact.event_ts)||!time(fact.received_ts)||!time(fact.first_available_ms)||!time(fact.expires_ts)||
    fact.event_ts>fact.received_ts||fact.received_ts>fact.first_available_ms||fact.first_available_ms>asOf||fact.expires_ts<=cutoff)
    return {state:'UNKNOWN',reason:'OI_PROVENANCE_OR_CLOCK_UNQUALIFIED'};
  const value=typeof fact.value==='string'&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(fact.value)?Number(fact.value):fact.value;
  if(!finite(value)||value<0)return {state:'UNKNOWN',reason:'OI_VALUE_INVALID'};
  return value===0?{state:'VERIFIED_ZERO',unit:fact.unit}:{state:'VERIFIED_VALUE',unit:fact.unit};
}

// Diagnostic only. It validates clocked, complete 75+15 minute windows and
// derives a price-response label; it never fits a model or labels liquidation.
export function auditLearningWindows(rows,{as_of_ms,split_ms=null}={}){
  bounded(rows);if(!time(as_of_ms))throw Error('LEARNING_AS_OF_REQUIRED');
  const prepared=rows.map((w,index)=>{
    const issues=[];
    if(!identityValid(w?.identity)||!text(w?.wave_id)||!time(w?.cutoff_ms))issues.push('WINDOW_IDENTITY_OR_CUTOFF_INVALID');
    const id=w?.identity??{},feature=w?.feature??{},target=w?.target??{},cutoff=w?.cutoff_ms;
    if(!text(w?.original_ref)||!text(w?.analysis_key)||!(/^[a-f0-9]{64}$/.test(w?.analysis_sha256??'')))issues.push('ORIGINAL_BINDING_UNQUALIFIED');
    if(!['OBSERVED','ARTIFICIAL'].includes(w?.evidence_class))issues.push('NON_OBSERVED_ORIGIN');
    issues.push(...decisionFirstSeenIssues(w,cutoff,as_of_ms));
    issues.push(...clockIssues(feature,cutoff,as_of_ms,'FEATURE'),...clockIssues(target,cutoff,as_of_ms,'TARGET'));
    const fs=feature.minutes,ts=target.minutes;
    if(!Array.isArray(fs)||fs.length!==FEATURE_MINUTES)issues.push('FEATURE_FRAGMENT');
    if(!Array.isArray(ts)||ts.length!==TARGET_MINUTES)issues.push('TARGET_FRAGMENT');
    const f=Array.isArray(fs)?fs:[],t=Array.isArray(ts)?ts:[];
    if(f.length===FEATURE_MINUTES)for(let i=0;i<FEATURE_MINUTES;i++)if(!barValid(f[i],cutoff-(FEATURE_MINUTES-i)*MINUTE_MS,id)){issues.push('FEATURE_MINUTE_GAP_OR_CONFLICT');break;}
    if(t.length===TARGET_MINUTES)for(let i=0;i<TARGET_MINUTES;i++)if(!barValid(t[i],cutoff+i*MINUTE_MS,id)){issues.push('TARGET_MINUTE_GAP_OR_CONFLICT');break;}
    if(time(target?.event_ts)&&target.event_ts!==cutoff+TARGET_MINUTES*MINUTE_MS)issues.push('TARGET_END_MISMATCH');
    const oi=classifyOiSnapshot(w?.oi,id,cutoff,as_of_ms);
    const result= f.length===FEATURE_MINUTES&&t.length===TARGET_MINUTES&&!issues.length ? priceResponse(f,t) : {label:null,reason:'WINDOW_INCOMPLETE'};
    if(result.reason)issues.push(result.reason);
    const featureFingerprint= f.length===FEATURE_MINUTES?hash({identity:identityOf(id),cutoff_ms:cutoff,minutes:f.map(b=>[b.open_ts,b.close_ts,b.open,b.high,b.low,b.close])}):null;
    return {index,key:windowKey(w),identity:identityOf(id),wave_id:w?.wave_id??null,cutoff_ms:cutoff??null,feature_fingerprint:featureFingerprint,
      label:result.label??null,label_kind:result.label?(w.evidence_class==='ARTIFICIAL'?'ARTIFICIAL_PRICE_RESPONSE_NOT_LIQUIDATION':'PRICE_RESPONSE_NOT_LIQUIDATION'):null, r0:result.r0??null, aligned_move:result.aligned_move??null,
      decision_first_seen_ms:time(w?.decision_first_seen?.first_seen_ms)?w.decision_first_seen.first_seen_ms:null,
      label_known_ms:time(target?.first_available_ms)?target.first_available_ms:null,oi,issues:[...new Set(issues)],evidence_class:w?.evidence_class??null};
  });
  const byKey=new Map();for(const r of prepared){const xs=byKey.get(r.key)??[];xs.push(r);byKey.set(r.key,xs);}
  let duplicates=0,conflicts=0;
  for(const xs of byKey.values())if(xs.length>1){
    const raw=xs.map(x=>stable(rows[x.index]));if(raw.every(x=>x===raw[0])){duplicates+=xs.length-1;for(const x of xs.slice(1))x.issues.push('EXACT_DUPLICATE_REPLAY');}
    else{conflicts++;for(const x of xs)x.issues.push('SAME_WINDOW_CONFLICT');}
  }
  const byWave=new Map();for(const r of prepared){const k=JSON.stringify([r.identity.asset_id,r.wave_id]);const xs=byWave.get(k)??[];xs.push(r);byWave.set(k,xs);}
  let contractSwitches=0;for(const xs of byWave.values())if(new Set(xs.map(x=>identityKey(x.identity))).size>1){contractSwitches++;for(const x of xs)x.issues.push('CONTRACT_CHANGED_WITHIN_WAVE');}
  const minuteOwners=new Map();for(const r of prepared){const w=rows[r.index];for(const [kind,bars]of [['FEATURE',w.feature?.minutes??[]],['TARGET',w.target?.minutes??[]]])for(const b of bars){const k=JSON.stringify([identityKey(r.identity),b.open_ts]);const value=stable([b.open_ts,b.close_ts,b.open,b.high,b.low,b.close]);const xs=minuteOwners.get(k)??[];xs.push({r,value});minuteOwners.set(k,xs);}}
  let sharedMinuteConflicts=0;for(const xs of minuteOwners.values())if(new Set(xs.map(x=>x.value)).size>1){sharedMinuteConflicts++;for(const x of xs)x.r.issues.push('SHARED_MINUTE_CONFLICT');}
  const targetOwners=new Map();for(const r of prepared){if(r.issues.includes('EXACT_DUPLICATE_REPLAY'))continue;const w=rows[r.index];for(const b of w.target?.minutes??[]){const k=JSON.stringify([identityKey(r.identity),b.open_ts]);const xs=targetOwners.get(k)??[];xs.push(r);targetOwners.set(k,xs);}}
  let overlapMinutes=0;for(const xs of targetOwners.values())if(new Set(xs.map(x=>x.index)).size>1){overlapMinutes++;for(const x of xs)x.issues.push('OVERLAPPING_TARGET_WINDOWS');}
  const clockReady=prepared.filter(x=>x.label!==null&&!x.issues.length&&x.label_known_ms!==null&&x.label_known_ms<=as_of_ms&&time(split_ms)&&x.cutoff_ms<split_ms&&x.label_known_ms<=split_ms);
  const clockQualified=clockReady.filter(x=>x.evidence_class==='OBSERVED'),syntheticControls=clockReady.filter(x=>x.evidence_class==='ARTIFICIAL');
  const uniqueWaves=new Set(clockQualified.map(x=>JSON.stringify([x.identity.asset_id,x.wave_id]))).size;
  const oiCounts={UNKNOWN:0,VERIFIED_ZERO:0,VERIFIED_VALUE:0};for(const x of prepared)oiCounts[x.oi.state]++;
  return {version:LEARNING_WINDOW_DIAGNOSTIC_VERSION,as_of_ms,split_ms,input_windows:rows.length,duplicate_replays:duplicates,conflicting_window_keys:conflicts,
    contract_switch_groups:contractSwitches,shared_minute_conflict_keys:sharedMinuteConflicts,overlap_target_minute_keys:overlapMinutes,
    windows:prepared.map(x=>({...x,issues:[...new Set(x.issues)],clock_qualified_price_response:clockQualified.includes(x),synthetic_control_price_response:syntheticControls.includes(x)})),
    clock_qualified_price_response_windows:clockQualified.length,synthetic_control_price_response_windows:syntheticControls.length,clock_qualified_wave_groups:uniqueWaves,issue_counts:countIssues(prepared),oi_counts:oiCounts,
    t05:{status:'INCONCLUSIVE',reason:'NO_FROZEN_INDEPENDENT_MODEL_COMPARISON',separate_from_shadow_register:true},
    external_provenance_authenticated:false,model_fit_performed:false,model_update_allowed:false,liquidation_labels:0,publishable:false};
}

// Read-only audit adapter for the accepted SOURCE{0,3,6} archive envelope.
// It reports alignment and provenance gaps without rebuilding the old 43/71 study.
export function auditFrozenSignalBundle(records,{as_of_ms}={}){
  bounded(records);if(!time(as_of_ms))throw Error('LEARNING_AS_OF_REQUIRED');
  const prepared=records.map((record,index)=>{
    const issues=[],a=record?.analysis,i=a?.instrument,input=record?.input,ii=input?.instrument,facts=input?.facts??{},candles=facts.candles,structure=facts.price_structure,cutoff=a?.analysis_ts;
    if(!a||!input||!identityValid(i)||!identityValid(ii)||identityKey(i)!==identityKey(ii)||input.analysis_ts!==cutoff)issues.push('ORIGINAL_IDENTITY_OR_CUTOFF_MISMATCH');
    if(record?.evidence_class!=='OBSERVED'||a?.mode!=='AUTO'||a?.run_purpose!=='PRODUCTION'||input?.mode!==a?.mode||input?.run_purpose!==a?.run_purpose)issues.push('NON_PRODUCTION_ORIGIN');
    if(!time(cutoff)||!time(record?.saved_ts)||record.saved_ts<cutoff)issues.push('ORIGINAL_SAVE_CLOCK_INVALID');
    if(record.saved_ts>as_of_ms)issues.push('ORIGINAL_AFTER_AS_OF');
    let common=0,minuteConflicts=0;
    for(const [name,f]of [['CANDLES',candles],['PRICE_STRUCTURE',structure]]){
      if(!f||f.instrument_id!==i?.instrument_id||f.asset_id!==i?.asset_id||f.venue!==i?.venue||f.market_type!==i?.market_type||f.quote!==i?.quote||f.settle!==i?.settle||
        f.coverage?.complete!==true||f.status!=='USABLE'||f.origin!=='OBSERVED')issues.push(name+'_FACT_UNQUALIFIED');
      if(!time(f?.event_ts)||!time(f?.received_ts)||!time(f?.expires_ts)||f.event_ts>f.received_ts||f.received_ts>cutoff)issues.push(name+'_CLOCK_INVALID');
      if(time(f?.expires_ts)&&f.expires_ts<=cutoff)issues.push(name+'_STALE_AT_CUTOFF');
      if(f?.first_available_ms===null||f?.first_available_ms===undefined)issues.push(name+'_FIRST_AVAILABLE_UNPROVEN');
      else if(!time(f.first_available_ms)||f.first_available_ms>cutoff)issues.push(name+'_NOT_AVAILABLE_AT_CUTOFF');
    }
    const bars=candles?.value,rows=structure?.value;
    if(!Array.isArray(bars)||bars.length!==305)issues.push('CANDLE_FRAGMENT');
    if(!Array.isArray(rows)||rows.length!==1440)issues.push('STRUCTURE_FRAGMENT');
    if(Array.isArray(bars)&&bars.length){
      if(candles.event_ts!==bars.at(-1)?.close_ts)issues.push('CANDLE_END_MISMATCH');
      const quantityKeys=new Set(bars.map(b=>b.volume_comparison_key));if(quantityKeys.size!==1)issues.push('NATIVE_VOLUME_COMPARABILITY_CHANGED');
      for(let j=0;j<bars.length;j++){
        const b=bars[j];if(b.closed!==true||b.close_ts!==b.open_ts+MINUTE_MS||j&&b.open_ts!==bars[j-1].open_ts+MINUTE_MS){issues.push('CANDLE_FRAGMENT');break;}
        if(![b.open,b.high,b.low,b.close].every(finite)||b.low<=0||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)){issues.push('CANDLE_PRICE_INVALID');break;}
      }
    }
    if(Array.isArray(rows)&&rows.length)for(let j=0;j<rows.length;j++)if(!Array.isArray(rows[j])||rows[j].length<5||!time(rows[j][0])||j&&rows[j][0]!==rows[j-1][0]+MINUTE_MS){issues.push('STRUCTURE_FRAGMENT');break;}
    const byOpen=new Map();for(const r of Array.isArray(rows)?rows:[]){const xs=byOpen.get(r[0])??[];xs.push(r);byOpen.set(r[0],xs);}
    for(const b of Array.isArray(bars)?bars:[]){const rs=byOpen.get(b.open_ts);if(!rs?.length)continue;common++;const actual=stable([b.open_ts,b.open,b.high,b.low,b.close]);if(rs.some(r=>actual!==stable(r))||new Set(rs.map(stable)).size>1)minuteConflicts++;}
    if(minuteConflicts)issues.push('SHARED_MINUTE_VALUE_CONFLICT');
    const oi=classifyOiSnapshot(facts.open_interest,i,cutoff,as_of_ms);
    return {index,identity:identityOf(i),wave_id:a?.wave_id??null,analysis_ts:cutoff??null,saved_ts:record?.saved_ts??null,common_minutes:common,minute_conflicts:minuteConflicts,
      first_available_proven:!issues.some(x=>x.endsWith('_FIRST_AVAILABLE_UNPROVEN')||x.endsWith('_NOT_AVAILABLE_AT_CUTOFF')),oi_state:oi.state,oi_reason:oi.reason??null,issues:[...new Set(issues)],causal_training_eligible:false};
  });
  const seen=new Map();let duplicateReplays=0,conflictingKeys=0;
  for(const r of prepared){const key=JSON.stringify([r.identity.instrument_id,r.wave_id,r.analysis_ts]),raw=stable(records[r.index]),prev=seen.get(key);if(prev===undefined)seen.set(key,{raw,row:r});else if(prev.raw===raw){duplicateReplays++;r.issues.push('EXACT_DUPLICATE_REPLAY');}else{conflictingKeys++;r.issues.push('SAME_ORIGINAL_KEY_CONFLICT');prev.row.issues.push('SAME_ORIGINAL_KEY_CONFLICT');}}
  const contracts=new Map();for(const r of prepared){const k=JSON.stringify([r.identity.asset_id,r.wave_id]),xs=contracts.get(k)??[];xs.push(r);contracts.set(k,xs);}let contractSwitchGroups=0;
  for(const xs of contracts.values())if(new Set(xs.map(x=>identityKey(x.identity))).size>1){contractSwitchGroups++;for(const r of xs)r.issues.push('CONTRACT_CHANGED_WITHIN_WAVE');}
  const shared=new Map();for(const r of prepared){const bars=records[r.index]?.input?.facts?.candles?.value??[];for(const b of bars){const k=JSON.stringify([identityKey(r.identity),b.open_ts]),v=stable([b.open_ts,b.close_ts,b.open,b.high,b.low,b.close]),xs=shared.get(k)??[];xs.push({r,v});shared.set(k,xs);}}
  let sharedConflicts=0;for(const xs of shared.values())if(new Set(xs.map(x=>x.v)).size>1){sharedConflicts++;for(const x of xs)x.r.issues.push('SHARED_MINUTE_CONFLICT');}
  const oiCounts={UNKNOWN:0,VERIFIED_ZERO:0,VERIFIED_VALUE:0};for(const r of prepared)oiCounts[r.oi_state]++;
  return {version:LEARNING_WINDOW_DIAGNOSTIC_VERSION,as_of_ms,input_records:records.length,duplicate_replays:duplicateReplays,conflicting_original_keys:conflictingKeys,
    contract_switch_groups:contractSwitchGroups,common_minute_total:prepared.reduce((n,r)=>n+r.common_minutes,0),shared_minute_conflicts:sharedConflicts,
    unproven_first_available:prepared.filter(r=>r.issues.some(x=>x.endsWith('_FIRST_AVAILABLE_UNPROVEN'))).length,issue_counts:countIssues(prepared),oi_counts:oiCounts,records:prepared,
    t05:{status:'INCONCLUSIVE',reason:'ARCHIVE_HAS_NO_PROVEN_FIRST_AVAILABLE_OR_INDEPENDENT_REAL_FUTURE_PREDICTIONS',separate_from_shadow_register:true},
    external_provenance_authenticated:false,real_future_predictions:0,verified_liquidation_labels:0,model_update_allowed:false,publishable:false};
}
