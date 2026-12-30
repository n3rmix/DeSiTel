import test from 'node:test';
import assert from 'node:assert/strict';

import {
  archiveUrl,
  compactNumber,
  escapeHtml,
  initialFor,
  parseChannelInput,
  safeHttpUrl,
  slugify,
  telegramPostUrl,
  dayKey,
  dayLabel,
} from '../site/utils.js';
import { csvCell, toCsv } from '../site/csv.js';

test('parseChannelInput accepts handles and public channel links', () => {
  const result = parseChannelInput(`
    @NetBlocks, netblocks
    https://t.me/s/verge
    t.me/RedPacketSecurity/123
    telegram.me/vxunderground
  `);
  assert.deepEqual(result.valid, ['netblocks', 'verge', 'redpacketsecurity', 'vxunderground']);
  assert.deepEqual(result.invalid, []);
});

test('parseChannelInput rejects private, invite and non-Telegram links', () => {
  const result = parseChannelInput([
    'https://t.me/+AbCdEf123',
    'https://t.me/joinchat/AbCdEf',
    'https://t.me/c/12345/6',
    'https://example.com/channel',
    '@joinchat',
    '@ab',
    'not-a-handle!',
    'https://t.me/validchannel/42/extra',
    '@Valid_Channel_2',
  ].join('\n'));
  assert.deepEqual(result.valid, ['valid_channel_2']);
  const messages = result.invalid.map((item) => item.message).join(' ');
  assert.match(messages, /Invite links, private channels and groups/);
  assert.match(messages, /Only t\.me channel links work/);
  assert.match(messages, /reserved by Telegram/);
  assert.match(messages, /Not a valid public channel handle/);
});

test('parseChannelInput strips trailing punctuation and keeps first duplicate', () => {
  const result = parseChannelInput('@one_channel, (t.me/two_channel). @ONE_CHANNEL');
  assert.deepEqual(result.valid, ['one_channel', 'two_channel']);
  assert.equal(result.invalid.length, 0);
});

test('archiveUrl targets archive.ph with the encoded post url', () => {
  const postUrl = telegramPostUrl('netblocks', '1576');
  assert.equal(postUrl, 'https://t.me/netblocks/1576');
  const url = archiveUrl(postUrl);
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://archive.ph');
  assert.equal(parsed.searchParams.get('run'), '1');
  assert.equal(parsed.searchParams.get('url'), postUrl);
});

test('URL and text helpers refuse unsafe values', () => {
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('data:text/html,hi'), '');
  assert.equal(safeHttpUrl('https://t.me/netblocks'), 'https://t.me/netblocks');
  assert.equal(escapeHtml('<b>"x" & \'y\'</b>'), '&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;');
  assert.equal(slugify('Signal Desk: EU & AI'), 'signal-desk-eu-ai');
  assert.equal(slugify(''), 'list');
  assert.equal(initialFor('', 'spiegelonline'), 'S');
  assert.equal(initialFor('Überblick', ''), 'Ü');
});

test('number and calendar helpers are stable', () => {
  assert.equal(compactNumber(999), '999');
  assert.equal(compactNumber(15_400), '15.4K');
  assert.equal(compactNumber(2_000_000), '2M');
  assert.equal(dayKey(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dayLabel('2026-01-05', '2026-01-05'), 'Today');
  assert.equal(dayLabel('2026-01-04', '2026-01-05'), 'Yesterday');
});

test('csvCell neutralises formulas and quotes special characters', () => {
  assert.equal(csvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(csvCell('+cmd'), "'+cmd");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@handle'), "'@handle");
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(42), '42');
});

test('toCsv adds a UTF-8 BOM, CRLF endings and a header row', () => {
  const csv = toCsv(['term', 'count'], [['AI', 2], ['=evil', 1]]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv, '\uFEFFterm,count\r\nAI,2\r\n\'=evil,1\r\n');
});
