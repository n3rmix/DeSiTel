import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeSuggestions,
  computeTrends,
  dedupePopular,
  extractCandidates,
  forwardDisplay,
  randomMix,
  searchPosts,
  spotlightByChannel,
} from '../site/insights.js';

const LOCAL_NOON = (year, monthIndex, day) => new Date(year, monthIndex, day, 12, 0, 0);

function post(overrides = {}) {
  return {
    id: `${overrides.channel || 'alpha'}/${overrides.messageId || 1}`,
    channel: 'alpha',
    messageId: 1,
    url: 'https://t.me/alpha/1',
    datetime: LOCAL_NOON(2026, 11, 30).toISOString(),
    views: 100,
    text: '',
    photos: [],
    linkPreview: null,
    forwardedFrom: null,
    forwardLookup: null,
    ...overrides,
  };
}

test('extractCandidates finds words and phrases while skipping stop words', () => {
  const candidates = extractCandidates('The AI and EU chip plan is here. https://example.com/a');
  const keys = [...candidates.keys()];
  assert.ok(keys.includes('ai'));
  assert.ok(keys.includes('eu'));
  assert.ok(keys.includes('chip'));
  assert.ok(keys.includes('chip plan'));
  assert.ok(!keys.includes('the'));
  assert.ok(!keys.includes('and'));
  assert.ok(!keys.includes('is'));
  assert.ok(!keys.some((key) => key.includes('example')));
  assert.equal(candidates.get('ai').displayForms.has('AI'), true);
  assert.equal(candidates.get('chip plan').type, 'phrase');
});

test('computeTrends distinguishes empty today, missing history and real surges', () => {
  const now = LOCAL_NOON(2026, 11, 30);
  const empty = computeTrends([
    post({ datetime: LOCAL_NOON(2026, 11, 29).toISOString(), text: 'hydrogen electrolyser pilot' }),
  ], now);
  assert.equal(empty.status, 'empty_today');

  const needsHistory = computeTrends([
    post({ datetime: now.toISOString(), text: 'hydrogen electrolyser plant' }),
    post({ channel: 'beta', messageId: 2, datetime: now.toISOString(), text: 'hydrogen electrolyser funding' }),
  ], now);
  assert.equal(needsHistory.status, 'needs_history');

  const posts = [
    // Two earlier active days with the same topic in only one channel.
    post({ datetime: LOCAL_NOON(2026, 11, 26).toISOString(), text: 'Hydrogen electrolyser factory opens' }),
    post({ channel: 'beta', messageId: 2, datetime: LOCAL_NOON(2026, 11, 28).toISOString(), text: 'Weather warning issued for the coast' }),
    // Today: hydrogen electrolyser appears in two channels, tidal in two new channels.
    post({ channel: 'alpha', messageId: 3, datetime: now.toISOString(), text: 'Hydrogen electrolyser plant funded; tidal power trial starts' }),
    post({ channel: 'beta', messageId: 4, datetime: now.toISOString(), text: 'Hydrogen electrolyser funding; tidal power expansion' }),
    post({ channel: 'gamma', messageId: 5, datetime: now.toISOString(), text: 'Weather warning issued for the coast' }),
  ];
  const trend = computeTrends(posts, now, { historyDays: 6, limit: 12 });
  assert.equal(trend.status, 'ok');
  assert.equal(trend.todayPostCount, 3);
  assert.equal(trend.todayChannelCount, 3);
  assert.deepEqual(trend.baselineDays, ['2026-12-26', '2026-12-28']);
  assert.equal(trend.chartDays.length, 7);
  assert.equal(trend.chartDays.at(-1).isToday, true);
  assert.equal(new Set(trend.chartDays.map((day) => day.key)).size, 7);
  assert.equal(trend.chartDays[0].key, '2026-12-24');
  assert.equal(trend.chartDays.filter((day) => day.isToday).length, 1);

  const tidal = trend.trends.find((item) => item.key === 'tidal');
  assert.ok(tidal);
  assert.equal(tidal.type, 'word');
  assert.equal(tidal.isNew, true);
  assert.equal(tidal.todayChannels, 2);
  assert.equal(tidal.baselineAvg, 0);
  assert.equal(tidal.lift, null);

  const hydrogen = trend.trends.find((item) => item.key === 'hydrogen');
  assert.ok(hydrogen);
  assert.equal(hydrogen.todayChannels, 2);
  assert.equal(hydrogen.baselineAvg, 0.5);
  assert.equal(hydrogen.excess, 1.5);
  assert.equal(hydrogen.lift, 4);

  const phrase = trend.trends.find((item) => item.key === 'hydrogen electrolyser');
  assert.ok(phrase);
  assert.equal(phrase.type, 'phrase');

  // New topics with an excess of 2 outrank the 1.5 excess lift of hydrogen.
  const power = trend.trends.find((item) => item.key === 'power');
  assert.ok(power);
  assert.equal(power.isNew, true);
  assert.equal(trend.trends[0].excess, 2);
  assert.equal(trend.trends[0].isNew, true);
  assert.ok(trend.trends.indexOf(tidal) < trend.trends.indexOf(hydrogen));
  assert.ok(trend.chartDays.every((day) => typeof day.weekday === 'string' && day.weekday.length > 0));
  assert.ok(trend.mostMentionedToday.some((item) => item.key === 'hydrogen'));
});

test('computeTrends reports a steady day honestly', () => {
  const now = LOCAL_NOON(2026, 11, 30);
  const posts = [
    post({ datetime: LOCAL_NOON(2026, 11, 29).toISOString(), text: 'Alpine glacier survey results' }),
    post({ channel: 'beta', messageId: 2, datetime: LOCAL_NOON(2026, 11, 29).toISOString(), text: 'Alpine glacier survey report' }),
    post({ channel: 'alpha', messageId: 3, datetime: now.toISOString(), text: 'Alpine glacier survey update' }),
    post({ channel: 'beta', messageId: 4, datetime: now.toISOString(), text: 'Alpine glacier survey photos' }),
  ];
  const trend = computeTrends(posts, now);
  assert.equal(trend.status, 'no_surges');
  assert.deepEqual(trend.trends, []);
  assert.ok(trend.mostMentionedToday.some((item) => item.key === 'alpine'));
});

test('dedupePopular folds matching copies and keeps the most-viewed version', () => {
  const caption = 'Regional grid operators publish the winter capacity outlook for 2027';
  const posts = [
    post({ channel: 'alpha', messageId: 1, views: 120, text: caption }),
    post({ channel: 'beta', messageId: 2, views: 980, text: `${caption}!` }),
    post({ channel: 'gamma', messageId: 3, views: 50, text: 'ok' }),
    post({ channel: 'alpha', messageId: 4, views: 75, text: 'Another short note' }),
    post({ channel: 'alpha', messageId: 5, views: null, text: 'Views missing on the public page for this one' }),
  ];
  const ranked = dedupePopular(posts);
  assert.equal(ranked.length, 4);
  assert.equal(ranked[0].id, 'beta/2');
  assert.equal(ranked[0].copiesCount, 2);
  assert.equal(ranked[0].otherCopies, 1);
  assert.deepEqual(ranked[0].copyChannels, ['alpha']);
  // Short captions are never merged just because they are short.
  assert.equal(ranked.filter((item) => item.text === 'ok' || item.text === 'Another short note').length, 2);
  assert.equal(ranked.at(-1).id, 'alpha/5');
});

test('dedupePopular merges captionless posts that share a link preview', () => {
  const preview = { title: 'Quarterly security bulletin', description: 'A long shared description of the bulletin' };
  const ranked = dedupePopular([
    post({ channel: 'alpha', messageId: 1, views: 10, text: '', linkPreview: preview }),
    post({ channel: 'beta', messageId: 2, views: 20, text: '', linkPreview: preview }),
  ]);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].views, 20);
  assert.equal(ranked[0].copiesCount, 2);
});

test('randomMix is deterministic, balanced across channels and bounded by limit', () => {
  const posts = [];
  for (let i = 1; i <= 8; i += 1) posts.push(post({ channel: 'alpha', messageId: i }));
  for (let i = 1; i <= 2; i += 1) posts.push(post({ channel: 'beta', messageId: i }));
  const one = randomMix(posts, 42, 6);
  const two = randomMix(posts, 42, 6);
  assert.deepEqual(one.map((p) => p.id), two.map((p) => p.id));
  assert.equal(one.length, 6);
  assert.equal(new Set(one.map((p) => p.id)).size, 6);
  assert.equal(one.filter((p) => p.channel === 'beta').length, 2);
  assert.equal(randomMix(posts, 42, 100).length, 10);
  const otherSeed = randomMix(posts, 99, 6);
  assert.notDeepEqual(otherSeed.map((p) => p.id), one.map((p) => p.id));
});

test('spotlightByChannel picks the highest-viewed post and falls back to the newest', () => {
  const picks = spotlightByChannel([
    post({ channel: 'alpha', messageId: 1, views: 50, datetime: LOCAL_NOON(2026, 11, 29).toISOString() }),
    post({ channel: 'alpha', messageId: 2, views: 500, datetime: LOCAL_NOON(2026, 11, 28).toISOString() }),
    post({ channel: 'beta', messageId: 1, views: null, datetime: LOCAL_NOON(2026, 11, 27).toISOString() }),
    post({ channel: 'beta', messageId: 2, views: null, datetime: LOCAL_NOON(2026, 11, 29).toISOString() }),
  ], ['alpha', 'beta', 'gamma']);
  assert.equal(picks.length, 3);
  assert.equal(picks[0].post.id, 'alpha/2');
  assert.equal(picks[1].post.id, 'beta/2');
  assert.equal(picks[2].post, null);
});

test('searchPosts matches short tokens as words, longer tokens as fragments and sorts oldest first', () => {
  const posts = [
    post({ channel: 'alpha', messageId: 1, datetime: LOCAL_NOON(2026, 11, 30).toISOString(), text: 'The hacker said the email was fake' }),
    post({ channel: 'beta', messageId: 2, datetime: LOCAL_NOON(2026, 11, 29).toISOString(), text: 'EU plans new AI rules for chipmakers' }),
    post({ channel: 'alpha', messageId: 3, datetime: LOCAL_NOON(2026, 11, 28).toISOString(), text: 'AI safety summit opens' }),
    post({ channel: 'gamma', messageId: 4, datetime: LOCAL_NOON(2026, 11, 27).toISOString(), text: 'Europe policy desk covers ransomware recovery' }),
    post({ channel: 'gamma', messageId: 5, datetime: LOCAL_NOON(2026, 11, 26).toISOString(), text: 'Ransomware crew claims new victim' }),
  ];

  const ai = searchPosts(posts, 'AI');
  assert.deepEqual(ai.map((item) => item.id), ['alpha/3', 'beta/2']);
  assert.deepEqual(searchPosts(posts, 'eu').map((item) => item.id), ['beta/2']);
  assert.deepEqual(searchPosts(posts, 'ransom').map((item) => item.id), ['gamma/5', 'gamma/4']);
  assert.deepEqual(searchPosts(posts, 'AI rules').map((item) => item.id), ['beta/2']);
  assert.deepEqual(searchPosts(posts, ''), []);
});

test('searchPosts looks in channel details, link previews, replies and forward credits', () => {
  const posts = [
    post({ channel: 'alpha', messageId: 1, text: 'Plain body', linkPreview: { title: 'Grid resilience review', description: 'Winter planning', site: 'Example News' } }),
    post({ channel: 'alpha', messageId: 2, text: 'Plain body', replyTo: { author: 'Desk Editor', snippet: 'Check the annex' } }),
    post({ channel: 'alpha', messageId: 3, text: 'Plain body', forwardLookup: { name: 'Source Weekly', handle: 'sourceweekly' } }),
    post({ channel: 'alpha', messageId: 4, text: 'Plain body' }),
  ];
  const lookup = (channel) => (channel === 'alpha' ? { title: 'Signal Monitor', about: 'Tracks undersea cables' } : null);
  assert.deepEqual(searchPosts(posts, 'resilience', lookup).map((p) => p.messageId), [1]);
  assert.deepEqual(searchPosts(posts, 'undersea', lookup).map((p) => p.messageId), [1, 2, 3, 4]);
  assert.deepEqual(searchPosts(posts, 'desk editor', lookup).map((p) => p.messageId), [2]);
  assert.deepEqual(searchPosts(posts, 'sourceweekly', lookup).map((p) => p.messageId), [3]);
});

test('computeSuggestions groups forward sources and excludes channels already followed', () => {
  const posts = [
    post({ channel: 'alpha', messageId: 1, datetime: LOCAL_NOON(2026, 11, 29).toISOString(), forwardedFrom: { name: 'Source One', handle: 'sourceone', href: 'https://t.me/sourceone/10' } }),
    post({ channel: 'beta', messageId: 2, datetime: LOCAL_NOON(2026, 11, 28).toISOString(), forwardedFrom: { name: 'Source One', href: 'https://t.me/sourceone/11' } }),
    post({ channel: 'alpha', messageId: 3, datetime: LOCAL_NOON(2026, 11, 27).toISOString(), forwardLookup: { resolved: true, name: 'Source Two', handle: 'sourcetwo', hidden: false } }),
    post({ channel: 'beta', messageId: 4, datetime: LOCAL_NOON(2026, 11, 26).toISOString(), forwardedFrom: { name: 'Mystery Wire' } }),
    post({ channel: 'gamma', messageId: 5, datetime: LOCAL_NOON(2026, 11, 25).toISOString(), forwardedFrom: { name: 'Mystery Wire' } }),
    post({ channel: 'alpha', messageId: 6, datetime: LOCAL_NOON(2026, 11, 24).toISOString(), forwardedFrom: { name: 'Alpha', href: 'https://t.me/alpha/9' } }),
    post({ channel: 'alpha', messageId: 7, datetime: LOCAL_NOON(2026, 11, 24).toISOString(), forwardLookup: { resolved: true, name: null, hidden: true } }),
    post({ channel: 'beta', messageId: 8, datetime: LOCAL_NOON(2026, 11, 24).toISOString(), forwardedFrom: { name: 'Derived Source', href: 'https://t.me/derivedsource/3' } }),
  ];
  const suggestions = computeSuggestions(posts, ['alpha', 'beta']);
  const keys = suggestions.map((item) => item.key);
  assert.ok(!keys.some((key) => key.includes('alpha')));
  assert.ok(!keys.some((key) => key.includes('hidden')));

  const sourceOne = suggestions[0];
  assert.equal(sourceOne.key, 'handle:sourceone');
  assert.equal(sourceOne.handle, 'sourceone');
  assert.equal(sourceOne.channelCount, 2);
  assert.equal(sourceOne.forwards, 2);
  assert.deepEqual(sourceOne.channels.sort(), ['alpha', 'beta']);
  assert.equal(sourceOne.samplePost.id, 'alpha/1');
  assert.ok(sourceOne.latestAt);

  const mystery = suggestions.find((item) => item.name === 'Mystery Wire');
  assert.ok(mystery);
  assert.equal(mystery.handle, null);
  assert.equal(mystery.channelCount, 2);
  assert.equal(mystery.forwards, 2);

  const sourceTwo = suggestions.find((item) => item.handle === 'sourcetwo');
  assert.ok(sourceTwo);
  assert.equal(sourceTwo.forwards, 1);

  const derived = suggestions.find((item) => item.name === 'Derived Source');
  assert.equal(derived.handle, 'derivedsource');
});

test('forwardDisplay prefers stored Telegram credit then enrichment result', () => {
  assert.equal(forwardDisplay({}), null);
  assert.equal(forwardDisplay({ forwardLookup: { name: 'Enriched Wire' } }), 'Enriched Wire');
  assert.equal(forwardDisplay({
    forwardedFrom: { name: 'Stored Wire' },
    forwardLookup: { name: 'Enriched Wire' },
  }), 'Stored Wire');
});
