'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {assemble} = require('../../tools/build-userscript.cjs');
const {checkCompatibility, mediaShape} = require('../../tools/compatibility-check.cjs');
const root = path.resolve(__dirname, '../..');
const code = assemble(root).output;
const source = code.slice(code.indexOf('function install('), code.indexOf('\nlet status ='));
const exposed = source.slice(0, source.lastIndexOf('\n}')) +
  '\nreturn {separatePlaybackSession, readLiveSequence, inspect, timelineMetrics, nextSecondarySource, getMaster, alignment, cleanIndependent};\n}';
const initial = Date.parse('2026-12-21T06:00:00Z');

function setup(isClean = () => false, options = {}) {
  let now = initial, i = 0, clean = isClean;
  const requests = [], events = [], state = {current: null, backgroundPolicy: {channel: 'test', routeId: null, at: now, hidden: false, pip: false}};
  const base = 'https://video.ttvnw.net/live/';
  const master = t => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\n' + base + t + '.m3u8\n';
  const media = good => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-TWITCH-LIVE-SEQUENCE:150\n#EXT-X-PROGRAM-DATE-TIME:' + new Date(now).toISOString() + '\n' +
    (good ? '' : '#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64"\n') +
    Array.from({length: 6}, (_, j) => '#EXTINF:2,live\n' + (100 + j) + '.ts\n').join('');
  class Clock extends Date { static now() { return now; } }
  const scope = {
    location: {href: 'https://www.twitch.tv/test'},
    crypto: options.crypto ?? {getRandomValues(bytes) { bytes.fill(++i); return bytes; }},
    MediaSource: {isTypeSupported: () => true},
    fetch: async (value, init) => {
      const u = new URL(value);
      requests.push(u);
      const response = await options.onRequest?.(u, init, media);
      if (response !== undefined) return response;
      if (u.hostname === 'gql.twitch.tv') return new Response(JSON.stringify({data: {streamPlaybackAccessToken: {value: 'PRIVATE_TOKEN', signature: 'PRIVATE_SIGNATURE'}}}));
      if (u.hostname === 'usher.ttvnw.net') return new Response(master(u.searchParams.get('player_type') || 'native'));
      return new Response(media(clean(u.pathname)));
    }
  };
  const install = vm.runInNewContext('(' + exposed + ')', {URL, Response, AbortController, setTimeout, clearTimeout, Date: Clock, Promise});
  const api = install(scope, e => events.push(e), 144, null, false, true, state);
  const native = 'https://usher.ttvnw.net/api/channel/hls/test.m3u8?play_session_id=native-private';
  return {api, requests, events, state, base, native, setClean: fn => {clean = fn;}, advance: ms => {now += ms; state.backgroundPolicy.at = now;},
    read: () => scope.fetch(base + 'native.m3u8'), register: () => scope.fetch(native)};
}

test('fresh backup masters use distinct session identifiers without modifying the native request', async () => {
  const f = setup();
  await f.register();
  await f.read();
  const masters = f.requests.filter(u => u.hostname === 'usher.ttvnw.net');
  assert.equal(masters[0].searchParams.get('play_session_id'), 'native-private');
  const ids = masters.slice(1).map(u => u.searchParams.get('play_session_id'));
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  assert(ids.every(id => /^[a-f0-9]{32}$/.test(id)));
  const absent = new URL('https://usher.ttvnw.net/');
  f.api.separatePlaybackSession(absent);
  assert.equal(absent.searchParams.has('play_session_id'), false);
  assert(!JSON.stringify(f.events.filter(e => !e.routeCandidate)).includes('native-private'));
});

test('secondary contexts remain out of warming, rotate at a bounded cadence and use normal candidate verification', async () => {
  const f = setup();
  await f.register();
  await f.read();
  const secondary = () => f.requests.filter(u => ['mobile_web', 'frontpage', 'site'].includes(u.searchParams.get('player_type')));
  assert.equal(secondary().length, 0);
  f.advance(2500);
  await f.read();
  assert.equal(secondary().length, 0);
  f.advance(7000);
  f.setClean(path => path.includes('mobile_web'));
  await f.read();
  assert.equal(secondary().length, 1);
  assert.equal(secondary()[0].searchParams.get('player_type'), 'mobile_web');
  assert(f.events.some(e => e.routeCandidate && e.type === 'mobile_web'));
  const root = {};
  assert.equal(f.api.nextSecondarySource(root, 0), 'mobile_web');
  assert.equal(f.api.nextSecondarySource(root, 11999), null);
  assert.equal(f.api.nextSecondarySource(root, 12000), 'frontpage');
  assert.equal(f.api.nextSecondarySource(root, 24000), 'site');
  assert.equal(f.api.nextSecondarySource(root, 36000), 'mobile_web');
});

test('hidden and picture-in-picture policy prevents secondary context requests', async () => {
  for (const context of ['hidden', 'pip']) {
    const f = setup();
    f.state.backgroundPolicy[context] = true;
    await f.register();
    await f.read();
    f.advance(7000);
    await f.read();
    assert(!f.requests.some(u => ['mobile_web', 'frontpage', 'site'].includes(u.searchParams.get('player_type'))));
  }
});

test('primary success avoids all secondary contexts', async () => {
  const f = setup(path => path.includes('embed'));
  await f.register();
  await f.read();
  assert(f.events.some(e => e.routeCandidate && e.type === 'embed'));
  assert(!f.requests.some(u => ['mobile_web', 'frontpage', 'site'].includes(u.searchParams.get('player_type'))));
});

test('live sequence is optional, bounded and diagnostic-only', () => {
  const f = setup();
  const tag = '#EXT-X-TWITCH-LIVE-SEQUENCE:';
  for (const [lines, expected] of [
    [[], undefined], [[tag + '0'], 0], [[tag + '123'], 123],
    [[tag + '-1'], undefined], [[tag + '1.5'], undefined], [[tag + '9007199254740992'], undefined],
    [[tag + '1', tag + '2'], undefined], [[tag + 'invalid'], undefined]
  ]) assert.equal(f.api.readLiveSequence(lines), expected);
  const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:30\n#EXTINF:2,live\na.ts\n';
  const native = f.api.inspect(text + tag + '100\n', f.base);
  const candidateText = text + tag + '103\n';
  const candidate = f.api.inspect(candidateText, f.base);
  assert.equal(native.hasContinuityMarkers, candidate.hasContinuityMarkers);
  assert.equal(native.segments.length, candidate.segments.length);
  const metrics = f.api.timelineMetrics(candidate, candidateText, f.base, text + tag + '100\n', native);
  assert.equal(metrics.liveSequence, 103);
  assert.equal(metrics.nativeLiveSequence, 100);
  assert.equal(metrics.liveSequenceDelta, 3);
});

test('primary video selection prefers the player container, verified binding and active native PiP', () => {
  let now = 0, verified = null, calls = 0;
  const video = (area, container, currentSrc = 'blob:https://www.twitch.tv/test') => ({
    tagName: 'VIDEO', isConnected: true, clientWidth: area, clientHeight: area, currentSrc,
    closest: () => container ? {} : null
  });
  const auxiliary = video(2000, true, 'https://other.example/video.mp4');
  const largest = video(1200, false), player = video(600, true), other = video(400, true);
  const document = {pictureInPictureElement: auxiliary, querySelectorAll: () => [auxiliary, largest, player]};
  const env = {document, window: {addEventListener() {}}, URL, performance: {now: () => now},
    routeState: {current: null}, returningChannel: '', playbackState: new Map(),
    performanceTotals: {videoScans: 0, videoCacheHits: 0, videoLayoutChecksAvoided: 0},
    locateQualityController: v => {calls++; return {controller: {binding: v === verified ? 'verified' : 'unconfirmed'}};}};
  const api = vm.runInNewContext(fs.readFileSync(path.join(root, 'src/page/player-state.js'), 'utf8') + '\n({mainVideo})', env);
  assert.equal(api.mainVideo(true, 'test'), player);
  assert.equal(calls, 0);
  document.querySelectorAll = () => [largest, player, other];
  verified = other;
  assert.equal(api.mainVideo(true, 'test'), other);
  assert.equal(calls, 2);
  assert.equal(api.mainVideo(true, 'test'), other);
  assert.equal(calls, 2);
  now += 6000;
  verified = player;
  assert.equal(api.mainVideo(true, 'test'), player);
  document.pictureInPictureElement = other;
  assert.equal(api.mainVideo(true, 'test'), other);
});

test('manual compatibility checker limits requests, rejects foreign endpoints and returns sanitized summaries', async () => {
  const requests = [];
  const fetchImpl = async (value, options) => {
    const url = new URL(value);
    requests.push({url, options});
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    if (url.hostname === 'gql.twitch.tv') return new Response(JSON.stringify({data: {streamPlaybackAccessToken: {value: 'PRIVATE_TOKEN', signature: 'PRIVATE_SIGNATURE'}}}));
    if (url.hostname === 'usher.ttvnw.net') return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\nhttps://video.ttvnw.net/media.m3u8?secret=PRIVATE_URL\n');
    return new Response('#EXTM3U\n#EXT-X-TWITCH-LIVE-SEQUENCE:123\n#EXTINF:2,live\nsegment.ts\n');
  };
  const report = await checkCompatibility('test', fetchImpl);
  assert.equal(requests.length, 21);
  assert.equal(report.results.length, 7);
  assert(report.results.every(r => r.status === 'ok' && r.liveSequence === 'valid'));
  assert(!JSON.stringify(report).includes('PRIVATE_'));
  let count = 0;
  const limited = await checkCompatibility('test', async () => {count++; return new Response('', {status: 429});});
  assert.equal(count, 1);
  assert(limited.stopped);
  const unsupported = await checkCompatibility('test', async (u, opts) => {
    const url = new URL(u);
    assert.equal(url.protocol, 'https:');
    if (url.hostname === 'gql.twitch.tv') return fetchImpl(u, opts);
    assert.equal(url.hostname, 'usher.ttvnw.net');
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\nhttps://example.org/private\n');
  });
  assert.equal(unsupported.results.length, 7);
  assert.equal(unsupported.stopped, false);
  assert(unsupported.results.every(r => r.stage === 'master' && r.code === 'no-video-variants'));
  assert.equal(mediaShape('#EXTM3U\n#EXTINF:2,live\nsegment.ts').liveSequence, 'absent');
  await assert.rejects(checkCompatibility('../test', fetchImpl), /invalid-channel/);
});

// These checks exercise the same runtime functions without calling external services.
test('master refreshes isolate session identifiers, retain native query data and omit missing identifiers', async () => {
  const f = setup();
  const native = new URL(f.native);
  native.searchParams.set('token', 'NATIVE_PRIVATE_TOKEN');
  native.searchParams.set('sig', 'NATIVE_PRIVATE_SIGNATURE');
  native.searchParams.set('player_type', 'site');
  native.searchParams.set('parent_domains', 'www.twitch.tv');
  native.searchParams.set('allow_source', 'true');
  const original = native.href;
  const playbackRoot = {channel: 'test', url: original};
  for (const type of ['embed', 'embed', 'mobile_web']) {
    const list = await f.api.getMaster(playbackRoot, type);
    assert.equal(list.length, 1);
    assert.equal(playbackRoot.url, original, 'Native master URL must never be rewritten in place');
    f.advance(12000);
  }
  const requests = f.requests.filter(u => u.hostname === 'usher.ttvnw.net');
  assert.equal(requests.length, 3);
  const ids = requests.map(u => u.searchParams.get('play_session_id'));
  assert.equal(new Set(ids).size, 3);
  assert(ids.every(id => /^[a-f0-9]{32}$/.test(id) && id !== 'native-private'));
  for (const [i, request] of requests.entries()) {
    assert.equal(request.searchParams.get('player_type'), ['embed', 'embed', 'mobile_web'][i]);
    assert.equal(request.searchParams.get('allow_source'), 'true');
    assert.equal(request.searchParams.get('token'), 'PRIVATE_TOKEN');
    assert.equal(request.searchParams.get('sig'), 'PRIVATE_SIGNATURE');
    assert(!request.searchParams.has('parent_domains'));
  }
  native.searchParams.delete('play_session_id');
  const noIdRoot = {channel: 'test', url: native.href};
  await f.api.getMaster(noIdRoot, 'frontpage');
  assert.equal(f.requests.filter(u => u.hostname === 'usher.ttvnw.net').at(-1).searchParams.has('play_session_id'), false);
  // Event metadata must not contain a native or generated session identifier.
  assert(!JSON.stringify(f.events).includes('native-private'));
  for (const id of ids) assert(!JSON.stringify(f.events).includes(id));
});

test('session generation remains isolated when browser cryptography is unavailable', async () => {
  const f = setup(undefined, {crypto: {getRandomValues() { throw Error('Unavailable'); }}});
  const playbackRoot = {channel: 'test', url: f.native};
  const original = playbackRoot.url;
  await f.api.getMaster(playbackRoot, 'embed');
  await f.api.getMaster(playbackRoot, 'popout');
  const ids = f.requests.filter(u => u.hostname === 'usher.ttvnw.net').map(u => u.searchParams.get('play_session_id'));
  assert.equal(ids.length, 2);
  assert(ids.every(id => /^[a-f0-9]{32}$/.test(id)));
  assert.equal(new Set(ids).size, 2);
  assert.equal(playbackRoot.url, original);
});

function deferred() {
  let resolve;
  const promise = new Promise(r => {resolve = r;});
  return {promise, resolve};
}

async function deadline(promise, description, ms = 5000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(description)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function pauseSecondary(stage) {
  const started = deferred(), released = deferred(), aborted = deferred();
  let held = false;
  const fixture = setup(path => path.includes('mobile_web'), {
    onRequest(u, init, media) {
      const match = stage === 'master' ?
        u.hostname === 'usher.ttvnw.net' && u.searchParams.get('player_type') === 'mobile_web' :
        u.hostname === 'video.ttvnw.net' && u.pathname.endsWith('/mobile_web.m3u8');
      if (!match || held) return;
      held = true;
      const signal = init?.signal;
      assert(signal, 'Secondary request must receive a cancellation signal');
      signal.addEventListener('abort', () => aborted.resolve(true), {once: true});
      started.resolve();
      // Simulate a response that arrives even after cancellation, not just a
      // cooperative fetch rejection. The obsolete result must still be ignored.
      return released.promise.then(() => new Response(stage === 'master' ?
        '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\nhttps://video.ttvnw.net/live/mobile_web.m3u8\n' : media(true)));
    }
  });
  return {fixture, started, released, aborted};
}

test('entering retained PiP cancels an in-flight secondary master and ignores its late response', async () => {
  const {fixture: f, started, released, aborted} = pauseSecondary('master');
  await f.register();
  await f.read();
  f.advance(7000);
  const work = f.read();
  try {
    await deadline(started.promise, 'Secondary master did not start');
    f.state.updateBackgroundPolicy({...f.state.backgroundPolicy, pip: true, pass: true, preserve: true, moving: true});
    await deadline(aborted.promise, 'Secondary master was not cancelled');
  } finally {
    released.resolve();
    await deadline(work, 'Native request did not settle');
  }
  assert(!f.requests.some(u => u.pathname.endsWith('/mobile_web.m3u8')), 'Cancelled master must not initiate media verification');
  assert(!f.events.some(e => e.routeCandidate && e.type === 'mobile_web'));
});

test('entering retained PiP cancels secondary media verification and ignores its late clean result', async () => {
  const {fixture: f, started, released, aborted} = pauseSecondary('media');
  await f.register();
  await f.read();
  f.advance(7000);
  const work = f.read();
  try {
    await deadline(started.promise, 'Secondary media verification did not start');
    f.state.updateBackgroundPolicy({...f.state.backgroundPolicy, pip: true, pass: true, preserve: true, moving: true});
    await deadline(aborted.promise, 'Secondary media request was not cancelled');
  } finally {
    released.resolve();
    await deadline(work, 'Native request did not settle');
  }
  assert(!f.events.some(e => e.routeCandidate && e.type === 'mobile_web'), 'Late clean response cannot select an obsolete candidate');
});

test('native recovery cancels an in-flight secondary media request', async () => {
  const {fixture: f, started, released, aborted} = pauseSecondary('media');
  await f.register();
  await f.read();
  f.advance(7000);
  const work = f.read();
  try {
    await deadline(started.promise, 'Secondary media verification did not start');
    f.setClean(() => true);
    await deadline(f.read(), 'Clean native response did not settle');
    await deadline(aborted.promise, 'Secondary request was not cancelled on native recovery');
  } finally {
    released.resolve();
    await deadline(work, 'Original native request did not settle');
  }
  assert(!f.events.some(e => e.routeCandidate && e.type === 'mobile_web'));
});

test('a secondary candidate delivered after a channel switch is declined before any player reset', async () => {
  const {fixture: f, started, released} = pauseSecondary('media');
  await f.register();
  await f.read();
  f.advance(7000);
  const work = f.read();
  const diagnostics = [];
  let current = 'test', resets = 0, route = {current: null};
  const recovery = fs.readFileSync(path.join(root, 'src/page/route-recovery.js'), 'utf8');
  const vmContext = {
    ALLOW_INDEPENDENT_BACKUP: true, currentChannel: () => current, routeState: route, returningChannel: '',
    debug: (name, data) => diagnostics.push({name, data}), debugLog: {alias: value => value},
    findReset: () => {resets++; throw Error('Obsolete candidate must never reset the player');}
  };
  const requestDelayed = vm.runInNewContext(recovery + '\nrequestDelayed', vmContext);
  try {
    await deadline(started.promise, 'Secondary media verification did not start');
    current = 'different_channel';
  } finally {
    released.resolve();
    await deadline(work, 'Native request did not settle');
  }
  // The worker may complete a bounded discovery; the page is the authority on
  // which channel can be routed. Deliver its actual candidate, not a fabricated one.
  const candidate = f.events.find(e => e.routeCandidate && e.type === 'mobile_web');
  assert(candidate, 'Expected a completed secondary candidate from the previous channel');
  requestDelayed(candidate);
  assert.equal(route.current, null);
  assert.equal(resets, 0);
  assert(diagnostics.some(e => e.name === 'route-candidate-declined' && e.data.reason === 'Other channel'));
});

test('live-sequence resets, unsafe values and missing data do not affect selection or reuse stale metrics', () => {
  const f = setup();
  const tag = '#EXT-X-TWITCH-LIVE-SEQUENCE:';
  const text = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T06:00:00.000Z\n' +
    Array.from({length: 6}, (_, i) => '#EXTINF:2,live\n' + i + '.ts\n').join('');
  const noSeq = f.api.inspect(text, f.base);
  const withSeq = n => text + tag + n + '\n';
  const variants = [
    [withSeq('100'), 100], [withSeq('0'), 0], [withSeq('0002'), 2],
    [withSeq('9007199254740991'), Number.MAX_SAFE_INTEGER],
    [withSeq('9007199254740992'), undefined], [withSeq('1e3'), undefined],
    [withSeq('+1'), undefined], [withSeq(''), undefined],
    [text + '#EXT-X-TWITCH-LIVE-SEQUENCE\n', undefined],
    [withSeq('8') + tag + '8\n', undefined], [withSeq('8') + tag + 'invalid\n', undefined],
    [text + '#EXT-X-TWITCH-LIVE-SEQUENCE-EXTRA:1\n', undefined], [text, undefined]
  ];
  const baseline = f.api.alignment(text, text, 100, noSeq, noSeq, true);
  for (const [input, expected] of variants) {
    const info = f.api.inspect(input, f.base);
    assert.equal(info.liveSequence, expected);
    assert.equal(info.hasContinuityMarkers, noSeq.hasContinuityMarkers);
    assert.equal(info.marked.length, noSeq.marked.length);
    assert.equal(f.api.cleanIndependent(input, f.base, info), f.api.cleanIndependent(text, f.base, noSeq));
    const aligned = f.api.alignment(input, text, 100, info, noSeq, true);
    assert.equal(aligned.reason, baseline.reason);
    assert.equal(aligned.mode, baseline.mode);
  }
  const candidate = f.api.inspect(withSeq('2'), f.base);
  for (const [nativeText, expected] of [[withSeq('100'), -98], [withSeq('0'), 2], [text, undefined], [withSeq('2') + tag + '3\n', undefined]]) {
    const originalInfo = f.api.inspect(nativeText, f.base);
    const metrics = f.api.timelineMetrics(candidate, withSeq('2'), f.base, nativeText, originalInfo);
    assert.equal(metrics.liveSequence, 2);
    assert.equal(metrics.nativeLiveSequence, originalInfo.liveSequence);
    assert.equal(metrics.liveSequenceDelta, expected, 'Reusing a candidate cannot retain the previous native sequence');
  }
  const invalid = f.api.inspect(withSeq('broken'), f.base);
  const missing = f.api.timelineMetrics(invalid, withSeq('broken'), f.base, withSeq('0'), f.api.inspect(withSeq('0'), f.base));
  assert.equal(missing.liveSequence, undefined);
  assert.equal(missing.liveSequenceDelta, undefined);
});

const privateToken = JSON.stringify({data: {streamPlaybackAccessToken: {value: 'PRIVATE_TOKEN', signature: 'PRIVATE_SIGNATURE'}}});
const validMaster = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\nhttps://video.ttvnw.net/media.m3u8?secret=PRIVATE_URL\n';
const validMedia = '#EXTM3U\n#EXT-X-TWITCH-LIVE-SEQUENCE:123\n#EXTINF:2,live\nsegment.ts\n';
const responseFor = stage => new Response({token: privateToken, master: validMaster, media: validMedia}[stage]);
const stageFor = value => ({'gql.twitch.tv': 'token', 'usher.ttvnw.net': 'master', 'video.ttvnw.net': 'media'}[new URL(value).hostname]);

test('compatibility checker stops on every access restriction at every request stage', async () => {
  for (const status of [401, 403, 429]) {
    for (const [stage, expectedRequests] of [['token', 1], ['master', 2], ['media', 3]]) {
      const calls = [];
      const report = await checkCompatibility('test', async (value, options) => {
        const current = stageFor(value);
        calls.push(current);
        assert.equal(options.redirect, 'error');
        assert.equal(options.credentials, 'omit');
        return current === stage ? new Response('PRIVATE_REJECTION_BODY', {status}) : responseFor(current);
      });
      assert.equal(calls.length, expectedRequests);
      assert.equal(report.results.length, 1);
      assert.equal(report.stopped, true);
      assert.deepEqual(report.results[0], {type: 'site', status: 'unavailable', stage, code: 'http-' + status});
      assert(!JSON.stringify(report).includes('PRIVATE_'));
    }
  }
});

test('compatibility checker distinguishes malformed token, master and media responses without leaking data', async () => {
  const cases = [
    ['token', 'PRIVATE_MALFORMED_JSON', 'request-or-format-error'],
    ['token', '{"data":{"streamPlaybackAccessToken":{"value":"PRIVATE_TOKEN"}}}', 'no-token'],
    ['master', 'PRIVATE_NON_PLAYLIST', 'not-master'],
    ['master', '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n#EXT-X-VERSION:6\n', 'no-video-variants'],
    ['master', '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\nhttps://video.ttvnw.net.example/private\n', 'no-video-variants'],
    ['media', validMaster, 'not-media'],
    ['media', '#EXTM3U\n#EXTINF:2,live\n', 'no-segments']
  ];
  for (const [stage, body, expected] of cases) {
    let calls = 0;
    const report = await checkCompatibility('test', async value => {
      calls++;
      const current = stageFor(value);
      return current === stage ? new Response(body) : responseFor(current);
    });
    assert.equal(report.stopped, false);
    assert.equal(report.results.length, 7);
    assert(report.results.every(r => r.status === 'unavailable' && r.stage === stage && r.code === expected));
    assert.equal(calls, 7 * ({token: 1, master: 2, media: 3}[stage]));
    assert(!JSON.stringify(report).includes('PRIVATE_'));
  }
});

test('compatibility checker rejects misleading URL components before a media request', async () => {
  const invalid = [
    'https://video.ttvnw.net.example.invalid/fixture.m3u8',
    'https://notttvnw.net/fixture.m3u8',
    'https://example.invalid/video.ttvnw.net/fixture.m3u8',
    'https://example.invalid/fixture.m3u8?host=video.ttvnw.net',
    'https://video.ttvnw.net@example.invalid/fixture.m3u8',
    'https://example.invalid@video.ttvnw.net/fixture.m3u8',
    'https://video.ttvnw.net:8443/fixture.m3u8',
    'http://video.ttvnw.net/fixture.m3u8'
  ];
  for (const uri of invalid) {
    const calls = [];
    const report = await checkCompatibility('test', async value => {
      const url = new URL(value);
      calls.push(url.hostname);
      assert.equal(url.protocol, 'https:');
      if (url.hostname === 'gql.twitch.tv') return responseFor('token');
      assert.equal(url.hostname, 'usher.ttvnw.net');
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n' + uri + '\n');
    });
    assert.equal(report.stopped, false);
    assert.equal(report.results.length, 7);
    assert(report.results.every(r => r.status === 'unavailable' && r.stage === 'master' && r.code === 'no-video-variants'));
    assert.deepEqual(calls, Array.from({length: 7}, () => ['gql.twitch.tv', 'usher.ttvnw.net']).flat(),
      'Only the expected token and master endpoints may be contacted');
  }
});

test('compatibility checker enforces declared and streamed response-size limits', async () => {
  for (const mode of ['declared', 'streamed']) {
    let cancelled = 0;
    const report = await checkCompatibility('test', async value => {
      const current = stageFor(value);
      if (current !== 'token') throw Error('Oversize response must not initiate a master request');
      const bytes = new Uint8Array(mode === 'declared' ? 1 : 1024 * 1024 + 1);
      const stream = new ReadableStream({start(controller) {controller.enqueue(bytes);}, cancel() {cancelled++;}});
      return new Response(stream, {headers: mode === 'declared' ? {'Content-Length': String(1024 * 1024 + 1)} : {}});
    });
    assert(report.results.every(r => r.stage === 'token' && r.code === 'response-size'));
    assert.equal(report.results.length, 7);
    assert.equal(cancelled, 7, 'Every oversized response stream must be released');
  }
});

test('compatibility checker uses a bounded abort signal for both fetch and response-body timeouts', async t => {
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const delays = [];
  // Accelerate the real platform timeout while checking the production budget.
  t.mock.method(AbortSignal, 'timeout', ms => {
    delays.push(ms);
    return originalTimeout(10);
  });
  for (const phase of ['fetch', 'body']) {
    let calls = 0, aborts = 0;
    const report = await deadline(checkCompatibility('test', async (value, options) => {
      calls++;
      assert.equal(stageFor(value), 'token');
      assert(options.signal instanceof AbortSignal);
      if (phase === 'body') {
        return new Response(new ReadableStream({start(controller) {
          options.signal.addEventListener('abort', () => {
            aborts++;
            controller.error(Error('PRIVATE_BODY_TIMEOUT'));
          }, {once: true});
        }}));
      }
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          aborts++;
          reject(Error('PRIVATE_FETCH_TIMEOUT'));
        }, {once: true});
      });
    }), 'Compatibility checker did not finish after an aborted request');
    assert.equal(calls, 7);
    assert.equal(aborts, 7);
    assert(report.results.every(r => r.stage === 'token' && r.code === 'request-or-format-error'));
    assert(!JSON.stringify(report).includes('PRIVATE_'));
  }
  assert.deepEqual(delays, Array(14).fill(8000));
});

test('browser fixture instrumentation preserves the published bytes and parses as a complete userscript', () => {
  const {instrumentCandidate} = require('./browser/multi-video.cjs');
  const {compile} = require('../../tools/build-userscript.cjs');
  const before = fs.readFileSync(path.join(root, 'twitch-continuity.user.js'));
  const candidate = compile(root).output;
  const instrumented = instrumentCandidate(root);
  assert(instrumented.includes('__tcSmokeChooseVideo'));
  assert(!candidate.includes('__tcSmokeChooseVideo'));
  assert(instrumented.startsWith(candidate.slice(0, candidate.lastIndexOf('})();'))));
  assert.deepEqual(fs.readFileSync(path.join(root, 'twitch-continuity.user.js')), before);
});
