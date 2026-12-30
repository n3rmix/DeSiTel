const DB_NAME = 'trawl-local';
const DB_STORE = 'kv';
const DB_KEY = 'state';
const LS_KEY = 'trawl_state_v1';
const NAME_PREFIX = '__TRAWL_LOCAL_STATE_V1__';
const ALLOWED_VIEWS = ['feed', 'trending', 'popular', 'random', 'spotlight', 'search', 'suggested'];
const ALLOWED_LOOKBACKS = [1, 3, 7, 30, 0];
const RESERVED_HANDLES = new Set(['joinchat', 'addstickers', 'proxy', 'socks', 'share', 'iv', 'login', 'confirmphone']);

export const STARTER_CHANNELS = [
  'spiegelonline',
  'tagesschau',
  'verge',
  'redpacketsecurity',
  'netblocks',
  'vxunderground',
  'kurdishfrontnews',
];

let adapter = null;
let saveChain = Promise.resolve();

export function freshState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    lists: [{
      id: 'starter',
      name: 'Signal desk',
      channels: [...STARTER_CHANNELS],
      starter: true,
      createdAt: now,
    }],
    activeListId: 'starter',
    posts: {},
    channels: {},
    archived: {},
    ui: {
      view: 'feed',
      lookback: 3,
      searchQuery: '',
      searchScope: 'list',
      randomSeed: 48291,
      lastFetch: null,
    },
  };
}

function cleanChannels(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const handle = String(item || '').trim().replace(/^@/, '').toLowerCase();
    if (/^[a-z0-9_]{3,64}$/.test(handle) && !RESERVED_HANDLES.has(handle) && !seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return out;
}

export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.lists) || raw.lists.length === 0) return null;

  const seenIds = new Set();
  const lists = [];
  for (const source of raw.lists) {
    if (!source || typeof source !== 'object') continue;
    let id = String(source.id || '').trim() || `l_${lists.length + 1}`;
    while (seenIds.has(id)) id = `${id}_${lists.length + 1}`;
    seenIds.add(id);
    const name = String(source.name || 'Untitled list').trim().slice(0, 44) || 'Untitled list';
    lists.push({
      id,
      name,
      channels: cleanChannels(source.channels),
      starter: Boolean(source.starter),
      createdAt: source.createdAt || new Date().toISOString(),
    });
  }
  if (!lists.length) return null;

  const activeListId = lists.some((list) => list.id === raw.activeListId) ? raw.activeListId : lists[0].id;
  const posts = {};
  if (raw.posts && typeof raw.posts === 'object' && !Array.isArray(raw.posts)) {
    for (const [id, post] of Object.entries(raw.posts)) {
      if (post && typeof post === 'object' && post.id && post.channel && post.messageId) {
        posts[id] = post;
      }
    }
  }
  const channels = {};
  if (raw.channels && typeof raw.channels === 'object' && !Array.isArray(raw.channels)) {
    for (const [key, meta] of Object.entries(raw.channels)) {
      if (!meta || typeof meta !== 'object') continue;
      const lower = String(meta.usernameLower || key).toLowerCase();
      if (/^[a-z0-9_]{3,64}$/.test(lower)) channels[lower] = { ...meta, usernameLower: lower };
    }
  }
  const archived = {};
  if (raw.archived && typeof raw.archived === 'object' && !Array.isArray(raw.archived)) {
    for (const [id, at] of Object.entries(raw.archived)) {
      if (typeof at === 'string' && at) archived[id] = at;
    }
  }

  const ui = raw.ui && typeof raw.ui === 'object' ? raw.ui : {};
  const lookback = Number(ui.lookback);
  let lastFetch = null;
  const rawFetch = ui.lastFetch && typeof ui.lastFetch === 'object' ? ui.lastFetch : null;
  if (rawFetch && typeof rawFetch.at === 'string' && Number.isFinite(Date.parse(rawFetch.at))) {
    const errors = Array.isArray(rawFetch.errors)
      ? rawFetch.errors.filter((item) => item && typeof item.channel === 'string').map((item) => ({
        channel: String(item.channel), message: String(item.message || ''),
      }))
      : [];
    const truncated = Array.isArray(rawFetch.truncated)
      ? rawFetch.truncated.filter((item) => item && typeof item.channel === 'string').map((item) => ({
        channel: String(item.channel), pages: Number.isFinite(Number(item.pages)) ? Number(item.pages) : 0,
      }))
      : [];
    lastFetch = {
      at: rawFetch.at,
      listId: typeof rawFetch.listId === 'string' ? rawFetch.listId : null,
      channelCount: Number.isFinite(Number(rawFetch.channelCount)) ? Number(rawFetch.channelCount) : 0,
      newCount: Number.isFinite(Number(rawFetch.newCount)) ? Number(rawFetch.newCount) : 0,
      errors,
      truncated,
    };
  }
  return {
    version: 1,
    lists,
    activeListId,
    posts,
    channels,
    archived,
    ui: {
      view: ALLOWED_VIEWS.includes(ui.view) ? ui.view : 'feed',
      lookback: ALLOWED_LOOKBACKS.includes(lookback) ? lookback : 3,
      searchQuery: typeof ui.searchQuery === 'string' ? ui.searchQuery.slice(0, 200) : '',
      searchScope: ui.searchScope === 'all' ? 'all' : 'list',
      randomSeed: Number.isFinite(Number(ui.randomSeed)) ? Number(ui.randomSeed) >>> 0 : 48291,
      lastFetch,
    },
  };
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    let request;
    try {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
      request = window.indexedDB.open(DB_NAME, 1);
    } catch (error) {
      return reject(error);
    }
    timer = setTimeout(() => finish(reject, new Error('IndexedDB probe timed out')), 1600);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    request.onerror = () => finish(reject, request.error || new Error('IndexedDB blocked'));
    request.onblocked = () => finish(reject, new Error('IndexedDB blocked'));
    request.onsuccess = () => finish(resolve, request.result);
  });
}

function idbGet(db) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(DB_STORE, 'readonly');
      const request = tx.objectStore(DB_STORE).get(DB_KEY);
      request.onerror = () => reject(request.error || new Error('IndexedDB read failed'));
      request.onsuccess = () => resolve(request.result ?? null);
    } catch (error) {
      reject(error);
    }
  });
}

function idbSet(db, value) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
      tx.objectStore(DB_STORE).put(value, DB_KEY);
    } catch (error) {
      reject(error);
    }
  });
}

function idbClear(db) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB clear failed'));
      tx.objectStore(DB_STORE).delete(DB_KEY);
    } catch (error) {
      reject(error);
    }
  });
}

function makeSessionAdapter() {
  return {
    kind: 'session',
    label: 'Preview session only',
    description: 'This embedded preview blocks persistent browser storage. Your lists and posts last while this tab stays open; use Backup to keep a copy.',
    persistent: false,
    read() {
      try {
        return window.name && window.name.startsWith(NAME_PREFIX) ? window.name.slice(NAME_PREFIX.length) : null;
      } catch {
        return null;
      }
    },
    write(json) {
      try {
        window.name = NAME_PREFIX + json;
      } catch {
        // Memory still holds the live state.
      }
    },
    clear() {
      try {
        if (window.name && window.name.startsWith(NAME_PREFIX)) window.name = '';
      } catch {
        // Nothing else to clear.
      }
    },
  };
}

const memoryAdapter = () => {
  let value = null;
  return {
    kind: 'memory',
    label: 'Not saved after closing',
    description: 'This browser refuses local storage. Your data stays in memory for this session; use Backup to keep a copy.',
    persistent: false,
    read: () => value,
    write: (json) => { value = json; },
    clear: () => { value = null; },
  };
};

function makeLocalStorageAdapter() {
  window.localStorage.setItem('__trawl_probe__', '1');
  window.localStorage.removeItem('__trawl_probe__');
  return {
    kind: 'localstorage',
    label: 'Saved in this browser',
    description: 'Lists, posts and archive marks are saved on this device in browser storage. Nothing is sent to an account or server.',
    persistent: true,
    read() {
      return window.localStorage.getItem(LS_KEY);
    },
    write(json) {
      window.localStorage.setItem(LS_KEY, json);
    },
    clear() {
      window.localStorage.removeItem(LS_KEY);
    },
  };
}

export async function initPersistence() {
  let db = null;
  try {
    db = await openDatabase();
    const raw = await idbGet(db);
    adapter = {
      kind: 'indexeddb',
      label: 'Saved in this browser',
      description: 'Lists, posts and archive marks are saved on this device in IndexedDB. Nothing is sent to an account or server.',
      persistent: true,
      read: () => idbGet(db).then((value) => value ?? null),
      write: (json) => idbSet(db, json),
      clear: () => idbClear(db),
    };
    return { raw, info: publicInfo() };
  } catch {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  try {
    adapter = makeLocalStorageAdapter();
  } catch {
    adapter = makeSessionAdapter();
    if (!adapter.read()) {
      // window.name may also be unavailable; a memory adapter is the final fallback.
      try {
        window.name = NAME_PREFIX + 'probe';
        const works = window.name.startsWith(NAME_PREFIX);
        window.name = '';
        if (!works) adapter = memoryAdapter();
      } catch {
        adapter = memoryAdapter();
      }
    }
  }

  let raw = null;
  try {
    raw = await adapter.read();
    if (raw && typeof raw !== 'string') raw = JSON.stringify(raw);
  } catch {
    raw = null;
  }
  return { raw, info: publicInfo() };
}

export function publicInfo() {
  if (!adapter) {
    return { kind: 'memory', label: 'Not saved after closing', description: '', persistent: false };
  }
  return {
    kind: adapter.kind,
    label: adapter.label,
    description: adapter.description,
    persistent: adapter.persistent,
  };
}

export async function saveState(state) {
  const json = JSON.stringify(state);
  saveChain = saveChain.catch(() => {}).then(async () => {
    if (!adapter) return publicInfo();
    try {
      await adapter.write(json);
    } catch {
      // A quota error or revoked IndexedDB: fall back to a session copy so the
      // current run continues to work instead of pretending the save succeeded.
      if (adapter.kind === 'indexeddb') {
        try { adapter = makeLocalStorageAdapter(); } catch { adapter = makeSessionAdapter(); }
      } else if (adapter.kind === 'localstorage') {
        adapter = makeSessionAdapter();
      }
      try { await adapter.write(json); } catch { /* keep going in memory */ }
    }
    return publicInfo();
  });
  return saveChain;
}

export async function clearStoredState() {
  saveChain = saveChain.catch(() => {}).then(async () => {
    if (!adapter) return;
    try { await adapter.clear(); } catch { /* ignore */ }
  });
  await saveChain;
}

export function readSessionSnapshot() {
  // Used only by the data-restore flow when the browser's persistent storage is blocked.
  try {
    return window.name && window.name.startsWith(NAME_PREFIX) ? window.name.slice(NAME_PREFIX.length) : null;
  } catch {
    return null;
  }
}
