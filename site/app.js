import {
  initPersistence, publicInfo, freshState, normalizeState, saveState, clearStoredState, STARTER_CHANNELS,
} from './store.js?v=11';
import { fetchChannelPage, fetchForwardCredit } from './api.js?v=11';
import * as U from './utils.js?v=11';
import * as I from './insights.js?v=11';
import { icon, VIEW_ICONS, VIEW_LABELS } from './icons.js?v=11';
import { toCsv, downloadTextFile } from './csv.js?v=11';

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modalRoot');
const toastRoot = document.getElementById('toastRoot');

const VIEWS = ['feed', 'trending', 'popular', 'random', 'spotlight', 'search', 'suggested'];
const LOOKBACKS = [
  { value: 1, label: 'Last 24 hours' },
  { value: 3, label: 'Last 3 days' },
  { value: 7, label: 'Last 7 days' },
  { value: 30, label: 'Last 30 days' },
  { value: 0, label: 'Everything available' },
];
const PAGE_CAPS = { 1: 10, 3: 20, 7: 24, 30: 24, 0: 24 };
const MAX_PAGE_CAP = Math.max(...Object.values(PAGE_CAPS));
const MAX_LOOKBACK_LABEL = `${MAX_PAGE_CAP} pages (up to ${MAX_PAGE_CAP * 20} posts) per channel`;
function pageCapFor(lookback) {
  return PAGE_CAPS[lookback] ?? MAX_PAGE_CAP;
}
const POPULAR_LIMIT = 24;
const RANDOM_LIMIT = 18;
const ENRICH_BATCH = 36;
const FETCH_CONCURRENCY = 3;
const ENRICH_CONCURRENCY = 6;
const STORAGE_BACKUP_MAX_BYTES = 12 * 1024 * 1024;
const CATEGORY_MAX_LENGTH = 32;
const DEFAULT_CATEGORIES = ['Geopolitics', 'Cybersecurity', 'Technology', 'OSINT', 'World news', 'General'];

let state = null;
let storageInfo = null;
let saveTimer = null;
let runtime = blankRuntime();

function blankRuntime() {
  return {
    fetching: false,
    fetchState: null,
    formErrors: [],
    sidebarOpen: false,
    suggestion: { enriching: false, total: 0, done: 0, failed: 0, capped: false },
    modal: null,
    lastFocus: null,
    clearConfirm: false,
    clearTimer: null,
    listModalMode: null,
    deleteArmed: false,
    deleteTimer: null,
  };
}

/* ------------------------------------------------------------------ */
/* Start-up and persistence                                            */
/* ------------------------------------------------------------------ */

function renderBootFailure() {
  appEl.innerHTML = `<div class="boot-splash is-error" role="alert">
    <span class="boot-word">DESITEL</span>
    <span class="boot-copy">DeSiTel could not open the reading desk. Reload to try again.</span>
    <button class="boot-reload" type="button" id="bootReload">Reload DeSiTel</button>
  </div>`;
  document.getElementById('bootReload')?.addEventListener('click', () => location.reload());
}

async function boot() {
  let init = null;
  try {
    init = await initPersistence();
    storageInfo = init.info;
    let parsed = null;
    if (init.raw) {
      try { parsed = JSON.parse(init.raw); } catch { parsed = null; }
    }
    state = normalizeState(parsed) || freshState();
  } catch (error) {
    console.error('DeSiTel failed to start', error);
    storageInfo = { kind: 'memory', label: 'Not saved', description: 'DeSiTel could not load its saved workspace. Reload to try again.', persistent: false };
    state = freshState();
  }

  // Draw the app before any save attempt. A slow or blocked write must never
  // hold the reader on the boot splash.
  try {
    bindEvents();
    runtime = blankRuntime();
    renderApp();
  } catch (error) {
    console.error('DeSiTel failed to render', error);
    renderBootFailure();
    return;
  }

  // A healthy backend with no saved workspace yet gets the starter feed.
  // If the initial read failed, writes stay disabled until reload so a fresh
  // fallback state cannot overwrite an existing saved workspace.
  if (init?.info?.persistent && !init.raw) {
    saveState(state).then(updateStorageInfo).catch(() => {});
  }
}

function updateStorageInfo(info) {
  if (!info) return;
  const changed = !storageInfo || info.kind !== storageInfo.kind || info.label !== storageInfo.label;
  storageInfo = info;
  if (changed) refreshStorageBadges();
}

function refreshStorageBadges() {
  for (const el of document.querySelectorAll('[data-storage-label]')) {
    el.textContent = storageInfo.label;
  }
  for (const el of document.querySelectorAll('[data-storage-pill]')) {
    el.classList.toggle('is-warn', !storageInfo.persistent);
    el.title = storageInfo.description || storageInfo.label;
    el.setAttribute('aria-label', `Your data: ${storageInfo.label}. ${storageInfo.description || ''}`);
  }
}

function persistSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    updateStorageInfo(await saveState(state));
  }, 140);
}

async function persistNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const info = await saveState(state);
  updateStorageInfo(info);
  return info;
}

/* ------------------------------------------------------------------ */
/* Derived data                                                        */
/* ------------------------------------------------------------------ */

function getActiveList() {
  return state.lists.find((list) => list.id === state.activeListId) || state.lists[0];
}

function getListCategory(list = getActiveList()) {
  const category = typeof list?.category === 'string' ? list.category.trim() : '';
  return category || 'General';
}

function categoryKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function cleanCategoryValue(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, CATEGORY_MAX_LENGTH).trim() || 'General';
}

function canonicalCategory(raw) {
  const cleaned = cleanCategoryValue(raw);
  const existing = state.lists.find((item) => categoryKey(getListCategory(item)) === categoryKey(cleaned));
  return existing ? getListCategory(existing) : cleaned;
}

function groupListsByCategory() {
  const groups = new Map();
  for (const list of state.lists) {
    const label = getListCategory(list);
    const key = categoryKey(label);
    let group = groups.get(key);
    if (!group) {
      group = { key, label, lists: [] };
      groups.set(key, group);
    }
    group.lists.push(list);
  }
  return [...groups.values()];
}

function categorySuggestions(current = '') {
  const seen = new Set();
  const names = [];
  for (const value of [...DEFAULT_CATEGORIES, ...state.lists.map((item) => getListCategory(item)), current]) {
    const clean = cleanCategoryValue(value);
    const key = categoryKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(clean);
  }
  return names;
}

function categoryEyebrow(list, rest = '') {
  return `<span class="category-badge">${esc(getListCategory(list))}</span><span class="dot-sep">/</span> ${esc(list.name)}${rest ? ` <span class="dot-sep">·</span> ${rest}` : ''}`;
}

function getChannelMeta(handle) {
  const lower = String(handle || '').toLowerCase();
  return state.channels[lower] || {
    username: handle,
    usernameLower: lower,
    title: `@${handle}`,
    avatar: null,
    subscribers: null,
    subscriberLabel: null,
    sourceUrl: `https://t.me/s/${handle}`,
  };
}

function getListPosts(list = getActiveList()) {
  const set = new Set(list.channels.map((channel) => channel.toLowerCase()));
  return Object.values(state.posts).filter((post) => set.has(String(post.channel).toLowerCase()));
}

function getAllLoadedPosts() {
  const inAnyList = new Set(state.lists.flatMap((list) => list.channels));
  return Object.values(state.posts).filter((post) => inAnyList.has(String(post.channel).toLowerCase()));
}

const sortNewest = (posts) => [...posts].sort((a, b) => (U.parseDateValue(b.datetime) - U.parseDateValue(a.datetime)) || (b.messageId - a.messageId));
const sortOldest = (posts) => [...posts].sort((a, b) => (U.parseDateValue(a.datetime) - U.parseDateValue(b.datetime)) || (a.messageId - b.messageId));

function lastFetchFor(list = getActiveList()) {
  const last = state.ui.lastFetch;
  return last && last.listId === list.id ? last : null;
}

function isStarterUntouched(list) {
  return list.starter
    && list.channels.length === STARTER_CHANNELS.length
    && list.channels.every((channel, index) => channel === STARTER_CHANNELS[index]);
}

function channelPostCounts(posts) {
  const counts = new Map();
  for (const post of posts) {
    const channel = String(post.channel).toLowerCase();
    counts.set(channel, (counts.get(channel) || 0) + 1);
  }
  return counts;
}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

const esc = U.escapeHtml;
const attr = U.escapeHtml;

function pad2(number) {
  return String(number).padStart(2, '0');
}

function formatNumber(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
  return n.toFixed(digits).replace(/\.0$/, '');
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function absoluteDate(iso) {
  const date = U.parseDate(iso);
  if (!date) return 'Unknown date';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

/* ------------------------------------------------------------------ */
/* Post rendering                                                      */
/* ------------------------------------------------------------------ */

function sanitizePostHtml(post) {
  if (!post.textHtml) {
    return post.text ? esc(post.text).replace(/\n/g, '<br>') : '';
  }
  let doc;
  try {
    doc = new DOMParser().parseFromString(`<div id="root">${post.textHtml}</div>`, 'text/html');
  } catch {
    return esc(post.text || '');
  }
  const root = doc.getElementById('root');
  if (!root) return esc(post.text || '');
  const allowed = new Set(['A', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'CODE', 'PRE', 'BR', 'BLOCKQUOTE', 'SPAN']);
  const safeSchemes = new Set(['http:', 'https:', 'tg:', 'mailto:']);

  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return esc(node.nodeValue || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toUpperCase();
    if (tag === 'BR') return '<br>';
    const children = [...node.childNodes].map(walk).join('');
    if (!allowed.has(tag)) return children;
    if (tag === 'A') {
      let href = '';
      try {
        const url = new URL(node.getAttribute('href') || '', 'https://t.me');
        if (safeSchemes.has(url.protocol) && (url.protocol === 'tg:' || url.protocol === 'mailto:' || /(^|\.)t\.me$|telegram\.me$|telegram\.dog$/i.test(url.hostname) || /^https?:$/.test(url.protocol))) {
          href = url.protocol === 'http:' || url.protocol === 'https:' ? url.href : node.getAttribute('href');
        }
      } catch { href = ''; }
      if (!href) return children;
      return `<a href="${attr(href)}" target="_blank" rel="nofollow noopener noreferrer">${children}</a>`;
    }
    if (tag === 'SPAN') {
      const isSpoiler = node.classList.contains('spoiler');
      return isSpoiler
        ? `<span class="spoiler" role="button" tabindex="0" title="Click to reveal">${children}</span>`
        : children;
    }
    return `<${tag.toLowerCase()}>${children}</${tag.toLowerCase()}>`;
  };
  return [...root.childNodes].map(walk).join('');
}

function renderAvatar(channelLike, extraClass = '') {
  const meta = typeof channelLike === 'string' ? getChannelMeta(channelLike) : channelLike;
  const handle = String(meta.usernameLower || meta.username || '').toLowerCase();
  const avatar = U.safeHttpUrl(meta.avatar);
  const tone = U.toneFor(handle || meta.title || 'channel');
  return `<span class="avatar ${extraClass} tone-${tone}" aria-hidden="true"><span class="avatar-letter">${esc(U.initialFor(meta.title, handle))}</span>${avatar ? `<img src="${attr(avatar)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}</span>`;
}

function renderForwardStrip(post) {
  if (!post.isForwarded && !post.forwardedFrom?.name) return '';
  const name = I.forwardDisplay(post);
  return `<div class="forward-strip">${icon('forward', 14)}<span>Forwarded${name ? ` from <strong>${esc(name)}</strong>` : ''}</span></div>`;
}

function renderReplyStrip(post) {
  const reply = post.replyTo;
  if (!reply) return '';
  const href = U.safeHttpUrl(reply.url) || U.safeHttpUrl(post.url);
  const author = reply.author ? `Reply to ${esc(reply.author)}` : 'Replying to an earlier post';
  const snippet = reply.snippet ? `<span class="reply-snippet">“${esc(U.clampText(reply.snippet, 110))}”</span>` : '';
  return `<a class="reply-strip" href="${attr(href)}" target="_blank" rel="noopener noreferrer">${icon('reply', 14)}<span class="reply-copy"><strong>${author}</strong>${snippet}</span></a>`;
}

function renderMedia(post) {
  const photos = (post.photos || []).map(U.safeHttpUrl).filter(Boolean);
  const video = U.safeHttpUrl(post.videoThumb);
  const items = [];
  for (const url of photos) if (items.length < 4) items.push({ type: 'photo', url });
  if (video && items.length < 4) items.push({ type: 'video', url: video });
  if (!items.length) return '';
  const count = items.length;
  const body = items.map((item) => `
    <a class="media-item media-${item.type}" href="${attr(U.safeHttpUrl(post.url) || '#')}" target="_blank" rel="noopener noreferrer" aria-label="Open ${item.type} on Telegram">
      <img src="${attr(item.url)}" alt="${item.type === 'video' ? 'Video preview' : 'Photo'} from ${attr(getChannelMeta(post.channel).title || post.channel)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">
      ${item.type === 'video' ? `<span class="media-play" aria-hidden="true">${icon('play', 22)}</span><span class="media-tag">Video</span>` : ''}
    </a>`).join('');
  return `<div class="media-grid media-count-${count}">${body}</div>`;
}

function renderLinkPreview(post, hasMainMedia) {
  const preview = post.linkPreview;
  if (!preview || (!preview.title && !preview.image)) return '';
  const image = !hasMainMedia ? U.safeHttpUrl(preview.image) : '';
  const site = preview.site ? `<span class="lp-site">${esc(preview.site)}</span>` : '';
  const title = preview.title ? `<span class="lp-title">${esc(preview.title)}</span>` : '';
  const desc = preview.description ? `<span class="lp-desc">${esc(preview.description)}</span>` : '';
  return `<a class="link-preview ${image ? 'has-image' : 'no-image'}" href="${attr(U.safeHttpUrl(post.url) || '#')}" target="_blank" rel="noopener noreferrer">
    ${image ? `<span class="lp-media"><img src="${attr(image)}" alt="${attr(preview.title || preview.site || 'Link preview')}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>` : ''}
    <span class="lp-copy">${site}${title}${desc}</span>
  </a>`;
}

function renderPostCard(post, options = {}) {
  const meta = getChannelMeta(post.channel);
  const archivedAt = state.archived[post.id];
  const postUrl = U.safeHttpUrl(post.url) || U.telegramPostUrl(post.channel, post.messageId);
  const textHtml = sanitizePostHtml(post);
  const hasMainMedia = Boolean((post.photos && post.photos.length) || post.videoThumb);
  const forwarded = renderForwardStrip(post);
  const reply = renderReplyStrip(post);
  const rankHtml = options.rank ? `<div class="post-rank"><span class="rank-number">${pad2(options.rank)}</span><span class="rank-label">${esc(options.rankLabel || 'Most viewed')}</span></div>` : '';
  const copyHtml = options.copiesCount > 1 ? `<div class="copies-strip">${icon('copy', 14)}<span><strong>${plural(options.copiesCount, 'copy')} shown once.</strong>${options.copyChannels?.length ? ` Also found in ${options.copyChannels.map((channel) => `@${esc(channel)}`).join(', ')}.` : ''}</span></div>` : '';
  const pickHtml = options.pickLabel ? `<div class="pick-label">${icon('spotlight', 14)}<span>${esc(options.pickLabel)}</span></div>` : '';
  const header = options.hideHeader ? '' : `
    <header class="post-head">
      ${renderAvatar(meta)}
      <div class="post-ident">
        <span class="channel-name">${esc(meta.title || meta.username || post.channel)}</span>
        <span class="channel-handle">@${esc(meta.username || meta.usernameLower || post.channel)}</span>
      </div>
      <div class="post-meta">
        <span class="views-chip" title="${post.views == null ? 'Telegram did not show a view count for this post' : `View count on Telegram's public page when fetched`}">${icon('eye', 14)}${post.views == null ? 'Views n/a' : esc(U.compactNumber(post.views))}</span>
        <time datetime="${attr(post.datetime || '')}" title="${attr(U.formatFullDate(post.datetime))}">${options.absoluteTime ? esc(U.formatFullDate(post.datetime)) : esc(U.formatRelative(post.datetime))}</time>
      </div>
    </header>`;
  const timeForPick = `<time datetime="${attr(post.datetime || '')}" title="${attr(U.formatFullDate(post.datetime))}">${esc(U.formatRelative(post.datetime))}</time>`;
  const pickBlock = options.pickLabel ? `
    <header class="post-head spotlight-head">
      ${renderAvatar(meta)}
      <div class="post-ident">
        <span class="channel-name">${esc(meta.title || meta.username || post.channel)}</span>
        <span class="channel-handle">@${esc(meta.username || meta.usernameLower || post.channel)}${meta.subscriberLabel ? ` · ${esc(meta.subscriberLabel)}` : ''}</span>
      </div>
      <div class="post-meta">${timeForPick}</div>
    </header>` : header;

  return `
    <article class="post-card ${options.variant || ''} ${options.featured ? 'is-featured' : ''}" data-post-id="${attr(post.id)}">
      ${pickHtml}
      ${rankHtml}
      ${pickBlock}
      ${forwarded}
      ${reply}
      ${textHtml ? `<div class="post-text">${textHtml}</div>` : ''}
      ${renderMedia(post)}
      ${renderLinkPreview(post, hasMainMedia)}
      ${copyHtml}
      <footer class="post-foot">
        <a class="post-action" href="${attr(postUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 15)}<span>Open</span></a>
        <button class="post-action" type="button" data-action="copy-link" data-url="${attr(postUrl)}">${icon('copy', 15)}<span>Copy link</span></button>
        <span class="foot-spacer"></span>
        <a class="post-action archive-btn ${archivedAt ? 'is-archived' : ''}" data-action="archive-post" data-post-id="${attr(post.id)}" href="${attr(U.archiveUrl(postUrl))}" target="_blank" rel="noopener noreferrer" title="Open archive.ph and submit this post in a new tab. Archive.ph may ask for a quick check.">${icon(archivedAt ? 'check' : 'archive', 15)}<span>${archivedAt ? 'Archive opened' : 'Archive'}</span></a>
      </footer>
    </article>`;
}

function renderEmptyState({ iconName = 'feed', title, body, action = '' }) {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName, 28)}</div>
    <h2>${esc(title)}</h2>
    <p>${body}</p>
    ${action ? `<div class="empty-action">${action}</div>` : ''}
  </div>`;
}

function fetchCta(label = 'Go to the fetch panel') {
  return `<button class="btn btn-primary" type="button" data-action="go-fetch">${icon('refresh', 16)}${esc(label)}</button>`;
}

/* ------------------------------------------------------------------ */
/* Page header                                                         */
/* ------------------------------------------------------------------ */

function exportButton() {
  return `<button class="btn btn-secondary" type="button" data-action="export">${icon('download', 16)}<span>Export CSV</span></button>`;
}

function pageHead({ eyebrow, title, sub, actions = '' }) {
  return `<header class="page-head">
    <div class="page-head-copy">
      <div class="eyebrow">${eyebrow}</div>
      <h1>${esc(title)}</h1>
      <p class="page-sub">${sub}</p>
    </div>
    <div class="page-actions">${actions}</div>
  </header>`;
}

/* ------------------------------------------------------------------ */
/* Fetch panel and Feed                                                */
/* ------------------------------------------------------------------ */

function activeFetchEntries(fetchState) {
  return fetchState?.active instanceof Map ? [...fetchState.active.entries()] : [];
}

function pageProgressLabel(entry) {
  if (!entry?.pages) return 'Starting page 1';
  return `Page ${Math.min(entry.pages, entry.maxPages)} of ${entry.maxPages}`;
}

function channelProgressPercent(entry) {
  if (!entry?.maxPages || !entry.pages) return 0;
  return Math.min(100, Math.round((Math.min(entry.pages, entry.maxPages) / entry.maxPages) * 100));
}

function progressPercent(fetchState) {
  if (!fetchState || !fetchState.total) return 4;
  const partial = activeFetchEntries(fetchState).reduce((sum, [, entry]) => sum + (channelProgressPercent(entry) / 100), 0);
  return Math.max(4, Math.min(100, Math.round(((fetchState.done + partial) / fetchState.total) * 100)));
}

function progressText(fetchState) {
  if (!fetchState || !fetchState.total) return 'Starting fetch';
  const active = activeFetchEntries(fetchState);
  if (active.length === 1) return `Reading @${active[0][0]} · ${fetchState.done} of ${fetchState.total} done`;
  if (active.length > 1) return `Reading ${active.length} channels · ${fetchState.done} of ${fetchState.total} done`;
  return fetchState.done ? `${fetchState.done} of ${fetchState.total} channels done` : 'Starting fetch';
}

function renderActiveFetchProgress(fetchState) {
  const active = activeFetchEntries(fetchState);
  return `<div class="fetch-active" id="fetchProgressActive" ${active.length ? '' : 'hidden'}>${active.map(([handle, entry]) => `<div class="fetch-channel-progress" data-fetch-channel="${attr(String(handle).toLowerCase())}">
      <div class="fetch-channel-head"><span class="fetch-channel-name">@${esc(handle)}</span><span class="fetch-channel-meta">${esc(pageProgressLabel(entry))}</span></div>
      <div class="fetch-channel-track" aria-hidden="true"><span style="width:${channelProgressPercent(entry)}%"></span></div>
    </div>`).join('')}</div>`;
}

function syncFetchProgressRows(fetchState) {
  const wrap = document.getElementById('fetchProgressActive');
  if (!wrap) return;
  const active = activeFetchEntries(fetchState);
  wrap.hidden = active.length === 0;
  if (!active.length) {
    wrap.replaceChildren();
    return;
  }
  const seen = new Set();
  for (const [handle, entry] of active) {
    const key = String(handle).toLowerCase();
    seen.add(key);
    let row = [...wrap.children].find((child) => child.dataset.fetchChannel === key);
    if (!row) {
      row = document.createElement('div');
      row.className = 'fetch-channel-progress';
      row.dataset.fetchChannel = key;
      row.innerHTML = `<div class="fetch-channel-head"><span class="fetch-channel-name">@${esc(handle)}</span><span class="fetch-channel-meta"></span></div>
      <div class="fetch-channel-track" aria-hidden="true"><span></span></div>`;
      wrap.appendChild(row);
    }
    const meta = row.querySelector('.fetch-channel-meta');
    if (meta) meta.textContent = pageProgressLabel(entry);
    const fill = row.querySelector('.fetch-channel-track > span');
    if (fill) fill.style.width = `${channelProgressPercent(entry)}%`;
  }
  for (const row of [...wrap.children]) {
    if (!seen.has(row.dataset.fetchChannel)) row.remove();
  }
}

function updateFetchProgressDom() {
  const fs = runtime.fetchState;
  if (!fs) return;
  const text = document.getElementById('fetchProgressText');
  if (text) text.textContent = progressText(fs);
  const bar = document.getElementById('fetchProgressBar');
  if (bar) bar.style.width = `${progressPercent(fs)}%`;
  const newEl = document.getElementById('fetchProgressNew');
  if (newEl) newEl.textContent = fs.newCount ? `${plural(fs.newCount, 'new post')} found` : '';
  syncFetchProgressRows(fs);
}

function renderFetchErrors(list) {
  const last = lastFetchFor(list);
  const errors = [];
  for (const item of runtime.formErrors) errors.push({ label: item.token, message: item.message });
  for (const item of (last?.errors || [])) errors.push({ label: `@${item.channel}`, message: item.message });
  const shorterAdvice = Number(last?.windowDays) === 1 ? '' : '; try a shorter window';
  for (const item of (last?.truncated || [])) errors.push({ label: `@${item.channel}`, message: `Stopped at ${plural(item.pages, 'page')}. Older posts in the selected window may be missing${shorterAdvice}.` });
  if (!errors.length) return '';
  const headings = [];
  if (runtime.formErrors.length) headings.push('Some entries were not usable');
  if (last?.errors?.length) headings.push('Some channels could not be read');
  if (last?.truncated?.length) headings.push('Some channels reached the page limit');
  return `<div class="fetch-errors" role="status">
    <div class="fetch-errors-head">${icon('alert', 15)}<strong>${esc(headings.join(' · '))}</strong><button class="link-btn" type="button" data-action="dismiss-fetch-errors">Dismiss</button></div>
    <ul>${errors.map((error) => `<li><code>${esc(error.label)}</code><span>${esc(error.message)}</span></li>`).join('')}</ul>
  </div>`;
}

function renderFetchPanel(list) {
  const fetching = runtime.fetching;
  const last = lastFetchFor(list);
  const textValue = list.channels.map((handle) => `@${handle}`).join('\n');
  const options = LOOKBACKS.map((item) => `<option value="${item.value}" ${Number(state.ui.lookback) === item.value ? 'selected' : ''}>${item.label}</option>`).join('');
  const fs = runtime.fetchState;
  const lastLine = !fetching && last
    ? `<div class="fetch-last">${icon('clock', 14)}<span>Last fetch ${esc(U.formatRelative(last.at))} · ${plural(last.channelCount, 'channel')} checked · ${last.newCount ? `${plural(last.newCount, 'new post')} added` : 'no new posts'}</span></div>`
    : '';
  const untouched = isStarterUntouched(list);
  return `<section class="fetch-panel" id="fetchPanel" aria-labelledby="fetchTitle">
    <div class="fetch-head">
      <div>
        <div class="section-kicker">Collection tasking · public pages</div>
        <h2 id="fetchTitle">Get new posts</h2>
      </div>
      <p>Paste @handles or t.me links. DeSiTel reads them only when you click.</p>
    </div>
    <div class="fetch-grid">
      <div class="field fetch-channels">
        <label for="channelInput">Channels in this feed</label>
        <textarea id="channelInput" rows="3" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="@channel_one, @channel_two&#10;or https://t.me/channel_one" ${fetching ? 'disabled' : ''}>${esc(textValue)}</textarea>
      </div>
      <div class="fetch-side">
        <div class="field">
          <label for="lookbackSelect">Go back</label>
          <div class="select-wrap">
            <select id="lookbackSelect" ${fetching ? 'disabled' : ''}>${options}</select>
            ${icon('chevronDown', 16)}
          </div>
        </div>
        <button class="btn btn-primary fetch-btn" type="button" data-action="get-posts" ${fetching ? 'disabled' : ''}>
          ${fetching ? '<span class="spinner" aria-hidden="true"></span><span>Fetching…</span>' : `${icon('refresh', 16)}<span>Get new posts</span>`}
        </button>
      </div>
    </div>
    ${fetching && fs ? `<div class="fetch-progress" role="status" aria-live="polite" aria-atomic="false">
      <div class="progress-copy"><span id="fetchProgressText">${esc(progressText(fs))}</span><span id="fetchProgressNew">${fs.newCount ? `${plural(fs.newCount, 'new post')} found` : ''}</span></div>
      <div class="progress-track" aria-hidden="true"><span id="fetchProgressBar" class="progress-bar" style="width:${progressPercent(fs)}%"></span></div>
      ${renderActiveFetchProgress(fs)}
    </div>` : ''}
    ${fetching ? '' : renderFetchErrors(list)}
    ${lastLine}
    <div class="fetch-footnote">
      <span>${icon('lock', 13)} Private channels, groups and chats cannot be read. Pages are read one by one, newest first, until your lookback is reached or the page limit is hit.</span>
      ${untouched ? '<span class="starter-note">Starter channels are ready to try. Replace them with your own.</span>' : ''}
    </div>
  </section>`;
}

function renderPostGroups(posts) {
  const now = new Date();
  const todayKey = U.dayKey(now);
  const groups = [];
  for (const post of posts) {
    const key = U.dayKey(post.datetime) || 'unknown';
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, posts: [] };
      groups.push(group);
    }
    group.posts.push(post);
  }
  return groups.map((group) => `<section class="day-group" aria-label="${attr(group.key === 'unknown' ? 'Undated posts' : U.dayLabel(group.key, todayKey))}">
    <div class="day-heading"><span>${esc(group.key === 'unknown' ? 'Undated' : U.dayLabel(group.key, todayKey))}</span><i aria-hidden="true"></i></div>
    ${group.posts.map((post) => renderPostCard(post, { variant: 'feed-card' })).join('')}
  </section>`).join('');
}

function renderFeedRail(posts, list) {
  const counts = channelPostCounts(posts);
  const coverage = I.rangeCoverage(posts);
  const newest = coverage?.latest;
  const archivedCount = posts.filter((post) => state.archived[post.id]).length;
  const last = lastFetchFor(list);
  const fetchedTimes = list.channels.map((handle) => U.parseDateValue(getChannelMeta(handle).lastFetchedAt)).filter(Boolean);
  const lastFetched = last?.at || (fetchedTimes.length ? new Date(Math.max(...fetchedTimes)).toISOString() : null);
  const windowLabel = LOOKBACKS.find((item) => item.value === Number(state.ui.lookback))?.label || 'Custom window';
  const channelRows = list.channels.map((handle) => {
    const meta = getChannelMeta(handle);
    const count = counts.get(handle) || 0;
    return `<li class="rail-channel">
      ${renderAvatar(meta, 'avatar-sm')}
      <div class="rail-channel-copy">
        <span class="rail-channel-name">${esc(meta.title || handle)}</span>
        <span class="rail-channel-meta">@${esc(meta.username || handle)} · ${count ? plural(count, 'post') : 'no posts loaded'}</span>
      </div>
      <a class="rail-ext" href="${attr(U.safeHttpUrl(meta.sourceUrl) || `https://t.me/s/${handle}`)}" target="_blank" rel="noopener noreferrer" aria-label="Open @${attr(handle)} on Telegram" title="Open public page on Telegram">${icon('arrowUpRight', 15)}</a>
    </li>`;
  }).join('');
  return `<aside class="feed-rail" aria-label="Feed overview">
    <section class="rail-card rail-stats">
      <div class="rail-title"><h2>At a glance</h2><span>${esc(list.name)}</span></div>
      <div class="stat-grid">
        <div class="stat"><strong>${U.compactNumber(posts.length)}</strong><span>posts loaded</span></div>
        <div class="stat"><strong>${U.compactNumber(list.channels.length)}</strong><span>channels</span></div>
        <div class="stat"><strong>${archivedCount ? U.compactNumber(archivedCount) : '0'}</strong><span>archive opened</span></div>
        <div class="stat"><strong>${newest ? esc(U.formatRelative(newest)) : '—'}</strong><span>newest post</span></div>
      </div>
    </section>
    <section class="rail-card">
      <div class="rail-title"><h2>Coverage</h2></div>
      <dl class="rail-facts">
        <div><dt>Window</dt><dd>${esc(windowLabel)}</dd></div>
        <div><dt>Posts span</dt><dd>${coverage ? `${esc(absoluteDate(coverage.earliest.toISOString()))} – ${esc(absoluteDate(coverage.latest.toISOString()))}` : 'No posts loaded yet'}</dd></div>
        <div><dt>Last fetch</dt><dd>${lastFetched ? esc(U.formatRelative(lastFetched)) : 'Not fetched yet'}</dd></div>
      </dl>
      ${last?.truncated?.length ? `<div class="rail-warning">${icon('alert', 14)}<span>Page limit reached for ${last.truncated.map((item) => `@${esc(item.channel)}`).join(', ')}.</span></div>` : ''}
    </section>
    <section class="rail-card">
      <div class="rail-title"><h2>Channels</h2><span>${plural(list.channels.length, 'source')}</span></div>
      ${channelRows ? `<ul class="rail-channels">${channelRows}</ul>` : '<p class="rail-empty">No channels in this feed yet. Paste a few above.</p>'}
    </section>
  </aside>`;
}

function renderFeed() {
  const list = getActiveList();
  const posts = sortNewest(getListPosts(list));
  const last = lastFetchFor(list);
  const actions = exportButton();
  const head = pageHead({
    eyebrow: categoryEyebrow(list, plural(list.channels.length, 'channel')),
    title: 'The feed',
    sub: 'Public-channel reporting assembled on demand. Newest first. Nothing refreshes unless you ask.',
    actions,
  });
  const panel = renderFetchPanel(list);
  if (!posts.length) {
    const hasFetched = Boolean(last);
    const title = hasFetched ? 'Nothing landed in this window' : 'Start a source file with one collection run';
    const body = hasFetched
      ? `No posts were published in the selected time range${last.errors?.length ? ', or some channels could not be read' : ''}. Try going back further, or check the handles above. Your saved posts are still here.`
      : 'Paste the public channels you want to follow above, choose how far back to go, then press <strong>Get new posts</strong>. Fetched posts are saved to the DeSiTel backend, so they follow you across tabs and sessions.';
    return `${head}${panel}
      <div class="feed-empty">
        <div class="empty-orbit" aria-hidden="true"><span class="orbit orbit-a"></span><span class="orbit orbit-b"></span><span class="orbit orbit-c"></span><span class="orbit-core"></span><span class="orbit-card orbit-card-a"></span><span class="orbit-card orbit-card-b"></span></div>
        <div class="empty-copy">
          <h2>${title}</h2>
          <p>${body}</p>
          <ol class="empty-steps">
            <li><span>1</span><div><strong>Paste sources</strong><small>@handles or t.me links, commas or new lines</small></div></li>
            <li><span>2</span><div><strong>Set the lookback</strong><small>From the last day to everything Telegram exposes</small></div></li>
            <li><span>3</span><div><strong>Press Get new posts</strong><small>Only public pages, only when you click</small></div></li>
          </ol>
        </div>
      </div>`;
  }
  return `${head}${panel}
    <div class="feed-layout">
      <div class="feed-column">${renderPostGroups(posts)}</div>
      ${renderFeedRail(posts, list)}
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Trending                                                            */
/* ------------------------------------------------------------------ */

function sparkBars(item, trend, large = false) {
  const counts = item.history;
  const max = Math.max(1, ...counts);
  const bars = counts.map((count, index) => {
    const day = trend.chartDays[index];
    const height = count ? Math.max(9, Math.round((count / max) * 100)) : 3;
    const label = `${day.dateLabel}: ${plural(count, 'channel')}`;
    return `<span class="spark-col ${day.isToday ? 'is-today' : ''}" title="${attr(label)}"><span class="spark-bar" style="height:${height}%"></span></span>`;
  }).join('');
  const aria = `${item.term}: channels per day over the last seven days, ${counts.join(', ')}`;
  const axis = large ? `<div class="spark-axis">${trend.chartDays.map((day) => `<span class="${day.isToday ? 'is-today' : ''}">${day.isToday ? 'Today' : esc(day.weekday)}</span>`).join('')}</div>` : '';
  return `<div class="spark-wrap ${large ? 'is-large' : ''}"><div class="spark-bars" role="img" aria-label="${attr(aria)}">${bars}</div>${axis}</div>`;
}

function baselineSentence(item, trend) {
  const n = trend.baselineDays.length;
  if (item.isNew) return `It was not mentioned by any loaded channel on the previous ${plural(n, 'loaded day')}.`;
  return `Its usual level is ${formatNumber(item.baselineAvg)} ${item.baselineAvg === 1 ? 'channel' : 'channels'} per day across ${plural(n, 'earlier loaded day')}.`;
}

function renderTrending() {
  const list = getActiveList();
  const posts = getListPosts(list);
  const trend = I.computeTrends(posts, new Date(), { historyDays: 6, limit: 12 });
  const head = pageHead({
    eyebrow: categoryEyebrow(list, `${plural(trend.todayChannelCount, 'channel')} posting today`),
    title: "What's moving today",
    sub: 'Names and topics that more of your channels are mentioning today than usual. DeSiTel compares today with each topic’s own recent baseline, not with a global trend feed.',
    actions: exportButton(),
  });
  if (!posts.length) {
    return `${head}${renderEmptyState({
      iconName: 'trending',
      title: 'Nothing to compare yet',
      body: 'Fetch some channels first. Trending needs today’s posts and at least one earlier day of saved posts to tell what is unusual.',
      action: fetchCta('Fetch channels'),
    })}`;
  }
  const coverageNote = `<p class="method-note">${icon('info', 15)}<span><strong>How this works.</strong> DeSiTel counts distinct channels that mention a name or two-word topic in a post caption or link headline, then compares today with the average across the previous six calendar days that have loaded posts. A topic needs at least two channels today and must run at least half a channel above its usual level. No AI model or external trend feed is involved. Baseline here uses ${plural(trend.baselineDays.length, 'earlier day')}${trend.baselineDays.length ? ` (${trend.baselineDays.map(U.shortDate).map(esc).join(', ')})` : ''}.</span></p>`;

  if (trend.status === 'needs_history') {
    return `${head}
      <div class="notice-card">
        <div class="notice-icon">${icon('trending', 24)}</div>
        <div>
          <h2>A baseline is still forming</h2>
          <p>Today’s posts are loaded (${plural(trend.todayPostCount, 'post')}), but DeSiTel needs posts from at least one earlier day before it can say what is unusual. Fetch again with a window of 3 days or more; the posts you already have stay saved.</p>
          <div class="notice-actions"><button class="btn btn-primary" type="button" data-action="go-fetch">${icon('refresh', 16)}Fetch a longer window</button></div>
        </div>
      </div>
      ${coverageNote}`;
  }
  if (trend.status === 'empty_today') {
    return `${head}
      <div class="notice-card">
        <div class="notice-icon">${icon('clock', 24)}</div>
        <div>
          <h2>No posts dated today yet</h2>
          <p>Your loaded posts are older than today in this browser’s timezone. Trending compares calendar days, so it will wake up as soon as one of your channels publishes today. ${plural(posts.length, 'older post')} ${posts.length === 1 ? 'is' : 'are'} still saved.</p>
          <div class="notice-actions"><button class="btn btn-primary" type="button" data-action="go-fetch">${icon('refresh', 16)}Get new posts</button></div>
        </div>
      </div>
      ${coverageNote}`;
  }

  let main = '';
  if (trend.status === 'ok') {
    const top = trend.trends[0];
    const others = trend.trends.slice(1);
    const steady = trend.mostMentionedToday.filter((item) => !trend.trends.some((rising) => rising.key === item.key)).slice(0, 6);
    main = `
      <section class="trend-hero" aria-labelledby="trendHeroTerm">
        <div class="trend-hero-copy">
          <div class="trend-kicker">${icon('bolt', 15)}<span>Signal of the day</span></div>
          <h2 class="trend-term" id="trendHeroTerm">${esc(top.term)}${top.isNew ? '<span class="trend-new">New today</span>' : ''}</h2>
          <p class="trend-explain"><strong>${top.todayChannels} of ${trend.todayChannelCount}</strong> channels posting today mentioned this topic. ${esc(baselineSentence(top, trend))}</p>
          <div class="trend-hero-actions">
            <button class="trend-search-link" type="button" data-action="search-term" data-term="${attr(top.term)}">${icon('search', 16)}<span>See the matching posts</span>${icon('arrowRight', 16)}</button>
            <span class="trend-hero-note">${top.mentionsToday} ${top.mentionsToday === 1 ? 'mention' : 'mentions'} today</span>
          </div>
        </div>
        <div class="trend-hero-viz">
          <div class="hero-metrics">
            <div><strong>${top.todayChannels}</strong><span>channels today</span></div>
            <div><strong>${formatNumber(top.baselineAvg)}</strong><span>usual per day</span></div>
            <div><strong>${top.lift != null ? `×${formatNumber(top.lift)}` : 'New'}</strong><span>${top.lift != null ? 'vs usual' : 'no baseline'}</span></div>
          </div>
          <div class="hero-chart-label"><span>Channels mentioning it</span><span>Previous 6 days → today</span></div>
          ${sparkBars(top, trend, true)}
        </div>
      </section>
      ${others.length ? `<section class="trend-table-wrap" aria-labelledby="otherRisersTitle">
        <div class="section-head"><div><div class="section-kicker">More than usual</div><h2 id="otherRisersTitle">Other risers</h2></div><p>Click a topic to search the matching posts.</p></div>
        <div class="trend-table">
          <div class="trend-row trend-head-row" aria-hidden="true"><span>Topic</span><span>Channels today</span><span>Usual / day</span><span>Change</span><span>Last 6 days → today</span></div>
          ${others.map((item) => `<button class="trend-row" type="button" data-action="search-term" data-term="${attr(item.term)}">
            <span class="trend-topic"><span class="trend-rank">${pad2(item.rank)}</span><span class="trend-topic-copy"><strong>${esc(item.term)}</strong><small>${item.type === 'phrase' ? 'Topic' : 'Name or word'}</small></span></span>
            <span class="trend-num"><strong>${item.todayChannels}</strong><small>channels</small></span>
            <span class="trend-num"><strong>${formatNumber(item.baselineAvg)}</strong><small>average</small></span>
            <span class="trend-delta"><span class="delta-chip ${item.isNew ? 'is-new' : ''}">${item.isNew ? 'New today' : `×${formatNumber(item.lift)} vs usual`}</span><small>${item.isNew ? `+${formatNumber(item.excess)} channels` : `+${formatNumber(item.excess)} above average`}</small></span>
            <span class="trend-spark">${sparkBars(item, trend, false)}</span>
          </button>`).join('')}
        </div>
      </section>` : ''}
      ${steady.length ? `<section class="trend-steady" aria-labelledby="steadyTitle">
        <div class="section-head"><div><div class="section-kicker">Worth a look</div><h2 id="steadyTitle">Steady mentions today</h2></div><p>Mentioned by at least two channels, but not above their usual level.</p></div>
        <div class="steady-chips">${steady.map((item) => `<button class="steady-chip" type="button" data-action="search-term" data-term="${attr(item.term)}"><span>${esc(item.term)}</span><small>${plural(item.todayChannels, 'channel')}</small>${icon('arrowUpRight', 14)}</button>`).join('')}</div>
      </section>` : ''}`;
  } else {
    const mentions = trend.mostMentionedToday;
    main = `
      <div class="notice-card notice-calm">
        <div class="notice-icon">${icon('trending', 24)}</div>
        <div>
          <h2>No clear surges today</h2>
          <p>No topic appears in more of your channels today than its recent average. That usually just means a steady news day. ${plural(trend.todayPostCount, 'post')} loaded from ${plural(trend.todayChannelCount, 'channel')} today.</p>
        </div>
      </div>
      ${mentions.length ? `<section class="mention-card" aria-labelledby="mentionTitle">
        <div class="section-head"><div><div class="section-kicker">Today’s conversation</div><h2 id="mentionTitle">Most mentioned today</h2></div><p>These topics have not risen above their usual level yet.</p></div>
        <div class="steady-chips">${mentions.map((item) => `<button class="steady-chip" type="button" data-action="search-term" data-term="${attr(item.term)}"><span>${esc(item.term)}</span><small>${plural(item.todayChannels, 'channel')} · ${item.mentionsToday} mentions</small>${icon('arrowUpRight', 14)}</button>`).join('')}</div>
      </section>` : ''}`;
  }
  return `${head}${main}<section class="trend-method">${coverageNote}</section>`;
}

/* ------------------------------------------------------------------ */
/* Popular, Random, Spotlight                                          */
/* ------------------------------------------------------------------ */

function renderPopular() {
  const list = getActiveList();
  const posts = getListPosts(list);
  const all = I.dedupePopular(posts);
  const shown = all.slice(0, POPULAR_LIMIT);
  const copiesFolded = shown.reduce((sum, item) => sum + item.otherCopies, 0);
  const head = pageHead({
    eyebrow: categoryEyebrow(list, plural(all.length, 'unique post')),
    title: 'Most viewed',
    sub: 'The most-viewed posts across this feed. Matching copies are folded into one entry, and view counts are what Telegram’s public page showed when the post was fetched.',
    actions: exportButton(),
  });
  if (!posts.length) {
    return `${head}${renderEmptyState({ iconName: 'popular', title: 'Nothing to rank yet', body: 'Load some posts and the most-viewed ones will collect here, with duplicate copies shown once.', action: fetchCta('Fetch channels') })}`;
  }
  if (!shown.length) return `${head}${renderEmptyState({ iconName: 'popular', title: 'No posts to rank', body: 'No loaded posts are available for this feed.', action: fetchCta() })}`;
  const meta = `<div class="result-meta"><span>Showing the top ${Math.min(shown.length, POPULAR_LIMIT)} of ${plural(all.length, 'unique post')}.</span><span>${copiesFolded ? `${plural(copiesFolded, 'duplicate copy', 'duplicate copies')} folded in.` : 'No duplicate copies found.'} View counts can change on Telegram after fetching.</span></div>`;
  const cards = shown.map((post, index) => renderPostCard(post, {
    rank: index + 1,
    rankLabel: index === 0 ? 'Most viewed' : '',
    featured: index === 0,
    variant: 'grid-card',
    copiesCount: post.copiesCount,
    copyChannels: post.copyChannels,
  })).join('');
  return `${head}${meta}<div class="card-grid popular-grid">${cards}</div>`;
}

function renderRandom() {
  const list = getActiveList();
  const posts = getListPosts(list);
  const mix = I.randomMix(posts, state.ui.randomSeed, RANDOM_LIMIT);
  const head = pageHead({
    eyebrow: categoryEyebrow(list, 'Random mix'),
    title: 'A different corner each time',
    sub: 'A shuffled spread drawn in turn from across your channels, so one busy channel does not take over. Nothing here is ranked.',
    actions: `<button class="btn btn-primary" type="button" data-action="shuffle">${icon('random', 16)}<span>Shuffle again</span></button>${exportButton()}`,
  });
  if (!posts.length) {
    return `${head}${renderEmptyState({ iconName: 'random', title: 'Nothing to shuffle yet', body: 'Once you have loaded posts, DeSiTel will deal you a fresh mix from across every channel in this feed.', action: fetchCta('Fetch channels') })}`;
  }
  const counts = channelPostCounts(mix);
  const chips = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([channel, count]) => `<span class="mix-chip">${renderAvatar(channel, 'avatar-xs')}<span>@${esc(channel)}</span><small>${count}</small></span>`).join('');
  return `${head}
    <div class="result-meta"><span>${plural(mix.length, 'post')} from ${plural(counts.size, 'channel')} in this shuffle.</span><span>Same shuffle until you press Shuffle again.</span></div>
    <div class="mix-strip" aria-label="Channels in this shuffle">${chips}</div>
    <div class="card-grid random-grid">${mix.map((post) => renderPostCard(post, { variant: 'grid-card' })).join('')}</div>`;
}

function renderSpotlight() {
  const list = getActiveList();
  const posts = getListPosts(list);
  const picks = I.spotlightByChannel(posts, list.channels);
  const filled = picks.filter((pick) => pick.post);
  const head = pageHead({
    eyebrow: categoryEyebrow(list, plural(filled.length, 'channel pick')),
    title: 'Each channel’s own best',
    sub: 'One standout post from every channel in this feed: the most viewed when Telegram shows a count, otherwise the newest. Picks are made per channel, not across the whole feed.',
    actions: exportButton(),
  });
  if (!posts.length) {
    return `${head}${renderEmptyState({ iconName: 'spotlight', title: 'No channel picks yet', body: 'Load posts from your channels and each one gets a single standout pick here.', action: fetchCta('Fetch channels') })}`;
  }
  const cards = picks.map((pick) => {
    const meta = getChannelMeta(pick.channel);
    if (!pick.post) {
      return `<article class="post-card grid-card channel-empty-card">
        <header class="post-head">${renderAvatar(meta)}<div class="post-ident"><span class="channel-name">${esc(meta.title || pick.channel)}</span><span class="channel-handle">@${esc(meta.username || pick.channel)}</span></div></header>
        <p class="channel-empty-text">No posts loaded for this channel yet. Press <button class="link-btn" type="button" data-action="go-fetch">Get new posts</button> on the Feed to try again.</p>
      </article>`;
    }
    const viewLabel = pick.post.views == null ? 'Newest post (views not shown)' : `Top post · ${U.formatViews(pick.post.views)}`;
    return renderPostCard(pick.post, { variant: 'grid-card spotlight-card', hideHeader: true, pickLabel: `Channel pick · ${viewLabel}` });
  }).join('');
  const meta = `<div class="result-meta"><span>${plural(filled.length, 'channel')} represented with a pick${picks.length > filled.length ? `; ${plural(picks.length - filled.length, 'channel')} waiting for posts` : ''}.</span><span>“Best” means highest view count on the public page when fetched, falling back to the newest post.</span></div>`;
  return `${head}${meta}<div class="card-grid spotlight-grid">${cards}</div>`;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function searchScopePosts() {
  if (state.ui.searchScope === 'all') return getAllLoadedPosts();
  return getListPosts();
}

function searchContext() {
  const posts = searchScopePosts();
  const query = state.ui.searchQuery || '';
  const tokens = I.searchTokens(query);
  const results = tokens.length ? I.searchPosts(posts, query, getChannelMeta) : [];
  return { posts, query, tokens, results };
}

function renderSearchResultsHtml(context) {
  const scopeLabel = state.ui.searchScope === 'all' ? 'all feeds' : getActiveList().name;
  if (!context.posts.length) {
    return renderEmptyState({ iconName: 'search', title: 'No posts to search yet', body: 'Load some channels first. Search runs on the posts loaded from the backend.', action: fetchCta('Fetch channels') });
  }
  if (!context.query.trim()) {
    return `<div class="search-idle">
      <div class="empty-icon">${icon('search', 26)}</div>
      <h2>Start typing to look through ${plural(context.posts.length, 'loaded post')}</h2>
      <p>Search finds words in post text, captions, link headlines, channel names and forward credits. Every word you type has to match, and results always come back oldest first.</p>
      <div class="search-example-row"><span>Try</span><button type="button" class="query-chip" data-action="set-search" data-query="security">security</button><button type="button" class="query-chip" data-action="set-search" data-query="election">election</button><button type="button" class="query-chip" data-action="set-search" data-query="AI">AI</button></div>
    </div>`;
  }
  if (!context.results.length) {
    return `<div class="search-idle">
      <div class="empty-icon">${icon('search', 26)}</div>
      <h2>No posts match “${esc(context.query.trim())}”</h2>
      <p>Nothing in ${esc(scopeLabel)} contains all of those words. Try fewer or broader words, switch the scope, or fetch more history from the Feed.</p>
      <div class="empty-action"><button class="btn btn-secondary" type="button" data-action="clear-search">${icon('close', 15)}Clear search</button>${fetchCta('Fetch more posts')}</div>
    </div>`;
  }
  return context.results.map((post) => renderPostCard(post, { variant: 'search-card', absoluteTime: true })).join('');
}

function renderSearchShell() {
  const context = searchContext();
  const scope = state.ui.searchScope;
  const allCount = getAllLoadedPosts().length;
  const listCount = getListPosts().length;
  const summary = searchSummary(context);
  return {
    html: `<div class="search-panel">
      <div class="search-box">
        ${icon('search', 19)}
        <input id="searchInput" type="search" value="${attr(state.ui.searchQuery)}" placeholder="Search loaded posts: a name, a word, a phrase" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Search loaded posts">
        <button class="search-clear-btn ${state.ui.searchQuery ? '' : 'is-hidden'}" type="button" data-action="clear-search" aria-label="Clear search">${icon('close', 16)}</button>
      </div>
      <div class="search-controls">
        <label for="searchScope">Scope
          <span class="select-wrap select-small"><select id="searchScope"><option value="list" ${scope === 'list' ? 'selected' : ''}>This feed · ${plural(listCount, 'post')}</option><option value="all" ${scope === 'all' ? 'selected' : ''}>All feeds · ${plural(allCount, 'post')}</option></select>${icon('chevronDown', 14)}</span>
        </label>
        <span class="search-sort">${icon('layers', 15)}<span>Oldest first</span></span>
      </div>
    </div>
    <div id="searchSummary" class="result-meta" role="status" aria-live="polite">${summary.html}</div>
    <div id="searchResults" class="search-results">${renderSearchResultsHtml(context)}</div>`,
  };
}

function searchSummary(context) {
  const scopeLabel = state.ui.searchScope === 'all' ? 'all feeds' : getActiveList().name;
  if (!context.query.trim()) {
    return { html: `<span>${plural(context.posts.length, 'post')} loaded in ${esc(scopeLabel)}.</span><span>Every word must match; results are ordered oldest first.</span>` };
  }
  if (!context.results.length) {
    return { html: `<span>No matches for “${esc(context.query.trim())}”.</span><span>Scope: ${esc(scopeLabel)}.</span>` };
  }
  return { html: `<span>${plural(context.results.length, 'post')} matching “${esc(context.query.trim())}”.</span><span>Oldest first · ${plural(context.posts.length, 'post')} searched in ${esc(scopeLabel)}.</span>` };
}

function renderSearch() {
  const list = getActiveList();
  const { html } = renderSearchShell();
  const head = pageHead({
    eyebrow: categoryEyebrow(list),
    title: 'Look it up',
    sub: 'Look through every post you have loaded in this feed, oldest first. Search runs in this tab and adds no extra requests.',
    actions: exportButton(),
  });
  return `${head}${html}`;
}

function applySearchHighlights() {
  const results = document.getElementById('searchResults');
  if (!results) return;
  const context = searchContext();
  if (!context.tokens.length) return;
  const terms = [...new Set(context.tokens)].sort((a, b) => b.length - a.length);
  const matchers = terms.map((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const word = /^[\p{L}\p{N}]+$/u.test(token) && token.length <= 3;
    if (word) {
      try { return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'); } catch { return new RegExp(escaped, 'gi'); }
    }
    return new RegExp(escaped, 'gi');
  });
  const combined = new RegExp(matchers.map((regex) => regex.source).join('|'), 'giu');
  const candidates = results.querySelectorAll('.post-text, .channel-name, .channel-handle, .lp-title, .lp-desc, .lp-site, .forward-strip strong, .reply-strip, .reply-snippet, .pick-label');
  for (const container of candidates) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest('mark, .spoiler, a.post-action')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const value = node.nodeValue;
      combined.lastIndex = 0;
      if (!combined.test(value)) continue;
      combined.lastIndex = 0;
      const fragment = document.createDocumentFragment();
      let lastIndex = 0;
      let match;
      while ((match = combined.exec(value)) !== null) {
        if (match.index > lastIndex) fragment.appendChild(document.createTextNode(value.slice(lastIndex, match.index)));
        const mark = document.createElement('mark');
        mark.textContent = match[0];
        fragment.appendChild(mark);
        lastIndex = match.index + match[0].length;
        if (match[0].length === 0) combined.lastIndex += 1;
      }
      if (lastIndex < value.length) fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
      node.parentNode.replaceChild(fragment, node);
    }
  }
}

function updateSearchUI() {
  if (state.ui.view !== 'search') return;
  const context = searchContext();
  const summaryEl = document.getElementById('searchSummary');
  const resultsEl = document.getElementById('searchResults');
  if (!summaryEl || !resultsEl) return;
  summaryEl.innerHTML = searchSummary(context).html;
  resultsEl.innerHTML = renderSearchResultsHtml(context);
  const clearBtn = document.querySelector('.search-clear-btn');
  if (clearBtn) clearBtn.classList.toggle('is-hidden', !state.ui.searchQuery);
  applySearchHighlights();
}

function openSearch(term, { focus = false } = {}) {
  state.ui.searchQuery = String(term || '').slice(0, 200);
  state.ui.searchScope = 'list';
  state.ui.view = 'search';
  runtime.sidebarOpen = false;
  persistSoon();
  renderApp();
  scrollToTop();
  if (focus) requestAnimationFrame(() => document.getElementById('searchInput')?.focus({ preventScroll: true }));
}

/* ------------------------------------------------------------------ */
/* Suggested                                                           */
/* ------------------------------------------------------------------ */

function renderSuggested() {
  const list = getActiveList();
  const posts = getListPosts(list);
  const suggestions = I.computeSuggestions(posts, list.channels);
  const sug = runtime.suggestion;
  const forwardedCount = posts.filter((post) => post.isForwarded || post.forwardedFrom?.name).length;
  const hiddenCount = posts.filter((post) => post.forwardLookup?.hidden).length;
  const head = pageHead({
    eyebrow: categoryEyebrow(list),
    title: 'Channels worth a look',
    sub: 'Public channels that the channels in this feed forward from most often, ranked by how many of your channels pass them on. Evidence comes from the posts already saved here.',
    actions: exportButton(),
  });
  if (!posts.length) {
    return `${head}${renderEmptyState({ iconName: 'suggested', title: 'No forwards to learn from yet', body: 'Load some posts first. Suggested looks at what your channels forward, so it needs a few forwarded posts before it has anything to say.', action: fetchCta('Fetch channels') })}`;
  }

  const enrichCard = sug.enriching ? `<div class="enrich-card" role="status" aria-live="polite">
    <div class="enrich-icon"><span class="spinner spinner-dark" aria-hidden="true"></span></div>
    <div class="enrich-copy">
      <strong>Reading forward credits</strong>
      <span>Telegram’s stream page hides most forward sources. DeSiTel is checking the ${plural(sug.total, 'most recent forwarded post')} one by one.</span>
      <div class="progress-copy"><span id="enrichProgressText">${sug.done} of ${sug.total} checked</span></div>
      <div class="progress-track"><span id="enrichProgressBar" class="progress-bar" style="width:${sug.total ? Math.max(3, Math.round((sug.done / sug.total) * 100)) : 0}%"></span></div>
    </div>
  </div>` : '';
  const failureNote = !sug.enriching && sug.failed > 0
    ? `<div class="inline-warning">${icon('alert', 15)}<span>${plural(sug.failed, 'forward credit')} could not be read from Telegram right now.</span><button class="link-btn" type="button" data-action="retry-suggestions">Try again</button></div>`
    : '';

  let body = '';
  if (!suggestions.length) {
    if (sug.enriching) {
      body = `<div class="suggest-waiting"><p>Suggestions will appear here as soon as the forward check finishes.</p></div>`;
    } else {
      const reason = hiddenCount && forwardedCount
        ? `DeSiTel found ${plural(forwardedCount, 'forwarded post')}, but Telegram did not reveal the source name for enough of them. This happens when a channel hides its forward link. Suggestions will improve when your channels forward from public channels.`
        : `None of the loaded posts in this feed is a forward. When your channels pass on posts from other public channels, they will show up here with evidence and counts.`;
      body = renderEmptyState({
        iconName: 'suggested',
        title: hiddenCount ? 'No named forward sources yet' : 'No forwards in this batch',
        body: esc(reason),
        action: fetchCta('Fetch more posts'),
      });
    }
  } else {
    const listChannelCount = list.channels.length;
    body = `<div class="suggest-list">${suggestions.map((item, index) => {
      const tone = U.toneFor(item.handle || item.name);
      const channelsHtml = item.channels.map((channel) => {
        const meta = getChannelMeta(channel);
        return `<span class="evidence-channel">${renderAvatar(meta, 'avatar-xs')}<span>@${esc(channel)}</span></span>`;
      }).join('');
      const sample = item.samplePost ? `<a class="suggest-example" href="${attr(U.safeHttpUrl(item.samplePost.url) || '#')}" target="_blank" rel="noopener noreferrer">${icon('external', 14)}<span>Example post</span></a>` : '';
      const action = item.handle
        ? `<button class="btn btn-primary btn-sm" type="button" data-action="add-suggested" data-handle="${attr(item.handle)}">${icon('plus', 15)}<span>Add to feed</span></button>`
        : `<button class="btn btn-secondary btn-sm" type="button" data-action="copy-text" data-text="${attr(item.name)}">${icon('copy', 15)}<span>Copy name</span></button>
           <a class="suggest-find" href="${attr(`https://www.google.com/search?q=${encodeURIComponent(`site:t.me/s "${item.name}"`)}`)}" target="_blank" rel="noopener noreferrer">Find handle ${icon('external', 13)}</a>`;
      return `<article class="suggest-card">
        <div class="suggest-rank">${pad2(index + 1)}</div>
        <div class="suggest-avatar avatar tone-${tone}" aria-hidden="true"><span class="avatar-letter">${esc(U.initialFor(item.name, item.handle || '?'))}</span></div>
        <div class="suggest-main">
          <div class="suggest-title-row">
            <h2>${esc(item.name)}</h2>
            ${item.handle ? `<a class="suggest-handle" href="https://t.me/s/${attr(item.handle)}" target="_blank" rel="noopener noreferrer">@${esc(item.handle)} ${icon('external', 13)}</a>` : '<span class="suggest-unresolved">Handle not shown by Telegram</span>'}
          </div>
          <p class="suggest-meta"><strong>${item.channelCount} of ${plural(listChannelCount, 'channel', 'channels')}</strong> forwarded ${plural(item.forwards, 'post')} from here${item.latestAt ? ` · latest ${esc(U.formatRelative(item.latestAt))}` : ''}</p>
          <div class="suggest-evidence"><span class="evidence-label">Seen in</span>${channelsHtml}${sample}</div>
        </div>
        <div class="suggest-action">${action}</div>
      </article>`;
    }).join('')}</div>
    ${!sug.enriching && sug.enriching === false && forwardedCount > suggestions.length ? `<p class="suggest-footnote">${icon('info', 14)}<span>Telegram only names some forward sources. DeSiTel checked up to ${ENRICH_BATCH} recent forward credits per visit, and only counts sources it can verify.</span></p>` : ''}`;
  }

  return `${head}${enrichCard}${failureNote}${body}`;
}

function prepareSuggestionEnrichment() {
  if (runtime.suggestion?.enriching) return [];
  const posts = sortNewest(getListPosts());
  const unresolved = posts.filter((post) => (post.isForwarded || post.forwardedFrom?.name) && !post.forwardedFrom?.name && !post.forwardLookup);
  const targets = unresolved.slice(0, ENRICH_BATCH).map((post) => ({
    id: post.id,
    channel: post.channel,
    messageId: post.messageId,
  }));
  runtime.suggestion = {
    enriching: targets.length > 0,
    total: targets.length,
    done: 0,
    failed: 0,
    capped: unresolved.length > targets.length,
  };
  return targets;
}

function updateEnrichmentDom() {
  const sug = runtime.suggestion;
  const text = document.getElementById('enrichProgressText');
  if (text) text.textContent = `${sug.done} of ${sug.total} checked`;
  const bar = document.getElementById('enrichProgressBar');
  if (bar) bar.style.width = `${sug.total ? Math.max(3, Math.round((sug.done / sug.total) * 100)) : 0}%`;
}

async function runSuggestionEnrichment(targets) {
  if (!targets.length) return;
  const sug = runtime.suggestion;
  let next = 0;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= targets.length) return;
      const target = targets[index];
      try {
        const data = await fetchForwardCredit(target.channel, target.messageId);
        const post = state.posts[target.id];
        if (post) {
          post.forwardLookup = {
            resolved: true,
            name: data.forwardedFrom?.name || null,
            handle: data.forwardedFrom?.handle || null,
            href: data.forwardedFrom?.href || null,
            hidden: Boolean(data.hidden || !data.forwardedFrom?.name),
            at: new Date().toISOString(),
          };
        }
      } catch {
        sug.failed += 1;
      } finally {
        sug.done += 1;
        if (state.ui.view === 'suggested') updateEnrichmentDom();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(ENRICH_CONCURRENCY, targets.length) }, () => worker()));
  sug.enriching = false;
  await persistNow();
  if (state.ui.view === 'suggested') renderApp();
}

function retrySuggestions() {
  navigate('suggested');
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

function navButton(view, { className = 'nav-item' } = {}) {
  const active = state.ui.view === view;
  const count = view === 'feed' && state.ui.lastFetch ? '' : '';
  return `<button class="${className} ${active ? 'is-active' : ''}" type="button" data-action="navigate" data-view="${view}" ${active ? 'aria-current="page"' : ''}>
    ${icon(VIEW_ICONS[view], 18)}<span>${VIEW_LABELS[view]}</span>${count}
  </button>`;
}

function renderSidebar() {
  const mainViews = ['feed', 'trending', 'popular', 'random', 'spotlight', 'search'];
  const renderListRow = (item) => {
    const active = item.id === state.activeListId;
    return `<div class="list-row ${active ? 'is-active' : ''}" role="listitem">
      <button class="list-pick" type="button" data-action="switch-list" data-list-id="${attr(item.id)}" ${active ? 'aria-current="true"' : ''}>
        <span class="list-dot tone-${U.hashString(item.id) % 6}" aria-hidden="true"></span>
        <span class="list-name">${esc(item.name)}</span>
        <span class="list-count">${item.channels.length}</span>
      </button>
      ${active ? `<button class="list-edit" type="button" data-action="edit-list" aria-label="Edit ${attr(item.name)}" title="Edit this feed">${icon('edit', 15)}</button>` : ''}
    </div>`;
  };
  const categoryRows = groupListsByCategory().map((group) => `<section class="category-group" aria-label="${attr(group.label)} category">
      <div class="category-head">
        <span class="category-name">${esc(group.label)}</span>
        <span class="category-size" title="${attr(plural(group.lists.length, 'feed'))}">${group.lists.length}</span>
        <button class="category-edit" type="button" data-action="edit-category" data-category="${attr(group.label)}" aria-label="Rename category ${attr(group.label)}" title="Rename category">${icon('edit', 12)}</button>
      </div>
      <div class="list-group" role="list">${group.lists.map(renderListRow).join('')}</div>
    </section>`).join('');
  return `<aside class="sidebar" id="sidebar" aria-label="DeSiTel navigation">
    <div class="sidebar-top">
      <button class="brand" type="button" data-action="navigate" data-view="feed" aria-label="DeSiTel home">
        <span class="brand-word">DESITEL</span>
        <span class="brand-sub">Open-source intelligence desk</span>
      </button>
      <button class="sidebar-close" type="button" data-action="close-sidebar" aria-label="Close navigation">${icon('close', 20)}</button>
    </div>
    <nav class="sidebar-scroll" aria-label="Views and feeds">
      <div class="nav-label">Desk</div>
      <div class="nav-group">${mainViews.map((view) => navButton(view)).join('')}</div>
      <div class="nav-label nav-label-lists"><span>Feeds / categories</span><button class="mini-add" type="button" data-action="new-list" aria-label="Create a new feed" title="New feed">${icon('plus', 15)}</button></div>
      <div class="category-list">${categoryRows}</div>
      <button class="new-list-btn" type="button" data-action="new-list">${icon('plus', 15)}<span>New feed</span></button>
      <div class="nav-label">Source discovery</div>
      <div class="nav-group">${navButton('suggested')}</div>
    </nav>
    <div class="sidebar-foot">
      <div class="privacy-card">
        <span class="privacy-icon">${icon('shield', 18)}</span>
        <div><strong>Private by design</strong><span>No account. No tracking. No ads.</span></div>
      </div>
      <button class="sidebar-how" type="button" data-action="open-about"><span>How DeSiTel works</span>${icon('arrowUpRight', 15)}</button>
      <div class="sidebar-version">Unofficial OSINT desk · public sources</div>
    </div>
  </aside>`;
}

function renderBottomNav() {
  const items = [
    ['feed', 'Feed'],
    ['trending', 'Trending'],
    ['popular', 'Popular'],
    ['search', 'Search'],
  ];
  return `<nav class="bottom-nav" aria-label="Quick navigation">
    ${items.map(([view, label]) => `<button class="bottom-item ${state.ui.view === view ? 'is-active' : ''}" type="button" data-action="navigate" data-view="${view}" ${state.ui.view === view ? 'aria-current="page"' : ''}>${icon(VIEW_ICONS[view], 21)}<span>${label}</span></button>`).join('')}
    <button class="bottom-item ${runtime.sidebarOpen ? 'is-active' : ''}" type="button" data-action="open-sidebar">${icon('list', 21)}<span>Feeds</span></button>
  </nav>`;
}

function renderTopbar() {
  const list = getActiveList();
  return `<header class="topbar">
    <div class="topbar-left">
      <button class="menu-btn" type="button" data-action="open-sidebar" aria-label="Open navigation">${icon('menu', 21)}</button>
      <span class="mobile-brand" aria-hidden="true">DESITEL</span>
      <div class="crumbs" aria-label="Breadcrumb">
        <span class="crumb-root">OSINT</span>
        <span class="crumb-sep" aria-hidden="true">/</span>
        <span class="crumb-category">${esc(getListCategory(list))}</span>
        <span class="crumb-sep" aria-hidden="true">/</span>
        <span class="crumb-list">${esc(list.name)}</span>
        <span class="crumb-sep" aria-hidden="true">/</span>
        <span class="crumb-view">${VIEW_LABELS[state.ui.view]}</span>
      </div>
    </div>
    <div class="topbar-right">
      <button class="storage-pill ${storageInfo?.persistent ? '' : 'is-warn'}" type="button" data-action="open-data" data-storage-pill title="${attr(storageInfo?.description || storageInfo?.label || '')}" aria-label="Your data: ${attr(storageInfo?.label || '')}">
        <span class="storage-dot" aria-hidden="true"></span><span data-storage-label>${esc(storageInfo?.label || 'Local')}</span>
      </button>
      <button class="icon-btn" type="button" data-action="open-about" aria-label="How DeSiTel works" title="How DeSiTel works">${icon('info', 19)}</button>
    </div>
  </header>`;
}

function renderView() {
  switch (state.ui.view) {
    case 'trending': return renderTrending();
    case 'popular': return renderPopular();
    case 'random': return renderRandom();
    case 'spotlight': return renderSpotlight();
    case 'search': return renderSearch();
    case 'suggested': return renderSuggested();
    case 'feed':
    default: return renderFeed();
  }
}

function renderApp() {
  if (!state) return;
  if (!VIEWS.includes(state.ui.view)) state.ui.view = 'feed';
  appEl.innerHTML = `<div class="app-shell ${runtime.sidebarOpen ? 'sidebar-open' : ''}">
    <div class="sidebar-scrim" data-action="close-sidebar" aria-hidden="true"></div>
    ${renderSidebar()}
    <div class="main-column">
      ${renderTopbar()}
      <main class="main" id="viewRoot">${renderView()}</main>
    </div>
    ${renderBottomNav()}
  </div>`;
  document.body.classList.toggle('sidebar-open', runtime.sidebarOpen);
  if (state.ui.view === 'search') applySearchHighlights();
}

function scrollToTop() {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
}

function navigate(view, { focusSearch = false, scroll = true } = {}) {
  if (!VIEWS.includes(view)) return;
  state.ui.view = view;
  runtime.sidebarOpen = false;
  runtime.formErrors = [];
  let targets = [];
  if (view === 'suggested') targets = prepareSuggestionEnrichment();
  persistSoon();
  renderApp();
  if (scroll) scrollToTop();
  if (view === 'search' && focusSearch) {
    requestAnimationFrame(() => document.getElementById('searchInput')?.focus({ preventScroll: true }));
  }
  if (view === 'suggested' && targets.length) runSuggestionEnrichment(targets);
}

function goToFetch() {
  if (state.ui.view !== 'feed') {
    state.ui.view = 'feed';
    runtime.sidebarOpen = false;
    renderApp();
  }
  requestAnimationFrame(() => {
    const panel = document.getElementById('fetchPanel');
    const input = document.getElementById('channelInput');
    panel?.scrollIntoView({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    if (input && !input.disabled) {
      setTimeout(() => {
        input.focus({ preventScroll: true });
        try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }
      }, 350);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Fetching                                                            */
/* ------------------------------------------------------------------ */

async function fetchChannelPages(handle, lookback, startedAt) {
  const maxPages = pageCapFor(lookback);
  const cutoff = lookback ? startedAt - lookback * 24 * 60 * 60 * 1000 : null;
  let before = null;
  let pages = 0;
  let newCount = 0;
  let nextBefore = null;
  let truncated = false;
  let lastMeta = null;
  const nowIso = new Date().toISOString();

  while (pages < maxPages) {
    const data = await fetchChannelPage(handle, before);
    pages += 1;
    lastMeta = data.channel;
    const pagePosts = Array.isArray(data.posts) ? data.posts : [];
    let pageOldest = Infinity;
    for (const incoming of pagePosts) {
      const post = {
        ...incoming,
        channel: String(incoming.channel || handle).toLowerCase(),
        datetime: incoming.datetime || null,
      };
      const time = U.parseDateValue(post.datetime);
      if (time) pageOldest = Math.min(pageOldest, time);
      const within = cutoff == null || (time && time >= cutoff);
      const existing = state.posts[post.id];
      if (existing) {
        state.posts[post.id] = {
          ...existing,
          ...post,
          isForwarded: Boolean(post.isForwarded || existing.isForwarded),
          forwardLookup: existing.forwardLookup ?? null,
          firstSeenAt: existing.firstSeenAt || nowIso,
          lastSeenAt: nowIso,
        };
      } else if (within) {
        state.posts[post.id] = {
          ...post,
          forwardLookup: null,
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
        };
        newCount += 1;
        if (runtime.fetchState) runtime.fetchState.newCount += 1;
      }
    }
    if (runtime.fetchState) {
      runtime.fetchState.active.set(handle, { pages, maxPages });
      if (state.ui.view === 'feed') updateFetchProgressDom();
    }
    nextBefore = data.nextBefore || null;
    if (!pagePosts.length || !nextBefore) break;
    if (cutoff && pageOldest < cutoff) break;
    if (pages >= maxPages) {
      truncated = true;
      break;
    }
    if (before && nextBefore === before) break;
    before = nextBefore;
    await U.delay(130);
  }

  if (lastMeta) {
    const lower = String(lastMeta.usernameLower || lastMeta.username || handle).toLowerCase();
    state.channels[lower] = {
      ...lastMeta,
      usernameLower: lower,
      lastFetchedAt: new Date().toISOString(),
      lastTruncated: truncated,
      lastPages: pages,
    };
  }
  return { newCount, pages, truncated, nextBefore };
}

async function getNewPosts() {
  if (runtime.fetching) return;
  const textarea = document.getElementById('channelInput');
  const list = getActiveList();
  const raw = textarea ? textarea.value : list.channels.map((handle) => `@${handle}`).join('\n');
  const parsed = U.parseChannelInput(raw);
  runtime.formErrors = parsed.invalid;
  if (!parsed.valid.length) {
    renderApp();
    showToast(parsed.invalid.length ? 'No usable public channels were found. Check the handles and links, then try again.' : 'Paste at least one public channel first.', 'error');
    return;
  }

  list.channels = parsed.valid;
  list.starter = isStarterUntouched(list) ? true : false;
  const handles = [...parsed.valid];
  const lookback = Number(state.ui.lookback);
  const startedAt = Date.now();
  runtime.fetching = true;
  runtime.fetchState = { total: handles.length, done: 0, active: new Map(), newCount: 0 };
  await persistNow();
  renderApp();

  const errors = [];
  const truncated = [];
  let nextIndex = 0;
  const worker = async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= handles.length) return;
      const handle = handles[index];
      runtime.fetchState.active.set(handle, { pages: 0, maxPages: pageCapFor(lookback) });
      if (state.ui.view === 'feed') updateFetchProgressDom();
      try {
        const result = await fetchChannelPages(handle, lookback, startedAt);
        if (result.truncated) truncated.push({ channel: handle, pages: result.pages });
      } catch (error) {
        errors.push({ channel: handle, message: error?.message || 'Could not read this channel.' });
      } finally {
        runtime.fetchState.active.delete(handle);
        runtime.fetchState.done += 1;
        if (state.ui.view === 'feed') updateFetchProgressDom();
        await persistNow();
        renderApp();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, handles.length) }, () => worker()));
  const newCount = runtime.fetchState.newCount;

  runtime.fetching = false;
  runtime.fetchState = null;
  state.ui.lastFetch = {
    at: new Date().toISOString(),
    listId: list.id,
    windowDays: lookback,
    channelCount: handles.length,
    newCount,
    errors,
    truncated,
  };
  await persistNow();
  renderApp();

  const failedCount = errors.length;
  const skipped = parsed.invalid.length;
  if (failedCount && !newCount) {
    showToast(`${plural(failedCount, 'channel')} could not be read. ${errors[0]?.message || ''}`.trim(), 'error');
  } else if (failedCount) {
    showToast(`${plural(newCount, 'new post')} added. ${plural(failedCount, 'channel')} could not be read.`, 'default');
  } else if (newCount) {
    showToast(`${plural(newCount, 'new post')} added from ${plural(handles.length, 'channel')}.${truncated.length ? ` Page limit reached for ${plural(truncated.length, 'channel')}.` : ''}`, 'success');
  } else {
    showToast(`No new posts in the selected window.${truncated.length ? ` Page limit reached for ${plural(truncated.length, 'channel')}.` : ''}`, 'default');
  }
  if (skipped) {
    // The form errors remain visible in the panel until the visitor edits or dismisses them.
    renderApp();
  }
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

function updateArchiveButton(button) {
  const archived = Boolean(state.archived[button.dataset.postId]);
  button.classList.toggle('is-archived', archived);
  button.innerHTML = `${icon(archived ? 'check' : 'archive', 15)}<span>${archived ? 'Archive opened' : 'Archive'}</span>`;
}

async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall through */ }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function flashButtonLabel(button, label) {
  const text = button.querySelector('span');
  if (!text) return;
  const original = text.textContent;
  text.textContent = label;
  button.classList.add('is-done');
  setTimeout(() => {
    if (!button.isConnected) return;
    text.textContent = original;
    button.classList.remove('is-done');
  }, 1600);
}

async function handleCopyLink(button) {
  const url = button.dataset.url || '';
  const ok = await copyToClipboard(url);
  if (ok) flashButtonLabel(button, 'Copied');
  else showToast(`Could not copy automatically. The link is ${url}`, 'error');
}

async function handleCopyText(button) {
  const text = button.dataset.text || '';
  const ok = await copyToClipboard(text);
  if (ok) {
    flashButtonLabel(button, 'Copied');
    showToast('Name copied. Paste its @handle in the Feed when you have it.', 'default');
  } else {
    showToast(`Could not copy automatically: ${text}`, 'error');
  }
}

function handleArchiveClick(button) {
  const id = button.dataset.postId;
  if (!id) return;
  const first = !state.archived[id];
  if (first) {
    state.archived[id] = new Date().toISOString();
    persistSoon();
    updateArchiveButton(button);
  }
  showToast(first ? 'Opening archive.ph to submit this post. Archive.ph may ask for a quick check before saving.' : 'Opening archive.ph again in a new tab.', 'default');
}

function shuffleRandom() {
  state.ui.randomSeed = (Math.imul(state.ui.randomSeed, 1664525) + 1013904223 + Math.floor(Math.random() * 1e6)) >>> 0;
  persistSoon();
  renderApp();
  showToast('New shuffle. Same posts, different corner of the pile.', 'default');
}

function switchList(id) {
  if (!state.lists.some((list) => list.id === id)) return;
  if (state.activeListId === id) {
    runtime.sidebarOpen = false;
    renderApp();
    return;
  }
  state.activeListId = id;
  state.ui.view = 'feed';
  state.ui.searchQuery = '';
  runtime.sidebarOpen = false;
  runtime.formErrors = [];
  persistNow();
  renderApp();
  scrollToTop();
}

function addSuggested(handle) {
  const list = getActiveList();
  const clean = String(handle || '').toLowerCase();
  if (!/^[a-z0-9_]{3,64}$/.test(clean)) return;
  if (list.channels.includes(clean)) {
    showToast(`@${clean} is already in ${list.name}.`, 'default');
    return;
  }
  list.channels.push(clean);
  list.starter = isStarterUntouched(list) ? true : false;
  persistNow();
  renderApp();
  showToast(`Added @${clean} to ${list.name}. Press Get new posts on the Feed to read it.`, 'success');
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */

function postCsvCells(post) {
  const meta = getChannelMeta(post.channel);
  return [
    post.channel,
    meta.title || post.channel,
    post.messageId,
    post.datetime || '',
    post.text || '',
    post.views == null ? '' : post.views,
    post.viewsRaw || '',
    I.forwardDisplay(post) || '',
    post.url || '',
    state.archived[post.id] || '',
  ];
}

const POST_HEADERS = ['channel', 'channel_name', 'message_id', 'published_at', 'text', 'views', 'views_raw', 'forwarded_from', 'url', 'archive_opened_at'];

function exportCsv() {
  const list = getActiveList();
  const view = state.ui.view;
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `desitel-${view}-${U.slugify(list.name)}-${stamp}.csv`;
  let csv = '';
  let rowCount = 0;

  if (view === 'feed') {
    const posts = sortNewest(getListPosts(list));
    csv = toCsv(POST_HEADERS, posts.map(postCsvCells));
    rowCount = posts.length;
  } else if (view === 'popular') {
    const items = I.dedupePopular(getListPosts(list)).slice(0, POPULAR_LIMIT);
    const headers = ['rank', ...POST_HEADERS.slice(0, 6), 'copies_count', 'copy_channels', ...POST_HEADERS.slice(7)];
    csv = toCsv(headers, items.map((post, index) => {
      const cells = postCsvCells(post);
      return [
        index + 1, ...cells.slice(0, 6), post.copiesCount || 1,
        (post.copyChannels || []).join(' '), ...cells.slice(7),
      ];
    }));
    rowCount = items.length;
  } else if (view === 'random') {
    const items = I.randomMix(getListPosts(list), state.ui.randomSeed, RANDOM_LIMIT);
    csv = toCsv(['position', ...POST_HEADERS], items.map((post, index) => [index + 1, ...postCsvCells(post)]));
    rowCount = items.length;
  } else if (view === 'spotlight') {
    const items = I.spotlightByChannel(getListPosts(list), list.channels).filter((pick) => pick.post);
    csv = toCsv(['pick_for_channel', ...POST_HEADERS], items.map((pick) => [pick.channel, ...postCsvCells(pick.post)]));
    rowCount = items.length;
  } else if (view === 'search') {
    const context = searchContext();
    const headers = ['position', ...POST_HEADERS];
    csv = toCsv(headers, context.results.map((post, index) => [index + 1, ...postCsvCells(post)]));
    rowCount = context.results.length;
  } else if (view === 'trending') {
    const trend = I.computeTrends(getListPosts(list), new Date(), { historyDays: 6, limit: 12 });
    const headers = ['rank', 'term', 'type', 'channels_today', 'usual_channels_per_day', 'lift_vs_usual', 'above_usual', 'mentions_today', 'new_today', 'baseline_days_with_posts', 'seven_day_channel_counts', 'seven_day_dates'];
    const dates = trend.chartDays.map((day) => day.key).join(' ');
    csv = toCsv(headers, trend.trends.map((item) => [
      item.rank, item.term, item.type, item.todayChannels, item.baselineAvg, item.lift == null ? '' : item.lift,
      item.excess, item.mentionsToday, item.isNew ? 'yes' : 'no', trend.baselineDays.length, item.history.join(' '), dates,
    ]));
    rowCount = trend.trends.length;
  } else if (view === 'suggested') {
    const items = I.computeSuggestions(getListPosts(list), list.channels);
    const headers = ['rank', 'source_name', 'handle', 'channels_forwarding', 'forwards', 'channel_handles', 'latest_forward_at', 'example_post_url'];
    csv = toCsv(headers, items.map((item, index) => [
      index + 1, item.name, item.handle || '', item.channelCount, item.forwards, item.channels.join(' '), item.latestAt || '', item.samplePost?.url || '',
    ]));
    rowCount = items.length;
  }

  if (!rowCount) {
    showToast('Nothing to export from this view yet. Fetch some posts or adjust the current view first.', 'default');
    return;
  }
  downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
  showToast(`${plural(rowCount, 'row')} exported to ${filename}.`, 'success');
}

/* ------------------------------------------------------------------ */
/* Modals, backup and data                                             */
/* ------------------------------------------------------------------ */

function getFocusable(root) {
  return [...root.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function openModal({ title, subtitle = '', bodyHtml, size = '', onMount = null }) {
  closeModal(false, false);
  runtime.lastFocus = document.activeElement;
  runtime.modal = { title, subtitle };
  modalRoot.innerHTML = `<div class="modal-backdrop" data-action="modal-backdrop">
    <section class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="modalTitle" tabindex="-1">
      <header class="modal-head">
        <div><h2 id="modalTitle">${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>
        <button class="modal-close" type="button" data-action="close-modal" aria-label="Close dialog">${icon('close', 20)}</button>
      </header>
      <div class="modal-body">${bodyHtml}</div>
    </section>
  </div>`;
  modalRoot.classList.add('is-open');
  document.body.classList.add('modal-open');
  const modal = modalRoot.querySelector('.modal');
  if (onMount) onMount(modal);
  requestAnimationFrame(() => {
    const auto = modal.querySelector('[data-autofocus]');
    if (auto) auto.focus({ preventScroll: true });
    else {
      const first = getFocusable(modal)[0];
      (first || modal).focus({ preventScroll: true });
    }
  });
}

function closeModal(restoreFocus = true, resetFlags = true) {
  if (!runtime.modal) return;
  if (runtime.deleteTimer) clearTimeout(runtime.deleteTimer);
  runtime.deleteTimer = null;
  if (resetFlags) {
    if (runtime.clearTimer) clearTimeout(runtime.clearTimer);
    runtime.clearTimer = null;
    runtime.clearConfirm = false;
    runtime.deleteArmed = false;
  }
  runtime.modal = null;
  modalRoot.classList.remove('is-open');
  modalRoot.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (restoreFocus && runtime.lastFocus && runtime.lastFocus.isConnected) {
    runtime.lastFocus.focus({ preventScroll: true });
  }
}

function showModalError(message) {
  let box = modalRoot.querySelector('.modal-error');
  if (!box) {
    box = document.createElement('div');
    box.className = 'modal-error';
    box.setAttribute('role', 'alert');
    modalRoot.querySelector('.modal-body')?.prepend(box);
  }
  box.textContent = message;
}

function openAboutModal() {
  const lookbackRows = LOOKBACKS.map((item) => {
    const value = item.value;
    const cap = pageCapFor(value);
    return `<li><strong>${item.label}:</strong> up to ${plural(cap, 'page')} per channel${value ? '' : ' (everything Telegram exposes in the public preview)'}.</li>`;
  }).join('');
  openModal({
    title: 'How DeSiTel works',
    subtitle: 'A small, unofficial reader for public Telegram channels. No account, no tracking, and only one saved workspace per backend.',
    size: 'modal-wide',
    bodyHtml: `<div class="about-content">
      <section class="about-section">
        <div class="about-num">01</div>
        <div><h3>Reads only when you ask</h3>
          <p>DeSiTel reads the same public preview pages anyone can open at <code>t.me/s/&lt;channel&gt;</code>. Nothing is fetched in the background or on a schedule. When you press <strong>Get new posts</strong>, it walks back page by page until it reaches the start of your chosen window, runs out of pages, or hits the page limit.</p>
          <ul class="about-list">${lookbackRows}</ul>
          <p>Private channels, invite links, groups and chats cannot be read. A channel only works when Telegram exposes a public preview for it.</p>
        </div>
      </section>
      <section class="about-section">
        <div class="about-num">02</div>
        <div><h3>Your feeds and categories live on this backend</h3>
          <p>Channels, posts, archive marks, feeds and their topic categories are saved by this DeSiTel backend in a server-side JSON store. Any tab or browser pointed at this app sees the same workspace. There is no account or login, so anyone who can open this deployment can read and change that workspace. Telegram pages are still read only when you press <strong>Get new posts</strong>; nothing is fetched in the background.</p>
          <p>There are no analytics, cookies, ads or tracking pixels. Images load from Telegram’s public content network; fonts are bundled with the app. Archive buttons and suggestion links open third-party sites only when you click them.</p>
        </div>
      </section>
      <section class="about-section">
        <div class="about-num">03</div>
        <div><h3>How each view is made</h3>
          <dl class="about-views">
            <div><dt>Trending</dt><dd>Counts distinct channels that mention a name or two-word topic in post captions or link headlines. Compares today with the topic’s average across the previous six calendar days that have loaded posts. Needs at least two channels today and a rise of at least half a channel above its usual level. No AI model or external trend feed.</dd></div>
            <div><dt>Popular</dt><dd>Sorts by the view count shown on Telegram’s public page when the post was fetched. Posts with the same normalised text (or the same link preview when there is no caption) are folded into one entry, with the copy count shown.</dd></div>
            <div><dt>Random</dt><dd>Shuffles each channel’s posts, then deals from channels in turn so one busy source cannot dominate. Same shuffle until you press Shuffle again.</dd></div>
            <div><dt>Spotlight</dt><dd>For every channel in the feed, picks its most-viewed loaded post. If a channel shows no view counts, it falls back to that channel’s newest post.</dd></div>
            <div><dt>Search</dt><dd>Runs in the browser on the posts already loaded from the backend. Every word in the query must match text, link-preview copy, channel details, replies or forward credits. Results are always ordered oldest first.</dd></div>
            <div><dt>Suggested</dt><dd>Reads forward credits from posts in the feed, groups them by source channel, and ranks by how many of your channels pass that source on, then by the number of forwarded posts. Telegram hides some forward sources; DeSiTel only counts ones it can name.</dd></div>
          </dl>
        </div>
      </section>
      <section class="about-section">
        <div class="about-num">04</div>
        <div><h3>Limits worth knowing</h3>
          <p>Telegram’s public preview exposes only recent history, and the amount differs by channel. The page cap is ${MAX_LOOKBACK_LABEL}. If a channel hits it, DeSiTel warns you in the fetch panel and CSV. View counts are a snapshot from fetch time. Archive opens <code>archive.ph</code> with the post URL and asks it to start a capture; archive.ph is a third party and may show a human check or fail independently of DeSiTel.</p>
        </div>
      </section>
      <div class="modal-footer">
        <button class="btn btn-secondary" type="button" data-action="open-data-from-about">${icon('database', 16)}<span>Backup &amp; saved data</span></button>
        <button class="btn btn-primary" type="button" data-action="close-modal">Done</button>
      </div>
    </div>`,
  });
}

function openDataModal(preserveClearConfirm = false) {
  if (!preserveClearConfirm) runtime.clearConfirm = false;
  const postsCount = Object.keys(state.posts).length;
  const uniqueChannels = new Set(state.lists.flatMap((list) => list.channels)).size;
  const categoryCount = new Set(state.lists.map((list) => categoryKey(getListCategory(list)))).size;
  const archiveCount = Object.keys(state.archived).length;
  const storage = storageInfo || publicInfo();
  const clearLabel = runtime.clearConfirm ? 'Click again to clear everything' : 'Clear saved data';
  openModal({
    title: 'Backup & saved data',
    subtitle: 'Your feeds, categories, posts and archive marks are stored on this deployment’s backend. Keep a backup before clearing data or moving to another deployment.',
    size: 'modal-medium',
    bodyHtml: `<div class="data-modal">
      <div class="storage-card ${storage.persistent ? 'is-persistent' : 'is-session'}">
        <span class="storage-card-icon">${icon(storage.persistent ? 'database' : 'clock', 22)}</span>
        <div><strong>${esc(storage.label)}</strong><p>${esc(storage.description || 'Backend storage.')}</p></div>
      </div>
      <div class="data-stats">
        <div><strong>${categoryCount} / ${state.lists.length}</strong><span>categories / feeds</span></div>
        <div><strong>${uniqueChannels}</strong><span>channels followed</span></div>
        <div><strong>${postsCount}</strong><span>posts saved</span></div>
        <div><strong>${archiveCount}</strong><span>archive marks</span></div>
      </div>
      <div class="data-actions">
        <button class="btn btn-primary" type="button" data-action="backup-download">${icon('download', 16)}<span>Download backup (.json)</span></button>
        <label class="btn btn-secondary file-btn" for="restoreInput">${icon('upload', 16)}<span>Restore a backup</span>
          <input id="restoreInput" type="file" accept=".json,application/json" aria-label="Restore a DeSiTel backup file">
        </label>
      </div>
      <p class="data-hint">Backups include every category, feed, saved post, channel detail and archive mark. Restoring replaces what is currently saved in DeSiTel. The backup file is read in your browser and never uploaded to the backend.</p>
      <div class="danger-zone">
        <div><strong>Start over</strong><span>Removes saved posts, custom feeds and archive marks, then restores the starter feed.</span></div>
        <button class="btn btn-danger ${runtime.clearConfirm ? 'is-armed' : ''}" type="button" data-action="clear-data">${icon('trash', 16)}<span>${esc(clearLabel)}</span></button>
      </div>
      <div class="modal-error-slot" aria-live="polite"></div>
    </div>`,
  });
}

async function downloadBackup() {
  const payload = {
    app: 'desitel',
    version: 1,
    exportedAt: new Date().toISOString(),
    state,
  };
  const filename = `desitel-backup-${new Date().toISOString().slice(0, 10)}.json`;
  downloadTextFile(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  showToast(`Backup download started: ${filename}`, 'success');
}

async function handleRestoreFile(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    if (file.size > STORAGE_BACKUP_MAX_BYTES) throw new Error('too large');
    const text = await file.text();
    const parsed = JSON.parse(text);
    const raw = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.state && typeof parsed.state === 'object' ? parsed.state : parsed;
    const normalized = normalizeState(raw);
    if (!normalized) throw new Error('invalid backup');
    normalized.ui.view = 'feed';
    closeModal(false);
    state = normalized;
    runtime = blankRuntime();
    await persistNow();
    renderApp();
    scrollToTop();
    showToast(`Backup restored: ${plural(state.lists.length, 'feed')} and ${plural(Object.keys(state.posts).length, 'post')}.`, 'success');
  } catch (error) {
    showModalError(error?.message === 'too large' ? 'That backup file is larger than 12 MB and was not restored.' : 'That file is not a readable DeSiTel backup. Nothing was changed.');
  } finally {
    input.value = '';
  }
}

async function clearAllLocalData() {
  if (!runtime.clearConfirm) {
    runtime.clearConfirm = true;
    if (runtime.clearTimer) clearTimeout(runtime.clearTimer);
    runtime.clearTimer = setTimeout(() => {
      runtime.clearConfirm = false;
      runtime.clearTimer = null;
      if (runtime.modal && modalRoot.querySelector('.data-modal')) openDataModal();
    }, 5000);
    openDataModal(true);
    return;
  }
  await clearStoredState();
  closeModal(false);
  state = freshState();
  runtime = blankRuntime();
  await persistNow();
  renderApp();
  scrollToTop();
  showToast('Saved data cleared. The starter feed is back.', 'success');
}

function openListModal(mode) {
  const list = getActiveList();
  const isEdit = mode === 'edit';
  runtime.listModalMode = mode;
  runtime.deleteArmed = false;
  const body = `<form id="listForm" class="form-stack" novalidate>
    <div class="field">
      <label for="listNameInput">Feed name</label>
      <input id="listNameInput" name="listName" type="text" maxlength="44" autocomplete="off" value="${isEdit ? attr(list.name) : ''}" placeholder="e.g. Cyber policy, Germany, AI watch" data-autofocus required>
      <span class="field-hint">${isEdit ? `${plural(list.channels.length, 'channel')} · ${plural(getListPosts(list).length, 'saved post')}` : 'Give this feed a short name. You can add channels on the next step.'}</span>
    </div>
    <div class="field">
      <label for="listCategoryInput">Category</label>
      <input id="listCategoryInput" name="listCategory" type="text" maxlength="${CATEGORY_MAX_LENGTH}" autocomplete="off" list="listCategoryOptions" value="${attr(getListCategory(list))}" placeholder="e.g. Geopolitics or Cybersecurity">
      <datalist id="listCategoryOptions">${categorySuggestions(getListCategory(list)).map((name) => `<option value="${attr(name)}"></option>`).join('')}</datalist>
      <span class="field-hint">Pick an existing category or type a new one. Feeds in the same category are grouped in the sidebar.</span>
    </div>
    <div id="listFormError" class="form-error" role="alert"></div>
    <div class="modal-actions">
      <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" type="submit">${isEdit ? 'Save feed' : 'Create feed'}</button>
    </div>
    ${isEdit ? `<div class="danger-zone">
      <div><strong>Delete this feed</strong><span>Its posts stay in the saved workspace for other feeds, but this feed, its channel selection and its view history are removed.</span></div>
      <button class="btn btn-danger" type="button" data-action="request-delete-list">${icon('trash', 16)}<span>Delete feed</span></button>
    </div>` : ''}
  </form>`;
  openModal({
    title: isEdit ? 'Edit feed' : 'New feed',
    subtitle: isEdit ? 'Change this feed’s name or category, or remove it.' : 'A separate source file. Put it in an existing topic category or start a new one.',
    size: 'modal-small',
    bodyHtml: body,
    onMount(modal) {
      const form = modal.querySelector('#listForm');
      const input = modal.querySelector('#listNameInput');
      const categoryInput = modal.querySelector('#listCategoryInput');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 44);
        const category = canonicalCategory(categoryInput.value);
        const errorEl = modal.querySelector('#listFormError');
        if (!name) {
          errorEl.textContent = 'Give the feed a name first.';
          input.focus();
          return;
        }
        if (isEdit) {
          getActiveList().name = name;
          getActiveList().category = category;
        } else {
          const id = `l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          state.lists.push({ id, name, category, channels: [], starter: false, createdAt: new Date().toISOString() });
          state.activeListId = id;
          state.ui.view = 'feed';
          state.ui.searchQuery = '';
          runtime.formErrors = [];
        }
        closeModal(false);
        persistNow();
        renderApp();
        scrollToTop();
        showToast(isEdit ? 'Feed updated.' : `Created “${name}” in ${category}. Paste or add some channels to get started.`, 'success');
      });
    },
  });
}

function openCategoryModal(categoryName) {
  const key = categoryKey(categoryName);
  const affected = state.lists.filter((item) => categoryKey(getListCategory(item)) === key);
  if (!affected.length) return;
  const current = getListCategory(affected[0]);
  const body = `<form id="categoryForm" class="form-stack" novalidate>
    <div class="field">
      <label for="categoryNameInput">Category name</label>
      <input id="categoryNameInput" name="categoryName" type="text" maxlength="${CATEGORY_MAX_LENGTH}" autocomplete="off" value="${attr(current)}" placeholder="e.g. Geopolitics or Cybersecurity" data-autofocus required>
      <span class="field-hint">${plural(affected.length, 'feed')} ${affected.length === 1 ? 'uses' : 'use'} this category. Renaming moves all of them together; using an existing name merges the groups.</span>
    </div>
    <div id="categoryFormError" class="form-error" role="alert"></div>
    <div class="modal-actions">
      <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
      <button class="btn btn-primary" type="submit">Save category</button>
    </div>
  </form>`;
  openModal({
    title: 'Rename category',
    subtitle: 'Change the topic label for every feed in this group.',
    size: 'modal-small',
    bodyHtml: body,
    onMount(modal) {
      const form = modal.querySelector('#categoryForm');
      const input = modal.querySelector('#categoryNameInput');
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const errorEl = modal.querySelector('#categoryFormError');
        if (!input.value.trim()) {
          errorEl.textContent = 'Give the category a name first.';
          input.focus();
          return;
        }
        const clean = cleanCategoryValue(input.value);
        const mergeTarget = state.lists.find((item) => categoryKey(getListCategory(item)) !== key && categoryKey(getListCategory(item)) === categoryKey(clean));
        const next = mergeTarget ? getListCategory(mergeTarget) : clean;
        if (next === current) {
          closeModal(false);
          return;
        }
        for (const item of affected) item.category = next;
        closeModal(false);
        persistNow();
        renderApp();
        showToast(mergeTarget ? `Moved ${plural(affected.length, 'feed')} into “${next}”.` : `Category renamed to “${next}”.`, 'success');
      });
    },
  });
}

async function deleteListFromModal() {
  const list = getActiveList();
  state.lists = state.lists.filter((item) => item.id !== list.id);
  if (!state.lists.length) {
    state.lists.push({ id: 'starter', name: 'My watchlist', category: getListCategory(list), channels: [], starter: false, createdAt: new Date().toISOString() });
  }
  if (!state.lists.some((item) => item.id === state.activeListId)) state.activeListId = state.lists[0].id;
  state.ui.view = 'feed';
  state.ui.searchQuery = '';
  if (state.ui.lastFetch?.listId === list.id) state.ui.lastFetch = null;
  runtime.formErrors = [];
  closeModal(false);
  await persistNow();
  renderApp();
  scrollToTop();
  showToast(`Deleted “${list.name}”. Saved posts remain for any other feed using them.`, 'default');
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function handleModalAction(element, event) {
  const action = element.dataset.action;
  if (action === 'modal-backdrop') {
    if (event.target === element) closeModal();
    return;
  }
  if (action === 'close-modal') {
    closeModal();
    return;
  }
  if (action === 'open-data-from-about') {
    openDataModal();
    return;
  }
  if (action === 'backup-download') {
    downloadBackup();
    return;
  }
  if (action === 'clear-data') {
    clearAllLocalData();
    return;
  }
  if (action === 'request-delete-list') {
    if (!runtime.deleteArmed) {
      runtime.deleteArmed = true;
      element.classList.add('is-armed');
      element.querySelector('span').textContent = 'Click again to delete';
      if (runtime.deleteTimer) clearTimeout(runtime.deleteTimer);
      runtime.deleteTimer = setTimeout(() => {
        runtime.deleteArmed = false;
        if (element.isConnected) {
          element.classList.remove('is-armed');
          const span = element.querySelector('span');
          if (span) span.textContent = 'Delete feed';
        }
      }, 4000);
    } else {
      deleteListFromModal();
    }
  }
}

function onAppClick(event) {
  const spoiler = event.target.closest('.post-text .spoiler');
  if (spoiler) {
    spoiler.classList.toggle('revealed');
    return;
  }
  const element = event.target.closest('[data-action]');
  if (!element || !appEl.contains(element)) return;
  const action = element.dataset.action;
  switch (action) {
    case 'navigate': {
      event.preventDefault();
      const view = element.dataset.view;
      navigate(view, { focusSearch: view === 'search' });
      break;
    }
    case 'open-sidebar':
      event.preventDefault();
      runtime.sidebarOpen = true;
      renderApp();
      break;
    case 'close-sidebar':
      event.preventDefault();
      if (runtime.sidebarOpen) {
        runtime.sidebarOpen = false;
        renderApp();
      }
      break;
    case 'switch-list':
      event.preventDefault();
      switchList(element.dataset.listId);
      break;
    case 'new-list':
      event.preventDefault();
      openListModal('new');
      break;
    case 'edit-list':
      event.preventDefault();
      openListModal('edit');
      break;
    case 'edit-category':
      event.preventDefault();
      openCategoryModal(element.dataset.category || '');
      break;
    case 'get-posts':
      event.preventDefault();
      getNewPosts();
      break;
    case 'dismiss-fetch-errors':
      event.preventDefault();
      runtime.formErrors = [];
      if (state.ui.lastFetch && state.ui.lastFetch.listId === getActiveList().id) {
        state.ui.lastFetch.errors = [];
        state.ui.lastFetch.truncated = [];
      }
      persistSoon();
      renderApp();
      break;
    case 'go-fetch':
      event.preventDefault();
      goToFetch();
      break;
    case 'export':
      event.preventDefault();
      exportCsv();
      break;
    case 'copy-link':
      event.preventDefault();
      handleCopyLink(element);
      break;
    case 'copy-text':
      event.preventDefault();
      handleCopyText(element);
      break;
    case 'archive-post':
      handleArchiveClick(element);
      break;
    case 'shuffle':
      event.preventDefault();
      shuffleRandom();
      break;
    case 'search-term':
      event.preventDefault();
      openSearch(element.dataset.term || '');
      break;
    case 'set-search':
      event.preventDefault();
      state.ui.searchQuery = element.dataset.query || '';
      persistSoon();
      if (state.ui.view === 'search') {
        const input = document.getElementById('searchInput');
        if (input) input.value = state.ui.searchQuery;
        updateSearchUI();
        input?.focus({ preventScroll: true });
      } else {
        openSearch(state.ui.searchQuery, { focus: true });
      }
      break;
    case 'clear-search':
      event.preventDefault();
      state.ui.searchQuery = '';
      persistSoon();
      if (state.ui.view === 'search') {
        const input = document.getElementById('searchInput');
        if (input) {
          input.value = '';
          updateSearchUI();
          input.focus({ preventScroll: true });
        }
      }
      break;
    case 'add-suggested':
      event.preventDefault();
      addSuggested(element.dataset.handle);
      break;
    case 'retry-suggestions':
      event.preventDefault();
      retrySuggestions();
      break;
    case 'open-about':
      event.preventDefault();
      openAboutModal();
      break;
    case 'open-data':
      event.preventDefault();
      openDataModal();
      break;
    default:
      break;
  }
}

function onAppInput(event) {
  if (event.target.id === 'searchInput') {
    state.ui.searchQuery = event.target.value.slice(0, 200);
    persistSoon();
    updateSearchUI();
    return;
  }
  if (event.target.id === 'channelInput' && runtime.formErrors.length) {
    runtime.formErrors = [];
    const errors = appEl.querySelector('.fetch-errors');
    if (errors && !lastFetchFor(getActiveList())?.errors?.length && !lastFetchFor(getActiveList())?.truncated?.length) errors.remove();
  }
}

function onAppChange(event) {
  if (event.target.id === 'lookbackSelect') {
    const value = Number(event.target.value);
    state.ui.lookback = LOOKBACKS.some((item) => item.value === value) ? value : 3;
    persistSoon();
    return;
  }
  if (event.target.id === 'searchScope') {
    state.ui.searchScope = event.target.value === 'all' ? 'all' : 'list';
    persistSoon();
    updateSearchUI();
  }
}

function onDocumentKeydown(event) {
  if (runtime.modal) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === 'Tab') {
      const modal = modalRoot.querySelector('.modal');
      if (!modal) return;
      const focusable = getFocusable(modal);
      if (!focusable.length) {
        event.preventDefault();
        modal.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !modal.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !modal.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
    return;
  }
  if (event.key === 'Escape' && runtime.sidebarOpen) {
    runtime.sidebarOpen = false;
    renderApp();
    return;
  }
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
  if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    if (state.ui.view === 'search') {
      document.getElementById('searchInput')?.focus();
    } else {
      navigate('search', { focusSearch: true });
    }
    return;
  }
  if ((event.key === 'Enter' || event.key === ' ') && target instanceof HTMLElement && target.classList.contains('spoiler')) {
    event.preventDefault();
    target.classList.toggle('revealed');
  }
}

function onResourceError(event) {
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return;
  const wrapper = target.closest('.avatar, .media-item, .lp-media');
  if (wrapper) wrapper.classList.add('is-broken');
  else target.style.visibility = 'hidden';
}

function handleDocumentClick(event) {
  const element = event.target.closest('[data-action]');
  if (!element) return;
  if (modalRoot.contains(element)) handleModalAction(element, event);
}

function bindEvents() {
  appEl.addEventListener('click', onAppClick);
  appEl.addEventListener('input', onAppInput);
  appEl.addEventListener('change', onAppChange);
  modalRoot.addEventListener('click', handleDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('error', onResourceError, true);
  document.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'restoreInput') handleRestoreFile(event.target);
  });
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function showToast(message, tone = 'default') {
  if (!toastRoot) return;
  while (toastRoot.children.length >= 3) toastRoot.firstElementChild?.remove();
  const toast = document.createElement('div');
  toast.className = `toast toast-${tone}`;
  toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'success' ? 'check' : tone === 'error' ? 'alert' : 'info';
  toast.innerHTML = `<span class="toast-icon">${icon(iconName, 17)}</span><span class="toast-text">${esc(message)}</span>`;
  toastRoot.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  setTimeout(() => {
    toast.classList.remove('is-visible');
    setTimeout(() => toast.remove(), 260);
  }, tone === 'error' ? 6000 : 4600);
}

boot();
