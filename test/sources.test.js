'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseEndpoint, parseStatusline, readToken, fetchUsage } = require('../lib/sources');

const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-sample.json'), 'utf8'));
const NOW = Date.parse('2026-12-02T03:00:00Z');

test('parseEndpoint reads the fixture', () => {
  const r = parseEndpoint(fixture(), NOW);
  assert.equal(r.at, NOW);
  assert.equal(r.five_hour.pct, 12.3);
  assert.equal(r.seven_day.pct, 33.7);
  assert.equal(r.seven_day.resetsAt, Date.parse('2026-12-07T09:00:00+00:00'));
  assert.deepEqual(r.credits, { enabled: true, used: 1250, limit: 4000 });
});

test('parseEndpoint falls back to utilization', () => {
  const b = fixture();
  delete b.five_hour.utilization_precise;
  assert.equal(parseEndpoint(b, NOW).five_hour.pct, 13);
});

test('parseEndpoint rejects bad shapes', () => {
  assert.equal(parseEndpoint({}, NOW), null);
  assert.equal(parseEndpoint(null, NOW), null);
  assert.equal(parseEndpoint({ five_hour: { utilization: 'x' } }, NOW), null);
  const b = fixture();
  b.seven_day.resets_at = null;
  const r = parseEndpoint(b, NOW);
  assert.equal(r.seven_day.pct, 33.7);
  assert.equal(r.seven_day.resetsAt, null);
});

test('parseStatusline', () => {
  const r = parseStatusline({ rate_limits: { seven_day: { used_percentage: 96, resets_at: 1765097999 } } }, NOW);
  assert.deepEqual(r.seven_day, { pct: 96, resetsAt: 1765097999000 });
  assert.equal(r.five_hour, null);
  assert.equal(r.at, NOW);
  assert.equal(parseStatusline({ model: {} }, NOW), null);
});

test('readToken', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-cred-'));
  const f = path.join(d, '.credentials.json');
  assert.deepEqual(readToken(f, NOW), { error: 'no-credentials' });
  fs.writeFileSync(f, '{}');
  assert.deepEqual(readToken(f, NOW), { error: 'bad-credentials' });
  fs.writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW - 1 } }));
  assert.deepEqual(readToken(f, NOW), { error: 'token-expired' });
  fs.writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW + 1e6 } }));
  assert.deepEqual(readToken(f, NOW), { token: 'tok' });
});

const res = (status, text) => ({ status, ok: status >= 200 && status < 300, text: async () => text });

test('fetchUsage maps errors', async () => {
  const base = { endpoint: 'http://x/', token: 't', timeoutMs: 1000 };
  assert.deepEqual(await fetchUsage({ ...base, fetchImpl: async () => res(401, '') }), { error: 'http-401' });
  assert.deepEqual(await fetchUsage({ ...base, fetchImpl: async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } }), { error: 'timeout' });
  assert.deepEqual(await fetchUsage({ ...base, fetchImpl: async () => { throw new TypeError('fetch failed'); } }), { error: 'network' });
  assert.deepEqual(await fetchUsage({ ...base, fetchImpl: async () => res(200, '<html>') }), { error: 'bad-json' });
  assert.deepEqual(await fetchUsage({ ...base, fetchImpl: async () => res(200, '{"a":1}') }), { body: { a: 1 } });
});

test('fetchUsage sends the auth and beta headers', async () => {
  let seen;
  await fetchUsage({ endpoint: 'http://x/', token: 't0k', timeoutMs: 1000, fetchImpl: async (url, opts) => { seen = opts; return res(200, '{}'); } });
  assert.equal(seen.headers.Authorization, 'Bearer t0k');
  assert.equal(seen.headers['anthropic-beta'], 'oauth-2025-04-20');
});

test('fetchUsage gives up on a hanging server', async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'TimeoutError'; reject(e); });
  });
  const t0 = Date.now();
  const r = await fetchUsage({ endpoint: 'http://x/', token: 't', timeoutMs: 100, fetchImpl: hang });
  assert.deepEqual(r, { error: 'timeout' });
  assert.ok(Date.now() - t0 < 1000);
});

test('sources.js never prints anything', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sources.js'), 'utf8');
  assert.equal(/console\./.test(src), false);
});

test('I2: utilization above 100 is clamped, not discarded', () => {
  const b = fixture();
  b.five_hour.utilization_precise = 100.4;
  assert.equal(parseEndpoint(b, NOW).five_hour.pct, 100);
  const r = parseStatusline({ rate_limits: { five_hour: { used_percentage: 103, resets_at: 1 } } }, NOW);
  assert.equal(r.five_hour.pct, 100);
  assert.equal(parseEndpoint({ five_hour: { utilization: -1 } }, NOW), null);
});

const credFile = (token) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-kc-'));
  const f = path.join(d, '.credentials.json');
  if (token) fs.writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: NOW + 1e6 } }));
  return f;
};

test('readToken uses the file first on darwin', () => {
  let called = 0;
  const keychain = () => { called++; throw new Error('should not run'); };
  assert.deepEqual(readToken(credFile('file'), NOW, { platform: 'darwin', keychain }), { token: 'file' });
  assert.equal(called, 0);
});

test('readToken falls back to the Keychain on darwin', () => {
  const keychain = () => JSON.stringify({ claudeAiOauth: { accessToken: 'kc', expiresAt: NOW + 1e6 } });
  assert.deepEqual(readToken(credFile(null), NOW, { platform: 'darwin', keychain }), { token: 'kc' });
});

test('readToken Keychain miss', () => {
  assert.deepEqual(readToken(credFile(null), NOW, { platform: 'darwin', keychain: () => null }), { error: 'no-credentials' });
});

test('readToken never calls the Keychain on linux or win32', () => {
  let called = 0;
  const keychain = () => { called++; return null; };
  for (const platform of ['linux', 'win32']) {
    assert.deepEqual(readToken(credFile(null), NOW, { platform, keychain }), { error: 'no-credentials' });
  }
  assert.equal(called, 0);
});

test('F2: a missing is_enabled counts as enabled; only an explicit false disables', () => {
  const b = fixture();
  delete b.extra_usage.is_enabled;
  assert.equal(parseEndpoint(b, NOW).credits.enabled, true);
  b.extra_usage.is_enabled = false;
  assert.equal(parseEndpoint(b, NOW).credits.enabled, false);
});

test('F3: fetchUsage reports Retry-After on 429', async () => {
  const f = async () => ({ status: 429, headers: { get: (h) => (h.toLowerCase() === 'retry-after' ? '120' : null) }, text: async () => '' });
  assert.deepEqual(await fetchUsage({ endpoint: 'x', token: 't', timeoutMs: 1000, fetchImpl: f }), { error: 'http-429', retryAfterS: 120 });
});

// --- 0.3.0: the limits list, model meters, credit state ---
const { parseStatuslineMeta } = require('../lib/sources');
const limits = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-limits-sample.json'), 'utf8'));

test('limits list: three meters, credits off', () => {
  const r = parseEndpoint(limits(), NOW);
  assert.deepEqual(r.five_hour, { pct: 12.3, resetsAt: Date.parse('2026-12-03T07:00:00Z') });
  assert.equal(r.seven_day.pct, 33.7);
  assert.deepEqual(r.models.fable, { pct: 20.4, resetsAt: Date.parse('2026-12-07T09:00:00Z'), name: 'Fable' });
  assert.equal(r.credits, null);
  assert.equal(r.creditsOn, false);
});

test('the limits list wins over the old keys', () => {
  const b = limits(); b.five_hour.utilization_precise = 99;
  assert.equal(parseEndpoint(b, NOW).five_hour.pct, 12.3);
});

test('old keys are used when the limits list is missing or unusable', () => {
  for (const bad of [undefined, null, 'x', [{ kind: 'session' }]]) {
    const b = limits(); b.limits = bad;
    assert.equal(parseEndpoint(b, NOW).five_hour.pct, 12.3);
  }
});

test('the 0.2.0 fixture: no models, credits on', () => {
  const r = parseEndpoint(fixture(), NOW);
  assert.deepEqual(r.models, {});
  assert.equal(r.creditsOn, true);
});

test('creditsOn is null when the report does not say', () => {
  const b = limits(); delete b.extra_usage;
  assert.equal(parseEndpoint(b, NOW).creditsOn, null);
});

test('seven_day_sonnet fills the sonnet meter when the list has none', () => {
  const b = limits(); b.seven_day_sonnet = { utilization: 40, resets_at: '2026-12-07T09:00:00+00:00' };
  assert.equal(parseEndpoint(b, NOW).models.sonnet.pct, 40);
});

test('two limits with the same model key: the higher percent is kept (Review Focus 3)', () => {
  const b = limits();
  b.limits.push({ ...b.limits[2], percent_precise: 61, scope: { model: { id: null, display_name: 'Fable 5.2' } } });
  assert.equal(parseEndpoint(b, NOW).models.fable.pct, 61);
});

test('a percent over 100 is clamped; an entry without a number is skipped', () => {
  const b = limits(); b.limits[2].percent_precise = 140; b.limits[1].percent_precise = 'x'; b.limits[1].percent = null;
  const r = parseEndpoint(b, NOW);
  assert.equal(r.models.fable.pct, 100);
  assert.equal(r.seven_day.pct, 33.7); // falls back to the old key
});

test('status line meta', () => {
  const m = parseStatuslineMeta({ session_id: 's1', model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, workspace: { project_dir: '/p', current_dir: '/p/sub' } });
  assert.deepEqual(m, { sessionId: 's1', model: { id: 'claude-fable-5-2', name: 'Fable 5.2' }, projectDir: '/p' });
  assert.deepEqual(parseStatuslineMeta({ workspace: { current_dir: '/q' } }).projectDir, '/q');
  assert.deepEqual(parseStatuslineMeta({}), { sessionId: null, model: null, projectDir: null });
  assert.deepEqual(parseStatuslineMeta(null), { sessionId: null, model: null, projectDir: null });
});
