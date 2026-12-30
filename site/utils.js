export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function safeHttpUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

const RESERVED = new Set(['joinchat', 'addstickers', 'proxy', 'socks', 'share', 'iv', 'login', 'confirmphone']);

function validateHandle(value) {
  const handle = String(value || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{3,64}$/.test(handle)) return null;
  if (RESERVED.has(handle.toLowerCase())) return null;
  return handle.toLowerCase();
}

function parseOneToken(rawToken) {
  let token = String(rawToken || '').trim()
    .replace(/^[\(\[\{"'<]+/, '')
    .replace(/[)\]\}>.,;!?"']+$/g, '');
  if (!token) return null;
  if (token.startsWith('@')) {
    const rawHandle = token.slice(1);
    if (/^[A-Za-z0-9_]{3,64}$/.test(rawHandle) && RESERVED.has(rawHandle.toLowerCase())) {
      return { error: 'That handle is reserved by Telegram.' };
    }
    const handle = validateHandle(rawHandle);
    return handle ? { handle } : { error: 'Not a valid public channel handle.' };
  }
  const looksLikeTelegram = /^(https?:\/\/)?(www\.)?(t\.me|telegram\.me|telegram\.dog)\//i.test(token);
  if (looksLikeTelegram) {
    try {
      const url = new URL(/^https?:\/\//i.test(token) ? token : `https://${token}`);
      if (!/(^|\.)(t\.me|telegram\.me|telegram\.dog)$/i.test(url.hostname)) {
        return { error: 'Only t.me channel links work.' };
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0]?.toLowerCase() === 's') parts.shift();
      const first = parts[0] || '';
      if (!first || first.startsWith('+') || first.startsWith('joinchat') || first.toLowerCase() === 'c') {
        return { error: 'Invite links, private channels and groups are not supported.' };
      }
      if (parts.length > 1 && !/^\d+$/.test(parts[1])) {
        return { error: 'Paste the channel link, not a deeper Telegram link.' };
      }
      if (parts.length > 2) {
        return { error: 'Paste the channel link, not a deeper Telegram link.' };
      }
      const handle = validateHandle(first);
      return handle ? { handle } : { error: 'Not a valid public channel handle.' };
    } catch {
      return { error: 'That link could not be read.' };
    }
  }
  if (/^[A-Za-z0-9_]{3,64}$/.test(token)) {
    const handle = validateHandle(token);
    return handle ? { handle } : { error: 'That handle is reserved by Telegram.' };
  }
  if (/^https?:\/\//i.test(token)) return { error: 'Only t.me channel links work.' };
  return { error: 'Not a public channel handle.' };
}

export function parseChannelInput(text) {
  const tokens = String(text || '').split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  const seenInvalid = new Set();
  for (const raw of tokens) {
    const parsed = parseOneToken(raw);
    if (!parsed) continue;
    if (parsed.handle) {
      if (!seen.has(parsed.handle)) {
        seen.add(parsed.handle);
        valid.push(parsed.handle);
      }
    } else if (!seenInvalid.has(raw)) {
      seenInvalid.add(raw);
      invalid.push({ token: raw, message: parsed.error });
    }
  }
  return { valid, invalid };
}

export function compactNumber(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (Math.abs(n) >= 1e9) return `${trimZero(n / 1e9)}B`;
  if (Math.abs(n) >= 1e6) return `${trimZero(n / 1e6)}M`;
  if (Math.abs(n) >= 1e4) return `${trimZero(n / 1e3)}K`;
  return n.toLocaleString('en-US');
}

function trimZero(number) {
  return (Math.round(number * 10) / 10).toString().replace(/\.0$/, '');
}

export function formatViews(value) {
  return value == null ? 'Views not shown' : `${compactNumber(value)} views`;
}

export function formatCount(value) {
  return value == null ? '—' : compactNumber(value);
}

export function parseDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatRelative(value, now = new Date()) {
  const date = parseDate(value);
  if (!date) return 'Time unknown';
  const diff = Math.max(0, now.getTime() - date.getTime());
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < 45_000) return 'just now';
  if (diff < hour) return `${Math.round(diff / minute)}m ago`;
  if (diff < day) return `${Math.round(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' }).format(date);
}

export function formatFullDate(value) {
  const date = parseDate(value);
  if (!date) return 'Time unknown';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

export function formatTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date);
}

export function dayKey(dateLike) {
  const date = parseDate(dateLike);
  if (!date) return null;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function dateFromDayKey(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(date, amount) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + amount);
  return next;
}

export function dayLabel(key, todayKey) {
  if (key === todayKey) return 'Today';
  const today = dateFromDayKey(todayKey);
  const yesterday = addDays(today, -1);
  if (key === dayKey(yesterday)) return 'Yesterday';
  const date = dateFromDayKey(key);
  const sameYear = date.getFullYear() === today.getFullYear();
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' }).format(date);
}

export function shortDay(key) {
  const date = dateFromDayKey(key);
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(date);
}

export function shortDate(key) {
  const date = dateFromDayKey(key);
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(date);
}

export function parseDateValue(value) {
  const date = parseDate(value);
  return date ? date.getTime() : 0;
}

export function archiveUrl(postUrl) {
  return `https://archive.ph/?run=1&url=${encodeURIComponent(postUrl)}`;
}

export function telegramPostUrl(channel, messageId) {
  return `https://t.me/${encodeURIComponent(channel)}/${encodeURIComponent(messageId)}`;
}

export function slugify(value) {
  return String(value || 'list').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'list';
}

export function hashString(value) {
  let hash = 2166136261;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function toneFor(handle) {
  return hashString(handle) % 6;
}

export function initialFor(title, handle) {
  const source = String(title || handle || '?').trim();
  const match = source.match(/[\p{L}\p{N}]/u);
  return (match ? match[0] : '?').toUpperCase();
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clampText(value, max = 140) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
