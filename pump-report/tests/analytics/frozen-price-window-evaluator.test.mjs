import test from 'node:test';
import assert from 'node:assert/strict';
import {
  derivePriceResponseWindow,
  evaluateFrozenPriceCompare,
  evaluateSyntheticPriceResponseControl,
  MINUTE_MS
} from '../../analytics/frozen-price-window-evaluator.mjs';

const artificialExamples=(assets,rowsPerAsset=30)=>assets.flatMap((asset,assetIndex)=>Array.from({length:rowsPerAsset},(_,i)=>{
  const label=i%3,signal=[0.1,1,2][label];
  return {evidence_class:'ARTIFICIAL',ticker:asset,asset,cutoff_ms:1_800_000_000_000+i*15*MINUTE_MS,
    features:[signal,assetIndex/5,i%7/10,0.5,Math.log(1+i%4),0.1],label};
}));

function syntheticBars(){
  return Array.from({length:320},(_,i)=>{
    const close=100+i*0.02,openTs=1_800_000_000_000+i*MINUTE_MS;
    return {open_ts:openTs,close_ts:openTs+MINUTE_MS,open:close-0.01,high:close+0.5,low:close-0.5,close,volume:10};
  });
}

test('frozen plan hash is checked before archived replay can return metrics',()=>{
  assert.throws(()=>evaluateFrozenPriceCompare({plan_bytes:Buffer.from('{}'),source_inputs:[]}),/FROZEN_PLAN_SHA_MISMATCH/);
});

test('artificial positive control uses the same fixed M0-M3 scorer and improves M1 over M0',()=>{
  const result=evaluateSyntheticPriceResponseControl({
    train_examples:artificialExamples(['TRAIN-A','TRAIN-B','TRAIN-C']),
    compare_examples:artificialExamples(['TEST-A','TEST-B','TEST-C','TEST-D','TEST-E'])
  });
  assert.ok(result.score_by_model.M1<result.score_by_model.M0,JSON.stringify(result.score_by_model));
  assert.deepEqual(Object.keys(result.score_by_model),['M0','M1','M2','M3']);
  assert.equal(result.comparisons.lower_is_better,true);
  const assetScores=Object.values(result.by_asset).map(row=>row.M1);
  assert.ok(Math.abs(result.score_by_model.M1-assetScores.reduce((a,b)=>a+b,0)/assetScores.length)<1e-8);
  assert.equal(result.evidence_class,'ARTIFICIAL');
  assert.equal(result.model_update_allowed,false);
  assert.equal(result.liquidation_model_trained,false);
  assert.equal(result.publishable,false);
  assert.throws(()=>evaluateSyntheticPriceResponseControl({train_examples:[{...artificialExamples(['A'])[0],evidence_class:'OBSERVED'}],compare_examples:artificialExamples(['B'])}),/TRAIN_ARTIFICIAL_EXAMPLES_ONLY/);
});

test('future-only price perturbation changes the response label, not cutoff features or fingerprint',()=>{
  const index=200,bars=syntheticBars(),before=derivePriceResponseWindow(bars,index);
  const altered=structuredClone(bars);altered[index+15]={...altered[index+15],open:99.9,high:100.2,low:99.8,close:100};
  const after=derivePriceResponseWindow(altered,index);
  assert.equal(before.label,1);
  assert.equal(after.label,0);
  assert.equal(before.cutoff_ms,after.cutoff_ms);
  assert.deepEqual(before.features,after.features);
  assert.equal(before.feature_fingerprint,after.feature_fingerprint);
  assert.equal(before.label_kind,'PRICE_RESPONSE_NOT_LIQUIDATION');
});

test('window derivation rejects short or non-contiguous pre-cutoff evidence',()=>{
  const bars=syntheticBars();
  assert.throws(()=>derivePriceResponseWindow(bars,73),/PRICE_RESPONSE_INDEX_OUT_OF_RANGE/);
  const broken=structuredClone(bars);broken[180].open_ts+=MINUTE_MS;
  assert.throws(()=>derivePriceResponseWindow(broken,200),/PRICE_RESPONSE_FEATURE_GAP/);
});
