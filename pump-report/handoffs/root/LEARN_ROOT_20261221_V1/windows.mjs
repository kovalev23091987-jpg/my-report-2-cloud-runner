// Read-only forecast of incremental work. No admission interface or IO.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {PRODUCTION_PLAN as plan} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/production-policy.mjs';
import {PROVIDER_POLICIES as policies} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/runtime/provider-policy.mjs';
import {START_PROFILE as profile} from '../../../.private/root-ordinary-fix-20261221-v1/narrow/profile/start-v1.mjs';
const bytes=readFileSync('ORDINARY_122.json');
assert.equal(createHash('sha256').update(bytes).digest('hex'),'9fc84b1d4573f920ab1b2fad121ca88cad728832d3f5dcfe52c5c591fc376f2b');
const runner=JSON.parse(bytes).modules['runtime/runner.mjs'];
for (const part of ['!admitted?.surplus_grant_id&&!admitted?.source_cost_quote','Math.floor((mandatoryUntil-at)/2)',
 'cost:10,deadline_ts:clock()+60001','delivery.preparePublication','native_tail.mapPairFits()'])assert(runner.includes(part));
assert(runner.indexOf('delivery.preparePublication')<runner.indexOf("failure_stage='PUBLICATION_PREFLIGHT'")+200);
const caps=policies.BINGX;
function quote({now,deadline,existing,remaining,warm,price,book,bars,reduced,nativeTail}){
  // Price and book refresh are mandatory costs even with a usable cache for other data.
  const count=remaining+2, cold=count-warm;
  const times=[...existing,...Array.from({length:cold},(_,i)=>now+1000*i)].sort((a,b)=>a-b);
  const windowOK=times.every((t,i)=>(i<caps.per_minute_cap||t-times[i-caps.per_minute_cap]>=60000)
    &&(i<caps.per_second_cap||t-times[i-caps.per_second_cap]>=1000));
  const until=Math.min(price,book,bars), mapDeadline=Math.min(now+profile.liquidation_deadline_ms,now+Math.max(0,Math.floor((until-now)/2)));
  const full=warm>=0&&warm<=remaining&&cold<=plan.candidate_http_by_provider.BINGX&&windowOK
    &&times.at(-1)<Math.min(deadline,until);
  return {cold,full,mapPossible:full&&nativeTail&&!reduced&&mapDeadline>now,admission:false};
}
const basic={now:200000,deadline:230000,existing:[],remaining:8,warm:0,price:230000,book:215000,bars:270000,reduced:false,nativeTail:true};
const checks=[{}, {remaining:9},{existing:[149001]}, {existing:[149000]}, {existing:[199300],warm:3},
 {book:209000},{price:200000},{deadline:209000},{reduced:true},{nativeTail:false},{remaining:9,warm:1}].map(x=>quote({...basic,...x}));
assert.deepEqual(checks.map(r=>r.full),[true,false,false,true,false,false,false,false,true,true,true]);
assert.deepEqual(checks.map(r=>r.mapPossible),[true,false,false,true,false,false,false,false,false,false,true]);
assert(checks.every(r=>!r.admission));
console.log(JSON.stringify({scope:'COST_ONLY',constraints:checks,mandatory_refresh:2, additional_live_io:0}));
