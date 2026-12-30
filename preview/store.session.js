function makeSessionAdapter() {
  return {
    kind: 'session',
    label: 'Preview session only',
    description: 'This embedded preview keeps your lists, posts and archive marks only while this tab stays open. Use Backup for a copy; run Trawl locally to keep data in your browser.',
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
        // The in-memory state still works for this run.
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

function makeMemoryAdapter() {
  let value = null;
  return {
    kind: 'memory',
    label: 'Preview memory only',
    description: 'This embedded preview keeps your lists and posts in memory for the current page. Use Backup for a copy, or run Trawl locally to keep data in your browser.',
    persistent: false,
    read: () => value,
    write: (json) => { value = json; },
    clear: () => { value = null; },
  };
}

export async function initPersistence() {
  adapter = makeSessionAdapter();
  if (!adapter.read()) {
    try {
      window.name = NAME_PREFIX + 'probe';
      const works = window.name.startsWith(NAME_PREFIX);
      window.name = '';
      if (!works) adapter = makeMemoryAdapter();
    } catch {
      adapter = makeMemoryAdapter();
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
    return { kind: 'memory', label: 'Preview memory only', description: '', persistent: false };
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
      // Keep the live state in memory for this page.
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
  // Used only by the data-restore flow in the preview build.
  try {
    return window.name && window.name.startsWith(NAME_PREFIX) ? window.name.slice(NAME_PREFIX.length) : null;
  } catch {
    return null;
  }
}
