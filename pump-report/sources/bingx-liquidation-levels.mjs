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
const clone = value => structuredClone(value);
const errorCode = error => /^[A-Z0-9_:.-]{1,160}$/.test(error?.code ?? '') ? error.code : 'SOURCE_REQUEST_FAILED';

function fail(code) { throw Object.assign(new Error(code), {code}); }

function queryFor(symbol, timestamp) {
  return new URLSearchParams(Object.entries({symbol, timestamp: String(timestamp)}).sort(([a], [b]) => a.localeCompare(b))).toString();
}

/**
 * Build a signed read request. The API key is returned only as a request header;
 * the secret is used only as the HMAC key and is never returned.
 */
export async function buildBingxSignedReadRequest({kind, symbol, timestamp, apiKey, apiSecret, crypto_impl = globalThis.crypto} = {}) {
  const path = ROUTES[kind];
  if (!path) fail('BINGX_SIGNED_ROUTE_NOT_ALLOWLISTED');
  if (!exactSymbol(symbol)) fail('BINGX_EXACT_USDT_SYMBOL_REQUIRED');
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
    headers: {'X-BX-APIKEY': apiKey},
    // Keep this stable identity free of the API key, secret, and one-time signature.
    cache_key: `BINGX_MODEL_LEVELS_V1:${kind}:${symbol}`,
    signing: {algorithm: 'HMAC-SHA256', timestamp_ms: timestamp, signed_query_fields: ['symbol', 'timestamp']}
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

function notChecked(reason, {instrument, symbol = null, receipts = [], raw = null} = {}) {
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
    receipts,
    raw
  };
}

/**
 * Read the exact chart capability, then one exact-symbol model snapshot through
 * the existing broker. This helper does not grant route or provider admission.
 */
export function createBingxLiquidationLevelsAdapter({broker, credentials, clock = Date.now, crypto_impl = globalThis.crypto} = {}) {
  if (!object(broker) || typeof clock !== 'function') fail('BINGX_LEVELS_BROKER_AND_CLOCK_REQUIRED');
  const apiKey = credentials?.apiKey;
  const apiSecret = credentials?.apiSecret;

  async function issue(kind, instrument, {deadline_ts, timeout_ms}) {
    const request = await buildBingxSignedReadRequest({kind, symbol: instrument.native_symbol,
      timestamp: clock(), apiKey, apiSecret, crypto_impl});
    const response = await broker.requestSignedRead({
      provider: 'BINGX', family: 'LIQUIDATIONS', purpose: 'CORE',
      candidate_id: instrument.instrument_id,
      cache_key: `${request.cache_key}:${instrument.instrument_id}`, url: request.url, method: request.method, headers: request.headers,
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

  async function read({instrument, deadline_ts, timeout_ms = 10000} = {}) {
    const at = clock();
    if (!exactInstrumentBinding(instrument)) {
      return notChecked('BINGX_FULL_INSTRUMENT_BINDING_REQUIRED', {instrument, symbol: instrument?.native_symbol ?? null});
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
    const deadline = deadline_ts ?? at + timeout_ms;
    const receipts = [];
    let chartPayload = null;
    try {
      const chart = await issue('chart_symbols', instrument, {deadline_ts: deadline, timeout_ms: Math.min(timeout_ms, deadline - clock())});
      receipts.push(chart.proof);
      chartPayload = clone(chart.response.data);
    } catch (error) {
      const code = errorCode(error);
      const failedReceipt = receipt(error);
      if (failedReceipt) receipts.push(failedReceipt);
      return notChecked(code, {instrument, symbol: instrument.native_symbol,
        receipts, raw: chartPayload === null ? null : {chart_symbols: chartPayload}});
    }

    const charts = exactRows(chartPayload, instrument.native_symbol);
    if (!charts || charts.length !== 1) {
      return notChecked(charts?.length ? 'BINGX_CHART_SYMBOL_DUPLICATE_EXACT_MATCH' : 'BINGX_CHART_SYMBOL_EXACT_MATCH_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, receipts, raw: {chart_symbols: chartPayload}});
    }
    const supported = charts[0].chartSupport?.liquidationLevels;
    if (supported !== true) {
      return notChecked(supported === false ? 'BINGX_EXACT_SYMBOL_LEVELS_UNSUPPORTED' : 'BINGX_EXACT_SYMBOL_LEVELS_SUPPORT_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, receipts, raw: {chart_symbols: chartPayload}});
    }
    if (clock() >= deadline) {
      return notChecked('BINGX_LEVELS_DEADLINE_EXPIRED_AFTER_CHART_CHECK', {instrument, symbol: instrument.native_symbol,
        receipts, raw: {chart_symbols: chartPayload}});
    }

    let levels;
    try {
      levels = await issue('liquidation_levels', instrument, {deadline_ts: deadline, timeout_ms: Math.min(timeout_ms, deadline - clock())});
      receipts.push(levels.proof);
    } catch (error) {
      const code = errorCode(error);
      const failedReceipt = receipt(error);
      if (failedReceipt) receipts.push(failedReceipt);
      return notChecked(code, {instrument, symbol: instrument.native_symbol, receipts,
        raw: {chart_symbols: chartPayload}});
    }
    const payload = clone(levels.response.data);
    const matched = exactRows(payload, instrument.native_symbol);
    if (!matched || matched.length !== 1 || !Array.isArray(matched[0].points)) {
      return notChecked(matched?.length > 1 ? 'BINGX_LEVELS_DUPLICATE_EXACT_MATCH' : 'BINGX_LEVELS_EXACT_PAYLOAD_UNKNOWN',
        {instrument, symbol: instrument.native_symbol, receipts, raw: {chart_symbols: chartPayload, liquidation_levels: payload}});
    }

    const row = matched[0];
    const sourceUpdateTs = epochMs(row.updateTime);
    const sourceAgeMs = sourceUpdateTs !== null && levels.proof.received_ts >= sourceUpdateTs
      ? levels.proof.received_ts - sourceUpdateTs : null;
    const refresh = typeof row.refreshSeconds === 'number' || typeof row.refreshSeconds === 'string'
      ? Number(row.refreshSeconds) : NaN;
    const sourceRefreshMs = Number.isFinite(refresh) && refresh > 0 && refresh <= Number.MAX_SAFE_INTEGER / 1000
      ? refresh * 1000 : null;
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
      absolute_magnitude_value: null,
      absolute_magnitude_unit: null,
      publishable: false,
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
      raw: {chart_symbols: chartPayload, liquidation_levels: payload},
      raw_basis: 'BROKER_PARSED_JSON_PAYLOAD; EXACT_WIRE_BYTES_NOT_EXPOSED_BY_CURRENT_BROKER'
    };
  }

  return Object.freeze({read});
}
