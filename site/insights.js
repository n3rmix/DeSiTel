import {
  addDays, dayKey, parseDate, parseDateValue, shortDate, shortDay, dateFromDayKey,
} from './utils.js?v=10';

const STOP_WORDS = new Set(`
the a an and or but if then than so because as of to in on at for with from by about into over after before between under above
is are was were be been being am do does did doing have has had having will would shall should can could may might must
it its this that these those they them their theirs he him his she her hers we us our ours you your yours i me my mine
who whom whose which what when where why how not no nor only own same too very just also more most some such any all both
each few other others again further once here there now new news one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion first last via per said says still even ever
never while amid against among within without across around through during including according report reports reported
update updates breaking watch read share click link links full story stories latest today yesterday tomorrow year years day days
week weeks month months time times people person thing things make makes made get gets got go goes went going come comes came
take takes took see sees saw look looks looked want wants wanted know knows knew think thinks thought say says tell tells told
give gives gave find finds found use uses used using work works worked help helps helped call calls called need needs needed
keep keeps kept let lets put puts set sets show shows shown try tries tried ask asks asked seem seems become became begin begins
began leave leaves left feel feels felt bring brings brought happen happens happened write writes wrote provide provides provided
offer offers offered pay pays paid meet meets met run runs ran move moves moved live lives lived believe believes hold holds held
turn turns turned start starts started may might etc amp vs via according report reports report says according
january february march april june july august september october november december jan feb mar apr may jun jul aug sep sept oct nov dec
monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun
telegram channel channels post posts user users people join follow subscribe click here watch video videos photo photos image images
said will over under just also very much many more most some than then them they this that with from have been were will would
der die das den dem des ein eine einen einem einer eines oder aber doch wenn dann als wie wo wer was warum wieso weil dass
mit von zu zum zur im in am an auf aus bei beim nach seit vom vor über unter durch für gegen ohne um bis ist sind war waren
wird werden wurde wurden hat haben hatte hatten kann können konnte konnten muss müssen musste soll sollen will wollen darf dürfen
mag mögen ich du er sie es wir ihr ihnen mir dich uns euch mein meine meinen meinem meiner dein deine sein seine seinen ihre ihren
ihrem ihr unsere unseren unserem unserer dieser diese dieses diesen diesem jener jene jenes alle allen allem aller beide beiden
etwas nichts mehr sehr auch nur schon noch immer jetzt hier dort heute gestern morgen weiter neue neuen neuer neues aktuell aktuelle
aktuellen berichtet bericht beitrag beitrags lesen ganze ganzen ganzer ganzes zwischen nachdem während obwohl damit dabei dafür
dagegen deshalb denn rund circa etwa fast bereits erst erstmals wieder erneut niemand jemand man manche manchmal mal eben halt ja nein
januar februar märz april mai juni juli august september oktober november dezember montag dienstag mittwoch donnerstag freitag samstag sonntag
`.trim().split(/\s+/));

function normalizeTokenKey(raw) {
  return raw.replace(/^#/, '').replace(/’/g, "'").toLowerCase();
}

function qualifiesToken(raw) {
  const token = raw.replace(/^#/, '');
  if (!/\p{L}/u.test(token)) return false;
  const key = normalizeTokenKey(raw);
  if (STOP_WORDS.has(key)) return false;
  if (token.length >= 3) return true;
  // Keep meaningful two-letter acronyms such as AI, EU, US and KI.
  return token.length === 2 && /^[A-ZÄÖÜ]{2}$/.test(token);
}

export function extractCandidates(text) {
  const out = new Map();
  const add = (key, type, display) => {
    let entry = out.get(key);
    if (!entry) {
      entry = { key, type, count: 0, displayForms: new Map() };
      out.set(key, entry);
    }
    entry.count += 1;
    entry.displayForms.set(display, (entry.displayForms.get(display) || 0) + 1);
  };

  const cleaned = String(text || '')
    .normalize('NFC')
    .replace(/https?:\/\/[^\s]+/gi, ' ')
    .replace(/\bwww\.[^\s]+/gi, ' ')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, ' ')
    .replace(/\b(?:t\.me|telegram\.me)\/[^\s]+/gi, ' ');

  const sentences = cleaned.split(/[\n\r.!?…;:]+/u);
  for (const sentence of sentences) {
    const rawTokens = sentence.match(/#?[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) || [];
    if (!rawTokens.length) continue;
    const parts = rawTokens.map((raw) => {
      const token = raw.replace(/^#/, '').replace(/[-'’]+$/g, '');
      if (!qualifiesToken(token)) return null;
      return { token, key: normalizeTokenKey(token) };
    });
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part) continue;
      add(part.key, 'word', part.token);
      if (i < parts.length - 1 && parts[i + 1]) {
        const next = parts[i + 1];
        add(`${part.key} ${next.key}`, 'phrase', `${part.token} ${next.token}`);
      }
    }
  }
  return out;
}

function chooseDisplay(displayForms) {
  let best = '';
  let bestCount = -1;
  let bestUppercase = -1;
  for (const [form, count] of displayForms) {
    const uppercase = (form.match(/\p{Lu}/gu) || []).length;
    if (count > bestCount || (count === bestCount && uppercase > bestUppercase)) {
      best = form;
      bestCount = count;
      bestUppercase = uppercase;
    }
  }
  return best.replace(/\s+/g, ' ').trim();
}

function postTextForTrends(post) {
  const pieces = [post.text, post.linkPreview?.title].filter(Boolean);
  return pieces.join(' ');
}

function emptySets() {
  return new Map();
}

export function computeTrends(posts, nowInput = new Date(), options = {}) {
  const now = parseDate(nowInput) || new Date();
  const historyDays = options.historyDays ?? 6;
  const limit = options.limit ?? 12;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = dayKey(today);
  const chartStart = addDays(today, -historyDays); // historyDays baseline days, then today
  const chartStartKey = dayKey(chartStart);
  const baselineStart = addDays(today, -historyDays);
  const baselineStartKey = dayKey(baselineStart);

  const chartDays = [];
  for (let i = 0; i < historyDays; i += 1) {
    const date = addDays(chartStart, i);
    const key = dayKey(date);
    chartDays.push({
      key,
      weekday: shortDay(key),
      dateLabel: shortDate(key),
      isToday: key === todayKey,
    });
  }
  chartDays.push({
    key: todayKey,
    weekday: shortDay(todayKey),
    dateLabel: shortDate(todayKey),
    isToday: true,
  });

  const validPosts = posts.filter((post) => parseDate(post.datetime));
  const todayPosts = validPosts.filter((post) => dayKey(post.datetime) === todayKey);
  const historyPosts = validPosts.filter((post) => {
    const key = dayKey(post.datetime);
    return key < todayKey && key >= baselineStartKey;
  });
  const baselineDayKeys = [...new Set(historyPosts.map((post) => dayKey(post.datetime)))].sort();

  const base = {
    todayKey,
    chartDays,
    baselineDays: baselineDayKeys,
    todayPostCount: todayPosts.length,
    historyPostCount: historyPosts.length,
    todayChannelCount: new Set(todayPosts.map((post) => post.channel.toLowerCase())).size,
    terms: [],
    mostMentionedToday: [],
  };

  if (!todayPosts.length) {
    return { ...base, status: 'empty_today', trends: [] };
  }
  if (!baselineDayKeys.length) {
    return { ...base, status: 'needs_history', trends: [] };
  }

  const termMap = new Map();
  const ensure = (key, type) => {
    let entry = termMap.get(key);
    if (!entry) {
      entry = {
        key,
        type,
        displayForms: new Map(),
        mentionsByDay: new Map(),
        channelsByDay: new Map(),
        lastSeen: 0,
      };
      termMap.set(key, entry);
    }
    return entry;
  };

  for (const post of validPosts) {
    const key = dayKey(post.datetime);
    const inChart = key >= chartStartKey && key <= todayKey;
    if (!inChart) continue;
    const candidates = extractCandidates(postTextForTrends(post));
    if (!candidates.size) continue;
    const channel = String(post.channel || '').toLowerCase();
    const time = parseDateValue(post.datetime);
    for (const candidate of candidates.values()) {
      const entry = ensure(candidate.key, candidate.type);
      for (const [form, count] of candidate.displayForms) {
        entry.displayForms.set(form, (entry.displayForms.get(form) || 0) + count);
      }
      entry.mentionsByDay.set(key, (entry.mentionsByDay.get(key) || 0) + candidate.count);
      let channels = entry.channelsByDay.get(key);
      if (!channels) {
        channels = new Set();
        entry.channelsByDay.set(key, channels);
      }
      channels.add(channel);
      entry.lastSeen = Math.max(entry.lastSeen, time);
    }
  }

  const baselineCount = baselineDayKeys.length;
  const allToday = [];

  for (const entry of termMap.values()) {
    const todayChannels = entry.channelsByDay.get(todayKey)?.size || 0;
    const mentionsToday = entry.mentionsByDay.get(todayKey) || 0;
    if (todayChannels < 2) continue;
    const history = chartDays.map((day) => entry.channelsByDay.get(day.key)?.size || 0);
    const baselineAvg = baselineDayKeys.reduce((sum, key) => sum + (entry.channelsByDay.get(key)?.size || 0), 0) / baselineCount;
    const display = chooseDisplay(entry.displayForms);
    const excess = todayChannels - baselineAvg;
    const item = {
      key: entry.key,
      term: display,
      type: entry.type,
      todayChannels,
      baselineAvg,
      excess,
      lift: baselineAvg > 0 ? todayChannels / baselineAvg : null,
      mentionsToday,
      history,
      historyMax: Math.max(1, ...history),
      isNew: baselineAvg === 0,
      lastSeen: entry.lastSeen,
    };
    allToday.push(item);
    if (baselineAvg === 0 || (todayChannels > baselineAvg && excess >= 0.5 - 1e-9)) {
      // Riser threshold: at least two channels today, and at least half a channel
      // above the average of earlier active days (or not seen in the baseline at all).
      entry.riser = item;
    }
  }

  const trends = [...termMap.values()]
    .filter((entry) => entry.riser)
    .map((entry) => entry.riser)
    .sort((a, b) => (
      (b.excess - a.excess)
      || (b.todayChannels - a.todayChannels)
      || ((b.lift ?? 99) - (a.lift ?? 99))
      || (b.mentionsToday - a.mentionsToday)
      || a.term.localeCompare(b.term)
    ))
    .slice(0, limit)
    .map((item, index) => ({ ...item, rank: index + 1 }));

  const mostMentionedToday = allToday
    .sort((a, b) => (b.todayChannels - a.todayChannels) || (b.mentionsToday - a.mentionsToday) || a.term.localeCompare(b.term))
    .slice(0, 6);

  return {
    ...base,
    status: trends.length ? 'ok' : 'no_surges',
    trends,
    mostMentionedToday,
  };
}

export function copyKeyForPost(post) {
  const preview = post.linkPreview || {};
  const raw = [post.text, preview.title, preview.description].filter(Boolean).join(' ');
  const normalized = String(raw)
    .normalize('NFC')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[a-z0-9_]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (normalized.length < 24) return `id:${post.id}`;
  return normalized.split(/\s+/).slice(0, 90).join(' ');
}

export function dedupePopular(posts) {
  const groups = new Map();
  for (const post of posts) {
    const key = copyKeyForPost(post);
    const list = groups.get(key);
    if (list) list.push(post);
    else groups.set(key, [post]);
  }
  const bestOf = (group) => [...group].sort((a, b) => {
    const av = Number.isFinite(a.views) ? a.views : -1;
    const bv = Number.isFinite(b.views) ? b.views : -1;
    return (bv - av) || (parseDateValue(b.datetime) - parseDateValue(a.datetime));
  })[0];

  const items = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => {
      const av = Number.isFinite(a.views) ? a.views : -1;
      const bv = Number.isFinite(b.views) ? b.views : -1;
      return (bv - av) || (parseDateValue(b.datetime) - parseDateValue(a.datetime));
    });
    const best = bestOf(group);
    const copyChannels = [...new Set(sorted.filter((p) => p.id !== best.id).map((p) => p.channel.toLowerCase()))];
    items.push({
      ...best,
      copiesCount: group.length,
      otherCopies: group.length - 1,
      copyChannels,
      copies: sorted,
    });
  }
  return items.sort((a, b) => {
    const av = Number.isFinite(a.views) ? a.views : -1;
    const bv = Number.isFinite(b.views) ? b.views : -1;
    return (bv - av) || (parseDateValue(b.datetime) - parseDateValue(a.datetime));
  });
}

export function mulberry32(seed) {
  let t = (Number(seed) || 1) >>> 0;
  return function random() {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleWithRng(array, rng) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function randomMix(posts, seed = 1, limit = 18) {
  const rng = mulberry32(seed);
  const byChannel = new Map();
  for (const post of posts) {
    const channel = String(post.channel || '').toLowerCase();
    if (!byChannel.has(channel)) byChannel.set(channel, []);
    byChannel.get(channel).push(post);
  }
  const channelOrder = shuffleWithRng([...byChannel.keys()], rng);
  const queues = new Map(channelOrder.map((channel) => [channel, shuffleWithRng(byChannel.get(channel), rng)]));
  const out = [];
  let remaining = posts.length;
  while (out.length < limit && remaining > 0) {
    for (const channel of channelOrder) {
      if (out.length >= limit) break;
      const queue = queues.get(channel);
      if (queue.length) {
        out.push(queue.shift());
        remaining -= 1;
      }
    }
  }
  return out;
}

function pickBestPost(posts) {
  return [...posts].sort((a, b) => {
    const av = Number.isFinite(a.views) ? a.views : -1;
    const bv = Number.isFinite(b.views) ? b.views : -1;
    return (bv - av) || (parseDateValue(b.datetime) - parseDateValue(a.datetime));
  })[0] || null;
}

export function spotlightByChannel(posts, channels) {
  const grouped = new Map();
  for (const post of posts) {
    const channel = String(post.channel || '').toLowerCase();
    if (!grouped.has(channel)) grouped.set(channel, []);
    grouped.get(channel).push(post);
  }
  return channels.map((channel) => ({
    channel: String(channel).toLowerCase(),
    post: pickBestPost(grouped.get(String(channel).toLowerCase()) || []),
  }));
}

function searchNormalize(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
}

export function searchTokens(query) {
  return searchNormalize(query).split(/\s+/).map((token) => token.replace(/^[@#]+/, '')).filter(Boolean);
}

export function searchHaystack(post, channelMeta = null) {
  const preview = post.linkPreview || {};
  const forward = post.forwardedFrom || post.forwardLookup || {};
  return searchNormalize([
    post.text,
    preview.title,
    preview.description,
    preview.site,
    post.channel,
    channelMeta?.title,
    channelMeta?.username,
    channelMeta?.about,
    forward.name,
    forward.handle,
    post.replyTo?.author,
    post.replyTo?.snippet,
  ].filter(Boolean).join(' \n '));
}

function tokenMatches(haystack, token) {
  // Very short queries such as "AI", "EU" or "war" should match as words, not
  // inside unrelated words ("said", "europe", "forward"). Longer fragments
  // still support partial matches such as "ransom" for "ransomware".
  if (/^[\p{L}\p{N}]+$/u.test(token) && token.length <= 3) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(haystack);
    } catch {
      return haystack.includes(token);
    }
  }
  return haystack.includes(token);
}

export function searchPosts(posts, query, channelLookup = () => null) {
  const tokens = searchTokens(query);
  if (!tokens.length) return [];
  return posts
    .filter((post) => {
      const haystack = searchHaystack(post, channelLookup(post.channel));
      return tokens.every((token) => tokenMatches(haystack, token));
    })
    .sort((a, b) => (parseDateValue(a.datetime) - parseDateValue(b.datetime)) || (a.messageId - b.messageId));
}

function handleFromForward(forward) {
  if (!forward) return null;
  if (forward.handle && /^[A-Za-z0-9_]{3,64}$/.test(forward.handle)) return forward.handle.toLowerCase();
  const href = String(forward.href || '');
  const hrefMatch = href.match(/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{3,64})(?:[/?#]|$)/i);
  if (hrefMatch && !['s', 'c', 'joinchat'].includes(hrefMatch[1].toLowerCase())) return hrefMatch[1].toLowerCase();
  const nameMatch = String(forward.name || '').match(/@([A-Za-z0-9_]{3,64})/);
  if (nameMatch) return nameMatch[1].toLowerCase();
  return null;
}

export function computeSuggestions(posts, listChannels) {
  const existing = new Set(listChannels.map((channel) => channel.toLowerCase()));
  const groups = new Map();
  for (const post of posts) {
    const forward = (post.forwardedFrom?.name ? post.forwardedFrom : null)
      || (post.forwardLookup?.name ? { ...post.forwardLookup, href: post.forwardLookup.href || null } : null);
    if (!forward?.name) continue;
    const handle = handleFromForward(forward);
    if (handle && existing.has(handle)) continue;
    const name = String(forward.name).replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const key = handle ? `handle:${handle}` : `name:${name.toLowerCase()}`;
    let item = groups.get(key);
    if (!item) {
      item = {
        key,
        name,
        handle,
        forwards: 0,
        channels: new Set(),
        latestAt: 0,
        latestPost: null,
        posts: new Set(),
      };
      groups.set(key, item);
    }
    if (!item.posts.has(post.id)) {
      item.posts.add(post.id);
      item.forwards += 1;
    }
    item.channels.add(String(post.channel || '').toLowerCase());
    const time = parseDateValue(post.datetime);
    if (time > item.latestAt) {
      item.latestAt = time;
      item.latestPost = post;
    }
  }
  return [...groups.values()]
    .map((item) => ({
      key: item.key,
      name: item.name,
      handle: item.handle,
      forwards: item.forwards,
      channelCount: item.channels.size,
      channels: [...item.channels],
      latestAt: item.latestAt ? new Date(item.latestAt).toISOString() : null,
      samplePost: item.latestPost ? {
        id: item.latestPost.id,
        channel: item.latestPost.channel,
        messageId: item.latestPost.messageId,
        url: item.latestPost.url,
        datetime: item.latestPost.datetime,
      } : null,
    }))
    .sort((a, b) => (b.channelCount - a.channelCount) || (b.forwards - a.forwards) || (b.latestAt - a.latestAt));
}

export function forwardDisplay(post) {
  if (post.forwardedFrom?.name) return post.forwardedFrom.name;
  if (post.forwardLookup?.name) return post.forwardLookup.name;
  return null;
}

export function rangeCoverage(posts) {
  const dated = posts.map((post) => parseDate(post.datetime)).filter(Boolean);
  if (!dated.length) return null;
  const min = new Date(Math.min(...dated.map((d) => d.getTime())));
  const max = new Date(Math.max(...dated.map((d) => d.getTime())));
  return { earliest: min, latest: max };
}
