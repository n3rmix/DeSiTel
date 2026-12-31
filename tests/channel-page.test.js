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

test('parseChannelPage reads an older cursor from a href or previous-page link', () => {
  const fromHref = page('<a href="/s/demo?before=130176" class="tme_messages_more js-messages_more"></a>');
  assert.equal(parseChannelPage(fromHref, 'demo').nextBefore, '130176');

  const fromHead = page('', '<link rel="prev" href="/s/demo?before=130176">');
  assert.equal(parseChannelPage(fromHead, 'demo').nextBefore, '130176');
});
