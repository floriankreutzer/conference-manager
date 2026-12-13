const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_METHODS = new Set(['GET']);
const JSON_CONTENT_TYPE = /^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i;
const ABSOLUTE_OR_PROTOCOL_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const SERVER_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,127}$/;
const SERVER_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TENANT_SETTINGS_REVISION_CONFLICT = 'TENANT_SETTINGS_REVISION_CONFLICT';
const TENANT_SETTINGS_CONFLICT_KEYS = Object.freeze(['code', 'currentRevision', 'requestId']);
const MAX_RESPONSE_BYTES = 1_000_000;

export class ApiSecurityError extends Error {
  constructor(code, options = {}) {
    super(code, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiSecurityError';
    this.code = code;
    this.serverCode = typeof options.serverCode === 'string' && SERVER_ERROR_CODE.test(options.serverCode)
      ? options.serverCode
      : null;
    this.currentRevision = Number.isSafeInteger(options.currentRevision) && options.currentRevision > 0
      ? options.currentRevision
      : null;
  }
}

function normalizedOrigin(origin) {
  const parsed = new URL(origin);
  if (parsed.protocol !== 'https:') throw new ApiSecurityError('HTTPS_REQUIRED');
  return parsed.origin;
}

function normalizeBaseUrl(baseUrl, origin) {
  if (typeof baseUrl !== 'string' || ABSOLUTE_OR_PROTOCOL_RELATIVE.test(baseUrl.trim())) {
    throw new ApiSecurityError('INVALID_API_BASE');
  }
  const root = `${normalizedOrigin(origin)}/`;
  const base = new URL(baseUrl.replace(/^\/+/, ''), root);
  if (base.origin !== normalizedOrigin(origin)) throw new ApiSecurityError('CROSS_ORIGIN_API');
  const path = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  base.pathname = path;
  base.search = '';
  base.hash = '';
  return base;
}

function endpointUrl(base, path) {
  if (typeof path !== 'string' || !path.trim() || ABSOLUTE_OR_PROTOCOL_RELATIVE.test(path.trim()) || path.includes('\\')) {
    throw new ApiSecurityError('INVALID_API_PATH');
  }
  const normalized = path.replace(/^\/+/, '');
  const target = new URL(normalized, base);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) {
    throw new ApiSecurityError('API_PATH_ESCAPE');
  }
  target.hash = '';
  return target;
}

function normalizedMethod(method) {
  const value = String(method || 'GET').trim().toUpperCase();
  if (!ALLOWED_METHODS.has(value)) throw new ApiSecurityError('METHOD_NOT_ALLOWED');
  return value;
}

function normalizedSignal(signal) {
  if (signal === undefined) return undefined;
  if (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function') {
    throw new ApiSecurityError('INVALID_ABORT_SIGNAL');
  }
  return signal;
}

function csrfHeader(method, csrfTokenProvider) {
  if (SAFE_METHODS.has(method)) return {};
  const token = csrfTokenProvider?.();
  if (typeof token !== 'string' || token.length < 16 || token.length > 4096) {
    throw new ApiSecurityError('CSRF_TOKEN_REQUIRED');
  }
  return { 'X-CSRF-Token': token };
}

function idempotencyHeader(method, value) {
  if (value === undefined) return {};
  if (SAFE_METHODS.has(method) || typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value)) {
    throw new ApiSecurityError('INVALID_IDEMPOTENCY_KEY');
  }
  return { 'Idempotency-Key': value.toLowerCase() };
}

function versionPreconditionHeader(method, value) {
  if (value === undefined) return {};
  if (method !== 'POST' || !Number.isSafeInteger(value)
    || value < 1 || value >= Number.MAX_SAFE_INTEGER) {
    throw new ApiSecurityError('INVALID_VERSION_PRECONDITION');
  }
  return { 'If-Match': `"${value}"` };
}

function serializeBody(body) {
  if (body === undefined) return undefined;
  try {
    return JSON.stringify(body);
  } catch (error) {
    throw new ApiSecurityError('INVALID_JSON_BODY', { cause: error });
  }
}

function assertResponseLengthHeader(response) {
  const rawLength = response.headers.get('content-length');
  if (!rawLength || !/^\d+$/.test(rawLength.trim())) return;
  if (Number(rawLength) > MAX_RESPONSE_BYTES) throw new ApiSecurityError('RESPONSE_TOO_LARGE');
}

async function readBoundedText(response) {
  assertResponseLengthHeader(response);
  if (!response.body) return '';
  if (typeof response.body.getReader !== 'function') throw new ApiSecurityError('RESPONSE_STREAM_REQUIRED');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let byteCount = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteCount += value.byteLength;
      if (byteCount > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new ApiSecurityError('RESPONSE_TOO_LARGE');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

async function parseJsonResponse(response) {
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  if (!JSON_CONTENT_TYPE.test(contentType)) throw new ApiSecurityError('UNEXPECTED_CONTENT_TYPE');
  const text = await readBoundedText(response);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ApiSecurityError('INVALID_JSON_RESPONSE', { cause: error });
  }
}

// Diagnostic only. Do not copy payloads, identifiers or authority onto serializable errors.
const failureReferences = new WeakMap();

export function platformFailureReference(error) {
  return failureReferences.get(error) ?? null;
}

async function responseError(response) {
  const contentType = response.headers.get('content-type') || '';
  if (!JSON_CONTENT_TYPE.test(contentType)) {
    return new ApiSecurityError(`HTTP_${response.status}`);
  }
  const payload = await parseJsonResponse(response);
  const serverCode = payload
    && typeof payload === 'object'
    && !Array.isArray(payload)
    && payload.error
    && typeof payload.error === 'object'
    && !Array.isArray(payload.error)
    && typeof payload.error.code === 'string'
    && SERVER_ERROR_CODE.test(payload.error.code)
    ? payload.error.code
    : null;
  const errorKeys = payload?.error && typeof payload.error === 'object' && !Array.isArray(payload.error)
    ? Object.keys(payload.error).sort()
    : [];
  const currentRevision = response.status === 409
    && serverCode === TENANT_SETTINGS_REVISION_CONFLICT
    && payload
    && typeof payload === 'object'
    && !Array.isArray(payload)
    && Object.keys(payload).length === 1
    && errorKeys.length === TENANT_SETTINGS_CONFLICT_KEYS.length
    && errorKeys.every((key, index) => key === TENANT_SETTINGS_CONFLICT_KEYS[index])
    && typeof payload.error.requestId === 'string'
    && SERVER_REQUEST_ID.test(payload.error.requestId)
    && Number.isSafeInteger(payload.error.currentRevision)
    && payload.error.currentRevision > 0
    ? payload.error.currentRevision
    : null;
  const failure = new ApiSecurityError(`HTTP_${response.status}`, { serverCode, currentRevision });
  if ((response.status === 503 && serverCode === 'PLATFORM_RECOVERY_EXECUTION_UNAVAILABLE'
    || response.status === 500 && serverCode === 'PLATFORM_INTERNAL_ERROR')
    && Object.keys(payload).length === 1 && errorKeys.join(',') === 'code,requestId'
    && typeof payload.error.requestId === 'string' && payload.error.requestId.length === 36
    && payload.error.requestId[14] === '4' && SERVER_REQUEST_ID.test(payload.error.requestId)) {
    failureReferences.set(failure, payload.error.requestId);
  }
  return failure;
}

// Shared bounded JSON/error decoding for deliberate fixed-endpoint transports.
// This grants no request, destination, CSRF exemption or retry authority.
export async function readApiJsonResponse(response) {
  if (!response.ok) throw await responseError(response);
  return parseJsonResponse(response);
}

export function createApiClient({
  baseUrl = '/api/',
  origin = globalThis.location?.origin,
  fetchImpl = globalThis.fetch,
  csrfTokenProvider,
  onResponseError = () => {},
} = {}) {
  if (typeof fetchImpl !== 'function') throw new ApiSecurityError('FETCH_UNAVAILABLE');
  if (typeof onResponseError !== 'function') throw new ApiSecurityError('API_RESPONSE_ERROR_OBSERVER_INVALID');
  const base = normalizeBaseUrl(baseUrl, origin);
  async function rejectResponse(response) {
    const error = await responseError(response);
    onResponseError(error);
    throw error;
  }

  return Object.freeze({
    async createDemoCatalogueImage(ownerKind, ownerId, file, { signal } = {}) {
      if (!['catering-item', 'catering-package'].includes(ownerKind)
        || typeof ownerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(ownerId)
        || !file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
        || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 2_097_152) {
        throw new ApiSecurityError('DEMO_MEDIA_INPUT_INVALID');
      }
      const response = await fetchImpl(endpointUrl(base, `v1/demo/media/${ownerKind}/${ownerId}`), {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Content-Type': file.type,
          ...csrfHeader('POST', csrfTokenProvider) },
        ...(signal === undefined ? {} : { signal: normalizedSignal(signal) }),
        body: file,
      });
      if (!response.ok) return rejectResponse(response);
      return parseJsonResponse(response);
    },
    async removeDemoCatalogueImage(assetId, { signal } = {}) {
      if (typeof assetId !== 'string' || !/^[0-9a-f-]{36}$/i.test(assetId)) {
        throw new ApiSecurityError('DEMO_MEDIA_INPUT_INVALID');
      }
      const response = await fetchImpl(endpointUrl(base, `v1/demo/media/${assetId}`), {
        method: 'DELETE', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { ...csrfHeader('DELETE', csrfTokenProvider) },
        ...(signal === undefined ? {} : { signal: normalizedSignal(signal) }),
      });
      if (!response.ok) return rejectResponse(response);
      return null;
    },
    async replaceDemoCatalogueImage(assetId, file, { signal } = {}) {
      if (typeof assetId !== 'string' || !/^[0-9a-f-]{36}$/i.test(assetId)
        || !file || file.type !== 'image/webp'
        || !Number.isSafeInteger(file.size) || file.size < 32 || file.size > 2_097_152) {
        throw new ApiSecurityError('DEMO_MEDIA_INPUT_INVALID');
      }
      const response = await fetchImpl(endpointUrl(base, `v1/demo/media/${assetId}`), {
        method: 'PUT', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Content-Type': 'image/webp',
          ...csrfHeader('PUT', csrfTokenProvider) },
        ...(signal === undefined ? {} : { signal: normalizedSignal(signal) }),
        body: file,
      });
      if (!response.ok) return rejectResponse(response);
      return parseJsonResponse(response);
    },
    async uploadRoomImage(path, file, { signal } = {}) {
      if (!/^v1\/tenant\/rooms\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/media$/.test(path)
        || !file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)
        || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 2 * 1024 * 1024) {
        throw new ApiSecurityError('ROOM_MEDIA_INPUT_INVALID');
      }
      const response = await fetchImpl(endpointUrl(base, path), {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Content-Type': file.type,
          ...csrfHeader('POST', csrfTokenProvider) },
        ...(signal === undefined ? {} : { signal: normalizedSignal(signal) }),
        body: file,
      });
      if (!response.ok) return rejectResponse(response);
      return parseJsonResponse(response);
    },
    async request(path, { method = 'GET', body, signal, idempotencyKey, ifMatchVersion } = {}) {
      const normalized = normalizedMethod(method);
      const url = endpointUrl(base, path);
      const serialized = serializeBody(body);
      const abortSignal = normalizedSignal(signal);
      const response = await fetchImpl(url, {
        method: normalized,
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/json',
          ...(serialized === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...csrfHeader(normalized, csrfTokenProvider),
          ...idempotencyHeader(normalized, idempotencyKey),
          ...versionPreconditionHeader(normalized, ifMatchVersion),
        },
        ...(abortSignal === undefined ? {} : { signal: abortSignal }),
        ...(serialized === undefined ? {} : { body: serialized }),
      });
      if (!response.ok) return rejectResponse(response);
      return parseJsonResponse(response);
    },
  });
}
