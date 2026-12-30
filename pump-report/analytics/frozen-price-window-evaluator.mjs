import {createHash} from 'node:crypto';

export const FROZEN_PRICE_COMPARE_VERSION='learn-t03-frozen-price-compare-v1-20261230';
export const MINUTE_MS=60_000;
export const TARGET_MS=15*MINUTE_MS;
const TRAIN_DAY='2026-12-19',COMPARE_DAY='2026-12-20',EMBARGO_MS=4*60*60_000;
const PLAN_SHA256='ed3a4f8e556a337971b2838188c60df209bfd419aef925084854f80230387281';
const EXPECTED_SOURCES={
  SOURCE0:'7478ffb290858535823127f80343c8e73af46ec47891aad8ee12e00ebf17e1c8',
  SOURCE3:'b096724fdc579c0b5d6fe46538f971a54143d630381a632d670c306bcba06149',
  SOURCE6:'0c89865eb07d79e8583243be51d76fe0fdb48a6391c83e9d69b98ff3ebf1a12b'
};
const CLASSES=[0,1,2],MODEL_SIZES=[0,1,4,6],MODEL_NAMES=['M0','M1','M2','M3'];
const ID_FIELDS=['instrument_id','asset_id','venue','market_type','native_symbol','base','quote','settle'];
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const goodTime=x=>Number.isSafeInteger(x)&&x>0;
const text=x=>typeof x==='string'&&x.trim().length>0;
const stable=x=>x===null?'null':Array.isArray(x)?`[${x.map(stable).join(',')}]`:x&&typeof x==='object'?`{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${stable(x[k])}`).join(',')}}`:JSON.stringify(x);
const sha256=x=>createHash('sha256').update(x).digest('hex');
const round8=x=>Number(x.toFixed(8));
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
function median(xs){const a=[...xs].sort((x,y)=>x-y),m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;}
function bytesOf(value,label){
  if(typeof value==='string')return Buffer.from(value,'utf8');
  if(value instanceof Uint8Array)return Buffer.from(value);
  throw new Error(`${label}_BYTES_REQUIRED`);
}
function parseJsonBytes(value,label){
  try{return JSON.parse(bytesOf(value,label).toString('utf8'));}
  catch(error){if(String(error?.message??'').endsWith('_BYTES_REQUIRED'))throw error;throw new Error(`${label}_JSON_INVALID`);}
}
function identityValid(v){return ID_FIELDS.every(k=>text(v?.[k]));}
function identityKey(v){return stable(Object.fromEntries(ID_FIELDS.map(k=>[k,v?.[k]??null])));}
function require(condition,code){if(!condition)throw new Error(code);}
function parseDecimal(value){
  if(typeof value!=='string'||! /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))return null;
  const number=Number(value);return Number.isFinite(number)?number:null;
}
function sourceRows(bytes,name){
  const parsed=parseJsonBytes(bytes,name),results=parsed?.result?.[0]?.results;
  require(Array.isArray(results),`${name}_RESULTS_MISSING`);
  return results.map((item,index)=>{
    require(typeof item?.value_json==='string',`${name}_VALUE_JSON_MISSING_${index}`);
    try{return JSON.parse(item.value_json);}catch{throw new Error(`${name}_VALUE_JSON_INVALID_${index}`);}
  });
}
function clockedFact(fact,identity,cutoff,kind){
  require(fact&&fact.instrument_id===identity.instrument_id,`${kind}_INSTRUMENT_MISMATCH`);
  require(fact.asset_id===identity.asset_id&&fact.venue===identity.venue&&fact.market_type===identity.market_type&&fact.quote===identity.quote&&fact.settle===identity.settle,`${kind}_IDENTITY_MISMATCH`);
  require(fact.coverage?.complete===true&&fact.origin==='OBSERVED'&&fact.status==='USABLE',`${kind}_NOT_COMPLETE_OBSERVED`);
  require(goodTime(fact.event_ts)&&goodTime(fact.received_ts)&&goodTime(fact.expires_ts)&&fact.event_ts<=fact.received_ts&&fact.received_ts<=cutoff&&cutoff<fact.expires_ts,`${kind}_CLOCK_INVALID`);
}
function observe(record,sourceName,index){
  const a=record?.analysis,input=record?.input,identity=a?.instrument,inputIdentity=input?.instrument,cutoff=a?.analysis_ts;
  require(record?.evidence_class==='OBSERVED'&&a?.mode==='AUTO'&&a?.run_purpose==='PRODUCTION',`${sourceName}_RECORD_NOT_PRODUCTION_OBSERVED_${index}`);
  require(identityValid(identity)&&identityValid(inputIdentity)&&identityKey(identity)===identityKey(inputIdentity),`${sourceName}_IDENTITY_MISMATCH_${index}`);
  require(input.analysis_ts===cutoff&&goodTime(cutoff)&&goodTime(record.saved_ts)&&record.saved_ts>=cutoff,`${sourceName}_DECISION_OR_SAVE_CLOCK_INVALID_${index}`);
  require(identity.venue==='BINGX'&&identity.quote==='USDT'&&identity.settle==='USDT',`${sourceName}_MARKET_NOT_BINGX_USDT_PERP_${index}`);
  const facts=input.facts??{},candles=facts.candles,structure=facts.price_structure;
  clockedFact(candles,identity,cutoff,`${sourceName}_CANDLES_${index}`);
  clockedFact(structure,identity,cutoff,`${sourceName}_STRUCTURE_${index}`);
  const bars=candles.value,struct=structure.value;
  require(Array.isArray(bars)&&bars.length===305,`${sourceName}_CANDLE_COUNT_${index}`);
  require(Array.isArray(struct)&&struct.length===1440,`${sourceName}_STRUCTURE_COUNT_${index}`);
  require(candles.event_ts===bars.at(-1)?.close_ts,`${sourceName}_CANDLE_END_MISMATCH_${index}`);
  require(new Set(bars.map(x=>x.volume_comparison_key)).size===1,`${sourceName}_VOLUME_COMPARISON_KEY_CHANGED_${index}`);
  const structureByOpen=new Map();
  for(let n=0;n<struct.length;n++){
    const row=struct[n];
    require(Array.isArray(row)&&row.length>=5&&goodTime(row[0])&&(!n||row[0]===struct[n-1][0]+MINUTE_MS),`${sourceName}_STRUCTURE_GAP_${index}`);
    require([row[1],row[2],row[3],row[4]].every(finite),`${sourceName}_STRUCTURE_PRICE_INVALID_${index}`);
    require(!structureByOpen.has(row[0]),`${sourceName}_STRUCTURE_DUPLICATE_MINUTE_${index}`);
    structureByOpen.set(row[0],row);
  }
  let commonMinutes=0;
  const view=bars.map((bar,n)=>{
    require(bar?.closed===true&&bar.comparison_kind==='SAME_NATIVE_REPORTED_QUANTITY',`${sourceName}_CANDLE_NOT_CLOSED_OR_NATIVE_${index}_${n}`);
    require(goodTime(bar.open_ts)&&bar.close_ts===bar.open_ts+MINUTE_MS&&(!n||bar.open_ts===bars[n-1].open_ts+MINUTE_MS),`${sourceName}_CANDLE_GAP_${index}_${n}`);
    require([bar.open,bar.high,bar.low,bar.close].every(finite)&&bar.low>0&&bar.low<=Math.min(bar.open,bar.close)&&Math.max(bar.open,bar.close)<=bar.high,`${sourceName}_CANDLE_PRICE_INVALID_${index}_${n}`);
    const quantity=parseDecimal(bar.native_volume_decimal);
    require(quantity!==null&&finite(bar.volume_native)&&quantity===bar.volume_native,`${sourceName}_NATIVE_VOLUME_INVALID_${index}_${n}`);
    const matched=structureByOpen.get(bar.open_ts);
    if(matched){commonMinutes++;require(stable([bar.open_ts,bar.open,bar.high,bar.low,bar.close])===stable(matched.slice(0,5)),`${sourceName}_SHARED_PRICE_CONFLICT_${index}_${n}`);}
    return {open_ts:bar.open_ts,close_ts:bar.close_ts,open:bar.open,high:bar.high,low:bar.low,close:bar.close,volume:quantity};
  });
  const firstAvailable=[candles.first_available_ms,structure.first_available_ms];
  const availabilityProven=firstAvailable.every(goodTime)&&firstAvailable.every(t=>t<=cutoff);
  return {asset:identity.asset_id,ticker:identity.native_symbol,day:new Date(cutoff+3*60*60_000).toISOString().slice(0,10),observed:record.saved_ts,bars:view,oi_status:facts.open_interest?.status??'MISSING',funding_status:facts.funding?.status??'MISSING',common_minutes:commonMinutes,end_offset:candles.event_ts-structure.event_ts,map_mode:a.liquidations?.map_mode??null,availability_proven:availabilityProven,first_available_unproven:!availabilityProven};
}

function deriveFeatures(past){
  if(past.length!==75)return {reason:'FEATURE_WINDOW_NOT_75'};
  const ranges=[];for(let i=0;i<60;i+=5){const group=past.slice(i,i+5);ranges.push(Math.max(...group.map(x=>x.high))-Math.min(...group.map(x=>x.low)));}
  const r0=median(ranges),base=3*median(Array.from({length:12},(_,i)=>past.slice(i*5,i*5+5).reduce((sum,b)=>sum+b.volume,0))),vol=past.slice(-15).reduce((sum,b)=>sum+b.volume,0);
  const closes=past.slice(-16).map(x=>x.close),delta=closes.at(-1)-closes[0];
  if(!finite(r0)||r0<=0)return {reason:'NON_POSITIVE_R0'};
  if(delta===0)return {reason:'FLAT_IMPULSE'};
  if(!finite(vol)||!finite(base)||Math.min(vol,base)<=0)return {reason:'VOLUME_UNAVAILABLE'};
  const direction=delta>0?1:-1,path=closes.slice(1).reduce((sum,x,i)=>sum+Math.abs(x-closes[i]),0);
  if(!finite(path)||path<=0)return {reason:'FLAT_PATH'};
  const recent=past.slice(-15),extreme=direction===1?Math.max(...recent.map(x=>x.high)):Math.min(...recent.map(x=>x.low)),efficiency=Math.abs(delta)/path,logRelativeVolume=Math.log(vol/base);
  const features=[Math.abs(delta)/r0,direction*(closes.at(-1)-closes.at(-6))/r0,direction*(extreme-closes.at(-1))/r0,efficiency,logRelativeVolume,logRelativeVolume*(1-efficiency)];
  if(!features.every(finite))return {reason:'FEATURE_NONFINITE'};
  return {features,direction,r0};
}

// Testable point-in-time boundary: features and fingerprint use only bars through
// `index`; the label alone reads the following 15 closes.
export function derivePriceResponseWindow(bars,index){
  if(!Array.isArray(bars)||!Number.isInteger(index)||index<74||index+15>=bars.length)throw new Error('PRICE_RESPONSE_INDEX_OUT_OF_RANGE');
  const featureBars=bars.slice(index-74,index+1),cutoff=featureBars.at(-1).close_ts;
  for(let i=0;i<featureBars.length;i++)if(!goodTime(featureBars[i]?.open_ts)||featureBars[i]?.close_ts!==featureBars[i].open_ts+MINUTE_MS||i&&featureBars[i].open_ts!==featureBars[i-1].open_ts+MINUTE_MS)throw new Error('PRICE_RESPONSE_FEATURE_GAP');
  const prepared=deriveFeatures(featureBars);if(prepared.reason)return {reason:prepared.reason,feature_fingerprint:sha256(stable(featureBars.map(b=>[b.open_ts,b.close_ts,b.open,b.high,b.low,b.close,b.volume])))};
  const end=bars[index+15],movement=prepared.direction*(end.close-featureBars.at(-1).close),label=movement>=prepared.r0?2:movement<=-prepared.r0?0:1;
  return {cutoff_ms:cutoff,features:prepared.features,direction:prepared.direction,r0:prepared.r0,aligned_move:movement,label,label_kind:'PRICE_RESPONSE_NOT_LIQUIDATION',feature_fingerprint:sha256(stable(featureBars.map(b=>[b.open_ts,b.close_ts,b.open,b.high,b.low,b.close,b.volume])))};
}
function examplesForRow(row,excluded){
  const out=[];for(let i=74;i<row.bars.length-15;i++){
    if(row.bars[i].close_ts%(15*MINUTE_MS)!==0)continue;
    const derived=derivePriceResponseWindow(row.bars,i);
    if(derived.reason){excluded[derived.reason]=(excluded[derived.reason]??0)+1;continue;}
    out.push({ticker:row.ticker,asset:row.asset,cutoff_ms:derived.cutoff_ms,features:derived.features,label:derived.label,feature_fingerprint:derived.feature_fingerprint});
  }
  return out;
}
function softmax(weights,x){
  const scores=weights.map(row=>row.reduce((sum,value,index)=>sum+value*x[index],0)),top=Math.max(...scores),values=scores.map(score=>Math.exp(score-top)),total=values.reduce((sum,value)=>sum+value,0);
  return values.map(value=>value/total);
}
function fitPredictor(train,size){
  const tickerCounts=new Map();for(const row of train)tickerCounts.set(row.ticker,(tickerCounts.get(row.ticker)??0)+1);
  const tickerN=tickerCounts.size,weights=train.map(row=>1/(tickerN*tickerCounts.get(row.ticker)));
  if(size===0){const frequencies=CLASSES.map(k=>train.reduce((sum,row,i)=>sum+weights[i]*(row.label===k?1:0),0));const smoothed=frequencies.map(value=>(value*train.length+1)/(train.length+3));return _x=>smoothed;}
  const means=[],sds=[];
  for(let j=0;j<size;j++){
    const column=train.map(row=>row.features[j]),mu=column.reduce((sum,value,i)=>sum+weights[i]*value,0),variance=column.reduce((sum,value,i)=>sum+weights[i]*(value-mu)**2,0);
    means.push(mu);sds.push(Math.sqrt(variance));
  }
  const transform=features=>[1,...Array.from({length:size},(_,j)=>sds[j]>1e-10?Math.max(-4,Math.min(4,(features[j]-means[j])/sds[j])):0)];
  const matrix=train.map((row,i)=>({x:transform(row.features),label:row.label,weight:weights[i]}));
  let params=Array.from({length:3},()=>Array(size+1).fill(0));
  for(let step=0;step<400;step++){
    const gradient=params.map(row=>[0,...row.slice(1).map(value=>0.1*value)]);
    for(const sample of matrix){const predicted=softmax(params,sample.x);for(const klass of CLASSES){const error=sample.weight*(predicted[klass]-(klass===sample.label?1:0));for(let j=0;j<sample.x.length;j++)gradient[klass][j]+=error*sample.x[j];}}
    params=params.map((row,k)=>row.map((value,j)=>value-0.15*gradient[k][j]));
  }
  return features=>softmax(params,transform(features));
}
function validateExamples(rows,label){
  if(!Array.isArray(rows)||!rows.length)throw new Error(`${label}_EXAMPLES_REQUIRED`);
  for(const [index,row]of rows.entries())if(!text(row?.ticker)||!goodTime(row?.cutoff_ms)||!Array.isArray(row?.features)||row.features.length!==6||!row.features.every(finite)||!Number.isInteger(row?.label)||row.label<0||row.label>2)throw new Error(`${label}_EXAMPLE_INVALID_${index}`);
  const keys=rows.map(row=>JSON.stringify([row.ticker,row.cutoff_ms]));if(new Set(keys).size!==keys.length)throw new Error(`${label}_DUPLICATE_WINDOW`);
  const perTicker=new Map();for(const row of [...rows].sort((a,b)=>a.ticker.localeCompare(b.ticker)||a.cutoff_ms-b.cutoff_ms)){const previous=perTicker.get(row.ticker);if(previous!==undefined&&row.cutoff_ms<previous+TARGET_MS)throw new Error(`${label}_OVERLAPPING_TARGETS`);perTicker.set(row.ticker,row.cutoff_ms);}
}
function compareExamples(train,compare){
  validateExamples(train,'TRAIN');validateExamples(compare,'COMPARE');
  const trainAssets=new Set(train.map(row=>row.asset??row.ticker));if(compare.some(row=>trainAssets.has(row.asset??row.ticker)))throw new Error('ASSET_LEAKAGE_ACROSS_FROZEN_SPLIT');
  const byModel={},byAsset={},unrounded={};
  MODEL_NAMES.forEach((name,index)=>{
    const predict=fitPredictor(train,MODEL_SIZES[index]),scores=new Map();
    for(const sample of compare){const probability=predict(sample.features);if(probability.some(x=>x<0||x>1)||Math.abs(probability.reduce((a,b)=>a+b,0)-1)>1e-12)throw new Error('INVALID_MODEL_PROBABILITY');const loss=probability.reduce((sum,p,k)=>sum+(p-(sample.label===k?1:0))**2,0),xs=scores.get(sample.ticker)??[];xs.push(loss);scores.set(sample.ticker,xs);}
    if(!scores.size)throw new Error('COMPARE_ASSET_SCORES_MISSING');
    unrounded[name]=new Map([...scores].map(([ticker,xs])=>[ticker,mean(xs)]));byModel[name]=round8(mean([...scores.values()].map(mean)));
    for(const [ticker,value]of unrounded[name]){byAsset[ticker]??={};byAsset[ticker][name]=round8(value);}
  });
  const perAssetComparison={};for(const ticker of Object.keys(byAsset).sort())perAssetComparison[ticker]={m3_minus_m2:round8(unrounded.M3.get(ticker)-unrounded.M2.get(ticker)),m3_minus_m1:round8(unrounded.M3.get(ticker)-unrounded.M1.get(ticker))};
  return {score_by_model:byModel,by_asset:byAsset,comparisons:{m3_minus_m2:round8(byModel.M3-byModel.M2),m3_minus_m1:round8(byModel.M3-byModel.M1),lower_is_better:true,per_asset:perAssetComparison,assets_helped_by_volume:Object.values(perAssetComparison).filter(x=>x.m3_minus_m2<0).length,assets_harmed_by_volume:Object.values(perAssetComparison).filter(x=>x.m3_minus_m2>0).length}};
}

// This entry point exists only to prove the fixed scorer on explicitly artificial
// rows. It cannot consume archived/prod evidence and always carries test-only flags.
export function evaluateSyntheticPriceResponseControl({train_examples,compare_examples}={}){
  for(const [name,rows]of [['TRAIN',train_examples],['COMPARE',compare_examples]])if(!Array.isArray(rows)||rows.some(row=>row?.evidence_class!=='ARTIFICIAL'))throw new Error(`${name}_ARTIFICIAL_EXAMPLES_ONLY`);
  const result=compareExamples(train_examples,compare_examples);
  return {...result,evidence_class:'ARTIFICIAL',model_update_allowed:false,liquidation_model_trained:false,publishable:false};
}

function countBy(rows,key){const out={};for(const row of rows){const k=key(row);out[k]=(out[k]??0)+1;}return Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)));}
function stableHashOfResult(value){return sha256(stable(value));}
function ensurePlan(plan,bytes){
  require(sha256(bytes)===PLAN_SHA256,'FROZEN_PLAN_SHA_MISMATCH');
  require(plan?.id==='PUMP_DEV_PRICE_CONTEXT_20261221_V1'&&plan?.scope==='KNOWN_SELECTED_ARCHIVES_DEVELOPMENT_ONLY'&&plan?.train_by_card_day_MSK===TRAIN_DAY&&plan?.compare_by_card_day_MSK===COMPARE_DAY&&plan?.exclude_train_assets_from_compare===true&&plan?.embargo_ms===EMBARGO_MS,'FROZEN_PLAN_FIELDS_MISMATCH');
  require(plan?.grid==='UTC quarter-hour, identical decision times across all comparisons'&&plan?.eligible_for_activation===false&&plan?.preregistered_for_production===false,'FROZEN_PLAN_POLICY_MISMATCH');
}

export function evaluateFrozenPriceCompare({plan_bytes,source_inputs}={}){
  const planBytes=bytesOf(plan_bytes,'FROZEN_PLAN'),plan=parseJsonBytes(planBytes,'FROZEN_PLAN');ensurePlan(plan,planBytes);
  require(Array.isArray(source_inputs)&&source_inputs.length===3,'FROZEN_SOURCE_SET_REQUIRED');
  const expectedNames=Object.keys(EXPECTED_SOURCES),inputs=new Map();
  for(const item of source_inputs){require(expectedNames.includes(item?.name)&&!inputs.has(item.name),`UNEXPECTED_OR_DUPLICATE_SOURCE_${item?.name??'MISSING'}`);const bytes=bytesOf(item.bytes,`${item.name}_SOURCE`);require(sha256(bytes)===EXPECTED_SOURCES[item.name],`${item.name}_SHA256_MISMATCH`);inputs.set(item.name,{bytes,sha256:EXPECTED_SOURCES[item.name]});}
  require(expectedNames.every(name=>inputs.has(name)),'FROZEN_SOURCE_SET_INCOMPLETE');
  const grouped=[],observed=[];
  for(const name of expectedNames){const rows=sourceRows(inputs.get(name).bytes,name);grouped.push({name,sha256:inputs.get(name).sha256,record_count:rows.length});for(let i=0;i<rows.length;i++)observed.push(observe(rows[i],name,i));}
  observed.sort((a,b)=>a.observed-b.observed||a.ticker.localeCompare(b.ticker));
  require(observed.length===9,'FROZEN_RECORD_COUNT_MISMATCH');
  const trainRows=observed.filter(row=>row.day===TRAIN_DAY),compareDay=observed.filter(row=>row.day===COMPARE_DAY),trainAssets=new Set(trainRows.map(row=>row.asset)),excludedRepeats=compareDay.filter(row=>trainAssets.has(row.asset)),compareRows=compareDay.filter(row=>!trainAssets.has(row.asset));
  require(trainRows.length===3&&trainAssets.size===3,'FROZEN_TRAIN_CARD_COUNT_MISMATCH');
  require(compareRows.length===5&&new Set(compareRows.map(row=>row.asset)).size===5,'FROZEN_COMPARE_CARD_COUNT_MISMATCH');
  const gap=Math.min(...compareRows.map(row=>row.bars[0].close_ts-MINUTE_MS))-Math.max(...trainRows.map(row=>row.observed));
  require(gap>=plan.embargo_ms,'FROZEN_EMBARGO_FAILED');
  const exclusions=[{},{}],groups=[trainRows,compareRows],sampleSets=groups.map((rows,index)=>rows.flatMap(row=>examplesForRow(row,exclusions[index])));
  const [train,compare]=sampleSets;
  require(train.length===43&&compare.length===71,'FROZEN_WINDOW_COUNTS_MISMATCH');
  for(const [name,samples]of [['TRAIN',train],['COMPARE',compare]]){
    const keys=samples.map(row=>JSON.stringify([row.ticker,row.cutoff_ms]));require(new Set(keys).size===keys.length,`${name}_DUPLICATE_WINDOWS`);
    const tail=new Map();for(const row of [...samples].sort((a,b)=>a.ticker.localeCompare(b.ticker)||a.cutoff_ms-b.cutoff_ms)){const prev=tail.get(row.ticker);require(prev===undefined||row.cutoff_ms>=prev+TARGET_MS,`${name}_OVERLAPPING_TARGET_WINDOWS`);tail.set(row.ticker,row.cutoff_ms);}
  }
  const scored=compareExamples(train,compare);
  const classCounts={train:countBy(train,row=>['REVERSAL','MIDDLE','CONTINUATION'][row.label]),compare:countBy(compare,row=>['REVERSAL','MIDDLE','CONTINUATION'][row.label])};
  const groupCounts={train:countBy(train,row=>row.ticker),compare:countBy(compare,row=>row.ticker)};
  const result={version:FROZEN_PRICE_COMPARE_VERSION,scope:plan.scope,replay_kind:'RETROSPECTIVE_ARCHIVE_REPLAY',plan_id:plan.id,plan_sha256:PLAN_SHA256,sources:grouped,input_validation:{status:'PASS',errors:0,rejected_records:0,exceptions:[]},records:{total:observed.length,training_cards:trainRows.length,comparison_cards:compareRows.length,excluded_repeat_assets:excludedRepeats.map(row=>row.ticker).sort(),train_assets:[...new Set(trainRows.map(row=>row.ticker))].sort(),comparison_assets:[...new Set(compareRows.map(row=>row.ticker))].sort(),embargo_ms:gap},windows:{train:train.length,compare:compare.length,by_asset:groupCounts,class_counts:classCounts,excluded_by_reason:{train:exclusions[0],compare:exclusions[1]}},metrics:scored,archive_facts:{first_available_ms_proven:observed.filter(row=>row.availability_proven).length,first_available_ms_unproven:observed.filter(row=>row.first_available_unproven).length,availability_statement:'first_available_ms is absent or not proven in the archived source; this replay is retrospective and is not a point-in-time availability claim',oi_status_counts:countBy(observed,row=>row.oi_status),funding_status_counts:countBy(observed,row=>row.funding_status),common_minute_total:observed.reduce((sum,row)=>sum+row.common_minutes,0),minute_offset_cases:observed.filter(row=>row.end_offset!==0).map(row=>({ticker:row.ticker,end_offset_ms:row.end_offset,common_minutes:row.common_minutes})),verified_oi_pairs:0,verified_liquidation_labels:0},diagnostic_fit_performed:true,persistent_weights_saved:false,model_update_allowed:false,liquidation_model_trained:false,real_future_predictions:0,publishable:false,eligible_for_activation:false,interpretation:'retrospective price-response comparison only; no causal availability, OI, liquidation, absolute-mass, trading, or production-performance claim'};
  result.reproducibility_sha256=stableHashOfResult(result);
  return result;
}
