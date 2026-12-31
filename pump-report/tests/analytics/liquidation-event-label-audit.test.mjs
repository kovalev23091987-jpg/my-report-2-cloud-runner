import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {auditLiquidationEventLabels} from '../../analytics/liquidation-event-label-audit.mjs';

const T0=1_800_000_000_000,HORIZON=T0+60_000,AS_OF=HORIZON+5_000;
const INSTRUMENT='BINGX:USDT_M:AAA:AAA-USDT';

function record(){
  const analysisSha='a'.repeat(64),mappingRef='ARTIFICIAL_MAPPING_PROOF';
  const sourceMapping={source_id:'synthetic-source',venue:'BINGX',venue_instrument:'AAA-USDT',canonical_instrument_id:INSTRUMENT,
    exact_mapping:true,mapping_evidence_ref:mappingRef,admission_evidence_ref:'ARTIFICIAL_ADMISSION_PROOF',
    contract_type:'LINEAR_PERPETUAL',base_asset:'AAA',quote_currency:'USDT',settlement_currency:'USDT',contract_multiplier:'1',
    contract_multiplier_unit:'AAA_PER_CONTRACT',contract_multiplier_unit_evidence_ref:'ARTIFICIAL_MULTIPLIER_UNIT_PROOF',
    price_unit:'USDT_PER_COIN',price_unit_evidence_ref:'ARTIFICIAL_PRICE_UNIT_PROOF',
    notional_currency:'USDT',notional_unit_evidence_ref:'ARTIFICIAL_NOTIONAL_UNIT_PROOF',
    quantity_unit:'contracts',quantity_unit_evidence_ref:'ARTIFICIAL_QUANTITY_UNIT_PROOF'};
  const analysisKey=`pump:analysis:${analysisSha}`;
  return {evidence_class:'ARTIFICIAL_ONLY',horizon_end_ms:HORIZON,
    horizon_preregistration:{horizon_id:'ARTIFICIAL_60S',evidence_ref:'ARTIFICIAL_HORIZON_PROOF',definition_sha256:'c'.repeat(64),
      registered_ts:T0-10_000,start_ts:T0,end_ts:HORIZON},
    candidate:{candidate_id:createHash('sha256').update(`run-1|${analysisKey}`).digest('hex'),run_id:'run-1',analysis_key:analysisKey,
      analysis_sha256:analysisSha,input_sha256:'d'.repeat(64),signal_id:'signal-1',wave_id:'wave-1',instrument_id:INSTRUMENT,
      asset_id:'AAA',t0_ms:T0,reference_price:'100',
      reference_price_unit:'USDT_PER_COIN',reference_price_unit_evidence_ref:'ARTIFICIAL_PRICE_UNIT_PROOF',
      t0_evidence_ref:'ARTIFICIAL_T0_PROOF',final_candidate_evidence_ref:'ARTIFICIAL_FINAL_SELECTION_PROOF',source_mapping:sourceMapping,
      features:[{fact_id:'price-1',instrument_id:INSTRUMENT,evidence_ref:'ARTIFICIAL_FEATURE_PROOF',identity_evidence_ref:'ARTIFICIAL_IDENTITY_PROOF',
        event_ts:T0-2_000,received_ts:T0-1_500,first_available_ms:T0-1_000,expires_ts:T0+1_000}]},
    coverage:{window_id:'window-1',source_id:sourceMapping.source_id,venue:sourceMapping.venue,venue_instrument:sourceMapping.venue_instrument,
      canonical_instrument_id:INSTRUMENT,mapping_evidence_ref:mappingRef,window_start_ts:T0-1_000,complete_through_ts:HORIZON,
      complete:true,completeness_status:'SUPPORTED_COMPLETE',loss_status:'NONE',truncated:false,dropped_events:0,cursor_complete:true,
      completeness_evidence_ref:'ARTIFICIAL_COVERAGE_PROOF',clock_evidence_ref:'ARTIFICIAL_COVERAGE_CLOCK_PROOF',
      cursor_evidence_ref:'ARTIFICIAL_COVERAGE_CURSOR_PROOF',
      received_ts:HORIZON+1_000,first_available_ts:HORIZON+2_000},
    events:[{event_kind:'ACTUAL_FORCED_LIQUIDATION',source_id:sourceMapping.source_id,venue:sourceMapping.venue,
      venue_instrument:sourceMapping.venue_instrument,canonical_instrument_id:INSTRUMENT,mapping_evidence_ref:mappingRef,
      coverage_window_id:'window-1',source_sequence:'seq-1',
      liquidated_position_side:'LONG',event_price:'110.25',event_price_semantics:'EXECUTION_PRICE',price_unit:'USDT_PER_COIN',
      price_unit_evidence_ref:sourceMapping.price_unit_evidence_ref,executed_quantity:'2.5',quantity_unit:'contracts',
      actual_notional:'275.625',notional_currency:'USDT',notional_unit_evidence_ref:sourceMapping.notional_unit_evidence_ref,
      actual_notional_semantics:'SOURCE_REPORTED_EXECUTION_NOTIONAL',
      quantity_unit_evidence_ref:sourceMapping.quantity_unit_evidence_ref,source_event_id:'event-1',receipt_ref:'ARTIFICIAL_RECEIPT',
      source_payload_sha256:'b'.repeat(64),event_ts:T0+1_000,received_ts:T0+1_100,first_available_ts:T0+1_200,
      event_clock_semantics:'EXECUTION_TIME',receive_clock_semantics:'LOCAL_RECEIVE_TIME',availability_clock_semantics:'FIRST_AVAILABLE_TIME',
      clock_evidence_ref:'ARTIFICIAL_EVENT_CLOCK_PROOF'}]};
}
function audit(row,asOf=AS_OF){return auditLiquidationEventLabels([row],{as_of_ms:asOf});}

test('a structurally complete actual-event-shaped row stays artificial and cannot become a trained label',()=>{
  const q=audit(record());
  assert.equal(q.candidates[0].label_status,'ARTIFICIAL_STRUCTURAL_EVENTS_COMPLETE');
  assert.equal(q.candidates[0].row_status,'ARTIFICIAL_STRUCTURAL_EVENTS_COMPLETE');
  assert.equal(q.candidates[0].observed_event_count,1);
  assert.equal(q.independent_liquidation_labels,0);
  assert.equal(q.model_fit_performed,false);assert.equal(q.model_update_allowed,false);assert.equal(q.publishable,false);
  assert.equal(q.candidates[0].large_zone_label,'UNRESOLVED_NO_LARGE_CUTOFF');
});

test('features first available after frozen t0 censor the row; a pre-t0 event is never a future label',()=>{
  const lateFeature=record();lateFeature.candidate.features[0].received_ts=T0;lateFeature.candidate.features[0].first_available_ms=T0+1;
  const late=audit(lateFeature).candidates[0];
  assert.equal(late.feature_state,'UNKNOWN');assert.equal(late.label_status,'ARTIFICIAL_STRUCTURAL_EVENTS_COMPLETE');
  assert.equal(late.row_status,'CENSORED_UNKNOWN');assert.ok(late.issues.includes('FEATURE_NOT_AVAILABLE_AT_CUTOFF'));
  const pastEvent=record();pastEvent.events[0].event_ts=T0;pastEvent.events[0].received_ts=T0+100;pastEvent.events[0].first_available_ts=T0+200;
  const past=audit(pastEvent).candidates[0];assert.equal(past.label_status,'CENSORED_UNKNOWN');assert.ok(past.issues.includes('EVENT_NOT_AFTER_T0'));
});

test('wrong exact instrument or unproved/wrong executed-size units cannot qualify',()=>{
  const wrongCandidate=record();wrongCandidate.candidate.candidate_id='candidate-1';
  assert.ok(audit(wrongCandidate).candidates[0].issues.includes('CANDIDATE_BINDING_INVALID'));
  const wrongInstrument=record();wrongInstrument.events[0].venue_instrument='BBB-USDT';
  assert.ok(audit(wrongInstrument).candidates[0].issues.includes('EVENT_INSTRUMENT_MAPPING_MISMATCH'));
  const missingContractProof=record();delete missingContractProof.candidate.source_mapping.contract_multiplier_unit_evidence_ref;
  assert.ok(audit(missingContractProof).candidates[0].issues.includes('VENUE_CONTRACT_DETAILS_UNPROVEN'));
  const wrongUnit=record();wrongUnit.events[0].quantity_unit='coins';
  assert.ok(audit(wrongUnit).candidates[0].issues.includes('EXECUTED_QUANTITY_UNIT_UNQUALIFIED'));
  const wrongPriceUnit=record();wrongPriceUnit.events[0].price_unit='USD_PER_COIN';
  assert.ok(audit(wrongPriceUnit).candidates[0].issues.includes('EVENT_PRICE_UNIT_UNQUALIFIED'));
  const unprovedNotional=record();unprovedNotional.events[0].actual_notional_semantics='DERIVED_WITHOUT_BASIS';
  assert.ok(audit(unprovedNotional).candidates[0].issues.includes('ACTUAL_NOTIONAL_UNIT_UNQUALIFIED'));
  const noUnitProof=record();delete noUnitProof.candidate.source_mapping.quantity_unit_evidence_ref;delete noUnitProof.events[0].quantity_unit_evidence_ref;
  delete noUnitProof.candidate.source_mapping.notional_unit_evidence_ref;delete noUnitProof.events[0].notional_unit_evidence_ref;
  assert.ok(audit(noUnitProof).candidates[0].issues.includes('SIZE_UNIT_EVIDENCE_MISSING'));
});

test('NO_EVENT requires a mature complete exact-coverage interval; estimated or price-only rows are not events',()=>{
  const noEvent=record();noEvent.events=[];
  assert.equal(audit(noEvent).candidates[0].label_status,'ARTIFICIAL_STRUCTURAL_NO_EVENT_COMPLETE');
  const incomplete=structuredClone(noEvent);incomplete.coverage.loss_status='UNKNOWN';
  assert.equal(audit(incomplete).candidates[0].label_status,'CENSORED_UNKNOWN');
  assert.ok(audit(incomplete).candidates[0].issues.includes('COVERAGE_INCOMPLETE_OR_LOSS_POSSIBLE'));
  const truncationUnknown=structuredClone(noEvent);delete truncationUnknown.coverage.truncated;
  assert.equal(audit(truncationUnknown).candidates[0].label_status,'CENSORED_UNKNOWN');
  const premature=structuredClone(noEvent);premature.coverage.received_ts=HORIZON-1;
  assert.equal(audit(premature).candidates[0].label_status,'CENSORED_UNKNOWN');
  const model=record();model.events[0].event_kind='MODEL_INTENSITY_LEVEL';
  const estimated=audit(model).candidates[0];assert.equal(estimated.label_status,'CENSORED_UNKNOWN');
  assert.ok(estimated.issues.includes('NON_EXECUTION_RECORD_NOT_A_LIQUIDATION_LABEL'));
  for(const kind of ['PRICE_TOUCH','OI_ESTIMATE']){
    const proxy=record();proxy.events[0].event_kind=kind;
    assert.equal(audit(proxy).candidates[0].label_status,'CENSORED_UNKNOWN');
  }
  const unregistered=record();unregistered.horizon_preregistration.registered_ts=T0+1;
  assert.equal(audit(unregistered).candidates[0].label_status,'CENSORED_UNKNOWN');
  const lateEvent=record();lateEvent.events[0].event_ts=HORIZON+1;lateEvent.events[0].received_ts=HORIZON+2;lateEvent.events[0].first_available_ts=HORIZON+3;
  assert.equal(audit(lateEvent).candidates[0].label_status,'CENSORED_UNKNOWN');
});

test('exact event replay counts once; conflicting duplicate IDs and ambiguous clocks are censored',()=>{
  const replay=record();replay.events.push(structuredClone(replay.events[0]));
  const replayed=audit(replay).candidates[0];assert.equal(replayed.observed_event_count,1);assert.equal(replayed.duplicate_event_replays,1);
  const conflict=record();const changed=structuredClone(conflict.events[0]);changed.event_price='110.26';conflict.events.push(changed);
  const conflicted=audit(conflict).candidates[0];assert.equal(conflicted.label_status,'CENSORED_UNKNOWN');
  assert.equal(conflicted.event_id_conflicts,1);assert.ok(conflicted.issues.includes('SAME_EVENT_KEY_CONFLICT'));
  const ambiguous=record();ambiguous.events[0].event_clock_semantics='UNKNOWN';
  assert.equal(audit(ambiguous).candidates[0].label_status,'CENSORED_UNKNOWN');
});
