const HOST = 'https://open-api.bingx.com';
const ROUTES = Object.freeze({
  chart_symbols: '/openApi/swap/v1/quote/chartSymbols',
  liquidation_levels: '/openApi/swap/v1/liquidation/levels'
});

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeText = value => typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\r\n]/.test(value);
const exactSymbol = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9._-]{0,79}-USDT$/.test(value);
function exactInstrumentBinding(instrument) {
  if (!object(instrument) || !safeText(instrument.instrument_id) || !exactSymbol(instrument.native_symbol)) return false;
  const match = /^BINGX:USDT_M:([0-9]+):([A-Z0-9][A-Z0-9._-]{0,79})-USDT$/.exec(instrument.instrument_id);
  if (!match) return false;
  const [, contractId, base] = match;
  return instrument.native_symbol === `${base}-USDT` && instrument.base === base
    && instrument.asset_id === `BINGX_UNDERLYING:${base}`
    && instrument.venue === 'BINGX' && instrument.market_type === 'PERPETUAL'
    && instrument.quote === 'USDT' && instrument.settle === 'USDT'
    && (instrument.margin === undefined || instrument.margin === 'USDT')
    && (instrument.native_contract_id === undefined || String(instrument.native_contract_id) === contractId);
}
const epochMs = value => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : null;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};
const positiveDecimalString = value => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && /[1-9]/.test(value);
const clone = value => structuredClone(value);
const errorCode = error => /^[A-Z0-9_:.-]{1,160}$/.test(error?.code ?? '') ? error.code : 'SOURCE_REQUEST_FAILED';

function fail(code) { throw Object.assign(new Error(code), {code}); }

function queryFor(symbol, timestamp) {
  return new URLSearchParams(Object.entries({...(symbol === undefined ? {} : {symbol}), timestamp: String(timestamp)})
    .sort(([a], [b]) => a.localeCompare(b))).toString();
}

/**
 * Build a signed read request. The API key is returned only as a request header;
 * the secret is used only as the HMAC key and is never returned.
 */
export async function buildBingxSignedReadRequest({kind, symbol, timestamp, apiKey, apiSecret, crypto_impl = globalThis.crypto} = {}) {
  const path = ROUTES[kind];
  if (!path) fail('BINGX_SIGNED_ROUTE_NOT_ALLOWLISTED');
  if (kind === 'liquidation_levels' && !exactSymbol(symbol)) fail('BINGX_EXACT_USDT_SYMBOL_REQUIRED');
  if (kind === 'chart_symbols' && symbol !== undefined && !exactSymbol(symbol)) fail('BINGX_EXACT_USDT_SYMBOL_REQUIRED');
  if (epochMs(timestamp) === null) fail('BINGX_SIGNING_TIMESTAMP_MS_REQUIRED');
  if (!safeText(apiKey) || !safeText(apiSecret)) fail('BINGX_READ_CREDENTIALS_REQUIRED');
  if (typeof crypto_impl?.subtle?.importKey !== 'function' || typeof crypto_impl.subtle.sign !== 'function') fail('BINGX_WEBCRYPTO_HMAC_REQUIRED');
  const query = queryFor(symbol, timestamp);
  const key = await crypto_impl.subtle.importKey('raw', new TextEncoder().encode(apiSecret),
    {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const signatureBytes = new Uint8Array(await crypto_impl.subtle.sign('HMAC', key, new TextEncoder().encode(query)));
  const signature = [...signatureBytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return {
    method: 'GET',
    url: `${HOST}${path}?${query}&signature=${signature}`,
    headers: {'X-BX-APIKEY': apiKey, 'X-SOURCE-KEY': 'BX-AI-SKILL'},
    // Keep this stable identity free of the API key, secret, and one-time signature.
    cache_key: `BINGX_MODEL_LEVELS_V1:${kind}:${symbol ?? 'ALL'}`,
    signing: {algorithm: 'HMAC-SHA256', timestamp_ms: timestamp,
      signed_query_fields: symbol === undefined ? ['timestamp'] : ['symbol', 'timestamp']}
  };
}

function rowsFrom(body, kind = 'LEVELS') {
  const malformed = `BINGX_${kind}_MALFORMED_PAYLOAD`;
  if (!object(body) || !Number.isInteger(body.code)) return {error: malformed};
  if (body.code !== 0) return {error: `BINGX_${kind}_API_ERROR`, api_code: body.code};
  if (Array.isArray(body.data)) {
    return body.data.every(object)
      ? {rows: body.data}
      : {error: malformed};
  }
  return object(body.data)
    ? {rows: [body.data]}
    : {error: malformed};
}

function exactRows(body, symbol) {
  const parsed = rowsFrom(body, 'LEVELS');
  return parsed.error ? parsed : {...parsed, matches: parsed.rows.filter(row => row.symbol === symbol)};
}

function chartSymbolRows(body) {
  const parsed = rowsFrom(body, 'CHART_SYMBOLS');
  if (parsed.error || parsed.rows.length === 0) return parsed;
  const seen = new Set();
  for (const row of parsed.rows) {
    if (!exactSymbol(row.symbol) || !object(row.chartSupport)
      || typeof row.chartSupport.liquidationLevels !== 'boolean') {
      return {error: 'BINGX_CHART_SYMBOLS_MALFORMED_PAYLOAD'};
    }
    if (seen.has(row.symbol)) return {error: 'BINGX_CHART_SYMBOLS_DUPLICATE_SYMBOL_ROW'};
    seen.add(row.symbol);
  }
  return parsed;
}

const httpFailureCode = status => status === 403 ? 'BINGX_HTTP_403_FORBIDDEN'
  : status === 429 ? 'BINGX_HTTP_429_RATE_LIMITED' : 'BINGX_HTTP_NON_200';

function receipt(response) {
  if (!object(response)) return null;
  return {
    receipt_id: safeText(response.receipt_id) ? response.receipt_id : null,
    request_started_ts: epochMs(response.request_started_ts),
    received_ts: epochMs(response.received_ts),
    http_status: Number.isInteger(response.status) ? response.status : null,
    body_bytes: Number.isSafeInteger(response.body_bytes) && response.body_bytes >= 0 ? response.body_bytes : null,
    cache_hit: response.cache_hit === true
  };
}

function notChecked(reason, {instrument, symbol = null, receipts = [], raw = null, capability = null,
  capability_receipt = null, source_api_code = null} = {}) {
  return {
    schema: 'BINGX_MODEL_LIQUIDATION_LEVELS_CAPTURE_V1',
    status: 'NOT_CHECKED', reason,
    instrument_id: instrument?.instrument_id ?? null,
    asset_id: instrument?.asset_id ?? null,
    symbol,
    basis_type: 'EXTERNAL_MODEL',
    publishable: false,
    absolute_magnitude_value: null,
    absolute_magnitude_unit: null,
    checked_sources: receipts.length ? ['BINGX'] : [],
    source_api_code: Number.isInteger(source_api_code) ? source_api_code : null,
    capability,
    capability_receipt,
    receipts,
    raw
  };
}

function capabilityOnly(instrument, capability_status, reason, proof = null, source_api_code = null) {
  const unsupported = capability_status === 'UNSUPPORTED_CONFIRMED';
  return {
    schema: 'BINGX_MODEL_LIQUIDATION_LEVELS_CAPTURE_V1',
    status: unsupported ? 'ABSENT' : 'NOT_CHECKED',
    reason,
    instrument_id: instrument.instrument_id,
    asset_id: instrument.asset_id ?? null,
    symbol: instrument.native_symbol,
    basis_type: 'EXTERNAL_MODEL',
    zones: [],
    checked_sources: proof ? ['BINGX'] : [],
    publishable: false,
    absolute_magnitude_value: null,
    absolute_magnitude_unit: null,
    capability: {schema: 'BINGX_CHART_SYMBOLS_CAPABILITY_V1', status: capability_status,
      symbol: instrument.native_symbol, reason, evidence_ref: proof?.receipt_id ?? null,
      source_api_code: Number.isInteger(source_api_code) ? source_api_code : null},
    capability_receipt: proof,
    receipts: proof ? [proof] : [],
    coverage: {request_outcome: capability_status, response_checked: proof !== null,
      target_checked_in_this_page: unsupported, evidence_ref: proof?.receipt_id ?? null}
  };
}

/**
 * One instance belongs to one run: read one exact-symbol model snapshot per candidate.
 * Repeated reads coalesce only within this run. This grants no provider admission.
 */
export function createBingxLiquidationLevelsAdapter({broker, credentials, clock = Date.now, crypto_impl = globalThis.crypto,
  run_id, run_expires_ts} = {}) {
  if (!object(broker) || typeof clock !== 'function') fail('BINGX_LEVELS_BROKER_AND_CLOCK_REQUIRED');
  const apiKey = credentials?.apiKey;
  const apiSecret = credentials?.apiSecret;
  const scopedRunId = typeof run_id === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(run_id) ? run_id : null;
  const runExpiry = epochMs(run_expires_ts);
  const candidateReads = new Map();
  let chartSymbolsRead = null;

  async function issue(kind, instrument, {deadline_ts, timeout_ms}) {
    const request = await buildBingxSignedReadRequest({kind,
      ...(instrument ? {symbol: instrument.native_symbol} : {}),
      timestamp: clock(), apiKey, apiSecret, crypto_impl});
    const response = await broker.requestSignedRead({
      provider: 'BINGX', family: 'LIQUIDATIONS', purpose: 'CORE',
      candidate_id: instrument?.instrument_id ?? null, run_id: scopedRunId,
      cache_key: `${request.cache_key}:${scopedRunId}${instrument ? `:${instrument.instrument_id}` : ':SHARED'}`,
      url: request.url, method: request.method, headers: request.headers,
      timeout_ms, ttl_ms: 0, estimated_cost: {http: 1}, deadline_ts
    });
    const proof = receipt(response);
    if (!response?.ok || response.status !== 200) {
      const code = httpFailureCode(proof?.http_status ?? response?.status);
      const error = Object.assign(new Error(code), {
        code, receipt_id: proof?.receipt_id ?? null,
        request_started_ts: proof?.request_started_ts ?? null, received_ts: proof?.received_ts ?? null,
        status: proof?.http_status ?? response?.status ?? null, body_bytes: proof?.body_bytes ?? null,
        cache_hit: proof?.cache_hit === true
      });
      throw error;
    }
    if (proof?.receipt_id === null || proof.received_ts === null || proof.received_ts > clock()) {
      const error = Object.assign(new Error('BINGX_SIGNED_RECEIPT_INVALID'), {
        code: 'BINGX_SIGNED_RECEIPT_INVALID', receipt_id: proof?.receipt_id ?? null,
        request_started_ts: proof?.request_started_ts ?? null, received_ts: proof?.received_ts ?? null,
        status: proof?.http_status ?? response?.status ?? null, body_bytes: proof?.body_bytes ?? null,
        cache_hit: proof?.cache_hit === true
      });
      throw error;
    }
    return {response, proof};
  }

  async function readChartSymbols({deadline_ts, timeout_ms}) {
    if (chartSymbolsRead === null) {
      chartSymbolsRead = (async () => {
        try {
          const result = await issue('chart_symbols', null, {
            deadline_ts, timeout_ms: Math.min(timeout_ms, deadline_ts - clock())
          });
          const parsed = chartSymbolRows(result.response.data);
          return parsed.error
            ? {error: parsed.error, api_code: parsed.api_code ?? null, proof: result.proof}
            : {rows: parsed.rows, proof: result.proof};
        } catch (error) {
          return {error: errorCode(error), proof: receipt(error)};
        }
      })();
    }
    return await chartSymbolsRead;
  }

  async function readLevelCandidate({instrument, deadline_ts, timeout_ms}) {
    if (clock() >= deadline_ts) {
      return notChecked('BINGX_LEVELS_DEADLINE_EXPIRED', {instrument, symbol: instrument.native_symbol});
    }
    const capability = await readChartSymbols({deadline_ts, timeout_ms});
    if (capability.error) {
      return capabilityOnly(instrument, 'NOT_CHECKED', capability.error, capability.proof, capability.api_code);
    }
    if (capability.rows.length === 0) {
      return capabilityOnly(instrument, 'UNSUPPORTED_CONFIRMED', 'BINGX_CHART_SYMBOLS_EXPLICIT_EMPTY', capability.proof);
    }
    const capabilityMatches = capability.rows.filter(row => row.symbol === instrument.native_symbol);
    if (capabilityMatches.length === 0) {
      return capabilityOnly(instrument, 'NOT_CHECKED', 'BINGX_CHART_SYMBOLS_EXACT_SYMBOL_ROW_MISSING', capability.proof);
    }
    if (capabilityMatches.length > 1) {
      return capabilityOnly(instrument, 'NOT_CHECKED', 'BINGX_CHART_SYMBOLS_DUPLICATE_SYMBOL_ROW', capability.proof);
    }
    const capabilityRow = capabilityMatches[0];
    if (capabilityRow.chartSupport.liquidationLevels !== true) {
      return capabilityOnly(instrument, 'UNSUPPORTED_CONFIRMED', 'BINGX_CHART_SYMBOLS_LEVELS_UNSUPPORTED', capability.proof);
    }
    const capabilityInfo = {schema: 'BINGX_CHART_SYMBOLS_CAPABILITY_V1', status: 'SUPPORTED',
      symbol: instrument.native_symbol, liquidation_levels: true, evidence_ref: capability.proof.receipt_id};
    let levels;
    try {
      levels = await issue('liquidation_levels', instrument, {
        deadline_ts, timeout_ms: Math.min(timeout_ms, deadline_ts - clock())
      });
    } catch (error) {
      const code = errorCode(error);
      const failedReceipt = receipt(error);
      return notChecked(code, {instrument, symbol: instrument.native_symbol,
        receipts: [capability.proof, ...(failedReceipt ? [failedReceipt] : [])],
        capability: capabilityInfo, capability_receipt: capability.proof});
    }
    const payload = clone(levels.response.data);
    const receipts = [capability.proof, levels.proof];
    const parsed = exactRows(payload, instrument.native_symbol);
    if (parsed.error) {
      return notChecked(parsed.error, {instrument, symbol: instrument.native_symbol, receipts,
        capability: capabilityInfo, capability_receipt: capability.proof,
        ...(parsed.error === 'BINGX_LEVELS_API_ERROR' ? {source_api_code: parsed.api_code} : {})});
    }
    if (parsed.rows.length === 0) return notChecked('BINGX_LEVELS_EMPTY_RESPONSE',
      {instrument, symbol: instrument.native_symbol, receipts, capability: capabilityInfo, capability_receipt: capability.proof});
    if (parsed.matches.length === 0) return notChecked('BINGX_LEVELS_EXACT_SYMBOL_ROW_MISSING',
      {instrument, symbol: instrument.native_symbol, receipts, capability: capabilityInfo, capability_receipt: capability.proof});
    if (parsed.matches.length > 1) return notChecked('BINGX_LEVELS_DUPLICATE_EXACT_MATCH',
      {instrument, symbol: instrument.native_symbol, receipts, capability: capabilityInfo, capability_receipt: capability.proof});
    if (!Array.isArray(parsed.matches[0].points)) return notChecked('BINGX_LEVELS_MALFORMED_PAYLOAD',
      {instrument, symbol: instrument.native_symbol, receipts, capability: capabilityInfo, capability_receipt: capability.proof});

    const row = parsed.matches[0];
    const sourceUpdateTs = epochMs(row.updateTime);
    const sourceAgeMs = sourceUpdateTs !== null && levels.proof.received_ts >= sourceUpdateTs
      ? levels.proof.received_ts - sourceUpdateTs : null;
    const refresh = typeof row.refreshSeconds === 'number' || typeof row.refreshSeconds === 'string'
      ? Number(row.refreshSeconds) : NaN;
    const sourceRefreshMs = Number.isFinite(refresh) && refresh > 0 && refresh <= Number.MAX_SAFE_INTEGER / 1000
      ? refresh * 1000 : null;
    const sourcePriceValid = positiveDecimalString(row.currentPrice);
    const sourcePriceMissing = row.currentPrice === undefined || row.currentPrice === null;
    return {
      schema: 'BINGX_MODEL_LIQUIDATION_LEVELS_CAPTURE_V1',
      status: 'CAPTURED_UNQUALIFIED',
      reason: row.intensityUnit === 'modelIntensity' ? 'MODEL_INTENSITY_NOT_ABSOLUTE_USD_SIZE' : 'MODEL_INTENSITY_UNIT_UNQUALIFIED',
      instrument_id: instrument.instrument_id,
      asset_id: instrument.asset_id ?? null,
      symbol: instrument.native_symbol,
      venue: 'BINGX',
      basis_type: 'EXTERNAL_MODEL',
      model_intensity_unit: row.intensityUnit ?? null,
      source_current_price: sourcePriceValid ? row.currentPrice : null,
      source_current_price_qualification: sourcePriceValid ? 'EXACT_POSITIVE_DECIMAL_STRING' : sourcePriceMissing ? 'MISSING' : 'INVALID',
      source_current_price_reason: sourcePriceValid ? null : sourcePriceMissing
        ? 'BINGX_SOURCE_CURRENT_PRICE_MISSING' : 'BINGX_SOURCE_CURRENT_PRICE_INVALID_DECIMAL_STRING',
      absolute_magnitude_value: null,
      absolute_magnitude_unit: null,
      publishable: false,
      coverage:{response_checked:true,target_checked_in_this_page:true,evidence_ref:levels.proof.receipt_id,
        capability_evidence_ref:capability.proof.receipt_id},
      capability: capabilityInfo,
      capability_receipt: capability.proof,
      candidate_receipt: levels.proof,
      source_clock: {
        update_time_raw: row.updateTime ?? null,
        update_time_ms: sourceUpdateTs,
        received_ts: levels.proof.received_ts,
        age_ms_at_receive: sourceAgeMs,
        refresh_seconds_raw: row.refreshSeconds ?? null,
        refresh_window_ms: sourceRefreshMs,
        inside_source_refresh_window: sourceAgeMs !== null && sourceRefreshMs !== null ? sourceAgeMs <= sourceRefreshMs : null
      },
      points: clone(row.points),
      point_count: row.points.length,
      checked_sources: ['BINGX'],
      receipts,
      raw: {liquidation_levels: payload},
      raw_basis: 'BROKER_PARSED_JSON_PAYLOAD; EXACT_WIRE_BYTES_NOT_EXPOSED_BY_CURRENT_BROKER'
    };
  }

  async function read({instrument, run_id: requestedRunId, deadline_ts, timeout_ms = 10000} = {}) {
    const at = clock();
    if (!exactInstrumentBinding(instrument)) {
      return notChecked('BINGX_FULL_INSTRUMENT_BINDING_REQUIRED', {instrument, symbol: instrument?.native_symbol ?? null});
    }
    if (scopedRunId === null || requestedRunId !== scopedRunId) {
      return notChecked('BINGX_RUN_SCOPE_ID_REQUIRED_OR_MISMATCH', {instrument, symbol: instrument.native_symbol});
    }
    if (runExpiry === null || at >= runExpiry) {
      return notChecked('BINGX_RUN_SCOPE_EXPIRED', {instrument, symbol: instrument.native_symbol});
    }
    if (!safeText(apiKey) || !safeText(apiSecret)) {
      return notChecked('BINGX_READ_CREDENTIALS_UNAVAILABLE', {instrument, symbol: instrument.native_symbol});
    }
    // The pinned broker includes the wire URL in its internal in-flight/cache key.
    // A one-time HMAC signature is a bearer value, so do not route it there.
    if (typeof broker.requestSignedRead !== 'function') {
      return notChecked('BINGX_SIGNED_BROKER_IDENTITY_REQUIRED', {instrument, symbol: instrument.native_symbol});
    }
    if (!Number.isSafeInteger(timeout_ms) || timeout_ms <= 0 || timeout_ms > 60000
      || deadline_ts !== undefined && (!Number.isSafeInteger(deadline_ts) || deadline_ts <= at)) {
      return notChecked('BINGX_SIGNED_READ_DEADLINE_INVALID', {instrument, symbol: instrument.native_symbol});
    }
    const deadline = Math.min(deadline_ts ?? at + timeout_ms, runExpiry);
    if (clock() >= deadline) return notChecked('BINGX_RUN_OR_REQUEST_DEADLINE_EXPIRED', {instrument, symbol: instrument.native_symbol});

    if (candidateReads.has(instrument.instrument_id)) {
      const cached = await candidateReads.get(instrument.instrument_id);
      if (cached.status === 'CAPTURED_UNQUALIFIED') {
        const validUntil = cached.source_clock.update_time_ms !== null && cached.source_clock.refresh_window_ms !== null
          ? cached.source_clock.update_time_ms + cached.source_clock.refresh_window_ms : null;
        if (validUntil === null || clock() >= validUntil) {
          return notChecked('BINGX_RUN_CANDIDATE_LEVELS_REUSE_EXPIRED', {instrument, symbol: instrument.native_symbol,
            receipts: cached.receipts, raw: cached.raw});
        }
      }
      return clone(cached);
    }
    const pending = readLevelCandidate({instrument, deadline_ts: deadline, timeout_ms});
    candidateReads.set(instrument.instrument_id, pending);
    return clone(await pending);
  }

  return Object.freeze({read});
}
