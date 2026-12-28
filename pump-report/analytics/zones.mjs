import {positive, finite, validTime} from '../contracts/index.mjs';
import {unique} from './math.mjs';

const provider=z=>z.primary_provider??z.source;
const currency=z=>z.price_currency??z.price_quote??null;
const lineage=z=>({zone_id:z.zone_id,asset_id:z.asset_id,native_expires_ts:z.native_expires_ts??null,source:z.source,primary_provider:provider(z),venue:z.venue,market_id:z.market_id,evidence_ref:z.evidence_ref,
  event_ts:z.event_ts,received_ts:z.received_ts,expires_ts:z.expires_ts,basis_type:z.basis_type,model_id:z.model_id??null,model_version:z.model_version??z.relative_scale?.model_version??null,
  position_ids:[...(z.position_ids??[])],overlap_group:z.overlap_group??null,lower:z.lower,upper:z.upper,magnitude_value:z.magnitude_value??null,magnitude_unit:z.magnitude_unit??null,magnitude_basis:z.magnitude_basis??null,
  relative_scale:z.relative_scale??null,coverage:z.coverage??null,limitations:[...(z.limitations??[])],price_currency:currency(z),price_comparability:z.price_comparability?{...z.price_comparability}:null});
const overlap=(a,b)=>a.lower<=b.upper&&b.lower<=a.upper;
const compareId=(a,b)=>String(a)<String(b)?-1:String(a)>String(b)?1:0;
function decimalFraction(value){
  if(!finite(value))return null;
  const [mantissa,rawExponent='0']=String(value).toLowerCase().split('e'),[whole,decimal='']=mantissa.split('.');
  const sign=whole.startsWith('-')?-1n:1n,digits=whole.replace('-','')+decimal,scale=decimal.length-Number(rawExponent),numerator=sign*BigInt(digits||'0');
  return scale>=0?[numerator,10n**BigInt(scale)]:[numerator*10n**BigInt(-scale),1n];
}
function meetsMinimumDistance(z,reference,side){
  const edge=decimalFraction(side==='UP'?z?.lower:z?.upper),p0=decimalFraction(reference);
  if(!edge||!p0)return false;
  return side==='UP'?10n*edge[0]*p0[1]>=11n*p0[0]*edge[1]:10n*edge[0]*p0[1]<=9n*p0[0]*edge[1];
}
function gapAtLeastTenPct(near,far,reference,side){
  const farEdge=decimalFraction(side==='UP'?far.lower:near.lower),nearEdge=decimalFraction(side==='UP'?near.upper:far.upper),p0=decimalFraction(reference);
  if(!farEdge||!nearEdge||!p0)return false;
  const gapNumerator=farEdge[0]*nearEdge[1]-nearEdge[0]*farEdge[1];
  return gapNumerator>=0n&&10n*gapNumerator*p0[1]>=p0[0]*farEdge[1]*nearEdge[1];
}
function spacedFromSelected(candidate,selected,reference,side){
  return selected.every(current=>{
    let near,far;
    if(side==='UP'){near=candidate.lower<current.lower?candidate:current;far=near===candidate?current:candidate;}
    else{near=candidate.upper>current.upper?candidate:current;far=near===candidate?current:candidate;}
    return gapAtLeastTenPct(near,far,reference,side);
  });
}
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const nearer=(a,b,side)=>side==='UP'?cmp(a.lower,b.lower)||cmp(a.upper,b.upper)||compareId(a.zone_id,b.zone_id):cmp(b.upper,a.upper)||cmp(b.lower,a.lower)||compareId(a.zone_id,b.zone_id);
function sameEconomicObject(a,b){
  if(provider(a)!==provider(b)||a.venue!==b.venue||a.market_id!==b.market_id||a.basis_type!==b.basis_type)return false;
  if(a.zone_id===b.zone_id)return true;
  if((a.position_ids??[]).some(id=>(b.position_ids??[]).includes(id)))return true;
  return Boolean(a.overlap_group&&a.overlap_group===b.overlap_group&&overlap(a,b));
}
function mergeKey(z){
  const model=z.model_id??z.relative_scale?.scale_id,version=z.model_version??z.relative_scale?.model_version;
  if(!provider(z)||!z.venue||!z.market_id)return null;
  if(z.basis_type==='EXTERNAL_MODEL'&&(!model||!version))return null;
  return JSON.stringify([z.asset_id,provider(z),z.venue,z.market_id,currency(z),z.basis_type,model??null,version??null,z.event_ts,
    z.magnitude_unit??null,z.magnitude_basis??null,z.relative_scale?.scale_id??null,z.price_mapping_evidence_ref??z.price_comparability?.evidence_ref??null]);
}
export const LARGE_LIQUIDATION_THRESHOLD=100000;
const absoluteMagnitudeUnits=new Set(['USD','USDT','USDC']);
function largeMagnitudeReason(z){
  if(!finite(z?.magnitude_value)||z.magnitude_value<0||!absoluteMagnitudeUnits.has(z?.magnitude_unit))return 'ZONE_MAGNITUDE_NOT_ABSOLUTE_OR_UNKNOWN';
  if(z.magnitude_value<LARGE_LIQUIDATION_THRESHOLD)return 'ZONE_MAGNITUDE_BELOW_LARGE_THRESHOLD';
  return null;
}
function magnitudeTier(z){
  if(largeMagnitudeReason(z))return null;
  return z.magnitude_value>=1000000?'огромная':'большая';
}
function strengthComparable(a,b){return a.magnitude_unit&&a.magnitude_unit===b.magnitude_unit&&finite(a.magnitude_value)&&finite(b.magnitude_value)&&
  (a.magnitude_unit!=='RELATIVE_INTENSITY'||provider(a)===provider(b)&&a.relative_scale?.scale_id&&a.relative_scale.scale_id===b.relative_scale?.scale_id);}
export function selectZones(map, instrument, reference, normalRange, at, profile){
  const rejected=[],kept=[],rows=Array.isArray(map?.zones)?map.zones:[];
  for(const z of rows){
    const ttl=z?.basis_type==='OBSERVED_POSITION'?profile.freshness_ms.observed_positions:profile.freshness_ms.model_map;
    const magnitudeReason=largeMagnitudeReason(z);
    let reason=null;
    if(z?.usable!==true||typeof z.zone_id!=='string'||!z.zone_id||typeof z.source!=='string'||!z.source||!z.venue||!z.market_id||!z.evidence_ref||z.asset_id!==instrument.asset_id||
      !['OBSERVED_POSITION','EXTERNAL_MODEL'].includes(z.basis_type)||!positive(z.lower)||!positive(z.upper)||z.upper<z.lower)reason='ZONE_NOT_QUALIFIED';
    else if(!validTime(z.event_ts)||!validTime(z.received_ts)||!validTime(z.expires_ts)||z.event_ts>z.received_ts||z.received_ts>at||z.expires_ts<at||at-z.event_ts>ttl)reason='ZONE_CLOCK_NOT_USABLE';
    else if(currency(z)!=='USDT'||z.venue!=='BINGX'&&!z.price_comparability?.evidence_ref&&!z.price_mapping_evidence_ref)reason='ZONE_PRICE_NOT_COMPARABLE_TO_BINGX_USDT';
    else if(!(z.upper<reference||z.lower>reference))reason='ZONE_OVERLAPS_REFERENCE';
    else if(!meetsMinimumDistance(z,reference,z.lower>reference?'UP':'DOWN'))reason='ZONE_NEAR_EDGE_BELOW_MINIMUM_DISTANCE';
    else if(magnitudeReason)reason=magnitudeReason;
    if(reason){rejected.push({zone_id:z?.zone_id??null,reason});continue;}
    const magnitude=finite(z.magnitude_value)&&z.magnitude_value>=0&&z.magnitude_unit?z.magnitude_value:null;
    kept.push({...z,magnitude_value:magnitude,magnitude_unit:magnitude!==null?z.magnitude_unit:null,position_ids:[...(z.position_ids??[])],limitations:[...(z.limitations??[])],components:[lineage(z)]});
  }
  // Select one coherent original for duplicate/overlapping economic coverage;
  // preserve every original in lineage, never add the reported amounts.
  const dedup=[];
  for(const z of kept.slice().sort((a,b)=>b.event_ts-a.event_ts||compareId(a.zone_id,b.zone_id))){
    const prior=dedup.find(a=>sameEconomicObject(a,z));
    if(prior){prior.components.push(...z.components);prior.limitations=unique([...prior.limitations,'OVERLAPPING_COVERAGE_NOT_SUMMED']);}
    else dedup.push(z);
  }
  const clusters=[],maxWidth=positive(normalRange)?normalRange*profile.liquidation_merge_max_width_normal_range:null,gap=positive(normalRange)?normalRange*profile.liquidation_merge_gap_normal_range:0;
  for(const z of dedup.sort((a,b)=>a.lower-b.lower||compareId(a.zone_id,b.zone_id))){
    const key=mergeKey(z),side=z.lower>reference?'UP':'DOWN';
    const c=key&&maxWidth!==null?clusters.find(c=>c.key===key&&c.side===side&&z.lower-c.upper<=gap&&Math.max(z.upper,c.upper)-Math.min(z.lower,c.lower)<=maxWidth):null;
    if(!c){clusters.push({...z,key,side,member_ids:[z.zone_id]});continue;}
    c.lower=Math.min(c.lower,z.lower);c.upper=Math.max(c.upper,z.upper);c.components.push(...z.components);c.member_ids.push(z.zone_id);
    c.position_ids=unique([...c.position_ids,...z.position_ids]);c.limitations=unique([...c.limitations,...z.limitations,'MERGED_MAGNITUDE_MAX_SINGLE_COMPONENT_NOT_SUMMED']);
    if(strengthComparable(c,z)&&z.magnitude_value>c.magnitude_value){c.magnitude_value=z.magnitude_value;c.magnitude_basis=z.magnitude_basis??null;}
    else if(!strengthComparable(c,z)){c.magnitude_value=null;c.magnitude_unit=null;}
  }
  const qualified=clusters.filter(c=>{
    if(meetsMinimumDistance(c,reference,c.side))return true;
    rejected.push({zone_id:c.member_ids.join('+'),reason:'ZONE_NEAR_EDGE_BELOW_MINIMUM_DISTANCE'});return false;
  }).map(c=>{const {key,...zone}=c;return {...zone,zone_id:c.member_ids.join('+'),source_ids:unique(c.components.map(x=>x.source)),
    distance_pct:100*((c.side==='UP'?c.lower:c.upper)/reference-1),strength_label_ru:magnitudeTier(c),magnitude_semantics:c.components.length>1?'MAX_SINGLE_COMPONENT_NOT_SUMMED':'REPORTED_COMPONENT',
    expires_ts:Math.min(...c.components.map(x=>x.expires_ts)),event_ts:Math.min(...c.components.map(x=>x.event_ts))};});
  const choose=side=>{
    const sorted=qualified.filter(z=>z.side===side).sort((a,b)=>nearer(a,b,side)),chosen=[];
    if(!sorted.length)return chosen;
    const rest=sorted.slice(1),canAdd=z=>spacedFromSelected(z,chosen,reference,side),add=(z,role)=>{if(z)chosen.push({...z,selection_role:role});};
    add(sorted.find(canAdd),'NEAREST');
    const compatible=rest.filter(canAdd),known=compatible.find(z=>finite(z.magnitude_value)&&z.magnitude_unit),comparable=known?compatible.filter(z=>strengthComparable(z,known)):[];
    const strongest=comparable.length?comparable.slice().sort((a,b)=>b.magnitude_value-a.magnitude_value||nearer(a,b,side))[0]:compatible[0];
    add(strongest,comparable.length?'STRONGEST_COMPARABLE_REMAINING':'NEAREST_REMAINING_STRENGTH_UNKNOWN');
    const distant=rest.filter(z=>!chosen.some(c=>c.zone_id===z.zone_id)&&canAdd(z)).sort((a,b)=>nearer(b,a,side))[0];
    add(distant,'DISTANT_CONTEXT');
    while(chosen.length<profile.maximum_liquidation_zones_per_side){
      const additional=rest.find(z=>!chosen.some(c=>c.zone_id===z.zone_id)&&canAdd(z));
      if(!additional)break;
      add(additional,'ADDITIONAL_CONTEXT');
    }
    return chosen.slice(0,profile.maximum_liquidation_zones_per_side);
  };
  const up=choose('UP'),down=choose('DOWN'),any=up.length+down.length>0,partial=map?.status!=='USABLE'||rejected.length>0||!up.length||!down.length;
  return {status:any?(partial?'PARTIAL':'USABLE'):(rows.length?'ABSENT':map?.status??'NOT_CHECKED'),reason:any?(partial?map?.reason??'PARTIAL_QUALIFIED_MAP':null):map?.reason??'NO_QUALIFIED_ZONES',
    zones_up:up,zones_down:down,coverage:map?.coverage??null,rejected_zones:rejected,checked_sources:[...(map?.checked_sources??[])],map_mode:any?'WITH_MAP':'WITHOUT_MAP',qualified_zone_count:qualified.length};
}

// Structural bound from getLiquidations: one Swole response has at most
// 1000 LONG + 1000 SHORT rows; Hyperliquid <=2 and Orderly emits no zones.
export const PUBLICATION_MAP_MAX_COMPONENTS=2000;
export function assessPublicationMap(analysis,{at,profile}={}){
  const map=analysis?.liquidations,mode=map?.map_mode??'UNKNOWN';
  let components_checked=0,deadline=null;
  const result=(valid,reason)=>({valid,reason,map_mode:mode,effective_deadline_ts:valid?deadline:null,components_checked});
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const text=v=>typeof v==='string'&&v.trim().length>0;
  const integer=v=>Number.isSafeInteger(v)&&v>=0;
  if(!integer(at))return result(false,'PUBLICATION_MAP_CLOCK_REQUIRED');
  if(!object(map)||!Array.isArray(map.zones_up)||!Array.isArray(map.zones_down))return result(false,'PUBLICATION_MAP_SHAPE_INVALID');
  const sides=[['UP',map.zones_up],['DOWN',map.zones_down]];
  if(mode==='WITHOUT_MAP')return result(map.zones_up.length+map.zones_down.length===0,map.zones_up.length+map.zones_down.length===0?null:'PUBLICATION_MAP_MODE_CONFLICT');
  if(mode!=='WITH_MAP'||map.zones_up.length+map.zones_down.length===0)return result(false,'PUBLICATION_MAP_MODE_CONFLICT');
  const limit=profile?.maximum_liquidation_zones_per_side,fresh=profile?.freshness_ms,i=analysis?.instrument,reference=analysis?.reference_price;
  if(!Number.isSafeInteger(limit)||limit<1||limit>4||!fresh||!['price','observed_positions','model_map'].every(k=>Number.isSafeInteger(fresh[k])&&fresh[k]>0))return result(false,'PUBLICATION_MAP_PROFILE_REQUIRED');
  if(!object(i)||!text(i.instrument_id)||!text(i.asset_id)||i.venue!=='BINGX'||i.market_type!=='PERPETUAL'||i.quote!=='USDT'||i.settle!=='USDT'||!positive(reference))return result(false,'PUBLICATION_MAP_IDENTITY_MISMATCH');
  let total=0;
  // Check the complete shape before inspecting any prefix of components.
  for(const [,zones]of sides){
    if(zones.length>limit)return result(false,'PUBLICATION_MAP_ZONE_BOUND_EXCEEDED');
    for(const z of zones){
      if(!object(z)||!Array.isArray(z.components)||z.components.length===0)return result(false,'PUBLICATION_MAP_LINEAGE_REQUIRED');
      total+=z.components.length;
      if(total>PUBLICATION_MAP_MAX_COMPONENTS)return result(false,'PUBLICATION_MAP_COMPONENT_BOUND_EXCEEDED');
    }
  }
  const include=t=>{deadline=deadline===null?t:Math.min(deadline,t);};
  function check(z,side,parent=null){
    if(!object(z)||!text(z.zone_id)||!text(z.source)||!text(provider(z))||!text(z.venue)||!text(z.market_id)||!text(z.evidence_ref)||
      !['OBSERVED_POSITION','EXTERNAL_MODEL'].includes(z.basis_type)||!positive(z.lower)||!positive(z.upper)||z.lower>z.upper)return 'PUBLICATION_ZONE_NOT_QUALIFIED';
    if(z.asset_id!==i.asset_id||currency(z)!=='USDT'||z.instrument_id!==undefined&&z.instrument_id!==i.instrument_id)return 'PUBLICATION_MAP_IDENTITY_MISMATCH';
    const magnitudeReason=largeMagnitudeReason(z);
    if(magnitudeReason==='ZONE_MAGNITUDE_BELOW_LARGE_THRESHOLD')return 'PUBLICATION_MAP_MAGNITUDE_BELOW_LARGE_THRESHOLD';
    if(magnitudeReason)return 'PUBLICATION_MAP_MAGNITUDE_NOT_ABSOLUTE';
    if(parent&&(z.venue!==parent.venue||z.market_id!==parent.market_id||provider(z)!==provider(parent)||z.basis_type!==parent.basis_type))return 'PUBLICATION_MAP_LINEAGE_MISMATCH';
    // Dedup preserves the losing original's bounds, so do not require every
    // component interval to equal or fit inside the coherent parent interval.
    if(!parent&&((z.side!==undefined&&z.side!==side)||(side==='UP'?z.lower<=reference:z.upper>=reference)))return 'PUBLICATION_MAP_SIDE_MISMATCH';
    if(!meetsMinimumDistance(z,reference,side))return 'PUBLICATION_ZONE_NEAR_EDGE_BELOW_MINIMUM_DISTANCE';
    if(!parent&&z.usable!==true)return 'PUBLICATION_ZONE_NOT_QUALIFIED';
    const ttl=z.basis_type==='OBSERVED_POSITION'?fresh.observed_positions:fresh.model_map;
    if(!integer(z.event_ts)||!integer(z.received_ts)||!integer(z.expires_ts)||z.event_ts>z.received_ts||z.received_ts>at||z.expires_ts<z.event_ts||!Number.isSafeInteger(z.event_ts+ttl))return 'PUBLICATION_ZONE_CLOCK_UNBOUND';
    const until=Math.min(z.expires_ts,z.event_ts+ttl);
    if(at>=until)return 'PUBLICATION_ZONE_EXPIRED';
    include(until);
    if(z.native_expires_ts!==null&&z.native_expires_ts!==undefined){
      if(!integer(z.native_expires_ts)||z.native_expires_ts<z.event_ts||z.expires_ts>z.native_expires_ts)return 'PUBLICATION_ZONE_NATIVE_EXPIRY_CONFLICT';
      include(z.native_expires_ts);
    }
    const mapping=z.price_comparability;
    if(z.venue!=='BINGX'||mapping!==null&&mapping!==undefined){
      if(!object(mapping)||mapping.status!=='VERIFIED'||!text(mapping.evidence_ref)||mapping.from_market_id!==z.market_id||mapping.to_instrument_id!==i.instrument_id||
        !text(mapping.from_currency)||mapping.to_currency!=='USDT'||!positive(mapping.multiplier))return 'PUBLICATION_MAPPING_NOT_QUALIFIED';
      if(!integer(mapping.event_ts)||!integer(mapping.expires_ts)||mapping.event_ts>z.received_ts||mapping.event_ts>at||mapping.expires_ts<mapping.event_ts||!Number.isSafeInteger(mapping.event_ts+fresh.price))return 'PUBLICATION_MAPPING_CLOCK_UNBOUND';
      const mappingUntil=Math.min(mapping.expires_ts,mapping.event_ts+fresh.price);
      if(at>=mappingUntil)return 'PUBLICATION_MAPPING_EXPIRED';
      include(mappingUntil);
    }
    return null;
  }
  for(const [side,zones]of sides)for(const z of zones){
    const parentReason=check(z,side);
    if(parentReason)return result(false,parentReason);
    for(const c of z.components){
      components_checked++;
      const reason=check(c,side,z);
      if(reason)return result(false,reason);
    }
  }
  for(const [side,zones]of sides)for(let i=0;i<zones.length;i++)for(let j=i+1;j<zones.length;j++){
    let near,far;
    if(side==='UP'){near=zones[i].lower<zones[j].lower?zones[i]:zones[j];far=near===zones[i]?zones[j]:zones[i];}
    else{near=zones[i].upper>zones[j].upper?zones[i]:zones[j];far=near===zones[i]?zones[j]:zones[i];}
    if(!gapAtLeastTenPct(near,far,reference,side))return result(false,'PUBLICATION_MAP_DISPLAY_SPACING_CONFLICT');
  }
  return result(true,null);
}
