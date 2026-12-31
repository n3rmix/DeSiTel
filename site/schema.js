const ALLOWED_VIEWS = ['feed', 'trending', 'popular', 'random', 'spotlight', 'search', 'suggested'];
const ALLOWED_LOOKBACKS = [1, 3, 7, 30, 0];
const RESERVED_HANDLES = new Set(['joinchat', 'addstickers', 'proxy', 'socks', 'share', 'iv', 'login', 'confirmphone']);

const MAX_CATEGORY_LENGTH = 32;

export const STARTER_CHANNELS = [
  'spiegelonline',
  'tagesschau',
  'verge',
  'redpacketsecurity',
  'netblocks',
  'vxunderground',
  'kurdishfrontnews',
];


export function freshState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    lists: [{
      id: 'starter',
      name: 'Signal desk',
      category: 'General',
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

function cleanCategory(input) {
  const value = typeof input === 'string'
    ? input.trim().replace(/\s+/g, ' ').slice(0, MAX_CATEGORY_LENGTH).trim()
    : '';
  return value || 'General';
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
    const category = cleanCategory(source.category);
    lists.push({
      id,
      name,
      category,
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
