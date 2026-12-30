const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '']);

export class ApiError extends Error {
  constructor(message, { code = 'request_failed', status = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

function resolveApiBase() {
  const raw = typeof window !== 'undefined' ? window.__API_BASE__ : '';
  const unresolved = typeof raw === 'string' && raw.startsWith('__PORT_');
  const local = typeof location === 'undefined' || LOCAL_HOSTS.has(location.hostname) || location.protocol === 'file:';
  if (unresolved && !local) {
    throw new ApiError('DeSiTel is not connected to its backend yet. Reload the page or reopen the preview.', { code: 'api_unconfigured' });
  }
  if (unresolved) return '';
  return String(raw || '').replace(/\/+$/, '');
}

let API_BASE = '';
try {
  API_BASE = resolveApiBase();
} catch {
  API_BASE = '__UNCONFIGURED__';
}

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
