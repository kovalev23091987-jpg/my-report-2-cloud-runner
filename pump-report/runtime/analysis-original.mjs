import {assertInput} from '../contracts/index.mjs';
import {textHash} from './text-hash.mjs';
import {hasDecisionFactAvailabilityCaptureProof,sameDecisionFactAvailabilityBindings} from './decision-fact-availability.mjs';

const withoutDecisionAvailability=value=>{
  if(!value||typeof value!=='object')return value;
  const copy={...value};delete copy.decision_fact_availability;return copy;
};

// Persist once and return the canonical input from the same atomic operation.
// A replay may keep the existing sidecar, but may not pair the same analysis
// key with different non-provenance facts.
export async function persistCanonicalAnalysisOriginal({store,analysis,input,clock=Date.now,retained_features=null}){
  if(!store?.atomic||!analysis||!input)throw Error('IMMUTABLE_ANALYSIS_INPUT_REQUIRED');
  if(input.decision_fact_availability!==undefined){
    assertInput(input);
    if(!await hasDecisionFactAvailabilityCaptureProof(input))throw Error('DECISION_FACT_AVAILABILITY_CAPTURE_REQUIRED');
  }
  const fingerprint=await textHash(JSON.stringify(analysis)),key='pump:analysis:'+fingerprint;
  const persisted=await store.atomic(key,current=>{
    if(current){
      if(JSON.stringify(current.analysis)!==JSON.stringify(analysis)||
        JSON.stringify(withoutDecisionAvailability(current.input))!==JSON.stringify(withoutDecisionAvailability(input)))
        throw Error('IMMUTABLE_ANALYSIS_INPUT_CONFLICT');
      if(current.input?.decision_fact_availability!==undefined)assertInput(current.input);
      if(Boolean(current.input?.decision_fact_availability)!==Boolean(input.decision_fact_availability)||
        current.input?.decision_fact_availability&&!sameDecisionFactAvailabilityBindings(current.input,input))
        throw Error('IMMUTABLE_ANALYSIS_AVAILABILITY_CONFLICT');
      return {state:current,result:current};
    }
    const state={analysis,input,saved_ts:clock(),...(retained_features?{
      implementation_sha256:retained_features.implementation_sha256,evidence_class:retained_features.evidence_class}: {})};
    return {state,result:state};
  });
  return {key,analysis:persisted.analysis,input:persisted.input};
}
