'use strict';
// Node's fetch ignores HTTPS_PROXY, so behind a company proxy the guard could never read usage.
// This sends the one usage request through the proxy with CONNECT. The TLS session, and so the
// login token, is with the real host: the proxy only relays bytes.
const http = require('http');
const https = require('https');
const tls = require('tls');

const MAX_BODY = 1024 * 1024;

// The proxy for a URL, or null. Same order and NO_PROXY rules as Claude Code.
function proxyFor(url, env = {}) {
  const proxy = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
  if (!proxy) return null;
  const host = new URL(url).hostname.toLowerCase();
  const skip = String(env.no_proxy || env.NO_PROXY || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const direct = skip.some((e) => {
    if (e === '*') return true;
    const name = e.replace(/:\d+$/, '').replace(/^\*?\./, '');
    return host === name || host.endsWith(`.${name}`);
  });
  return direct ? null : proxy;
}

// The proxy address without its user name and password.
function describeProxy(proxy) {
  try {
    const u = new URL(proxy);
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'an unreadable address';
  }
}

function proxyError(message) {
  const e = new Error(message);
  e.code = 'EPROXY';
  return e;
}

function openTunnel(proxyUrl, target, signal) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(proxyUrl); } catch { reject(proxyError('the proxy address is not a URL')); return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { reject(proxyError(`${u.protocol} proxies are not supported`)); return; }
    const headers = { host: target };
    if (u.username || u.password) {
      const login = `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
      headers['proxy-authorization'] = `Basic ${Buffer.from(login).toString('base64')}`;
    }
    const req = (u.protocol === 'https:' ? https : http).request({
      host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (u.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT', path: target, headers, signal, agent: false,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode === 200) { resolve(socket); return; }
      socket.destroy();
      reject(proxyError(`the proxy answered ${res.statusCode}`));
    });
    req.on('response', (res) => { res.resume(); reject(proxyError(`the proxy answered ${res.statusCode}`)); });
    req.on('error', (e) => reject(e.name === 'AbortError' ? e : proxyError(e.code || e.message)));
    req.end();
  });
}

function secureTunnel(socket, servername) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername, ALPNProtocols: ['http/1.1'] });
    s.once('secureConnect', () => resolve(s));
    s.once('error', reject);
    s.once('close', () => reject(new Error('connection closed')));
  });
}

function request(socket, url, { method = 'GET', headers = {}, signal }) {
  return new Promise((resolve, reject) => {
    // No agent option: with one, even false, Node ignores createConnection and dials the host
    // itself on port 80, in plain text.
    const req = http.request({
      createConnection: () => socket, host: url.hostname, port: 443, path: url.pathname + url.search,
      method, headers: { ...headers, host: url.host, connection: 'close' }, signal,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) res.destroy(new Error('answer too big'));
        else chunks.push(c);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: { get: (n) => res.headers[String(n).toLowerCase()] ?? null }, text: async () => text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// A stand-in for fetch(url, { method, headers, signal }). It never follows a redirect.
function makeProxyFetch(proxyUrl, { secure = secureTunnel } = {}) {
  return async (url, opts = {}) => {
    const u = new URL(url);
    const tunnel = await openTunnel(proxyUrl, `${u.hostname}:${u.port || 443}`, opts.signal);
    const stop = () => tunnel.destroy();
    if (opts.signal) opts.signal.addEventListener('abort', stop, { once: true });
    try {
      return await request(await secure(tunnel, u.hostname), u, opts);
    } finally {
      if (opts.signal) opts.signal.removeEventListener('abort', stop);
      tunnel.destroy();
    }
  };
}

module.exports = { proxyFor, describeProxy, makeProxyFetch };
