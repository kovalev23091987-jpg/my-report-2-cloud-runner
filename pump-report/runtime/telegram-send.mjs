import {automaticWindowOpen} from '../contracts/index.mjs';
import {assessPublicationMap} from '../analytics/zones.mjs';
import {renderPumpCard} from '../analytics/index.mjs';
import {START_PROFILE} from '../profile/start-v1.mjs';
export const TELEGRAM_HTTP_TIMEOUT_MS=15000;
const refused=code=>Object.assign(Error(code),{code,send_attempted:false});
const decimal=value=>{
  const match=String(value).trim().match(/^([+]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if(!match)return null;
  let units=BigInt(match[2]+(match[3]??'')),scale=(match[3]?.length??0)-Number(match[4]??0);
  if(scale<0){units*=10n**BigInt(-scale);scale=0;}
  return {units,scale};
};
function exactUnits(values){
  const scale=Math.max(...values.map(x=>x.scale));
  return values.map(x=>x.units*10n**BigInt(scale-x.scale));
}
function displayedSideReason(text,heading,side,expectedCount,reference){
  const lines=String(text).split(/\r?\n/).filter(line=>line.startsWith(heading));
  if(!expectedCount)return lines.length?'PUBLICATION_MAP_DISPLAYED_RANGE_COUNT_MISMATCH':null;
  if(lines.length!==1)return 'PUBLICATION_MAP_DISPLAYED_SIDE_MISSING';
  const re=/(?:^|; )([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)[–]([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)(?= —)/gi;
  const ranges=[...lines[0].slice(heading.length).matchAll(re)].map(m=>({lower:decimal(m[1]),upper:decimal(m[2])}));
  if(ranges.length!==expectedCount||ranges.some(z=>!z.lower||!z.upper))return 'PUBLICATION_MAP_DISPLAYED_RANGE_COUNT_MISMATCH';
  for(const z of ranges){
    const [lower,upper]=exactUnits([z.lower,z.upper]);
    if(lower<=0n||upper<lower)return 'PUBLICATION_MAP_DISPLAYED_RANGE_INVALID';
    const [edge,p0]=exactUnits([side==='UP'?z.lower:z.upper,reference]);
    if(side==='UP'?edge*10n<p0*11n:edge*10n>p0*9n)return 'PUBLICATION_MAP_DISPLAYED_DISTANCE_BELOW_10_PERCENT_P0';
  }
  const ordered=ranges.slice().sort((a,b)=>{
    const [left,right]=exactUnits(side==='UP'?[a.lower,b.lower]:[b.upper,a.upper]);
    return left<right?-1:left>right?1:0;
  });
  for(let i=1;i<ordered.length;i++){
    const [outer,inner,p0]=exactUnits(side==='UP'?[ordered[i].lower,ordered[i-1].upper,reference]:[ordered[i-1].lower,ordered[i].upper,reference]);
    if((outer-inner)*10n<p0)return 'PUBLICATION_MAP_DISPLAYED_SPACING_BELOW_10_PERCENT_P0';
  }
  return null;
}
function displayedMapReason(text,liquidations,reference){
  const p0=decimal(reference);
  if(!p0||p0.units<=0n)return 'PUBLICATION_MAP_REVALIDATION_PRICE_REQUIRED';
  const body=String(text);
  if(!body.includes('Ликвидации сверху: ')&&!body.includes('Ликвидации снизу: '))return null;
  for(const [side,heading,zones] of [['UP','Ликвидации сверху: ',liquidations?.zones_up],['DOWN','Ликвидации снизу: ',liquidations?.zones_down]]){
    const reason=displayedSideReason(body,heading,side,Array.isArray(zones)?zones.length:0,p0);
    if(reason)return reason;
  }
  return null;
}
export async function sendSavedTelegram({budget,fetch_impl,token,recipient,text,card,clock=Date.now,profile=START_PROFILE,
  revalidated_reference_price=null,revalidated_reference_price_expires_ts=null,native_tail=null,native_stage=null}){
  const expired=()=>!Number.isSafeInteger(card?.expires_ts)||card.expires_ts<=clock()||card.mode==='AUTO'&&!automaticWindowOpen(clock());
  const hasDisplayedMap=typeof text==='string'&&(text.includes('Ликвидации сверху: ')||text.includes('Ликвидации снизу: '));
  const analysisHasMap=card?.analysis?.liquidations?.map_mode==='WITH_MAP';
  if(hasDisplayedMap&&!analysisHasMap)throw refused('PUBLICATION_DISPLAYED_MAP_NOT_QUALIFIED');
  if(analysisHasMap&&!hasDisplayedMap){
    const map=card.analysis.liquidations,withoutMap={...card.analysis,liquidations:{...map,map_mode:'WITHOUT_MAP',zones_up:[],zones_down:[]}};
    let canonical=false;try{canonical=renderPumpCard(withoutMap,profile)===text;}catch{}
    if(!canonical)throw refused('PUBLICATION_MAP_OMISSION_NOT_CANONICAL');
  }
  const mapped=analysisHasMap&&hasDisplayedMap;
  const mapAt=at=>{
    if(card?.analysis?.kind==='DELIVERY_DIAGNOSTIC')return {valid:true,map_mode:'WITHOUT_MAP',effective_deadline_ts:null,components_checked:0};
    if(!mapped)return {valid:true,map_mode:'WITHOUT_MAP',effective_deadline_ts:null,components_checked:0};
    if(mapped&&!(Number.isFinite(revalidated_reference_price)&&revalidated_reference_price>0))return {valid:false,reason:'PUBLICATION_MAP_REVALIDATION_PRICE_REQUIRED',map_mode:'WITH_MAP',effective_deadline_ts:null,components_checked:0};
    if(mapped&&(!Number.isSafeInteger(revalidated_reference_price_expires_ts)||revalidated_reference_price_expires_ts<=at))return {valid:false,reason:'PUBLICATION_MAP_REVALIDATION_PRICE_EXPIRED',map_mode:'WITH_MAP',effective_deadline_ts:null,components_checked:0};
    const analysis=mapped?{...card.analysis,reference_price:revalidated_reference_price}:card.analysis;
    const checked=assessPublicationMap(analysis,{at,profile});
    if(!checked.valid||!mapped)return checked;
    const displayReason=displayedMapReason(text,card.analysis.liquidations,revalidated_reference_price);
    if(displayReason)return {...checked,valid:false,reason:displayReason,effective_deadline_ts:null};
    let canonical=false;try{canonical=renderPumpCard(analysis,profile)===text;}catch{}
    return canonical?checked:{...checked,valid:false,reason:'PUBLICATION_MAP_TEXT_NOT_CANONICAL',effective_deadline_ts:null};
  };
  const mapEnough=(m,at)=>m.valid&&(!mapped||Number.isSafeInteger(revalidated_reference_price_expires_ts)&&revalidated_reference_price_expires_ts>at)&&
    (m.effective_deadline_ts===null||m.effective_deadline_ts-at>=TELEGRAM_HTTP_TIMEOUT_MS);
  const mapRefusal=(m,at,fallback)=>m.reason??(mapped&&(!Number.isSafeInteger(revalidated_reference_price_expires_ts)||revalidated_reference_price_expires_ts<=at)
    ?'PUBLICATION_MAP_REVALIDATION_PRICE_EXPIRED':fallback);
  if(expired())throw refused('CARD_EXPIRED_BEFORE_TELEGRAM_RESERVE');
  const beforeReserveAt=clock(),beforeReserveMap=mapAt(beforeReserveAt);
  if(!mapEnough(beforeReserveMap,beforeReserveAt))throw refused(mapRefusal(beforeReserveMap,beforeReserveAt,'DISPLAYED_MAP_NOT_FRESH_FOR_TELEGRAM'));
  let receipt;
  try{receipt=await budget.reserve({provider:'TELEGRAM',family:'DELIVERY',request_id:'TELEGRAM:'+card.card_id,native_stage});}
  catch(error){error.send_attempted=false;throw error;}
  try{
    // A slow durable reservation must not turn a formerly valid card into a
    // stale send. Preserve the charge; no HTTP took place and nothing refunds.
    const reserveAt=clock(),map=mapAt(reserveAt);
    if(!Number.isSafeInteger(card?.expires_ts)||card.expires_ts<=reserveAt||card.mode==='AUTO'&&!automaticWindowOpen(reserveAt)||!mapEnough(map,reserveAt)){
      await budget.finalize(receipt,{native_stage,network_attempted:false});
      throw refused(!mapEnough(map,reserveAt)?mapRefusal(map,reserveAt,'DISPLAYED_MAP_EXPIRED_BEFORE_TELEGRAM_HTTP'):'CARD_EXPIRED_BEFORE_TELEGRAM_HTTP');
    }
    if(native_tail)try{native_tail.beforeTelegram(native_stage);}catch(error){
      error.send_attempted=false;
      await budget.finalize(receipt,{native_stage,network_attempted:false});throw error;
    }
    const http_started_ts=clock(),httpMap=mapAt(http_started_ts);
    if(!Number.isSafeInteger(card?.expires_ts)||card.expires_ts<=http_started_ts||card.mode==='AUTO'&&!automaticWindowOpen(http_started_ts)||!mapEnough(httpMap,http_started_ts)){
      await budget.finalize(receipt,{native_stage,network_attempted:false});
      throw refused(!mapEnough(httpMap,http_started_ts)?mapRefusal(httpMap,http_started_ts,'DISPLAYED_MAP_EXPIRED_BEFORE_TELEGRAM_HTTP'):'CARD_EXPIRED_BEFORE_TELEGRAM_HTTP');
    }
    const response=await fetch_impl('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:recipient,text,disable_web_page_preview:true}),redirect:'manual',signal:AbortSignal.timeout(TELEGRAM_HTTP_TIMEOUT_MS)});
    let body=null;try{body=await response.json();}catch{}
    const http_ack_received_ts=clock();
    await budget.finalize(receipt,{native_stage,http_status:response.status,network_attempted:true});
    return {ok:response.ok,status:response.status,body,http_started_ts,http_ack_received_ts,http_clock_basis:'CALL_TO_FETCH_AND_PARSED_ACK_NOT_WIRE_TIMESTAMP',
      liquidation_freshness:{map_mode:httpMap.map_mode,effective_deadline_ts:httpMap.effective_deadline_ts,components_checked:httpMap.components_checked,
        fresh_at_HTTP_start:true,fresh_at_ACK:httpMap.effective_deadline_ts===null||http_ack_received_ts<=httpMap.effective_deadline_ts}};
  }catch(error){if(receipt.state==='RESERVED')await budget.finalize(receipt,{native_stage,state:'UNKNOWN'});throw error;}
}
