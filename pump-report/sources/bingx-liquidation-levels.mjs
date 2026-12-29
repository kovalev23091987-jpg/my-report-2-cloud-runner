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

function queryFor(kind, symbol, timestamp) {
  const fields = kind === 'chart_symbols' ? {timestamp: String(timestamp)} : {symbol, timestamp: String(timestamp)};
  return new URLSearchParams(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))).toString();
}

/**
 * Build a signed read request. The API key is returned only as a request header;
 * the secret is used only as the HMAC key and is never returned.
 */
export async function buildBingxSignedReadRequest({kind, symbol, timestamp, apiKey, apiSecret, crypto_impl = globalThis.crypto} = {}) {
  const path = ROUTES[kind];
  if (!path) fail('BINGX_SIGNED_ROUTE_NOT_ALLOWLISTED');
  if (kind === 'chart_symbols' ? symbol !== undefined && symbol !== '' : !exactSymbol(symbol)) {
    fail(kind === 'chart_symbols' ? 'BINGX_GLOBAL_CHART_SYMBOLS_QUERY_ONLY' : 'BINGX_EXACT_USDT_SYMBOL_REQUIRED');
  }
  if (epochMs(timestamp) === null) fail('BINGX_SIGNING_TIMESTAMP_MS_REQUIRED');
  if (!safeText(apiKey) || !safeText(apiSecret)) fail('BINGX_READ_CREDENTIALS_REQUIRED');
  if (typeof crypto_impl?.subtle?.importKey !== 'function' || typeof crypto_impl.subtle.sign !== 'function') fail('BINGX_WEBCRYPTO_HMAC_REQUIRED');
  const query = queryFor(kind, symbol, timestamp);
  const key = await crypto_impl.subtle.importKey('raw', new TextEncoder().encode(apiSecret),
    {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const signatureBytes = new Uint8Array(await crypto_impl.subtle.sign('HMAC', key, new TextEncoder().encode(query)));
  const signature = [...signatureBytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return {
    method: 'GET',
    url: `${HOST}${path}?${query}&signature=${signature}`,
    headers: {'X-BX-APIKEY': apiKey},
    // Keep this stable identity free of the API key, secret, and one-time signature.
    cache_key: `BINGX_MODEL_LEVELS_V1:${kind}:${kind === 'chart_symbols' ? 'ALL' : symbol}`,
    signing: {algorithm: 'HMAC-SHA256', timestamp_ms: timestamp,
      signed_query_fields: kind === 'chart_symbols' ? ['timestamp'] : ['symbol', 'timestamp']}
  };
}

function rowsFrom(body) {
  if (!object(body) || body.code !== 0) return null;
  if (Array.isArray(body.data)) return body.data.filter(object);
  return object(body.data) ? [body.data] : null;
}

function exactRows(body, symbol) {
  const rows = rowsFrom(body);
  return rows === null ? null : rows.filter(row => row.symbol === symbol);
}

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

function notChecked(reason, {instrument, symbol = null, receipts = [], raw = null, capability_receipt = null} = {}) {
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
    capability_receipt,
    receipts,
    raw
  };
}

/**
 * One instance belongs to one run: share its global chart capability, then read
 * one exact-symbol model snapshot per candidate. This grants no provider admission.
 */
export function createBingxLiquidationLevelsAdapter({broker, credentials, clock = Date.now, crypto_impl = globalThis.crypto,
  run_id, run_expires_ts} = {}) {
  if (!object(broker) || typeof clock !== 'function') fail('BINGX_LEVELS_BROKER_AND_CLOCK_REQUIRED');
  const apiKey = credentials?.apiKey;
  const apiSecret = credentials?.apiSecret;
  const scopedRunId = typeof run_id === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(run_id) ? run_id : null;
  const runExpiry = epochMs(run_expires_ts);
  let capabilityPromise = null;
  const candidateReads = new Map();

  async function issue(kind, instrument, {deadline_ts, timeout_ms}) {
    const symbol = kind === 'chart_symbols' ? undefined : instrument.native_symbol;
    const request = await buildBingxSignedReadRequest({kind, symbol,
      timestamp: clock(), apiKey, apiSecret, crypto_impl});
    const response = await broker.requestSignedRead({
      provider: 'BINGX', family: 'LIQUIDATIONS', purpose: 'CORE',
      candidate_id: instrument?.instrument_id ?? null, run_id: scopedRunId,
      cache_key: `${request.cache_key}:${scopedRunId}${instrument ? `:${instrument.instrument_id}` : ''}`,
      url: request.url, method: request.method, headers: request.headers,
      timeout_ms, ttl_ms: 0, estimated_cost: {http: 1}, deadline_ts
    });
    const proof = receipt(response);
    if (!response?.ok || response.status !== 200 || proof?.receipt_id === null || proof.received_ts === null
      || proof.received_ts > clock()) {
      const error = Object.assign(new Error('BINGX_SIGNED_RESPONSE_OR_RECEIPT_INVALID'), {
        code: 'BINGX_SIGNED_RESPONSE_OR_RECEIPT_INVALID', receipt_id: proof?.receipt_id ?? null,
        request_started_ts: proof?.request_started_ts ?? null, received_ts: proof?.received_ts ?? null,
        status: proof?.http_status ?? response?.status ?? null, body_bytes: proof?.body_bytes ?? null,
        cache_hit: proof?.cache_hit === true
      });
      throw error;
    }
    return {response, proof};
  }

  async function loadCapability() {
    const now = clock();
    if (runExpiry === null || now >= runExpiry) {
      return {ok: false, reason: 'BINGX_RUN_SCOPE_EXPIRED', receipt: null, payload: null};
    }
    try {
      const result = await issue('chart_symbols', null, {
        deadline_ts: runExpiry,
        timeout_ms: Math.min(10000, runExpiry - now)
      });
      const payload = clone(result.response.data);
      if (!object(payload) || payload.code !== 0 || !Array.isArray(payload.data) || !payload.data.every(object)) {
        return {ok: false, reason: 'BINGX_GLOBAL_CHART_SYMBOLS_RESPONSE_UNKNOWN', receipt: result.proof, payload};
      }
      return {ok: true, rows: payload.data, receipt: result.proof, payload};
    } catch (error) {
      return {ok: false, reason: errorCode(error), receipt: receipt(error), payload: null};
    }
  }

  async function readLevelCandidate({instrument, chartMatch, capability, deadline_ts, timeout_ms}) {
    if (clock() >= deadline_ts) {
      return notChecked('BINGX_LEVELS_DEADLINE_EXPIRED_AFTER_GLOBAL_CHECK', {instrument,
        symbol: instrument.native_symbol, capability_receipt: capability.receipt,
        receipts: capability.receipt ? [capability.receipt] : [], raw: {chart_symbols_match: chartMatch}});
    }
    let levels;
    try {
      levels = await issue('liquidation_levels', instrument, {
        deadline_ts, timeout_ms: Math.min(timeout_ms, deadline_ts - clock())
      });
    } catch (error) {
      const code = errorCode(error);
      const failedReceipt = receipt(error);
      return notChecked(code, {instrument, symbol: instrument.native_symbol,
        capability_receipt: capability.receipt,
        receipts: [capability.receipt, ...(failedReceipt ? [failedReceipt] : [])].filter(Boolean),
        raw: {chart_symbols_match: chartMatch}});
    }
    const payload = clone(levels.response.data);
    const matched = exactRows(payload, instrument.native_symbol);
    const receipts = [capability.receipt, levels.proof].filter(Boolean);
    if (!matched || matched.length !== 1 || !Array.isArray(matched[0].points)) {
      return notChecked(matched?.length > 1 ? 'BINGX_LEVELS_DUPLICATE_EXACT_MATCH' : 'BINGX_LEVELS_EXACT_PAYLOAD_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, receipts, capability_receipt: capability.receipt,
          raw: {chart_symbols_match: chartMatch, liquidation_levels: payload}});
    }

    const row = matched[0];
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
      capability_receipt: capability.receipt,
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
      raw: {chart_symbols_match: clone(chartMatch), liquidation_levels: payload},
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

    capabilityPromise ??= loadCapability();
    const capability = await capabilityPromise;
    const parentReceipts = capability.receipt ? [capability.receipt] : [];
    if (!capability.ok) {
      return notChecked(capability.reason, {instrument, symbol: instrument.native_symbol,
        capability_receipt: capability.receipt, receipts: parentReceipts,
        raw: capability.payload === null ? null : {chart_symbols: capability.payload}});
    }
    const charts = capability.rows.filter(row => row.symbol === instrument.native_symbol);
    if (charts.length !== 1) {
      return notChecked(charts.length > 1 ? 'BINGX_CHART_SYMBOL_DUPLICATE_EXACT_MATCH' : 'BINGX_GLOBAL_CHART_SYMBOL_EXACT_MATCH_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, capability_receipt: capability.receipt,
          receipts: parentReceipts, raw: {chart_symbols_match: charts}});
    }
    const chartMatch = charts[0];
    const supported = chartMatch.chartSupport?.liquidationLevels;
    if (supported !== true) {
      return notChecked(supported === false ? 'BINGX_EXACT_SYMBOL_LEVELS_UNSUPPORTED' : 'BINGX_EXACT_SYMBOL_LEVELS_SUPPORT_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, capability_receipt: capability.receipt,
          receipts: parentReceipts, raw: {chart_symbols_match: chartMatch}});
    }
    if (candidateReads.has(instrument.instrument_id)) {
      const cached = await candidateReads.get(instrument.instrument_id);
      if (cached.status === 'CAPTURED_UNQUALIFIED') {
        const validUntil = cached.source_clock.update_time_ms !== null && cached.source_clock.refresh_window_ms !== null
          ? cached.source_clock.update_time_ms + cached.source_clock.refresh_window_ms : null;
        if (validUntil === null || clock() >= validUntil) {
          return notChecked('BINGX_RUN_CANDIDATE_LEVELS_REUSE_EXPIRED', {instrument, symbol: instrument.native_symbol,
            capability_receipt: capability.receipt, receipts: cached.receipts, raw: cached.raw});
        }
      }
      return clone(cached);
    }
    const pending = readLevelCandidate({instrument, chartMatch, capability, deadline_ts: deadline, timeout_ms});
    candidateReads.set(instrument.instrument_id, pending);
    return clone(await pending);
  }

  return Object.freeze({read});
}
