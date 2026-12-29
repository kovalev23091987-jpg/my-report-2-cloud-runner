const SCHEMA = 'BINGX_MODEL_INTENSITY_CALIBRATION_INPUT_V1';
const RESULT_SCHEMA = 'BINGX_MODEL_INTENSITY_CALIBRATION_RESULT_V1';
const SCALE_ID = 'modelIntensity';
const MODEL_ID = 'BINGX_LIQUIDATION_LEVELS';
const MAX_ZONES_PER_SIDE = 4;
const DECIMAL = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
const SHA256 = /^[a-f0-9]{64}$/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const time = value => Number.isSafeInteger(value) && value > 0;

function decimal(value) {
  if (typeof value !== 'string' || !DECIMAL.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const n = BigInt(whole + fraction);
  let tail = fraction;
  while (tail.endsWith('0')) tail = tail.slice(0, -1);
  return { n, scale: fraction.length, canonical: tail ? whole + '.' + tail : whole };
}
function scaled(value, scale) {
  return value.n * (10n ** BigInt(scale - value.scale));
}
function compare(a, b) {
  const scale = Math.max(a.scale, b.scale);
  const x = scaled(a, scale), y = scaled(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}
function compareTimes(a, mulA, b, mulB) {
  const scale = Math.max(a.scale, b.scale);
  const x = scaled(a, scale) * BigInt(mulA);
  const y = scaled(b, scale) * BigInt(mulB);
  return x < y ? -1 : x > y ? 1 : 0;
}
function gapAtLeast(a, b, p0) {
  const scale = Math.max(a.scale, b.scale, p0.scale);
  const gap = scaled(a, scale) - scaled(b, scale);
  return gap >= 0n && gap * 10n >= scaled(p0, scale);
}
function rangeEqual(a, b) {
  return compare(a.lower, b.lower) === 0 && compare(a.upper, b.upper) === 0;
}
function decValue(value) {
  return value?.canonical ?? null;
}
function evidence(ref, hash) {
  return text(ref) && typeof hash === 'string' && SHA256.test(hash);
}
function bandSignature(band) {
  return JSON.stringify([band.side, band.lower.canonical, band.upper.canonical, band.intensity.canonical]);
}
function labelSignature(label) {
  return JSON.stringify([
    label.snapshot_id, label.band_id, label.kind, label.instrument_id, label.native_symbol, label.market_id,
    label.model_id, label.model_version, label.scale_id, label.side, label.lower, label.upper,
    label.window_start_ts, label.window_end_ts, label.event_ts, label.mass_lower_bound_usdt, label.mass_unit,
    label.coverage_start_ts, label.coverage_end_ts, label.coverage_complete, label.event_count,
    label.first_available_ts, label.received_ts, label.known_ts, label.source_id,
    label.observation_basis, label.independent_of_model, label.independent_group_id,
    label.synthetic, label.evidence_ref, label.raw_sha256
  ]);
}
function snapshotReasons(snapshot, evaluationAsOfTs) {
  const reasons = [];
  if (!object(snapshot) || snapshot.schema !== SCHEMA) return ['SNAPSHOT_SCHEMA_INVALID'];
  if (![snapshot.snapshot_id, snapshot.instrument_id, snapshot.asset_id, snapshot.contract_id,
    snapshot.native_symbol, snapshot.symbol, snapshot.market_id,
    snapshot.model_id, snapshot.model_version, snapshot.scale_id, snapshot.raw_evidence_ref,
    snapshot.p0_evidence_ref].every(text)) reasons.push('SNAPSHOT_BINDING_REQUIRED');
  if (snapshot.venue !== 'BINGX' || snapshot.market_type !== 'PERPETUAL' ||
      snapshot.quote !== 'USDT' || snapshot.settle !== 'USDT') reasons.push('SNAPSHOT_MARKET_UNSUPPORTED');
  const instrumentMatch = typeof snapshot.instrument_id === 'string'
    ? /^BINGX:USDT_M:([^:]+):(.+-USDT)$/u.exec(snapshot.instrument_id)
    : null;
  if (!instrumentMatch || snapshot.contract_id !== instrumentMatch[1] ||
      snapshot.native_symbol !== instrumentMatch[2] || snapshot.symbol !== instrumentMatch[2] ||
      snapshot.market_id !== instrumentMatch[1] ||
      snapshot.asset_id !== 'BINGX_UNDERLYING:' + instrumentMatch[2].slice(0, -5)) {
    reasons.push('SNAPSHOT_INSTRUMENT_TUPLE_MISMATCH');
  }
  if (snapshot.model_id !== MODEL_ID || snapshot.scale_id !== SCALE_ID) reasons.push('MODEL_SCALE_UNSUPPORTED');
  if (!evidence(snapshot.raw_evidence_ref, snapshot.raw_response_sha256) ||
      !evidence(snapshot.p0_evidence_ref, snapshot.p0_raw_sha256)) reasons.push('RAW_PROVENANCE_REQUIRED');
  const p0 = decimal(snapshot.p0);
  const sourcePrice = decimal(snapshot.source_current_price);
  if (!p0 || compare(p0, { n: 0n, scale: 0 }) <= 0 ||
      !sourcePrice || compare(p0, sourcePrice) !== 0) reasons.push('P0_SOURCE_PRICE_NOT_EXACT');
  const times = [
    snapshot.source_update_time_ms, snapshot.received_ts, snapshot.decision_cutoff_ts,
    snapshot.source_expires_ts, snapshot.p0_update_time_ms, snapshot.p0_received_ts,
    snapshot.p0_expires_ts, evaluationAsOfTs
  ];
  if (!times.every(time)) reasons.push('SNAPSHOT_CLOCK_INVALID');
  else {
    if (snapshot.source_update_time_ms > snapshot.received_ts) reasons.push('SOURCE_UPDATE_AFTER_RECEIVE');
    if (snapshot.received_ts > snapshot.decision_cutoff_ts) reasons.push('SOURCE_RECEIVED_AFTER_DECISION');
    if (snapshot.source_expires_ts <= snapshot.decision_cutoff_ts) reasons.push('SOURCE_STALE_AT_DECISION');
    if (snapshot.p0_update_time_ms > snapshot.p0_received_ts) reasons.push('P0_UPDATE_AFTER_RECEIVE');
    if (snapshot.p0_received_ts > snapshot.decision_cutoff_ts) reasons.push('P0_RECEIVED_AFTER_DECISION');
    if (snapshot.p0_expires_ts <= snapshot.decision_cutoff_ts) reasons.push('P0_STALE_AT_DECISION');
    if (snapshot.decision_cutoff_ts > evaluationAsOfTs) reasons.push('DECISION_CUTOFF_IN_FUTURE');
    if (snapshot.received_ts > evaluationAsOfTs || snapshot.p0_received_ts > evaluationAsOfTs) reasons.push('SNAPSHOT_NOT_YET_KNOWN');
  }
  if (!Array.isArray(snapshot.bands)) reasons.push('BANDS_ARRAY_REQUIRED');
  return reasons;
}
function cleanBand(raw, p0) {
  if (!object(raw) || !text(raw.band_id) || !['UP', 'DOWN'].includes(raw.side)) return { error: 'BAND_BINDING_INVALID' };
  const lower = decimal(raw.lower), upper = decimal(raw.upper), intensity = decimal(raw.intensity);
  if (!lower || !upper || !intensity || compare(lower, { n: 0n, scale: 0 }) <= 0 ||
      compare(upper, lower) < 0) return { error: 'BAND_DECIMAL_INVALID', band_id: raw.band_id };
  if (compare(intensity, { n: 0n, scale: 0 }) < 0) return { error: 'BAND_INTENSITY_INVALID', band_id: raw.band_id };
  const correctSide = raw.side === 'UP' ? compare(lower, p0) > 0 : compare(upper, p0) < 0;
  const edgePass = raw.side === 'UP'
    ? compareTimes(lower, 10, p0, 11) >= 0
    : compareTimes(upper, 10, p0, 9) <= 0;
  if (!correctSide || !edgePass) return { error: 'EDGE_BELOW_10_PERCENT_P0', band_id: raw.band_id };
  return {
    band_id: raw.band_id, side: raw.side, lower, upper, intensity,
    components: [raw.band_id], merged: false
  };
}
function mergeOverlaps(bands) {
  const output = [];
  for (const side of ['UP', 'DOWN']) {
    const sorted = bands.filter(x => x.side === side).sort((a, b) => compare(a.lower, b.lower) || a.band_id.localeCompare(b.band_id));
    let current = null;
    for (const band of sorted) {
      if (!current || compare(band.lower, current.upper) > 0) {
        if (current) output.push(current);
        current = { ...band, components: [...band.components] };
        continue;
      }
      if (compare(band.upper, current.upper) > 0) current.upper = band.upper;
      if (compare(band.intensity, current.intensity) > 0) current.intensity = band.intensity;
      current.components.push(...band.components);
      current.merged = true;
    }
    if (current) output.push(current);
  }
  return output.map(x => ({
    ...x,
    components: [...new Set(x.components)].sort(),
    band_id: [...new Set(x.components)].sort().join('+'),
    intensity_semantics: x.merged ? 'MAX_COMPONENT_NOT_SUMMED' : 'SINGLE_COMPONENT'
  }));
}
function geometry(snapshot, p0) {
  const rejected = [];
  const byId = new Map();
  let duplicatesRemoved = 0;
  for (const raw of snapshot.bands) {
    const band = cleanBand(raw, p0);
    if (band.error) {
      rejected.push({ band_id: band.band_id ?? null, reason: band.error });
      continue;
    }
    const prior = byId.get(band.band_id);
    if (prior) {
      if (bandSignature(prior) !== bandSignature(band)) {
        return { fatal: 'BAND_ID_CONFLICT', accepted: [], rejected, duplicates_removed: duplicatesRemoved };
      }
      duplicatesRemoved++;
      continue;
    }
    byId.set(band.band_id, band);
  }
  const merged = mergeOverlaps([...byId.values()]);
  const accepted = [];
  for (const side of ['UP', 'DOWN']) {
    const ordered = merged.filter(x => x.side === side).sort((a, b) =>
      side === 'UP'
        ? compare(a.lower, b.lower) || a.band_id.localeCompare(b.band_id)
        : compare(b.upper, a.upper) || a.band_id.localeCompare(b.band_id));
    let prior = null;
    for (const band of ordered) {
      if (accepted.filter(x => x.side === side).length >= MAX_ZONES_PER_SIDE) {
        rejected.push({ band_id: band.band_id, reason: 'SIDE_LIMIT_4' });
        continue;
      }
      const gapPass = !prior || (side === 'UP'
        ? gapAtLeast(band.lower, prior.upper, p0)
        : gapAtLeast(prior.lower, band.upper, p0));
      if (!gapPass) {
        rejected.push({ band_id: band.band_id, reason: 'SPACING_BELOW_10_PERCENT_P0' });
        continue;
      }
      accepted.push(band);
      prior = band;
    }
  }
  return { accepted, rejected, duplicates_removed: duplicatesRemoved, merged_count: merged.filter(x => x.merged).length };
}
function labelBoundToBand(label, snapshot, band) {
  return object(label) && label.snapshot_id === snapshot.snapshot_id && label.band_id === band.band_id;
}
function validateLabel(label, snapshot, band, { outcomeWindowEndTs, evaluationAsOfTs }) {
  if (!object(label)) return { target: null, reason: 'LABEL_SHAPE_INVALID' };
  if (label.kind === 'PRICE_TOUCH') return { target: null, reason: 'PRICE_TOUCH_IS_NOT_LIQUIDATION_LABEL' };
  if (label.kind === 'OPEN_INTEREST_CHANGE' || label.kind === 'OI_ONLY') return { target: null, reason: 'OI_CHANGE_IS_NOT_LIQUIDATION_LABEL' };
  if (!['FORCED_EXECUTION', 'COMPLETE_NO_EVENT'].includes(label.kind)) return { target: null, reason: 'LABEL_KIND_UNSUPPORTED' };
  if (!labelBoundToBand(label, snapshot, band) ||
      label.instrument_id !== snapshot.instrument_id || label.native_symbol !== snapshot.native_symbol ||
      label.market_id !== snapshot.market_id || label.model_id !== snapshot.model_id ||
      label.model_version !== snapshot.model_version || label.scale_id !== snapshot.scale_id ||
      label.side !== band.side) return { target: null, reason: 'LABEL_BINDING_MISMATCH' };
  const lower = decimal(label.lower), upper = decimal(label.upper);
  if (!lower || !upper || compare(upper, lower) < 0 ||
      compare(lower, band.lower) !== 0 || compare(upper, band.upper) !== 0) return { target: null, reason: 'LABEL_RANGE_MISMATCH' };
  if (label.independent_of_model !== true ||
      label.observation_basis !== 'RAW_FORCED_EXECUTION_EVENTS' &&
      label.observation_basis !== 'COMPLETE_RAW_EVENT_COVERAGE' ||
      label.source_id === snapshot.model_id) return { target: null, reason: 'LABEL_NOT_INDEPENDENT' };
  if (!evidence(label.evidence_ref, label.raw_sha256) || !text(label.label_id) || !text(label.independent_group_id)) {
    return { target: null, reason: 'LABEL_PROVENANCE_REQUIRED' };
  }
  if (label.window_start_ts !== snapshot.decision_cutoff_ts || label.window_end_ts !== outcomeWindowEndTs) {
    return { target: null, reason: 'LABEL_WINDOW_MISMATCH' };
  }
  if (![label.first_available_ts, label.received_ts, label.known_ts, evaluationAsOfTs].every(time) ||
      label.first_available_ts > label.received_ts || label.received_ts > label.known_ts ||
      label.known_ts > evaluationAsOfTs) return { target: null, reason: 'LABEL_CLOCK_INVALID_OR_FUTURE' };
  if (label.kind === 'FORCED_EXECUTION') {
    if (label.observation_basis !== 'RAW_FORCED_EXECUTION_EVENTS' ||
        !time(label.event_ts) || label.event_ts <= snapshot.decision_cutoff_ts ||
        label.event_ts > outcomeWindowEndTs || label.first_available_ts < label.event_ts) {
      return { target: null, reason: 'FORCED_EVENT_OUTSIDE_WINDOW_OR_CLOCK' };
    }
    let massLowerBound = null;
    if (label.mass_lower_bound_usdt !== null && label.mass_lower_bound_usdt !== undefined) {
      const mass = decimal(label.mass_lower_bound_usdt);
      if (!mass || label.mass_unit !== 'USDT') return { target: null, reason: 'MASS_LABEL_UNIT_UNQUALIFIED' };
      massLowerBound = mass.canonical;
    }
    return {
      target: 'FORCED_EXECUTION_VERIFIED',
      reason: null,
      label_id: label.label_id,
      independent_group_id: label.independent_group_id,
      evidence_ref: label.evidence_ref,
      mass_lower_bound_usdt: massLowerBound,
      synthetic: label.synthetic === true
    };
  }
  if (label.observation_basis !== 'COMPLETE_RAW_EVENT_COVERAGE' ||
      label.coverage_complete !== true || label.event_count !== 0 ||
      !time(label.coverage_start_ts) || !time(label.coverage_end_ts) ||
      label.coverage_start_ts > snapshot.decision_cutoff_ts ||
      label.coverage_end_ts < outcomeWindowEndTs ||
      evaluationAsOfTs < outcomeWindowEndTs) {
    return { target: null, reason: 'NEGATIVE_LABEL_REQUIRES_MATURE_COMPLETE_COVERAGE' };
  }
  return {
    target: 'NO_FORCED_EVENT_FULL_COVERAGE_VERIFIED',
    reason: null,
    label_id: label.label_id,
    independent_group_id: label.independent_group_id,
    evidence_ref: label.evidence_ref,
    synthetic: label.synthetic === true
  };
}
function publicBand(band) {
  return {
    band_id: band.band_id,
    side: band.side,
    lower: decValue(band.lower),
    upper: decValue(band.upper),
    intensity: decValue(band.intensity),
    intensity_scale: SCALE_ID,
    magnitude_value: null,
    magnitude_unit: null,
    components: [...band.components],
    intensity_semantics: band.intensity_semantics
  };
}
export function assessBingxModelIntensityEvidence({
  snapshot, labels = [], evaluation_as_of_ts, outcome_window_end_ts
} = {}) {
  const base = {
    schema: RESULT_SCHEMA,
    status: 'HOLD_INVALID_SNAPSHOT',
    publishable: false,
    large_class: null,
    magnitude_value: null,
    magnitude_unit: null,
    scale_id: SCALE_ID,
    model_calibration_policy_ref: null,
    reasons: [],
    geometry: { status: 'NOT_EVALUATED', candidate_bands: [], rejected_bands: [], duplicates_removed: 0, merged_count: 0 },
    candidate_rows: [],
    counts: { forced_execution: 0, complete_no_event: 0, unknown: 0, independent_groups: 0 }
  };
  const reasons = snapshotReasons(snapshot, evaluation_as_of_ts);
  if (reasons.length) return { ...base, reasons };
  if (!time(outcome_window_end_ts) || outcome_window_end_ts <= snapshot.decision_cutoff_ts) {
    return { ...base, reasons: ['OUTCOME_WINDOW_REQUIRED'] };
  }
  const p0 = decimal(snapshot.p0);
  const geom = geometry(snapshot, p0);
  if (geom.fatal) return { ...base, reasons: [geom.fatal] };
  const rows = [];
  const groupIds = new Set();
  for (const band of geom.accepted) {
    const related = Array.isArray(labels)
      ? labels.filter(label => labelBoundToBand(label, snapshot, band))
      : [];
    const byId = new Map();
    let duplicateLabels = 0;
    let conflictingLabelIds = false;
    for (const label of related) {
      if (!text(label?.label_id)) continue;
      const prior = byId.get(label.label_id);
      if (prior) {
        if (labelSignature(prior) !== labelSignature(label)) conflictingLabelIds = true;
        else duplicateLabels++;
      } else byId.set(label.label_id, label);
    }
    const checked = [...byId.values()].map(label => validateLabel(label, snapshot, band, {
      outcomeWindowEndTs: outcome_window_end_ts,
      evaluationAsOfTs: evaluation_as_of_ts
    }));
    const valid = checked.filter(x => x.target);
    let target = null, reason = null, selected = null;
    if (conflictingLabelIds) reason = 'DUPLICATE_LABEL_ID_CONFLICT';
    else if (valid.length && new Set(valid.map(x => x.target)).size > 1) reason = 'CONFLICTING_INDEPENDENT_LABELS';
    else if (valid.length) {
      selected = valid.sort((a, b) => a.label_id.localeCompare(b.label_id))[0];
      target = selected.target;
    } else if (!related.length) reason = 'NO_INDEPENDENT_LABEL';
    else reason = checked.map(x => x.reason).filter(Boolean).sort()[0] ?? 'NO_QUALIFIED_INDEPENDENT_LABEL';
    if (selected) groupIds.add(selected.independent_group_id);
    rows.push({
      snapshot_id: snapshot.snapshot_id,
      band_id: band.band_id,
      instrument_id: snapshot.instrument_id,
      asset_id: snapshot.asset_id,
      contract_id: snapshot.contract_id,
      native_symbol: snapshot.native_symbol,
      symbol: snapshot.symbol,
      market_id: snapshot.market_id,
      model_id: snapshot.model_id,
      model_version: snapshot.model_version,
      scale_id: snapshot.scale_id,
      decision_cutoff_ts: snapshot.decision_cutoff_ts,
      p0: snapshot.p0,
      source_update_time_ms: snapshot.source_update_time_ms,
      received_ts: snapshot.received_ts,
      raw_evidence_ref: snapshot.raw_evidence_ref,
      raw_response_sha256: snapshot.raw_response_sha256,
      side: band.side,
      lower: decValue(band.lower),
      upper: decValue(band.upper),
      relative_intensity: decValue(band.intensity),
      independent_observation: target,
      label_status: target ? 'VERIFIED_INDEPENDENT_OBSERVATION' : 'UNKNOWN',
      label_reason: reason,
      label_id: selected?.label_id ?? null,
      independent_group_id: selected?.independent_group_id ?? null,
      label_evidence_ref: selected?.evidence_ref ?? null,
      event_mass_lower_bound_usdt: selected?.mass_lower_bound_usdt ?? null,
      target_class: null,
      class_reason: 'MODEL_INTENSITY_TO_LARGE_CLASS_NOT_CALIBRATED',
      duplicate_labels_removed: duplicateLabels,
      synthetic: snapshot.synthetic === true || selected?.synthetic === true
    });
  }
  const counts = {
    forced_execution: rows.filter(x => x.independent_observation === 'FORCED_EXECUTION_VERIFIED').length,
    complete_no_event: rows.filter(x => x.independent_observation === 'NO_FORCED_EVENT_FULL_COVERAGE_VERIFIED').length,
    unknown: rows.filter(x => x.independent_observation === null).length,
    independent_groups: groupIds.size
  };
  const hasLabels = counts.forced_execution + counts.complete_no_event > 0;
  return {
    ...base,
    status: hasLabels ? 'HOLD_CALIBRATION_AND_BLIND_VALIDATION_NOT_IMPLEMENTED' : 'HOLD_NO_INDEPENDENT_LIQUIDATION_LABELS',
    reasons: hasLabels
      ? ['EVIDENCE_ADMITTED_FOR_OFFLINE_REVIEW_ONLY', 'NO_MODEL_FIT_OR_BLIND_VALIDATION']
      : ['INDEPENDENT_LIQUIDATION_LABELS_REQUIRED'],
    identity: {
      instrument_id: snapshot.instrument_id,
      asset_id: snapshot.asset_id,
      contract_id: snapshot.contract_id,
      native_symbol: snapshot.native_symbol,
      symbol: snapshot.symbol,
      market_id: snapshot.market_id,
      model_id: snapshot.model_id,
      model_version: snapshot.model_version,
      scale_id: snapshot.scale_id,
      p0: snapshot.p0
    },
    provenance: {
      source_update_time_ms: snapshot.source_update_time_ms,
      received_ts: snapshot.received_ts,
      decision_cutoff_ts: snapshot.decision_cutoff_ts,
      source_expires_ts: snapshot.source_expires_ts,
      raw_evidence_ref: snapshot.raw_evidence_ref,
      raw_response_sha256: snapshot.raw_response_sha256,
      p0_evidence_ref: snapshot.p0_evidence_ref,
      p0_raw_sha256: snapshot.p0_raw_sha256
    },
    geometry: {
      status: geom.accepted.length ? 'DIAGNOSTIC_GEOMETRY_QUALIFIED' : 'NO_GEOMETRY_QUALIFIED_CANDIDATES',
      edge_rule: 'UP: lower >= 1.10*P0; DOWN: upper <= 0.90*P0; exact decimal',
      spacing_rule: 'Adjacent same-side diagnostic bands have a free gap >= 0.10*P0; exact decimal',
      max_zones_per_side: MAX_ZONES_PER_SIDE,
      candidate_bands: geom.accepted.map(publicBand),
      rejected_bands: geom.rejected,
      duplicates_removed: geom.duplicates_removed,
      merged_count: geom.merged_count,
      merge_semantics: 'MAX_COMPONENT_NOT_SUMMED'
    },
    candidate_rows: rows,
    counts,
    model_calibration_policy_ref: null,
    publishable: false,
    large_class: null,
    magnitude_value: null,
    magnitude_unit: null
  };
}
