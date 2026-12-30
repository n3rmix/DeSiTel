import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStateStore } from '../server/state-store.js';
import { freshState } from '../site/schema.js';

test('state store persists, serializes and clears one workspace', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desitel-store-'));
  const file = path.join(dir, 'state.json');
  const store = createStateStore(file);
  try {
    assert.equal(await store.read(), null);

    const first = await store.write({ marker: 'first' });
    assert.equal(first.state.marker, 'first');
    assert.match(first.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal((await store.read()).state.marker, 'first');

    // Queued writes finish in order, and no temp files are left behind.
    await Promise.all(Array.from({ length: 8 }, (_, index) => store.write({ marker: index })));
    assert.equal((await store.read()).state.marker, 7);
    assert.deepEqual(await readdir(dir), ['state.json']);
    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.state.marker, 7);

    // A fresh instance reads the same file, as it would after a restart.
    const reopened = createStateStore(file);
    assert.equal((await reopened.read()).state.marker, 7);

    await reopened.clear();
    assert.equal(await reopened.read(), null);
    await assert.rejects(stat(file), { code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('state API saves a workspace, rejects bad input and survives a restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desitel-api-'));
  const file = path.join(dir, 'state.json');
  process.env.DESITEL_DATA_FILE = file;
  const mod = await import(`../server/index.js?test=${Date.now()}`);
  const server = await new Promise((resolve) => {
    const listening = mod.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/api/health`).then((response) => response.json());
    assert.equal(health.ok, true);
    assert.equal(health.storage, true);
    assert.equal(health.storageType, 'json-file');

    const empty = await fetch(`${base}/api/state`).then((response) => response.json());
    assert.equal(empty.ok, true);
    assert.equal(empty.state, null);

    const state = freshState();
    state.posts['demo/1'] = {
      id: 'demo/1', channel: 'demo', channelUsername: 'demo', messageId: 1,
      url: 'https://t.me/demo/1', text: 'A saved test post', datetime: new Date().toISOString(),
    };
    const put = await fetch(`${base}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    assert.equal(put.status, 200);
    const saved = await put.json();
    assert.equal(saved.ok, true);
    assert.match(saved.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

    const read = await fetch(`${base}/api/state`).then((response) => response.json());
    assert.equal(read.ok, true);
    assert.equal(read.state.posts['demo/1'].text, 'A saved test post');
    assert.equal(read.updatedAt, saved.updatedAt);
    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.state.posts['demo/1'].text, 'A saved test post');

    const reopened = createStateStore(file);
    assert.equal((await reopened.read()).state.posts['demo/1'].text, 'A saved test post');

    const invalid = await fetch(`${base}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: { lists: [] } }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, 'invalid_state');

    const malformed = await fetch(`${base}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error, 'invalid_json');

    const cleared = await fetch(`${base}/api/state`, { method: 'DELETE' }).then((response) => response.json());
    assert.equal(cleared.cleared, true);
    const afterClear = await fetch(`${base}/api/state`).then((response) => response.json());
    assert.equal(afterClear.state, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    delete process.env.DESITEL_DATA_FILE;
    await rm(dir, { recursive: true, force: true });
  }
});
