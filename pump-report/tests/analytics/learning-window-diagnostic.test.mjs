import test from 'node:test';
import assert from 'node:assert/strict';
import {auditLearningWindows,auditFrozenSignalBundle,MINUTE_MS} from '../../analytics/learning-window-diagnostic.mjs';

const C=1_800_000_000_000,AS_OF=C+20*MINUTE_MS;
function identity(suffix='A'){
  return {instrument_id:`BINGX:USDT_M:${suffix}:${suffix}-USDT`,asset_id:`BINGX_UNDERLYING:${suffix}`,venue:'BINGX',market_type:'USDT_PERP',native_symbol:`${suffix}-USDT`,base:suffix,quote:'USDT',settle:'USDT'};
}
function bar(openTs,close,contract){
  return {open_ts:openTs,close_ts:openTs+MINUTE_MS,closed:true,open:close-0.02,high:close+0.4,low:close-0.4,close,...contract};
}
function windowRow({wave='W1',cutoff=C,contract='AAA',evidence='ARTIFICIAL'}={}){
  const i=identity(contract),featureMinutes=[],targetMinutes=[];
  for(let n=0;n<75;n++)featureMinutes.push(bar(cutoff-(75-n)*MINUTE_MS,100+n*0.02));
  const p=featureMinutes.at(-1).close;
  for(let n=0;n<15;n++)targetMinutes.push(bar(cutoff+n*MINUTE_MS,p+(n+1)*2/15));
  return {original_ref:`ARTIFICIAL_ORIGINAL:${wave}:${cutoff}`,analysis_key:`pump:analysis:${wave}:${cutoff}`,analysis_sha256:'a'.repeat(64),evidence_class:evidence,
    identity:i,wave_id:wave,cutoff_ms:cutoff,
    feature:{event_ts:cutoff,received_ts:cutoff,first_available_ms:cutoff,expires_ts:cutoff+MINUTE_MS,minutes:featureMinutes},
    target:{event_ts:cutoff+15*MINUTE_MS,received_ts:cutoff+16*MINUTE_MS,first_available_ms:cutoff+16*MINUTE_MS+500,expires_ts:cutoff+30*MINUTE_MS,minutes:targetMinutes},
    oi:{status:'NOT_CHECKED'}};
}
function audit(rows,asOf=AS_OF,split=AS_OF){return auditLearningWindows(rows,{as_of_ms:asOf,split_ms:split});}
function verifiedOi(value,cutoff=C,contract='AAA'){return {status:'USABLE',origin:'OBSERVED',coverage:{complete:true},...identity(contract),value,unit:'CONTRACTS',unit_evidence_ref:'ARTIFICIAL_UNIT_PROOF',evidence_ref:'ARTIFICIAL_OI_PROOF',event_ts:cutoff-MINUTE_MS,received_ts:cutoff-2_000,first_available_ms:cutoff-1_000,expires_ts:cutoff+MINUTE_MS};}

test('complete future minutes derive only a price-response label; changing future cannot change feature fingerprint',()=>{
  const w=windowRow(),before=audit([w]),base=before.windows[0];
  assert.equal(base.label,'CONTINUATION',JSON.stringify(base));assert.equal(base.label_kind,'ARTIFICIAL_PRICE_RESPONSE_NOT_LIQUIDATION');
  const altered=structuredClone(w),last=altered.target.minutes.at(-1);last.close=altered.feature.minutes.at(-1).close-2;last.open=last.close-0.02;last.high=last.close+0.4;last.low=last.close-0.4;
  const after=audit([altered]).windows[0];assert.equal(after.feature_fingerprint,base.feature_fingerprint);assert.equal(after.label,'REVERSAL');
  assert.equal(before.clock_qualified_price_response_windows,1);assert.equal(audit([w],AS_OF,C+15*MINUTE_MS).clock_qualified_price_response_windows,0);
  assert.equal(before.model_fit_performed,false);assert.equal(before.model_update_allowed,false);assert.equal(before.publishable,false);
});

test('exact replay counts once; conflicting same instrument-wave-cutoff quarantines both copies',()=>{
  const w=windowRow(),dupe=audit([w,structuredClone(w)]);assert.equal(dupe.duplicate_replays,1);assert.equal(dupe.conflicting_window_keys,0);
  const changed=structuredClone(w);changed.target.minutes[0].close+=0.1;changed.target.minutes[0].high+=0.1;
  const conflict=audit([w,changed]);assert.equal(conflict.conflicting_window_keys,1);assert.ok(conflict.windows.every(x=>x.issues.includes('SAME_WINDOW_CONFLICT')));assert.equal(conflict.clock_qualified_price_response_windows,0);
});

test('shared minutes and overlapping target slices stay linked; a contract switch within one asset-wave is rejected',()=>{
  const first=windowRow(),second=windowRow({cutoff:C+MINUTE_MS});
  second.feature.minutes.at(-1).close+=0.25;second.feature.minutes.at(-1).high+=0.25;
  const shared=audit([first,second]);assert.ok(shared.shared_minute_conflict_keys>0);assert.ok(shared.windows.every(x=>x.issues.includes('SHARED_MINUTE_CONFLICT')));
  assert.ok(shared.overlap_target_minute_keys>0);assert.ok(shared.windows.every(x=>x.issues.includes('OVERLAPPING_TARGET_WINDOWS')));
  const switched=windowRow({contract:'BBB'});switched.identity.asset_id=identity('AAA').asset_id;const q=audit([windowRow(),switched]);assert.equal(q.contract_switch_groups,1);assert.ok(q.windows.every(x=>x.issues.includes('CONTRACT_CHANGED_WITHIN_WAVE')));
});

test('fragments, expired features and future replies cannot yield eligible labels',()=>{
  const fragment=windowRow();fragment.feature.minutes.pop();assert.ok(audit([fragment]).windows[0].issues.includes('FEATURE_FRAGMENT'));
  const stale=windowRow();stale.feature.expires_ts=C;assert.ok(audit([stale]).windows[0].issues.includes('FEATURE_STALE_AT_CUTOFF'));
  const future=windowRow();future.target.received_ts=AS_OF+1;future.target.first_available_ms=AS_OF+2;
  const q=audit([future]);assert.ok(q.windows[0].issues.includes('TARGET_RECEIVED_AFTER_AS_OF'));assert.ok(q.windows[0].issues.includes('TARGET_FIRST_AVAILABLE_AFTER_AS_OF'));assert.equal(q.windows[0].label,null);
});

test('missing, late or inconsistent first-availability clocks censor price-response labels',()=>{
  const cases=[
    {name:'feature unavailable proof',make:w=>{delete w.feature.first_available_ms;return 'FEATURE_FIRST_AVAILABLE_UNPROVEN';}},
    {name:'feature invalid availability order',make:w=>{w.feature.first_available_ms=w.feature.received_ts-1;return 'FEATURE_AVAILABILITY_CLOCK_INVALID';}},
    {name:'feature first available after decision',make:w=>{w.feature.first_available_ms=w.cutoff_ms+1;return 'FEATURE_NOT_AVAILABLE_AT_CUTOFF';}},
    {name:'target unavailable proof',make:w=>{delete w.target.first_available_ms;return 'TARGET_FIRST_AVAILABLE_UNPROVEN';}},
    {name:'target invalid availability order',make:w=>{w.target.first_available_ms=w.target.received_ts-1;return 'TARGET_AVAILABILITY_CLOCK_INVALID';}}
  ];
  for(const entry of cases){
    const w=windowRow(),expected=entry.make(w),q=audit([w]);
    assert.equal(q.windows[0].label,null,entry.name);
    assert.ok(q.windows[0].issues.includes(expected),`${entry.name}: ${q.windows[0].issues.join(',')}`);
    assert.equal(q.clock_qualified_price_response_windows,0,entry.name);
  }
  assert.equal(audit([windowRow()]).windows[0].label,'CONTINUATION');
});

test('changing hidden OI changes only OI diagnostics, never the price-response target or liquidation-label count',()=>{
  const unknown=windowRow(),measured=structuredClone(unknown);measured.oi=verifiedOi(500,C,measured.identity.base);
  const a0=audit([unknown]),a1=audit([measured]);
  assert.equal(a0.windows[0].label,a1.windows[0].label);
  assert.equal(a0.windows[0].feature_fingerprint,a1.windows[0].feature_fingerprint);
  assert.equal(a0.liquidation_labels,0);assert.equal(a1.liquidation_labels,0);
  assert.equal(a0.model_fit_performed,false);assert.equal(a1.model_fit_performed,false);
  assert.equal(a0.windows[0].oi.state,'UNKNOWN');assert.equal(a1.windows[0].oi.state,'VERIFIED_VALUE');
});

test('NOT_CHECKED OI is UNKNOWN; only clocked observed zero with unit proof remains verified zero',()=>{
  const unknown=windowRow(),zero=windowRow({wave:'W2',cutoff:C+30*MINUTE_MS});zero.oi=verifiedOi(0,zero.cutoff_ms,zero.identity.base);
  const q=audit([unknown,zero],C+50*MINUTE_MS,C+50*MINUTE_MS);assert.equal(q.windows[0].oi.state,'UNKNOWN');assert.equal(q.windows[1].oi.state,'VERIFIED_ZERO',JSON.stringify({oi:q.windows[1].oi,identity:q.windows[1].identity,cutoff:q.windows[1].cutoff_ms,asOf:q.as_of_ms,fact:zero.oi}));
  assert.deepEqual(q.oi_counts,{UNKNOWN:1,VERIFIED_ZERO:1,VERIFIED_VALUE:0});assert.equal(q.liquidation_labels,0);assert.equal(q.t05.status,'INCONCLUSIVE');
  const unproved=windowRow({wave:'W3',cutoff:C+60*MINUTE_MS});unproved.oi={...verifiedOi(0,unproved.cutoff_ms,unproved.identity.base)};delete unproved.oi.unit_evidence_ref;
  assert.equal(audit([unproved],C+80*MINUTE_MS,C+80*MINUTE_MS).windows[0].oi.state,'UNKNOWN');
  const estimated=windowRow({wave:'W4',cutoff:C+90*MINUTE_MS});estimated.oi={...verifiedOi(12,estimated.cutoff_ms,estimated.identity.base),status:'ESTIMATED',origin:'MODEL'};
  assert.equal(audit([estimated],C+110*MINUTE_MS,C+110*MINUTE_MS).windows[0].oi.state,'UNKNOWN');
});

function savedSnapshot(){
  const i=identity(),cutoff=C,start=cutoff-305*MINUTE_MS,bars=[];
  for(let n=0;n<305;n++){const ts=start+n*MINUTE_MS,b=bar(ts,100+(ts-(cutoff-305*MINUTE_MS))/MINUTE_MS*0.001);bars.push({...b,volume_comparison_key:'NATIVE:CONTRACT',volume_native:10,native_volume_decimal:'10'});}
  const structureStart=cutoff-1440*MINUTE_MS,structure=[];
  for(let n=0;n<1440;n++){const ts=structureStart+n*MINUTE_MS,b=bar(ts,100+(ts-(cutoff-305*MINUTE_MS))/MINUTE_MS*0.001);structure.push([b.open_ts,b.open,b.high,b.low,b.close]);}
  const fact=value=>({...i,kind:'MINUTE',value,event_ts:cutoff,received_ts:cutoff,expires_ts:cutoff+MINUTE_MS,coverage:{complete:true},status:'USABLE',origin:'OBSERVED'});
  return {evidence_class:'OBSERVED',saved_ts:cutoff+1_000,analysis:{instrument:i,analysis_ts:cutoff,mode:'AUTO',run_purpose:'PRODUCTION',wave_id:'FROZEN'},
    input:{instrument:structuredClone(i),analysis_ts:cutoff,mode:'AUTO',run_purpose:'PRODUCTION',facts:{candles:fact(bars),price_structure:fact(structure),open_interest:{status:'NOT_CHECKED'}}}};
}
test('saved frozen signal facts align by UTC minute and preserve missing first-availability and OI',()=>{
  const q=auditFrozenSignalBundle([savedSnapshot()],{as_of_ms:AS_OF});assert.equal(q.records[0].common_minutes,305);assert.equal(q.unproven_first_available,1);
  assert.deepEqual(q.oi_counts,{UNKNOWN:1,VERIFIED_ZERO:0,VERIFIED_VALUE:0});assert.equal(q.real_future_predictions,0);assert.equal(q.t05.status,'INCONCLUSIVE');
});
