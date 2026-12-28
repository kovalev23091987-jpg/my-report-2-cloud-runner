import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePump,renderPumpCard} from '../../analytics/index.mjs';
import {selectZones,assessPublicationMap} from '../../analytics/zones.mjs';
import {projectProtectedReferences as projectV2} from '../../analytics/feature-capsule-v2.mjs';
import {projectProtectedReferences as projectV3,capsuleDigest as capsuleDigestV3} from '../../analytics/feature-capsule.mjs';
import {START_PROFILE} from '../../profile/start-v1.mjs';
import {input,instrument,zone,T} from './fixtures.mjs';

const profile=START_PROFILE;
const mapZone=(id,lower,upper,index=0,extra={})=>zone(id,lower,upper,{venue:'BINGX',market_id:instrument.instrument_id,
  price_comparability:null,event_ts:T-index*1000,received_ts:T,expires_ts:T+120000,...extra});
const select=(zones,reference=100,p=profile)=>selectZones({status:'USABLE',zones},instrument,reference,null,T,p);
const analysis=(liquidations,reference=100)=>({instrument,reference_price:reference,liquidations});

test('exact minimum distance rejects 9.999% and accepts 10% and 10.001% on both sides',()=>{
  for(const [lower,upper,expected] of [[109.999,110.999,false],[110,111,true],[110.001,111.001,true]]){
    const map=select([mapZone('up-'+lower,lower,upper)]);
    assert.equal(map.zones_up.length,expected?1:0,'UP '+lower);
  }
  for(const [lower,upper,expected] of [[89.001,90.001,false],[89,90,true],[88.999,89.999,true]]){
    const map=select([mapZone('down-'+upper,lower,upper)]);
    assert.equal(map.zones_down.length,expected?1:0,'DOWN '+upper);
  }
});

test('minimum free gap is 10% of P0, inclusive, and publication rechecks both rules after P0 changes',()=>{
  for(const [farLower,expected] of [[124.999,1],[125,2],[125.001,2]]){
    const map=select([mapZone('up-near',110,115,1),mapZone('up-far',farLower,farLower+1,2)]);
    assert.equal(map.zones_up.length,expected,'UP gap '+(farLower-115));
  }
  for(const [farUpper,expected] of [[75.001,1],[75,2],[74.999,2]]){
    const map=select([mapZone('down-near',85,90,1),mapZone('down-far',farUpper-1,farUpper,2)]);
    assert.equal(map.zones_down.length,expected,'DOWN gap '+(85-farUpper));
  }
  const threshold=select([mapZone('up-edge',110,115,1),mapZone('up-far',125,126,2)]);
  assert.equal(assessPublicationMap(analysis(threshold),{at:T,profile}).valid,true);
  assert.equal(assessPublicationMap(analysis(threshold,100.3),{at:T,profile}).reason,'PUBLICATION_ZONE_NEAR_EDGE_BELOW_MINIMUM_DISTANCE');
  const spacing=select([mapZone('up-near',111,115,1),mapZone('up-far',125,126,2),
    mapZone('down-near',85,90,3),mapZone('down-far',74,75,4)]);
  assert.equal(assessPublicationMap(analysis(spacing),{at:T,profile}).valid,true);
  assert.equal(assessPublicationMap(analysis(spacing,100.01),{at:T,profile}).reason,'PUBLICATION_MAP_DISPLAY_SPACING_CONFLICT');
});

test('one zone needs no gap; 4+4 keeps nearest/strength/distant order and a fifth cannot publish',()=>{
  assert.equal(select([mapZone('one',110,111)]).zones_up.length,1);
  const x=input(),specs=[
    ['U0',124,125],['U1',137,138],['U2',150,151],['U3',163,164],['U4',176,177],
    ['D0',99,100],['D1',86.5,87.5],['D2',74,75],['D3',61.5,62.5],['D4',49,50]
  ];
  x.liquidations={status:'USABLE',coverage:null,zones:specs.map(([id,lo,hi],i)=>mapZone(id,lo,hi,i,{magnitude_value:200000}))};
  const a=analyzePump(x,profile);
  assert.equal(a.ready,true);assert.equal(a.liquidations.zones_up.length,4);assert.equal(a.liquidations.zones_down.length,4);
  assert.deepEqual(a.liquidations.zones_up.map(z=>z.selection_role),['NEAREST','STRONGEST_COMPARABLE_REMAINING','DISTANT_CONTEXT','ADDITIONAL_CONTEXT']);
  assert.deepEqual(a.liquidations.zones_down.map(z=>z.selection_role),['NEAREST','STRONGEST_COMPARABLE_REMAINING','DISTANT_CONTEXT','ADDITIONAL_CONTEXT']);
  assert.deepEqual(a.liquidations.zones_up.map(z=>z.zone_id),['U0','U1','U4','U2']);
  assert.deepEqual(a.liquidations.zones_down.map(z=>z.zone_id),['D0','D1','D4','D2']);
  assert.equal(assessPublicationMap(a,{at:T,profile}).valid,true);
  assert.ok(analyzePump(input(),{...profile,maximum_liquidation_zones_per_side:5}).reasons.includes('ANALYTICS_PROFILE_REQUIRED'));
  const over=structuredClone(a);over.liquidations.zones_up.push(mapZone('U5',202,203,5));
  assert.equal(assessPublicationMap(over,{at:T,profile}).reason,'PUBLICATION_MAP_ZONE_BOUND_EXCEEDED');
  for(const z of [...a.liquidations.zones_up,...a.liquidations.zones_down])assert.ok(a.card_text.includes(String(z.lower)+'–'+String(z.upper)));
  assert.ok(a.card_text.length<=4096);
});

test('map rendering keeps accepted decimal bounds and an empty map leaves the ordinary signal ready',()=>{
  const p0=100.303030303,lower=110.33333333331,upper=111.33333333331;
  const map=select([mapZone('precise',lower,upper)],p0),base=analyzePump(input());
  assert.equal(assessPublicationMap(analysis(map,p0),{at:T,profile}).valid,true);
  const card=renderPumpCard({...base,reference_price:p0,liquidations:map},profile);
  assert.ok(card.includes(String(lower)+'–'+String(upper)));
  assert.ok(!card.includes(Number(lower.toPrecision(10)).toString()+'–'));
  assert.equal(select([mapZone('up-near',111,115,1),mapZone('up-far',125,126,2)],100.3).zones_up.length,1);
  const x=input();x.liquidations={status:'NOT_CHECKED_BUDGET',reason:'ARTIFICIAL_UNCHECKED',zones:[],coverage:null};
  const noMap=analyzePump(x,profile);assert.equal(noMap.ready,true);assert.equal(noMap.liquidations.map_mode,'WITHOUT_MAP');
  assert.match(noMap.card_text,/Карта ликвидаций недоступна/);
});

test('both retained capsule readers preserve provenance for the fourth displayed zone per side',async()=>{
  const x=input(),specs=[['U0',124,125],['U1',137,138],['U2',150,151],['U3',163,164],
    ['D0',99,100],['D1',86.5,87.5],['D2',74,75],['D3',61.5,62.5]];
  x.liquidations={status:'USABLE',coverage:null,zones:specs.map(([id,lo,hi],i)=>mapZone(id,lo,hi,i))};
  const a=analyzePump(x,profile),analysis_key='pump:analysis:'+await capsuleDigestV3(a);
  assert.equal(a.liquidations.zones_up.length,4);assert.equal(a.liquidations.zones_down.length,4);
  for(const project of [projectV2,projectV3]){
    const projected=await project({analysis_key,analysis:a,input:x}),refs=new Set(projected.edges.map(edge=>edge.to));
    for(const z of [...a.liquidations.zones_up,...a.liquidations.zones_down])assert.ok(refs.has(z.evidence_ref),z.zone_id);
  }
});
