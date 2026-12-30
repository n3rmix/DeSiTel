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
  const local = LOCAL_HOSTS.has(location.hostname) || location.protocol === 'file:';
  if (unresolved && !local) {
    throw new ApiError('The fetch helper is not connected to this deployment. Reload the page or reopen the preview.', { code: 'api_unconfigured' });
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

async function request(path) {
  if (API_BASE === '__UNCONFIGURED__') {
    throw new ApiError('The fetch helper is not connected. Reload the page or reopen the preview.', { code: 'api_unconfigured' });
  }
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('The fetch helper could not be reached. Check your connection and try again.', { code: 'network_error' });
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || !body || body.ok === false) {
    throw new ApiError(body?.message || `The fetch helper answered with status ${response.status}.`, {
      code: body?.error || 'request_failed',
      status: response.status,
    });
  }
  return body;
}

export function fetchChannelPage(handle, before = null) {
  const query = before ? `?before=${encodeURIComponent(before)}` : '';
  return request(`/api/channel/${encodeURIComponent(handle)}${query}`);
}

export function fetchForwardCredit(handle, messageId) {
  return request(`/api/forward/${encodeURIComponent(handle)}/${encodeURIComponent(messageId)}`);
}

export function healthCheck() {
  return request('/api/health');
}
