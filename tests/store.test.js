import test from 'node:test';
import assert from 'node:assert/strict';

import { freshState, normalizeState, STARTER_CHANNELS } from '../site/store.js';

test('freshState starts with one ready-to-try list and no posts', () => {
  const state = freshState();
  assert.equal(state.version, 1);
  assert.equal(state.lists.length, 1);
  assert.equal(state.lists[0].id, 'starter');
  assert.equal(state.lists[0].name, 'Signal desk');
  assert.equal(state.lists[0].category, 'General');
  assert.equal(state.lists[0].starter, true);
  assert.deepEqual(state.lists[0].channels, STARTER_CHANNELS);
  assert.equal(state.activeListId, 'starter');
  assert.deepEqual(state.posts, {});
  assert.deepEqual(state.channels, {});
  assert.deepEqual(state.archived, {});
  assert.equal(state.ui.view, 'feed');
  assert.equal(state.ui.lookback, 3);
  assert.equal(state.ui.randomSeed, 48291);
  assert.equal(state.ui.lastFetch, null);
});

test('normalizeState rejects unusable payloads', () => {
  assert.equal(normalizeState(null), null);
  assert.equal(normalizeState([]), null);
  assert.equal(normalizeState({ lists: [] }), null);
  assert.equal(normalizeState({ lists: 'starter' }), null);
  assert.equal(normalizeState({ lists: [null, 'bad'] }), null);
});

test('normalizeState repairs lists, channels and active selection', () => {
  const normalized = normalizeState({
    lists: [
      {
        id: 'alpha',
        name: '  EU & AI  ',
        category: '  Cyber   Security  ',
        channels: ['@NetBlocks', 'netblocks', 'bad handle', 'https://t.me/verge', 'ok_channel', 'joinchat', 'ab'],
        starter: 1,
      },
      { id: 'alpha', name: '', category: 42, channels: 'nope' },
      { id: '', name: 'A very long list name that should be cut down to the allowed length', category: 'A very long category name that should be cut down', channels: [] },
    ],
    activeListId: 'missing',
    posts: {
      'netblocks/1': { id: 'netblocks/1', channel: 'netblocks', messageId: 1, text: 'kept' },
      bad: { id: 'bad', channel: 'netblocks' },
      other: 'not a post',
    },
    channels: {
      netblocks: { usernameLower: 'NetBlocks', title: 'NetBlocks' },
      bad: { usernameLower: 'not valid!' },
    },
    archived: { 'netblocks/1': '2026-12-30T10:00:00.000Z', bad: 42, empty: '' },
    ui: {
      view: 'hacked',
      lookback: 999,
      searchQuery: 123,
      searchScope: 'everything',
      randomSeed: -1,
      lastFetch: { at: 'not-a-date' },
    },
  });
  assert.ok(normalized);
  assert.equal(normalized.lists.length, 3);

  const [first, second, third] = normalized.lists;
  assert.equal(first.name, 'EU & AI');
  assert.equal(first.category, 'Cyber Security');
  assert.deepEqual(first.channels, ['netblocks', 'ok_channel']);
  assert.equal(first.starter, true);

  assert.equal(second.id, 'alpha_2');
  assert.equal(second.name, 'Untitled list');
  assert.equal(second.category, 'General');
  assert.deepEqual(second.channels, []);

  assert.equal(third.name.length, 44);
  assert.equal(third.category.length, 32);
  assert.equal(normalized.activeListId, 'alpha');

  assert.equal(normalized.posts['netblocks/1'].text, 'kept');
  assert.equal(Object.keys(normalized.posts).length, 1);
  assert.equal(normalized.channels.netblocks.usernameLower, 'netblocks');
  assert.equal(Object.keys(normalized.channels).length, 1);
  assert.deepEqual(Object.keys(normalized.archived), ['netblocks/1']);

  assert.equal(normalized.ui.view, 'feed');
  assert.equal(normalized.ui.lookback, 3);
  assert.equal(normalized.ui.searchQuery, '');
  assert.equal(normalized.ui.searchScope, 'list');
  assert.equal(normalized.ui.randomSeed, 4294967295);
  assert.equal(normalized.ui.lastFetch, null);
});

test('normalizeState assigns legacy lists without a category to General', () => {
  const normalized = normalizeState({
    lists: [
      { id: 'legacy', name: 'Legacy watchlist', channels: ['netblocks'] },
      { id: 'blank', name: 'Blank category', category: '   ', channels: [] },
    ],
  });
  assert.ok(normalized);
  assert.equal(normalized.lists[0].category, 'General');
  assert.equal(normalized.lists[1].category, 'General');
});

test('normalizeState keeps valid UI preferences and last fetch summaries', () => {
  const raw = freshState();
  raw.ui.view = 'trending';
  raw.ui.lookback = 30;
  raw.ui.searchQuery = 'ransom';
  raw.ui.searchScope = 'all';
  raw.ui.randomSeed = 77;
  raw.ui.lastFetch = { at: '2026-12-30T10:00:00.000Z', listId: 'starter', channelCount: 7, newCount: 12, errors: [], truncated: [] };
  const normalized = normalizeState(raw);
  assert.equal(normalized.ui.view, 'trending');
  assert.equal(normalized.ui.lookback, 30);
  assert.equal(normalized.ui.searchQuery, 'ransom');
  assert.equal(normalized.ui.searchScope, 'all');
  assert.equal(normalized.ui.randomSeed, 77);
  assert.equal(normalized.ui.lastFetch.newCount, 12);
});
