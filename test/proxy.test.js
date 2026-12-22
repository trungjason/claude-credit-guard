'use strict';
// 0.6.0: the usage request goes through the proxy Claude Code itself is told to use.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const { proxyFor, makeProxyFetch, describeProxy } = require('../lib/proxy');

const URL_ = 'https://api.anthropic.com/api/oauth/usage';

test('proxyFor follows the order Claude Code documents', () => {
  assert.equal(proxyFor(URL_, {}), null);
  assert.equal(proxyFor(URL_, { HTTP_PROXY: 'http://b:1', HTTPS_PROXY: 'http://a:1' }), 'http://a:1');
  assert.equal(proxyFor(URL_, { https_proxy: 'http://c:1', HTTPS_PROXY: 'http://a:1' }), 'http://c:1');
  assert.equal(proxyFor(URL_, { http_proxy: 'http://d:1' }), 'http://d:1');
});

test('proxyFor honours NO_PROXY', () => {
  const env = (n) => ({ HTTPS_PROXY: 'http://a:1', NO_PROXY: n });
  for (const n of ['*', 'api.anthropic.com', 'localhost, .anthropic.com', 'x anthropic.com']) assert.equal(proxyFor(URL_, env(n)), null, n);
  for (const n of ['', 'localhost', 'notanthropic.com', 'com.example']) assert.equal(proxyFor(URL_, env(n)), 'http://a:1', n);
});

test('describeProxy never shows a password', () => {
  assert.equal(describeProxy('http://user:pw@proxy.corp:8080'), 'http://proxy.corp:8080');
  assert.equal(describeProxy('::nonsense'), 'an unreadable address');
});

async function withServers(fn, { refuse = false } = {}) {
  const seen = { connect: null, proxyAuth: null, auth: null, onProxy: null };
  const origin = http.createServer((q, r) => { seen.auth = q.headers.authorization; r.setHeader('retry-after', '7'); r.end('{"ok":true}'); });
  const proxy = http.createServer();
  proxy.on('connect', (q, s) => {
    seen.connect = q.url; seen.proxyAuth = q.headers['proxy-authorization']; seen.onProxy = q.headers.authorization;
    if (refuse) { s.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return; }
    const up = net.connect(origin.address().port, '127.0.0.1', () => { s.write('HTTP/1.1 200 OK\r\n\r\n'); up.pipe(s); s.pipe(up); });
    up.on('error', () => s.destroy()); s.on('error', () => up.destroy());
  });
  await Promise.all([origin, proxy].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
  try { return await fn(proxy.address().port, seen); } finally { for (const s of [origin, proxy]) { s.close(); s.closeAllConnections(); } }
}

// A host that can't exist: a request that leaves the tunnel fails instead of reaching anyone.
const TARGET = 'https://usage.guard.invalid/api/oauth/usage';

test('the request tunnels through the proxy; the token is never sent to the proxy itself', async () => {
  await withServers(async (port, seen) => {
    // secure: stands in for the TLS handshake with the real host.
    const f = makeProxyFetch(`http://me:p%40ss@127.0.0.1:${port}`, { secure: async (socket) => socket });
    const r = await f(TARGET, { headers: { Authorization: 'Bearer tok' } });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '{"ok":true}');
    assert.equal(r.headers.get('Retry-After'), '7');
    assert.equal(seen.connect, 'usage.guard.invalid:443');
    assert.equal(seen.proxyAuth, `Basic ${Buffer.from('me:p@ss').toString('base64')}`);
    assert.equal(seen.auth, 'Bearer tok');
    assert.equal(seen.onProxy, undefined);
  });
});

test('a proxy that refuses, and a SOCKS proxy, are errors', async () => {
  await withServers(async (port) => {
    await assert.rejects(makeProxyFetch(`http://127.0.0.1:${port}`)(TARGET, {}), /proxy answered 407/);
  }, { refuse: true });
  await assert.rejects(makeProxyFetch('socks5://127.0.0.1:1')(TARGET, {}), /not supported/);
});

test('an abort ends a proxy that never answers', async () => {
  const silent = net.createServer(() => {});
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Error('timeout')), 50);
  await assert.rejects(makeProxyFetch(`http://127.0.0.1:${silent.address().port}`)(TARGET, { signal: ctl.signal }));
  silent.close();
});
