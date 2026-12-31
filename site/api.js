const HOSTED_DIRECT_FILE_PATH = '/web/direct-files/';

export class ApiError extends Error {
  constructor(message, { code = 'request_failed', status = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export function resolveApiBase(
  raw = typeof window !== 'undefined' ? window.__API_BASE__ : '',
  loc = typeof location !== 'undefined' ? location : null,
) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value.startsWith('__PORT_')) return value.replace(/\/+$/, '');

  // Local servers serve the site and API from the same origin, regardless of
  // the hostname or address used to open them. Hosted previews keep the
  // helper proxy beside the direct-files path.
  const port = value.match(/^__PORT_(\d+)__$/)?.[1];
  if (port && loc && (loc.pathname || '').includes(HOSTED_DIRECT_FILE_PATH)) {
    return 'port/' + port;
  }
  return '';
}

let API_BASE = resolveApiBase();

async function request(path, { method = 'GET', body = null, timeoutMs = 20000 } = {}) {
  if (API_BASE === '__UNCONFIGURED__') {
    throw new ApiError('DeSiTel is not connected to its backend. Reload the page or reopen the preview.', { code: 'api_unconfigured' });
  }
  const options = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  };
  if (body !== null) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  options.signal = controller.signal;
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, options);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ApiError('DeSiTel’s backend took too long to answer. Check the connection and reload.', { code: 'timeout', status: 0 });
    }
    throw new ApiError('DeSiTel’s backend could not be reached. Check the connection and try again.', { code: 'network_error' });
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data || data.ok === false) {
    throw new ApiError(data?.message || `DeSiTel’s backend answered with status ${response.status}.`, {
      code: data?.error || 'request_failed',
      status: response.status,
    });
  }
  return data;
}

export function fetchChannelPage(handle, before = null) {
  const query = before ? `?before=${encodeURIComponent(before)}` : '';
  return request(`/api/channel/${encodeURIComponent(handle)}${query}`);
}

export function fetchForwardCredit(handle, messageId) {
  return request(`/api/forward/${encodeURIComponent(handle)}/${encodeURIComponent(messageId)}`);
}

export function loadAppState() {
  return request('/api/state', { timeoutMs: 3500 });
}

export function saveAppState(state) {
  return request('/api/state', { method: 'PUT', body: { state }, timeoutMs: 10000 });
}

export function clearAppState() {
  return request('/api/state', { method: 'DELETE', timeoutMs: 6000 });
}

export function healthCheck() {
  return request('/api/health');
}
