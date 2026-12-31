import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import sanitizeHtml from 'sanitize-html';
import { normalizeState } from '../site/schema.js';
import { createStateStore } from './state-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_DIR = path.resolve(__dirname, '../site');
const PORT = Number(process.env.PORT || 5000);
const UPSTREAM_TIMEOUT_MS = 14000;
const DATA_FILE = process.env.DESITEL_DATA_FILE
  ? path.resolve(process.env.DESITEL_DATA_FILE)
  : path.resolve(__dirname, '../data/state.json');
const stateStore = createStateStore(DATA_FILE);
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const asyncHandler = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '8mb', type: 'application/json' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Short-lived in-memory request counters limit abuse of the stateless
// Telegram lookups. They are separate from the saved workspace state.
const windowMs = 5 * 60 * 1000;
const buckets = new Map();
function createLimiter(maxRequests) {
  return function allow(key) {
    const now = Date.now();
    const current = buckets.get(`${maxRequests}:${key}`);
    if (!current || now > current.resetAt) {
      buckets.set(`${maxRequests}:${key}`, { count: 1, resetAt: now + windowMs });
      return true;
    }
    current.count += 1;
    return current.count <= maxRequests;
  };
}
const allowRequest = createLimiter(420);
const allowStateRequest = createLimiter(1800);
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of buckets) {
    if (now > value.resetAt) buckets.delete(key);
  }
}, windowMs).unref();

const ipKey = (req) => req.ip || req.socket?.remoteAddress || 'unknown';

app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, service: 'desitel-backend', storage: true, storageType: 'json-file' });
});

app.get('/api/state', asyncHandler(async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowStateRequest(ipKey(req))) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many state requests in a short time. Please wait a minute and try again.' });
  }
  try {
    const saved = await stateStore.read();
    return res.json({
      ok: true,
      state: saved?.state || null,
      updatedAt: saved?.updatedAt || null,
    });
  } catch (error) {
    return next(error);
  }
}));

app.put('/api/state', asyncHandler(async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowStateRequest(ipKey(req))) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many state requests in a short time. Please wait a minute and try again.' });
  }
  const normalized = normalizeState(req.body?.state);
  if (!normalized) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_state',
      message: 'The saved app state is not valid. Nothing was written.',
    });
  }
  try {
    const saved = await stateStore.write(normalized);
    return res.json({ ok: true, updatedAt: saved.updatedAt });
  } catch (error) {
    return next(error);
  }
}));

app.delete('/api/state', asyncHandler(async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowStateRequest(ipKey(req))) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many state requests in a short time. Please wait a minute and try again.' });
  }
  try {
    await stateStore.clear();
    return res.json({ ok: true, cleared: true });
  } catch (error) {
    return next(error);
  }
}));

function compactCount(value) {
  if (!value) return null;
  const match = String(value).replace(',', '.').match(/([\d.]+)\s*([KMB])?/i);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return null;
  const multiplier = { k: 1e3, m: 1e6, b: 1e9 }[(match[2] || '').toLowerCase()] || 1;
  return Math.round(number * multiplier);
}

function bgUrl(style = '') {
  const match = style.match(/background-image\s*:\s*url\((['"]?)(.*?)\1\)/i);
  return match ? match[2] : null;
}

function normalizeName(value) {
  return String(value || '').trim().replace(/^@/, '');
}

function normalizeUsername(value) {
  let name = normalizeName(value);
  try {
    if (/^https?:\/\//i.test(name) || /^t\.me\//i.test(name)) {
      const url = new URL(/^https?:\/\//i.test(name) ? name : `https://${name}`);
      if (!/(^|\.)t\.me$/i.test(url.hostname)) return null;
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 's') parts.shift();
      if (parts.length !== 1) return null;
      name = parts[0];
    }
  } catch {
    return null;
  }
  if (/^[+]/.test(name) || /^(joinchat|addstickers|proxy|socks|share|iv|login|confirmphone)$/i.test(name)) return null;
  if (!/^[A-Za-z0-9_]{3,64}$/.test(name)) return null;
  return name;
}

function parsePost($, node, username) {
  const message = $(node).is('.tgme_widget_message') ? $(node) : $(node).find('.tgme_widget_message').first();
  if (!message.length) return null;
  const dataPost = message.attr('data-post') || '';
  const match = dataPost.match(/^([^/]+)\/(\d+)$/);
  const channel = match ? match[1] : username;
  const messageId = match ? Number(match[2]) : null;
  if (!messageId) return null;

  const timeEl = message.find('time[datetime]').first();
  const datetime = timeEl.attr('datetime') || null;

  const viewsEl = message.find('.tgme_widget_message_views').first();
  const viewsRaw = viewsEl.length ? viewsEl.text().trim() : null;
  const views = compactCount(viewsRaw);

  const textEl = message.find('.tgme_widget_message_text').first();
  const rawTextHtml = textEl.length ? textEl.html() || '' : '';
  const cleanHtml = sanitizeHtml(rawTextHtml, {
    allowedTags: ['a', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre', 'br', 'blockquote', 'span'],
    allowedAttributes: { a: ['href', 'target', 'rel'], span: ['class'] },
    allowedSchemes: ['http', 'https', 'tg', 'mailto'],
    allowedSchemesAppliedToAttributes: ['href'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'nofollow noopener noreferrer' }),
      'tg-spoiler': sanitizeHtml.simpleTransform('span', { class: 'spoiler' }),
    },
  }).trim();
  const $text = cheerio.load(`<div id="t">${cleanHtml}</div>`, null, false);
  $text('#t br').replaceWith('\n');
  const text = $text('#t').text().replace(/\n{3,}/g, '\n\n').trim();

  const photos = [];
  message.find('.tgme_widget_message_photo_wrap').each((_, el) => {
    const url = bgUrl($(el).attr('style') || '');
    if (url && !photos.includes(url)) photos.push(url);
  });

  let videoThumb = null;
  message.find('.tgme_widget_message_video_thumb').each((_, el) => {
    if (!videoThumb) videoThumb = bgUrl($(el).attr('style') || '');
  });
  if (!videoThumb) {
    message.find('[class*="video"]').each((_, el) => {
      if (!videoThumb) videoThumb = bgUrl($(el).attr('style') || '');
    });
  }

  const linkEl = message.find('.tgme_widget_message_link_preview').first();
  let linkPreview = null;
  if (linkEl.length) {
    const imageEl = linkEl.find('.link_preview_image').first();
    let image = imageEl.attr('src') || bgUrl(imageEl.attr('style') || '');
    if (!image) image = linkEl.find('img').first().attr('src') || null;
    linkPreview = {
      site: linkEl.find('.link_preview_site_name').first().text().trim() || null,
      title: linkEl.find('.link_preview_title').first().text().trim() || null,
      description: linkEl.find('.link_preview_description').first().text().trim() || null,
      image: image || null,
      url: null,
    };
  }

  let forwardedFrom = null;
  const isForwarded = message.find('.tgme_widget_message_forwarded_from').length > 0;
  const fwdEl = message.find('.tgme_widget_message_forwarded_from_name').first();
  if (fwdEl.length) {
    const name = fwdEl.text().trim();
    if (name) {
      const anchor = fwdEl.closest('a');
      forwardedFrom = { name, href: anchor.attr('href') || null };
    }
  }

  let replyTo = null;
  const replyEl = message.find('.tgme_widget_message_reply').first();
  if (replyEl.length) {
    const author = replyEl.find('.tgme_widget_message_owner_name').first().text().trim();
    const snippet = replyEl.clone().find('.tgme_widget_message_owner_name').remove().end().text().replace(author, '').trim();
    replyTo = {
      url: replyEl.attr('href') || null,
      author: author || null,
      snippet: snippet ? snippet.slice(0, 180) : null,
    };
  }

  const hasMedia = photos.length > 0 || Boolean(videoThumb);
  const hasLinkPreview = Boolean(linkPreview && (linkPreview.title || linkPreview.image));
  if (!text && !hasMedia && !hasLinkPreview) return null;

  return {
    id: `${channel.toLowerCase()}/${messageId}`,
    channel: channel.toLowerCase(),
    channelUsername: channel,
    messageId,
    url: `https://t.me/${channel}/${messageId}`,
    datetime,
    views,
    viewsRaw,
    text,
    textHtml: cleanHtml,
    photos,
    videoThumb,
    linkPreview: hasLinkPreview ? linkPreview : null,
    isForwarded,
    forwardedFrom,
    replyTo,
    hasMedia,
  };
}

export function parseChannelPage(html, requestedUsername) {
  const $ = cheerio.load(html);
  const info = $('.tgme_channel_info').first();
  const title = info.find('.tgme_channel_info_header_title').first().text().trim()
    || $('.tgme_header_title').first().text().trim()
    || null;
  const username = info.find('.tgme_channel_info_header_username').first().text().trim().replace(/^@/, '')
    || requestedUsername;
  const counterText = info.find('.tgme_channel_info_counter').first().text().trim();
  const subscribers = compactCount(counterText);
  const about = info.find('.tgme_channel_info_description').first().text().trim() || null;

  let avatar = null;
  const avatarEl = info.find('.tgme_page_photo_image').first();
  if (avatarEl.length) {
    avatar = avatarEl.find('img').first().attr('src') || bgUrl(avatarEl.attr('style') || '');
  }
  if (!avatar) {
    const altAvatar = info.find('img').first();
    avatar = altAvatar.length ? altAvatar.attr('src') || null : null;
  }

  const posts = [];
  const seen = new Set();
  $('.tgme_widget_message_wrap, .tgme_widget_message.js-widget_message').each((_, node) => {
    const post = parsePost($, node, username);
    if (post && !seen.has(post.id)) {
      seen.add(post.id);
      posts.push(post);
    }
  });
  posts.sort((a, b) => new Date(a.datetime || 0) - new Date(b.datetime || 0));

  let nextBefore = null;
  // A paged preview contains two controls: "older" (before) above the posts
  // and "newer" (after) below them. Only follow the older control; treating
  // the newer one as a cursor slides the page backwards by a single post.
  const older = $('a.tme_messages_more[data-before], a.tme_messages_more[href*="before="]').last();
  const raw = older.attr('data-before') || older.attr('href') || $('link[rel="prev"]').attr('href') || '';
  const fromBefore = String(raw).match(/[?&]before=(\d+)/);
  const digitsOnly = String(raw).match(/^\d+$/);
  if (fromBefore) nextBefore = fromBefore[1];
  else if (digitsOnly) nextBefore = digitsOnly[0];

  return {
    channel: {
      username,
      usernameLower: username.toLowerCase(),
      title: title || username,
      subscribers,
      subscriberLabel: counterText || null,
      about,
      avatar,
      sourceUrl: `https://t.me/s/${username}`,
    },
    hasChannelInfo: Boolean(title),
    posts,
    nextBefore,
    // A public preview always contains channel metadata. Unknown handles resolve
    // to Telegram's generic landing page, which has neither metadata nor posts.
  };
}

app.get('/api/channel/:name', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowRequest(ipKey(req))) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many fetches in a short time. Please wait a minute and try again.' });
  }
  const username = normalizeUsername(req.params.name);
  if (!username) {
    return res.status(400).json({
      ok: false,
      error: 'invalid_channel',
      message: 'That is not a public channel handle. Use @name or a t.me/name link. Invite links, groups and private chats are not supported.',
    });
  }
  const before = /^\d{1,15}$/.test(String(req.query.before || '')) ? String(req.query.before) : null;
  const upstream = `https://t.me/s/${encodeURIComponent(username)}${before ? `?before=${before}` : ''}`;
  let upstreamRes;
  try {
    upstreamRes = await fetch(upstream, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return res.status(timedOut ? 504 : 502).json({
      ok: false,
      error: timedOut ? 'upstream_timeout' : 'upstream_unreachable',
      message: timedOut ? 'Telegram took too long to answer. Try again in a moment.' : 'Telegram could not be reached from the fetch helper.',
    });
  }
  if (upstreamRes.status === 404) {
    return res.status(404).json({ ok: false, error: 'channel_not_found', message: `No public channel called @${username} was found.` });
  }
  if (!upstreamRes.ok) {
    return res.status(502).json({ ok: false, error: 'upstream_error', message: `Telegram answered with status ${upstreamRes.status}. Try again in a moment.` });
  }
  const html = await upstreamRes.text().catch(() => '');
  const parsed = parseChannelPage(html, username);
  if (!parsed.hasChannelInfo) {
    return res.status(422).json({
      ok: false,
      error: 'not_public_channel',
      message: `@${username} is not available as a public channel preview. Private channels, groups and chats cannot be read.`,
    });
  }
  parsed.channel.usernameLower = parsed.channel.username.toLowerCase();
  parsed.channel.sourceUrl = `https://t.me/s/${parsed.channel.username}`;
  return res.json({
    ok: true,
    channel: parsed.channel,
    posts: parsed.posts,
    nextBefore: parsed.nextBefore,
  });
}));

function forwardHandle(name, href) {
  const fromHref = String(href || '').match(/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{3,64})(?:[/?#]|$)/i);
  if (fromHref && !['s', 'c', 'joinchat'].includes(fromHref[1].toLowerCase())) return fromHref[1].toLowerCase();
  const fromName = String(name || '').match(/@([A-Za-z0-9_]{3,64})/);
  return fromName ? fromName[1].toLowerCase() : null;
}

// Telegram's public stream page often omits the source of a forwarded post.
// The single-post embed usually carries it, but only when the request is not
// served from a stale cache. This endpoint is stateless and is called only for
// forwarded posts already loaded into the saved workspace.
app.get('/api/forward/:name/:id', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!allowRequest(ipKey(req))) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many fetches in a short time. Please wait a minute and try again.' });
  }
  const username = normalizeUsername(req.params.name);
  const messageId = String(req.params.id || '');
  if (!username || !/^\d{1,15}$/.test(messageId)) {
    return res.status(400).json({ ok: false, error: 'invalid_post', message: 'That post address is not valid.' });
  }
  const cacheBust = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const upstream = `https://t.me/${encodeURIComponent(username)}/${encodeURIComponent(messageId)}?embed=1&mode=tme&_=${cacheBust}`;
  let upstreamRes;
  try {
    upstreamRes = await fetch(upstream, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.8',
        'Cache-Control': 'no-cache',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return res.status(timedOut ? 504 : 502).json({ ok: false, error: timedOut ? 'upstream_timeout' : 'upstream_unreachable', message: 'Could not read the forward credit from Telegram.' });
  }
  if (!upstreamRes.ok) {
    return res.status(502).json({ ok: false, error: 'upstream_error', message: 'Telegram did not return this forwarded post.' });
  }
  const html = await upstreamRes.text().catch(() => '');
  const $ = cheerio.load(html);
  const fwdEl = $('.tgme_widget_message_forwarded_from_name').first();
  const name = fwdEl.length ? fwdEl.text().replace(/\s+/g, ' ').trim() : '';
  if (!name) {
    return res.json({ ok: true, forwardedFrom: null, hidden: true });
  }
  const anchor = fwdEl.closest('a');
  const href = anchor.length ? anchor.attr('href') || null : null;
  return res.json({
    ok: true,
    forwardedFrom: {
      name,
      href,
      handle: forwardHandle(name, href),
    },
    hidden: false,
  });
}));

// Static site (development convenience). In the hosted preview these files are
// served from the deployment edge and /api requests are forwarded to this port.
app.use(express.static(SITE_DIR, {
  etag: true,
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    else if (/\.[a-f0-9]{8}\./.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else res.setHeader('Cache-Control', 'public, max-age=86400');
  },
}));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return res.sendFile(path.join(SITE_DIR, 'index.html'));
});

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'not_found', message: 'Unknown endpoint.' }));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'payload_too_large', message: 'That app state is larger than the backend accepts (8 MB).' });
  }
  if (error instanceof SyntaxError && error?.status === 400) {
    return res.status(400).json({ ok: false, error: 'invalid_json', message: 'The request body was not valid JSON.' });
  }
  console.error('[desitel] request failed:', error?.message || error);
  return res.status(500).json({ ok: false, error: 'internal_error', message: 'DeSiTel’s backend hit an unexpected error.' });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
let server = null;
if (isMain) {
  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`DeSiTel is listening on http://localhost:${PORT} (data: ${DATA_FILE})`);
  });
  function shutdown() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 2500).unref();
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

export { app, stateStore };
