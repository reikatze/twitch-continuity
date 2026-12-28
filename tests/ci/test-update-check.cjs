'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../src/entry.js'), 'utf8');
const start = source.indexOf('const updateDownloadUrl = ');
const end = source.indexOf('let updateLocks = null;', start);
assert(start >= 0 && end > start);
const api = vm.runInNewContext(source.slice(start, end) + '\n({updateDownloadUrl, updateStorageKey, updateInterval, updateIsNewer, parseUpdateHeader, readPublishedUpdateVersion, createUpdateChecker})',
  {AbortController, Uint8Array, TextDecoder, setTimeout, clearTimeout, Date});
const {updateDownloadUrl, updateStorageKey, updateInterval, updateIsNewer, parseUpdateHeader, readPublishedUpdateVersion, createUpdateChecker} = api;
const header = version => '// ==UserScript==\n// @name Twitch Continuity\n// @namespace local.twitch.continuity\n// @version ' + version + '\n// ==/UserScript==\n';
function storage() {
  const values = new Map();
  return {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
}
function locks() {
  let pending = Promise.resolve();
  return {request(name, options, task) {
    assert.equal(name, updateStorageKey);
    assert.equal(options.mode, 'exclusive');
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }};
}

test('numeric version comparison handles multi-digit components, equal and older versions', () => {
  assert(updateIsNewer('1.10.0', '1.9.9'));
  assert(updateIsNewer('2.0.0', '1.99.99'));
  assert(updateIsNewer('1.2.10', '1.2.9'));
  assert(!updateIsNewer('1.2.1', '1.2.1'));
  assert(!updateIsNewer('1.2.0', '1.2.1'));
  for (const bad of ['1.2', '01.2.3', '1.2.3-beta', '9007199254740992.0.0', null]) assert(!updateIsNewer(bad, '1.2.0'));
});

test('published metadata requires a complete, uniquely identified userscript header', () => {
  assert.equal(parseUpdateHeader(header('1.2.10')), '1.2.10');
  assert.equal(parseUpdateHeader(header('1.2.10').replaceAll('\n', '\r\n')), '1.2.10');
  assert.equal(parseUpdateHeader(header('1.2.10').replace('Twitch Continuity', 'Other')), null);
  assert.equal(parseUpdateHeader(header('1.2.10').replace('local.twitch.continuity', 'other')), null);
  assert.equal(parseUpdateHeader(header('1.2.10').replace('// ==/UserScript==', '')), null);
  assert.equal(parseUpdateHeader(header('1.2.10').replace('// @version', '// @version 2.0.0\n// @version')), null);
  assert.equal(parseUpdateHeader('not metadata\n' + header('1.2.10')), null);
  assert.equal(parseUpdateHeader(header('1.2.10-preview')), null);
});

test('request uses bounded range, anonymous fetch, and cancels remaining response after metadata', async () => {
  let requests = 0, cancelled = false;
  const bytes = new TextEncoder().encode(header('1.3.0') + 'unused body');
  const version = await readPublishedUpdateVersion(async (url, options) => {
    requests++;
    assert.equal(url, updateDownloadUrl);
    assert.equal(options.headers.Range, 'bytes=0-8191');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    let i = 0;
    return {status: 200, body: {getReader: () => ({
      async read() {
        i++;
        if (i === 1) return {done: false, value: bytes.subarray(0, 35)};
        if (i === 2) return {done: false, value: bytes.subarray(35)};
        throw Error('No additional reads permitted');
      },
      async cancel() { cancelled = true; }
    })}};
  });
  assert.equal(requests, 1);
  assert.equal(version, '1.3.0');
  assert(cancelled);
});

test('oversized, malformed or failed responses do not become update versions', async () => {
  let cancelled = false;
  const huge = new Uint8Array(16384).fill(65);
  const response = {status: 206, body: {getReader: () => ({
    async read() { return {done: false, value: huge}; },
    async cancel() { cancelled = true; }
  })}};
  assert.equal(await readPublishedUpdateVersion(async () => response), null);
  assert(cancelled);
  assert.equal(await readPublishedUpdateVersion(async () => ({status: 404})), null);
  assert.equal(await readPublishedUpdateVersion(async () => {throw Error('Network');}), null);
});

test('concurrent tabs and reloads share a four-hour reservation, including the exact boundary', async () => {
  let now = 100000, calls = 0;
  const shared = storage(), gate = locks(), fetch = async () => { calls++; return '1.3.0'; };
  const a = createUpdateChecker(shared, gate, fetch, () => now);
  const b = createUpdateChecker(shared, gate, fetch, () => now);
  assert.equal(a.nextDelay(), 0);
  await Promise.all([a.check(), b.check(), a.check()]);
  assert.equal(calls, 1);
  assert.equal(b.version(), '1.3.0');
  assert.equal(b.nextDelay(), updateInterval);
  now += updateInterval - 1;
  assert.equal(await createUpdateChecker(shared, gate, fetch, () => now).check(), '1.3.0');
  assert.equal(calls, 1);
  now++;
  await Promise.all([a.check(), b.check()]);
  assert.equal(calls, 2);
});

test('failures reserve the full interval and preserve the last successful version', async () => {
  let now = 100000, calls = 0;
  const shared = storage(), gate = locks(), checker = createUpdateChecker(shared, gate, async () => {
    calls++;
    return calls === 1 ? '1.3.0' : null;
  }, () => now);
  assert.equal(await checker.check(), '1.3.0');
  now += updateInterval;
  assert.equal(await checker.check(), '1.3.0');
  assert.equal(await checker.check(), '1.3.0');
  assert.equal(calls, 2);
  assert.equal(checker.nextDelay(), updateInterval);
});

test('unavailable storage, unavailable lock, or failed reservation never send a request', async () => {
  let calls = 0;
  const fetch = async () => {calls++; return '1.3.0';};
  for (const [shared, gate] of [
    [null, locks()], [storage(), null],
    [{getItem() {throw Error('blocked');}}, locks()],
    [{getItem() {return null;}, setItem() {throw Error('blocked');}}, locks()],
    [storage(), {async request() {throw Error('blocked');}}]
  ]) await createUpdateChecker(shared, gate, fetch).check();
  assert.equal(calls, 0);
});

test('clock rollback cannot trigger an early request and a newer successful response replaces the cached version', async () => {
  const shared = storage(), gate = locks();
  let now = 100000, calls = 0;
  const checker = createUpdateChecker(shared, gate, async () => (++calls === 1 ? '1.3.0' : '1.4.0'), () => now);
  await checker.check();
  now -= 60000;
  await checker.check();
  assert.equal(calls, 1);
  now = 100000 + updateInterval;
  assert.equal(await checker.check(), '1.4.0');
  assert.equal(calls, 2);
});
