import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiBase } from '../site/api.js';

test('resolveApiBase honors explicit and already rewritten bases', () => {
  assert.equal(resolveApiBase('https://backend.example.test/', null), 'https://backend.example.test');
  assert.equal(resolveApiBase('port/5000', null), 'port/5000');
  assert.equal(resolveApiBase('', null), '');
});

test('resolveApiBase uses the same origin for local placeholders on any hostname or address', () => {
  assert.equal(resolveApiBase('__PORT_5000__', { hostname: '192.168.1.20', pathname: '/', protocol: 'http:' }), '');
  assert.equal(resolveApiBase('__PORT_5000__', { hostname: 'desitel.lan', pathname: '/watchlist', protocol: 'https:' }), '');
  assert.equal(resolveApiBase('__PORT_5000__', { hostname: '[::ffff:7f00:1]', pathname: '/', protocol: 'http:' }), '');
});

test('resolveApiBase keeps the hosted helper relative on direct-file previews', () => {
  const loc = { pathname: '/sites/proxy/token/web/direct-files/computer/id/trawl/site/index.html', protocol: 'https:' };
  assert.equal(resolveApiBase('__PORT_5000__', loc), 'port/5000');
  assert.equal(resolveApiBase('__PORT_4123__', { pathname: '/web/direct-files/x/index.html' }), 'port/4123');
});
