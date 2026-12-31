import test from 'node:test';import assert from 'node:assert/strict';
import {measureLiquidity} from '../../analytics/liquidity.mjs';import {selectZones,assessPublicationMap} from '../../analytics/zones.mjs';import {analyzePump} from '../../analytics/index.mjs';
import {growthAtLeast,declineAtLeast,distanceAtLeastPercent} from '../../analytics/math.mjs';
import {capsuleDigest,projectProtectedReferences} from '../../analytics/feature-capsule.mjs';
import {capsuleDigest as capsuleDigestV2,projectProtectedReferences as projectProtectedReferencesV2} from '../../analytics/feature-capsule-v2.mjs';
import {START_PROFILE as p} from '../../profile/start-v1.mjs';import {instrument,input,zone,T} from './fixtures.mjs';
test('700 and 1000 pass, 2000 fails; whole-step buy budget and same-quantity exit are measured',()=>{
  const q=measureLiquidity({asks:[[100,10],[110,100]],bids:[[99.8,10],[90,100]]},{...instrument,quantity_step:1},p);
  assert.equal(q.position_limit_usdt,1000);assert.deepEqual(q.sizes.map(x=>x.usable),[true,true,false,false,false]);
  const large=q.sizes.find(x=>x.notional_usdt===2000);assert.equal(large.entry.quantity_base,19);assert.equal(large.entry.quote_usdt,1990);
  assert.equal(large.exit.quantity_base,19);assert.equal(large.exit.quote_usdt,1808);assert.ok(Math.abs(large.exit.vwap-1808/19)<1e-10);
});
test('good asks cannot conceal excessive same-quantity exit impact',()=>{
  const q=measureLiquidity({asks:[[100,1000]],bids:[[99.8,10],[90,100]]},instrument,p),large=q.sizes.find(x=>x.notional_usdt===2000);
  assert.equal(large.entry_slippage_pct,0);assert.equal(large.usable,false);assert.ok(large.reasons.includes('EXIT_SLIPPAGE_EXCEEDS_PROFILE'));
});
test('absent, timeout and map budget exhaustion never change a ready primary idea',()=>{
  for(const status of ['ABSENT','TIMEOUT','NOT_CHECKED_BUDGET']){const x=input();x.liquidations={status,reason:status,zones:[],coverage:null};const a=analyzePump(x);assert.equal(a.ready,true);assert.equal(a.liquidations.reason,status);}
});
test('two lower zones stay two with explicit one-sided map; nothing is fabricated',()=>{
  const x=input();x.liquidations={status:'PARTIAL',reason:'ONE_SIDED',zones:[zone('a',100,100.1),zone('b',80,80.1)],coverage:null};
  const a=analyzePump(x);assert.equal(a.ready,true);assert.equal(a.liquidations.zones_up.length,0);assert.equal(a.liquidations.zones_down.length,2);assert.match(a.card_text,/Ликвидации снизу:/);assert.doesNotMatch(a.card_text,/Ликвидации сверху:|Карта неполная|Охват карты|пригодных зон нет/);
});
test('same position in two provider wrappers is not double counted',()=>{
  const zones=[zone('a',100,100.1,{position_ids:['P']}),zone('b',100,100.1,{source:'SECOND_WRAPPER',position_ids:['P']})];
  const q=selectZones({status:'USABLE',zones},instrument,112,1,T,p);assert.equal(q.zones_down.length,1);assert.equal(q.zones_down[0].magnitude_value,100000);assert.equal(q.zones_down[0].components.length,2);
});
test('bounded merge cannot chain across a broad range or combine incompatible source states',()=>{
  const zones=[zone('a',100,100.02),zone('b',100.12,100.14),zone('c',100.24,100.26),zone('d',100.36,100.38,{model_version:'2'})];
  const q=selectZones({status:'USABLE',zones},instrument,1,0.05,T,p);
  assert.ok(q.qualified_zone_count>=3);assert.ok(q.zones_up.every(z=>z.upper-z.lower<=2));assert.ok(q.zones_up.some(z=>z.model_version==='2'));
});
test('only large absolute amounts qualify; relative and unknown magnitude stay out of the map',()=>{
  for(const [id,value,unit,expected]of [['below',99999,'USDT',false],['large',100000,'USDT',true],['very-large',1000000,'USD',true],['unknown',null,null,false],['relative',7,'RELATIVE_INTENSITY',false]]){
    const q=selectZones({status:'USABLE',zones:[zone(id,120,121,{magnitude_value:value,magnitude_unit:unit,relative_scale:unit==='RELATIVE_INTENSITY'?{scale_id:'ARTIFICIAL_SCALE'}:null})]},instrument,100,1,T,p);
    assert.equal(q.zones_up.some(z=>z.zone_id===id),expected,id);
    if(!expected)assert.ok(q.rejected_zones.some(z=>z.zone_id===id&&z.reason==='ZONE_ABSOLUTE_MAGNITUDE_NOT_QUALIFIED'),id);
  }
  const x=input();x.liquidations={status:'USABLE',zones:[zone('relative',125,126,{magnitude_value:7,magnitude_unit:'RELATIVE_INTENSITY',relative_scale:{scale_id:'ARTIFICIAL_SCALE'}})],coverage:null};
  const a=analyzePump(x);assert.equal(a.ready,true);assert.equal(a.liquidations.map_mode,'WITHOUT_MAP');assert.doesNotMatch(a.card_text,/относительная шкала|OTHER_VENUE|7 USD/);assert.equal(a.probability.value_pct,null);
});
test('wrong asset, realized liquidation, expired or wrong-currency zones are excluded per zone',()=>{
  const zones=[zone('a',120,121,{asset_id:'OTHER'}),zone('b',120,121,{basis_type:'REALIZED'}),zone('c',120,121,{expires_ts:T-1}),zone('d',120,121,{price_currency:'USDC'})];
  const q=selectZones({status:'USABLE',zones},instrument,112,1,T,p);assert.equal(q.map_mode,'WITHOUT_MAP');assert.equal(q.rejected_zones.length,4);
});
test('unknown cross-venue mapping cannot be used merely because ticker and currency match',()=>{
  const q=selectZones({status:'USABLE',zones:[zone('a',120,121,{price_comparability:null})]},instrument,112,1,T,p);
  assert.equal(q.map_mode,'WITHOUT_MAP');assert.ok(q.rejected_zones[0].reason.includes('NOT_COMPARABLE'));
});
test('up to four upper/lower zones pass while the normal plan remains unchanged',()=>{
  const own=(id,lo,hi,magnitude_value)=>zone(id,lo,hi,{source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,price_comparability:null,position_ids:['POS-'+id],magnitude_value,magnitude_unit:'USDT'});
  const x=input();x.liquidations={status:'USABLE',zones:[
    ...[[123.2,124,100000],[135.2,136,250000],[147.2,148,500000],[159.2,160,400000],[171.2,172,400000]].map(([lo,hi,size],i)=>own('U'+i,lo,hi,size)),
    ...[[100,100.8,100000],[88,88.8,250000],[76,76.8,500000],[64,64.8,400000],[52,52.8,400000]].map(([lo,hi,size],i)=>own('D'+i,lo,hi,size))
  ],coverage:null};
  const baseline=analyzePump(input()),a=analyzePump(x);assert.equal(p.maximum_liquidation_zones_per_side,4);assert.equal(a.ready,true);assert.deepEqual(a.plan,baseline.plan);
  assert.deepEqual(a.liquidations.zones_up.map(z=>z.zone_id),['U2','U3','U4','U1']);assert.deepEqual(a.liquidations.zones_down.map(z=>z.zone_id),['D2','D3','D4','D1']);
  assert.deepEqual(a.liquidations.zones_up.map(z=>z.selection_role),['ABSOLUTE_STRENGTH_RANK_1','ABSOLUTE_STRENGTH_RANK_2','ABSOLUTE_STRENGTH_RANK_3','ABSOLUTE_STRENGTH_RANK_4']);
  assert.deepEqual(a.liquidations.zones_up.map(z=>z.magnitude_value),[500000,400000,400000,250000]);
  assert.equal(a.liquidations.rejected_zones.filter(z=>z.reason==='SIDE_LIMIT_4').length,2);assert.equal(a.probability.value_pct,null);
  assert.deepEqual(analyzePump(x).liquidations.zones_up.map(z=>z.zone_id),a.liquidations.zones_up.map(z=>z.zone_id));
  const mixed=[['M0',110,111,200000,'USD'],['M1',125,126,800000,'USDT'],['M2',140,141,300000,'USD'],['M3',155,156,700000,'USDT'],['M4',170,171,600000,'USD']]
    .map(([id,lo,hi,size,unit])=>zone(id,lo,hi,{magnitude_value:size,magnitude_unit:unit,source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,price_comparability:null,position_ids:['POS-'+id]}));
  const incomparable=selectZones({status:'USABLE',zones:mixed},instrument,100,1,T,p);
  assert.equal(incomparable.zones_up.length,0);assert.equal(incomparable.rejected_zones.filter(z=>z.reason==='ABSOLUTE_MAGNITUDE_UNITS_NOT_COMPARABLE_FOR_RANKING').length,5);
  const publication=assessPublicationMap(a,{at:T,profile:p});assert.equal(publication.valid,true,publication.reason);
});
test('exact ten-percent edges and free gaps qualify on both sides without rounding',()=>{
  const one=rows=>selectZones({status:'USABLE',zones:rows},instrument,100,1,T,p);
  for(const [z,expected]of [
    [zone('u-under',109.999,110.5),0],[zone('u-edge',110,115),1],[zone('u-over',110.001,115),1],
    [zone('d-under',85,90.001),0],[zone('d-edge',85,90),1],[zone('d-over',85,89.999),1]
  ]){
    const q=one([z]);assert.equal(z.zone_id.startsWith('u')?q.zones_up.length:q.zones_down.length,expected,z.zone_id);
  }
  for(const [far,expected,side]of [
    [zone('u-gap-under',124.999,125),0,'UP'],[zone('u-gap-edge',125,126),1,'UP'],[zone('u-gap-over',125.001,126),1,'UP'],
    [zone('d-gap-under',70,75.001),0,'DOWN'],[zone('d-gap-edge',70,75),1,'DOWN'],[zone('d-gap-over',70,74.999),1,'DOWN']
  ]){
    const near=side==='UP'?zone('near',110,115):zone('near',85,90),q=one([near,far]);
    const retained=q[side==='UP'?'zones_up':'zones_down'].some(z=>z.zone_id===far.zone_id);
    assert.equal(retained,Boolean(expected),far.zone_id);
    if(!expected)assert.ok(q.rejected_zones.some(z=>z.zone_id===far.zone_id&&z.reason==='SPACING_BELOW_10_PERCENT_P0'),far.zone_id);
  }
});
test('printed map edges and gaps preserve exact ten-percent geometry on both sides',()=>{
  const own=(id,lower,upper)=>zone(id,lower,upper,{source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',
    basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,price_comparability:null,position_ids:['POS-'+id]});
  const checkRendered=(p0,zones,upCount,downCount)=>{
    const x=input();x.facts.price.value=p0;x.liquidations={status:'USABLE',zones,coverage:null};
    const baseline=input();baseline.facts.price.value=p0;
    const a=analyzePump(x);assert.deepEqual(a.plan,analyzePump(baseline).plan);assert.equal(a.ready,true);assert.equal(a.reference_price,p0);
    assert.equal(assessPublicationMap(a,{at:T,profile:p}).valid,true);
    const p0Text=a.card_text.match(/(?:\bP0\b|текущая цена)\s*[:=]?\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)/i);
    const printedP0=p0Text?Number(p0Text[1]):a.reference_price,printed=[];
    for(const [,side,body]of a.card_text.matchAll(/Ликвидации (сверху|снизу): ([^\n]+)/g))for(const item of body.split('; ')){
      const m=item.match(/^([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)–([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)/i);
      if(m)printed.push({side:side==='сверху'?'UP':'DOWN',lower:Number(m[1]),upper:Number(m[2])});
    }
    const up=printed.filter(z=>z.side==='UP').sort((a,b)=>a.lower-b.lower),down=printed.filter(z=>z.side==='DOWN').sort((a,b)=>b.upper-a.upper);
    assert.equal(up.length,upCount);assert.equal(down.length,downCount);
    if(up.length)assert.ok(growthAtLeast(up[0].lower,printedP0,10));
    if(down.length)assert.ok(declineAtLeast(down[0].upper,printedP0,10));
    for(let i=1;i<up.length;i++)assert.ok(distanceAtLeastPercent(up[i].lower,up[i-1].upper,printedP0,10));
    for(let i=1;i<down.length;i++)assert.ok(distanceAtLeastPercent(down[i-1].lower,down[i].upper,printedP0,10));
    return a;
  };
  const a=checkRendered(112.0000001,[own('up-near',123.20000011,128.80000002),own('up-far',140.00000003,141.00000003),
    own('down-near',95.20000005,100.80000009),own('down-far',83.00000004,84.00000004)],2,2);
  assert.equal(a.liquidations.zones_up[0].lower,123.20000011);assert.equal(a.liquidations.zones_down[0].upper,100.80000009);
  checkRendered(112.00000014,[own('down-gap-near',95.200000049,100.800000126),own('down-gap-far',83.000000035,84.000000035)],0,2);
});
test('nearest valid zone survives an invalid closer candidate; far zones have no upper-distance cap',()=>{
  const q=selectZones({status:'USABLE',zones:[zone('too-near',105,108,{magnitude_value:500000}),zone('near',110,115),zone('far',125,126),zone('very-far',1000,1001)]},instrument,100,1,T,p);
  assert.equal(q.zones_up[0].zone_id,'near');assert.ok(q.zones_up.some(z=>z.zone_id==='far'||z.zone_id==='very-far'));
  assert.ok(q.rejected_zones.some(z=>z.zone_id==='too-near'&&z.reason==='MINIMUM_DISTANCE_BELOW_10_PERCENT_P0'));
});
test('final publication validator rechecks P0 edge, spacing and the four-zone bound after mutation',()=>{
  const own=(id,lo,hi)=>zone(id,lo,hi,{source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,price_comparability:null,position_ids:['POS-'+id]});
  const baseZones=[own('near',120,121),own('far',131,132)];
  const map=selectZones({status:'USABLE',zones:baseZones},instrument,100,1,T,p);
  const analysis={instrument,reference_price:100,liquidations:map};
  assert.equal(assessPublicationMap(analysis,{at:T,profile:p}).valid,true);
  assert.equal(assessPublicationMap({...analysis,reference_price:109.1},{at:T,profile:p}).reason,'PUBLICATION_MAP_MINIMUM_DISTANCE_BELOW_10_PERCENT_P0');
  const badGap=structuredClone(analysis);badGap.liquidations.zones_up.find(z=>z.zone_id==='far').lower=130.999;
  assert.equal(assessPublicationMap(badGap,{at:T,profile:p}).reason,'PUBLICATION_MAP_SPACING_BELOW_10_PERCENT_P0');
  const five=structuredClone(analysis);five.liquidations.zones_up.push(...Array.from({length:3},()=>structuredClone(five.liquidations.zones_up[0])));
  assert.equal(assessPublicationMap(five,{at:T,profile:p}).reason,'PUBLICATION_MAP_ZONE_BOUND_EXCEEDED');
  const changedP0ForSpacing=structuredClone(analysis);changedP0ForSpacing.reference_price=100.1;
  assert.equal(assessPublicationMap(changedP0ForSpacing,{at:T,profile:p}).reason,'PUBLICATION_MAP_SPACING_BELOW_10_PERCENT_P0');
  const small=structuredClone(analysis);small.liquidations.zones_up[0].magnitude_value=99999;
  assert.equal(assessPublicationMap(small,{at:T,profile:p}).reason,'PUBLICATION_ZONE_ABSOLUTE_MAGNITUDE_NOT_QUALIFIED');
  const relativeParent=structuredClone(analysis);relativeParent.liquidations.zones_up[0].magnitude_unit='RELATIVE_INTENSITY';
  assert.equal(assessPublicationMap(relativeParent,{at:T,profile:p}).reason,'PUBLICATION_ZONE_ABSOLUTE_MAGNITUDE_NOT_QUALIFIED');
  const relativeComponent=structuredClone(analysis);relativeComponent.liquidations.zones_up[0].components[0].magnitude_value=7;
  relativeComponent.liquidations.zones_up[0].components[0].magnitude_unit='RELATIVE_INTENSITY';
  assert.equal(assessPublicationMap(relativeComponent,{at:T,profile:p}).reason,'PUBLICATION_ZONE_ABSOLUTE_MAGNITUDE_NOT_QUALIFIED');
});
test('BingX observed positions and external model zones retain lineage; v2 and v3 capsules keep fourth-zone proof',async()=>{
  const own=zone('own',110,115,{source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,relative_scale:null,price_comparability:null,position_ids:['P-OWN']}),
    external=zone('external',125,126,{source:'MODEL_SOURCE',primary_provider:'MODEL_SOURCE',venue:'OTHER_VENUE',market_id:'MODEL-TEST-PERP',basis_type:'EXTERNAL_MODEL',model_id:'MODEL',model_version:'1',price_comparability:{status:'VERIFIED',evidence_ref:'ARTIFICIAL_MAPPING',from_market_id:'MODEL-TEST-PERP',to_instrument_id:instrument.instrument_id,from_currency:'USDT',to_currency:'USDT',multiplier:1,event_ts:T,expires_ts:T+120000}});
  const selected=selectZones({status:'USABLE',zones:[own,external]},instrument,100,1,T,p);
  assert.equal(selected.zones_up.length,2);assert.equal(selected.zones_up.find(z=>z.zone_id==='own').components[0].basis_type,'OBSERVED_POSITION');
  assert.equal(selected.zones_up.find(z=>z.zone_id==='external').components[0].basis_type,'EXTERNAL_MODEL');
  assert.equal(assessPublicationMap({instrument,reference_price:100,liquidations:selected},{at:T,profile:p}).valid,true);
  const ownCaps=(id,lo,hi)=>zone(id,lo,hi,{source:'BINGX_POSITION',primary_provider:'BINGX',venue:'BINGX',market_id:'BINGX:USDT_M:1:TEST-USDT',basis_type:'OBSERVED_POSITION',model_id:null,model_version:null,price_comparability:null,position_ids:['POS-'+id]});
  const x=input();x.liquidations={status:'USABLE',zones:[...[[123.2,124],[135.2,136],[147.2,148],[159.2,160]].map(([lo,hi],i)=>ownCaps('CAP-U'+i,lo,hi)),...[[100,100.8],[88,88.8],[76,76.8],[64,64.8]].map(([lo,hi],i)=>ownCaps('CAP-D'+i,lo,hi))],coverage:null};
  const analysis=analyzePump(x),analysisKey='pump:analysis:'+await capsuleDigest(analysis);
  for(const project of [projectProtectedReferences,projectProtectedReferencesV2]){
    const result=await project({analysis_key:analysisKey,analysis,input:x}),targets=new Set(result.edges.map(edge=>edge.to));
    for(const z of [...analysis.liquidations.zones_up,...analysis.liquidations.zones_down])assert.ok(targets.has(z.evidence_ref),z.evidence_ref);
  }
  assert.equal(await capsuleDigestV2(analysis),await capsuleDigest(analysis));
});
test('an untraceable zone cannot enter a card from its usable flag alone',()=>{
  const q=selectZones({status:'USABLE',zones:[zone('a',120,121,{source:null,evidence_ref:null})]},instrument,112,1,T,p);
  assert.equal(q.map_mode,'WITHOUT_MAP');assert.equal(q.rejected_zones.length,1);
});
