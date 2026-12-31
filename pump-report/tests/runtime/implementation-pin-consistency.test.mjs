import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildArtifact} from '../../runtime/build.mjs';
import {IMPLEMENTATION_PIN} from '../../runtime/implementation-pin.mjs';

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pump-pin-consistency-'));
after(()=>fs.rmSync(directory,{recursive:true,force:true}));
const hash=value=>createHash('sha256').update(value).digest('hex');

test('checked-in implementation pin matches every locally available bundled module',()=>{
  const legacy=path.join(directory,'legacy-worker.mjs');
  const artifactPath=path.join(directory,'artifact.json');
  fs.writeFileSync(legacy,'export default {};\n');
  const manifest=buildArtifact({legacy_path:legacy,output_path:artifactPath});
  const generated=manifest.implementation_pin;

  assert.equal(IMPLEMENTATION_PIN.schema,'PUMP_BUNDLED_IMPLEMENTATION_PIN_V1');
  assert.equal(IMPLEMENTATION_PIN.excluded_self_module,'runtime/implementation-pin.mjs');
  assert.equal(IMPLEMENTATION_PIN.sha256,hash(JSON.stringify(IMPLEMENTATION_PIN.modules)));
  assert.deepEqual(Object.keys(IMPLEMENTATION_PIN.modules).sort(),Object.keys(generated.modules).sort());
  for(const [name,generatedHash] of Object.entries(generated.modules)){
    if(name==='legacy-worker.mjs')continue;
    assert.equal(IMPLEMENTATION_PIN.modules[name],generatedHash,`STATIC_PIN_MISMATCH:${name}`);
  }
  assert.match(IMPLEMENTATION_PIN.modules['legacy-worker.mjs'],/^[a-f0-9]{64}$/);
});
