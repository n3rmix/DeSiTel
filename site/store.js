import { loadAppState, saveAppState, clearAppState } from './api.js?v=11';
import { normalizeState } from './schema.js?v=11';

export { STARTER_CHANNELS, freshState, normalizeState } from './schema.js?v=11';

const BACKEND_INFO = {
  kind: 'backend',
  label: 'Saved to backend',
  description: 'Feeds, categories, posts and archive marks are saved on this DeSiTel backend. Any tab or browser pointed at this app sees the same workspace.',
  persistent: true,
};

let adapter = null;
let saveChain = Promise.resolve();
let lastWriteError = null;
let writesDisabled = false;

function unavailableInfo(error) {
  return {
    kind: 'backend-unavailable',
    label: 'Backend not saving',
    description: error?.message
      ? `${error.message} Changes stay in this tab until the backend is reachable again.`
      : 'DeSiTel cannot reach its backend, so changes stay in this tab only.',
    persistent: false,
  };
}

function backendAdapter() {
  return {
    kind: 'backend',
    async read() {
      const response = await loadAppState();
      if (!response.state) return null;
      const normalized = normalizeState(response.state);
      return normalized ? JSON.stringify(normalized) : null;
    },
    async write(json) {
      const state = JSON.parse(json);
      await saveAppState(state);
    },
    async clear() {
      await clearAppState();
    },
  };
}

export async function initPersistence() {
  lastWriteError = null;
  writesDisabled = false;
  adapter = backendAdapter();
  try {
    const raw = await adapter.read();
    return { raw, info: publicInfo() };
  } catch (error) {
    lastWriteError = error;
    // Do not risk overwriting an existing saved workspace after a failed read.
    // The page stays usable in memory and can reconnect on the next reload.
    writesDisabled = true;
    return { raw: null, info: publicInfo() };
  }
}

export function publicInfo() {
  if (lastWriteError) return unavailableInfo(lastWriteError);
  return { ...BACKEND_INFO };
}

export async function saveState(state) {
  const json = JSON.stringify(state);
  saveChain = saveChain.catch(() => {}).then(async () => {
    if (writesDisabled) return publicInfo();
    if (!adapter) adapter = backendAdapter();
    try {
      await adapter.write(json);
      lastWriteError = null;
    } catch (error) {
      lastWriteError = error;
    }
    return publicInfo();
  });
  return saveChain;
}

export async function clearStoredState() {
  saveChain = saveChain.catch(() => {}).then(async () => {
    if (!adapter) return;
    try {
      await adapter.clear();
      lastWriteError = null;
    } catch (error) {
      lastWriteError = error;
    }
  });
  await saveChain;
}
