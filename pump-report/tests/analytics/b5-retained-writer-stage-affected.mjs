import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const stage=path.resolve(process.env.PUMP_B5_CAPSULE_READER_STAGE??
  path.join(here,'../../.private/root-b5-3cf-integration-20261205-v1/stage'));
const fixturePath=path.resolve(process.env.PUMP_B5_STRUCTURAL_FIXTURE??
  path.join(here,'../../.private/unified-tz-b5-pair-20261126-v1/structural-fixture.mjs'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const pinSha='4976e945f563441fdcb56393941b81a8f9cdb87da6676ca106ae69ceb9167405';
const B5='seed-window-r1-b5-structural-v1';
const R1='seed-window-r1';
const reviewPath=path.resolve(stage,'../B5_READERS_REVIEW.json');
const reviewBytes=fs.readFileSync(reviewPath);
assert.equal(sha(reviewBytes),'5145b6d4fb089e4fe6ab2309b99a33322ab715e482b04db6fac071ce14fc4076','EXACT_125_STAGE_REVIEW_REQUIRED');
const review=JSON.parse(reviewBytes);
assert.equal(review.manifest.module_count,125);
assert.equal(review.manifest.implementation_pin.sha256,pinSha);
for(const [file,expected] of Object.entries({
  'runtime/retained-capsules.mjs':'001060ac260219e6460e9d921ce938bf0778d86c850d666d058d3420ead2fe3c',
  'analytics/feature-capsule.mjs':'6df1f29786c369f802e70fa721a0766aebc821eaf702580fb062cad4217f7f1b',
})){
  assert.equal(sha(fs.readFileSync(path.join(stage,file))),expected,'STAGE_MODULE_HASH_MISMATCH:'+file);
  assert.equal(review.manifest.implementation_pin.modules[file],expected,'REVIEW_PIN_MODULE_MISMATCH:'+file);
}
const load=relative=>import(pathToFileURL(path.resolve(stage,relative)).href);
const [api,featureApi,versions,{prewave},{IMPLEMENTATION_PIN},{START_PROFILE:profile},{MemoryStore},
  {bindStructuralWave},{createRetainedCapsuleWriter}]=await Promise.all([
  load('analytics/index.mjs'),load('analytics/feature-capsule.mjs'),load('analytics/capsule-version-reader.mjs'),
  import(pathToFileURL(fixturePath).href),load('runtime/implementation-pin.mjs'),load('profile/start-v1.mjs'),
  load('runtime/store.mjs'),load('runtime/structural-origin-runtime.mjs'),load('runtime/retained-capsules.mjs'),
]);
assert.equal(IMPLEMENTATION_PIN.sha256,pinSha);
globalThis.fetch=()=>{throw Error('NETWORK_FORBIDDEN_IN_B5_WRITER_AFFECTED');};

test('BASE writer remains R1; selected adjusted B5 reaches the writer with its exact ordinary locator',async t=>{
  const firstInput=prewave({wick:101,inside:true});
  const options={implementation_sha256:IMPLEMENTATION_PIN.sha256,first_structural_v2_enabled:false};
  const first=api.analyzePumpDecision({input:firstInput,...options});
  const capsule=first.structural_origin_capsule;
  assert.ok(capsule,'ARTIFICIAL_FIRST_STRUCTURAL_CAPSULE_REQUIRED');
  const key=async analysis=>'pump:analysis:'+await featureApi.capsuleDigest(analysis);
  const firstKey=await key(first.analysis);
  const wave=bindStructuralWave({analysis:first.analysis,input:firstInput,analysis_key:firstKey,capsule});
  const ordinaryInput={...firstInput,analysis_ts:firstInput.analysis_ts+500,previous_wave:wave,
    structural_origin_locator:wave.structural_origin_locator};
  const ordinary=api.analyzePumpDecision({input:ordinaryInput,...options,structural_origin_capsule:capsule}).analysis;
  assert.equal(ordinary.ready,true);
  const ordinaryKey=await key(ordinary),t0=ordinaryInput.analysis_ts;
  const ordinaryRecord={analysis:ordinary,input:ordinaryInput,saved_ts:t0,
    implementation_sha256:IMPLEMENTATION_PIN.sha256,evidence_class:'ARTIFICIAL'};
  const mapInput={...ordinaryInput,liquidations:{status:'USABLE',checked_sources:['ARTIFICIAL'],zones:[{
    zone_id:'ARTIFICIAL_SAME_MARKET_TARGET',lower:149.7,upper:150.3,liquidated_side:'SHORT',usable:true,
    instrument_id:ordinary.instrument.instrument_id,asset_id:ordinary.instrument.asset_id,
    market_id:ordinary.instrument.instrument_id,venue:'BINGX',price_currency:'USDT',
    source:'ARTIFICIAL_MODEL',primary_provider:'ARTIFICIAL_MODEL',basis_type:'EXTERNAL_MODEL',
    evidence_ref:'ARTIFICIAL:ZONE',event_ts:t0-200,received_ts:t0-100,expires_ts:t0+25000,
    model_id:'ARTIFICIAL',model_version:'1',magnitude_value:150000,magnitude_unit:'USDT',
    magnitude_basis:'QUALIFIED_FUTURE_ZONE_NOTIONAL',magnitude_evidence_ref:'ARTIFICIAL:CLASS',
  }]}};
  const chosen=api.prepareLiquidationPlan({ordinary,input:mapInput,profile,apply_to_prices:true});
  assert.ok(chosen.decision,'ARTIFICIAL_B5_DECISION_REQUIRED');
  const adjusted=chosen.analysis,adjustedKey=await key(adjusted);
  assert.equal(versions.savedAnalysisProjectionRevision(adjusted),B5);
  const expectedB5=await featureApi.prepareFeatureCapsule({analysis:adjusted,input:mapInput,analysis_key:adjustedKey,
    implementation_sha256:IMPLEMENTATION_PIN.sha256,recorded_ts:t0,evidence_class:'ARTIFICIAL',
    structural_origin_capsule:capsule,ordinary_record:ordinaryRecord,profile});
  assert.equal(expectedB5.capsule.projection_revision,B5);
  assert.equal(expectedB5.capsule.structural_adjustment.ordinary_analysis_key,ordinaryKey);

  const store=new MemoryStore();
  await store.set(firstKey,{analysis:first.analysis,input:firstInput,saved_ts:firstInput.analysis_ts,
    implementation_sha256:IMPLEMENTATION_PIN.sha256,evidence_class:'ARTIFICIAL',structural_origin_capsule:capsule});
  await store.set(ordinaryKey,ordinaryRecord);
  await store.set(adjustedKey,{analysis:adjusted,input:mapInput,saved_ts:t0,
    implementation_sha256:IMPLEMENTATION_PIN.sha256,evidence_class:'ARTIFICIAL'});
  const writer=createRetainedCapsuleWriter({store,implementation_sha256:pinSha,evidence_class:'ARTIFICIAL'});

  const base=await writer.remember(ordinaryKey);
  assert.equal(base.status,'SAVED');
  const baseCapsule=await store.get(base.feature_key);
  assert.equal(baseCapsule.capsule.projection_revision,R1);
  assert.equal(versions.savedAnalysisProjectionRevision(ordinary),R1);
  t.diagnostic(JSON.stringify({stage_pin:pinSha,base:'PASS_R1',adjusted_expected:B5,
    selected_key:adjustedKey,ordinary_analysis_key:ordinaryKey,writer_module:'runtime/retained-capsules.mjs'}));

  const selected=await writer.remember(adjustedKey);
  assert.equal(selected.status,'SAVED');
  const selectedCapsule=await store.get(selected.feature_key);
  assert.equal(selectedCapsule.capsule.projection_revision,B5,
    'B5_WRITER_MUST_BIND_SELECTED_REVISION_AND_ORDINARY_ANALYSIS_KEY');
  assert.equal(selectedCapsule.capsule.structural_adjustment.ordinary_analysis_key,ordinaryKey);
});
