import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChannelPage } from '../server/index.js';

function page(controls, head = '') {
  return `<html><head>${head}</head><body>
    <div class="tgme_channel_info">
      <div class="tgme_channel_info_header_title">Demo channel</div>
      <div class="tgme_channel_info_header_username">@demo</div>
    </div>
    ${controls}
  </body></html>`;
}

test('parseChannelPage follows the older control, not the newer after control', () => {
  const html = page(`
    <a href="/s/demo?before=130176" class="tme_messages_more js-messages_more" data-before="130176"></a>
    <a href="/s/demo?after=130195" class="tme_messages_more js-messages_more" data-after="130195"></a>
  `);
  assert.equal(parseChannelPage(html, 'demo').nextBefore, '130176');
});

test('parseChannelPage returns no older cursor when only a newer control exists', () => {
  const html = page(`
    <a href="/s/demo?after=130195" class="tme_messages_more js-messages_more" data-after="130195"></a>
  `);
  assert.equal(parseChannelPage(html, 'demo').nextBefore, null);
});

test('parseChannelPage sanitizes tg-spoiler posts instead of throwing', () => {
  const html = page(`
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="demo/42">
        <time datetime="2026-12-31T10:00:00+00:00"></time>
        <div class="tgme_widget_message_text">Public <tg-spoiler>spoiler</tg-spoiler> <a href="https://example.com">link</a></div>
      </div>
    </div>
  `);
  const parsed = parseChannelPage(html, 'demo');
  assert.equal(parsed.posts.length, 1);
  assert.equal(parsed.posts[0].text, 'Public spoiler link');
  assert.match(parsed.posts[0].textHtml, /<span class="spoiler">spoiler<\/span>/);
  assert.match(parsed.posts[0].textHtml, /target="_blank"/);
});

test('channel API serves tg-spoiler posts and stays up', async () => {
  const fixture = page(`
    <div class="tgme_widget_message_wrap">
      <div class="tgme_widget_message" data-post="demo/7">
        <time datetime="2026-12-31T10:00:00+00:00"></time>
        <div class="tgme_widget_message_text">Before <tg-spoiler>hidden</tg-spoiler> after</div>
      </div>
    </div>
  `);
  const mod = await import(`../server/index.js?spoiler-route=${Date.now()}`);
  const server = await new Promise((resolve) => {
    const listening = mod.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://t.me/s/demo')) {
      return new Response(fixture, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return realFetch(url, options);
  };
  try {
    const response = await realFetch(`${base}/api/channel/demo`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.posts[0].text, 'Before hidden after');
    assert.match(body.posts[0].textHtml, /<span class="spoiler">hidden<\/span>/);
    const health = await realFetch(`${base}/api/health`);
    assert.equal(health.status, 200);
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseChannelPage reads an older cursor from a href or previous-page link', () => {
  const fromHref = page('<a href="/s/demo?before=130176" class="tme_messages_more js-messages_more"></a>');
  assert.equal(parseChannelPage(fromHref, 'demo').nextBefore, '130176');

  const fromHead = page('', '<link rel="prev" href="/s/demo?before=130176">');
  assert.equal(parseChannelPage(fromHead, 'demo').nextBefore, '130176');
});
