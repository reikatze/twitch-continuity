// ==UserScript==
// @name            Twitch Continuity
// @namespace       local.twitch.continuity
// @description     Improves Twitch live playback continuity with verified backup selection, adaptive quality recovery, and local diagnostics.
// @version         1.1.0
// @author          reikatze
// @homepageURL     https://github.com/reikatze/twitch-continuity
// @supportURL      https://github.com/reikatze/twitch-continuity/discussions
// @icon            https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/icon.png
// @match           https://www.twitch.tv/*
// @match           https://player.twitch.tv/*
// @license         Custom
// @updateURL       https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js
// @downloadURL     https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js
// @run-at          document-start
// @inject-into     page
// @sandbox         raw
// @grant           none
// @noframes
// @attribution     Original project (https://github.com/reikatze/twitch-continuity)
// ==/UserScript==
// References: https://github.com/pixeltris/Twitch%41%64Solutions (MIT; archived repository).
// Brave experimental filter reference: https://github.com/brave/%61%64%62%6c%6f%63%6b-lists/blob/master/brave-lists/experimental.txt
// All stream selection, recovery and diagnostics implemented independently.
(function() {
'use strict';

function install(scope, report, minFallbackHeight = 144, askMain = null, strict = false, blockContinuityEndpoint = true, routeState = null, freshOnly = !!routeState, logState = null, adaptiveRequestProtection = true) {
  const native = scope.fetch.bind(scope);
  const roots = new Map(), variants = new Map(), sessions = new Map();
  const perfDelta = Object.create(null), perfPeaks = Object.create(null), perfPeakDelta = Object.create(null);
  let perfTimer = null, lastCleanNative = null, lastPlaybackRouteId = routeState?.current?.id ?? null;

  function flushPerformance(periodic = false) {
    if (perfTimer !== null) {
      clearTimeout(perfTimer);
      perfTimer = null;
    }
    const counters = {...perfDelta}, peaks = {...perfPeakDelta};
    if (!Object.keys(counters).length && !Object.keys(peaks).length) return false;
    for (const key of Object.keys(counters)) delete perfDelta[key];
    for (const key of Object.keys(peaks)) delete perfPeakDelta[key];
    report({performanceCounters: true, counters, peaks, periodic: periodic === true});
    return true;
  }

  function queuePerf() {
    if (perfTimer !== null) return;
    perfTimer = setTimeout(() => flushPerformance(true), logState?.paused ? 4000 : logState?.steady ? 8000 : 1000);
  }

  function bump(name, n = 1) {
    perfDelta[name] = (perfDelta[name] || 0) + n;
    queuePerf();
  }

  function peak(name, n) {
    if (n > (perfPeaks[name] || 0)) {
      perfPeaks[name] = n;
      perfPeakDelta[name] = n;
      queuePerf();
    }
  }
  if (logState) {
    logState.flushPerformance = flushPerformance;
    logState.updateTelemetry = policy => {
      const oldDelay = logState.paused ? 4000 : logState.steady ? 8000 : 1000;
      const channel = typeof policy?.channel === 'string' ? policy.channel : '', id = Number.isInteger(policy?.routeId) ? policy.routeId : null;
      const scopeChanged = channel !== logState.channel || id !== logState.routeId;
      if (scopeChanged || !policy?.steady || policy?.paused) lastCleanNative = null;
      logState.steady = !!policy?.steady;
      logState.paused = !!policy?.paused;
      logState.channel = channel;
      logState.routeId = id;
      const delay = logState.paused ? 4000 : logState.steady ? 8000 : 1000;
      if (scopeChanged || delay < oldDelay) flushPerformance();
    };
  }

  function nativePlaybackReport(event, variant = null) {
    const now = Date.now(), id = routeState?.current?.id ?? null;
    if (id !== lastPlaybackRouteId) {
      lastCleanNative = null;
      lastPlaybackRouteId = id;
    }
    const clean = event.playback === 'clean' && event.status === 'Native playback';
    if (!clean) {
      lastCleanNative = null;
      report(event);
      return;
    }
    const eligible = !!(logState?.steady && !logState.paused && logState.mode !== 'verbose' && logState.channel === event.channel && logState.routeId == null && id === null && !routeState?.recoverySearch);
    if (eligible && lastCleanNative?.channel === event.channel && lastCleanNative.variant === variant && now >= lastCleanNative.at && now - lastCleanNative.at < 5000) {
      bump('steadyNativeReportsSkipped');
      return;
    }
    lastCleanNative = eligible ? {channel: event.channel, variant, at: now} : null;
    report(event);
  }
  let detailedThrough = -Infinity, lastLogMode = '';
  const diagnosticSamples = new Map();

  function diagnosticAllowed(kind, context = {}, important = false, always = false) {
    if (!logState) return true;
    const mode = logState.mode, now = Date.now();
    const route = routeState?.current, channel = context.channel || route?.channel || newestRoot?.channel;
    if (logState.paused && !important && !always && channel && channel === logState.channel && (route?.id ?? null) === (logState.routeId ?? null)) {
      bump('engineLogSkipped');
      bump('pausedWorkerDiagnosticsSkipped');
      return false;
    }
    if (mode !== lastLogMode) {
      diagnosticSamples.clear();
      lastLogMode = mode;
    }
    if (important) detailedThrough = now + 15000;
    if (mode === 'verbose' || always) return true;
    if (mode === 'adaptive') {
      if (important || now <= detailedThrough || route && !route.nativePinned) return true;
      const id = [kind, context.kind, context.channel, context.type].join('|');
      if (!diagnosticSamples.has(id) || now - diagnosticSamples.get(id) >= 8000) {
        if (diagnosticSamples.size >= 128) diagnosticSamples.delete(diagnosticSamples.keys().next().value);
        diagnosticSamples.set(id, now);
        return true;
      }
    }
    bump('engineLogSkipped');
    return false;
  }

  function requestDiagnostic(kind, result, began, url, context = {}) {
    const failed = result !== 'OK' && !/^HTTP 2\d\d$/.test(result) && result !== 'Obsolete search' && result !== 'Obsolete recovery';
    if (!diagnosticAllowed('request', {...context, kind}, false, failed)) return;
    report({
      requestMetric: true,
      engineSampled: !!logState,
      kind,
      result,
      ms: Date.now() - began,
      ...(url ? endpointInfo(url) : {}),
      type: context.type,
      channel: context.channel,
      tokenRef: context.tokenRef
    });
  }
  // Auxiliary failures are useful, but repeated failures must not flood diagnostics.
  const auxiliaryFailureSamples = new Map();
  function auxiliaryFetchFailure(kind, error, began, requested) {
    try {
      const result = error?.name === 'AbortError' ? 'Aborted' : 'Network error';
      const endpoint = requested ? endpointInfo(requested.href) : {};
      const sample = kind + '|' + (endpoint.cdnGroup || 'unknown') + '|' + result;
      const now = Date.now(), prior = auxiliaryFailureSamples.get(sample);
      if (prior !== undefined && now >= prior && now - prior < 5000) return;
      if (!auxiliaryFailureSamples.has(sample) && auxiliaryFailureSamples.size >= 32) auxiliaryFailureSamples.delete(auxiliaryFailureSamples.keys().next().value);
      auxiliaryFailureSamples.set(sample, now);
      requestDiagnostic(kind, result, began, requested?.href);
    } catch {} // A diagnostic must never replace the original rejection.
  }
  const stateDiagnostics = new Map();
  let stateDiagnosticMode = '', stateDiagnosticScope = '';

  function stateDiagnostic(event, channel = '') {
    const mode = logState?.mode;
    if (!mode || mode === 'verbose') {
      stateDiagnostics.clear();
      stateDiagnosticMode = mode;
      report(event);
      return;
    }
    const scopeKey = (routeState?.current?.id ?? '') + '|' + (newestRoot?.channel || '');
    if (mode !== stateDiagnosticMode || scopeKey !== stateDiagnosticScope) {
      stateDiagnostics.clear();
      stateDiagnosticMode = mode;
      stateDiagnosticScope = scopeKey;
    }
    const kind = event.catalog ? 'catalog' : event.sourceCodec ? 'codec' : 'diagnostic';
    const id = kind + '|' + (event.type || ''), value = event.catalog ? event.variants : event.sourceCodec ? event.label : event.reason;
    const prior = stateDiagnostics.get(id), now = Date.now();
    const same = Array.isArray(value) ? Array.isArray(prior?.value) && prior.value.length === value.length && value.every((v, i) => v === prior.value[i]) : prior?.value === value;
    if ((kind !== 'diagnostic' || /^(?:Master OK|Selected )|: Checking media$/.test(value)) && same && prior.channel === channel && now >= prior.at && now - prior.at < 1000) {
      bump('redundantDiagnosticsSkipped');
      return;
    }
    if (stateDiagnostics.size >= 128 && !stateDiagnostics.has(id)) stateDiagnostics.delete(stateDiagnostics.keys().next().value);
    stateDiagnostics.set(id, {value, channel, at: now});
    report(event);
  }
  const workClock = () => typeof scope.performance?.now === 'function' ? scope.performance.now() : Date.now();
  let workDepth = 0;

  function beginWork() {
    return workDepth++ === 0 ? workClock() : null;
  }

  function endWork(start, category) {
    workDepth--;
    if (start === null) return;
    const us = Math.round(Math.max(0, workClock() - start) * 1000);
    if (Number.isSafeInteger(us) && us > 0) {
      bump('engineWorkUs', us);
      if (category) bump(category, us);
    }
  }

  function utf8Bytes(text) {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c < 0x80) bytes++; else if (c < 0x800) bytes += 2; else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  function declaredBodySize(response, method = 'GET') {
    try {
      if (method === 'HEAD' || [204, 205, 304].includes(response.status)) return 0;
      const length = response.headers?.get('content-length');
      if (typeof length === 'string' && /^\d+$/.test(length.trim())) {
        const n = Number(length);
        if (Number.isSafeInteger(n) && n >= 0) return n;
      }
      if (response.status === 206) {
        const range = response.headers?.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i);
        if (range) {
          const a = Number(range[1]), b = Number(range[2]), n = b - a + 1;
          if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(n) && n > 0) return n;
        }
      }
    } catch {}
    return null;
  }

  function traffic(kind, size, estimated = false) {
    const playback = kind === 'playback';
    bump(playback ? 'playbackRequests' : 'continuityResponses');
    if (size === null || !Number.isSafeInteger(size) || size < 0) {
      bump(playback ? 'playbackUnknown' : 'continuityUnknown');
      return;
    }
    bump(playback ? 'playbackBytes' : 'continuityReceivedBytes', size);
    if (estimated) {
      bump(playback ? 'playbackEstimatedBytes' : 'continuityEstimatedBytes', size);
      bump(playback ? 'playbackEstimatedCount' : 'continuityEstimatedCount');
    }
  }
  const isTwitchHost = url => !!url && /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(url.hostname);
  const playbackPath = path => /\.(?:m3u8|ts|m4s|mp4|aac|m4a|cmfv|cmfa)$/i.test(path);

  function playbackMime(response) {
    try {
      const mime = (response?.headers?.get('content-type') || '').split(';')[0].trim().toLowerCase();
      return/^(?:video|audio)\//.test(mime) || ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'application/mpegurl'].includes(mime);
    } catch {
      return false;
    }
  }
  const inspectCache = [];
  const inspectLimit = 8, inspectMaxChars = 65536;
  let newestRoot = null, newestVariant = '', lastPrune = -Infinity;

  function cachePeaks() {
    peak('peakRoots', roots.size);
    peak('peakVariants', variants.size);
    peak('peakSessions', sessions.size);
  }

  function pruneCaches(now = Date.now()) {
    const work = beginWork();
    try {
      if (now - lastPrune < 30000) return;
      lastPrune = now;
      const route = activeRoute(), routedChannel = String(route?.channel || '').toLowerCase();
      const protectedRoot = root => root === newestRoot || variants.get(newestVariant)?.root === root || !!root.pending || !!routedChannel && String(root.channel).toLowerCase() === routedChannel;
      const protectedRoots = new Set();
      for (const[id, st]of sessions) if (st.busy && variants.has(id)) protectedRoots.add(variants.get(id).root);
      for (const[channel, root]of[...roots].sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0))) {
        if (protectedRoot(root) || protectedRoots.has(root)) continue;
        const age = now - (root.lastSeen ?? now);
        if (age < 900000 && (roots.size <= 16 || age < 120000)) continue;
        roots.delete(channel);
        bump('rootsEvicted');
      }
      for (const[id, v]of[...variants].sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0))) {
        const st = sessions.get(id);
        if (id === newestVariant || st?.busy || protectedRoots.has(v.root) || routedChannel && String(v.root.channel).toLowerCase() === routedChannel) continue;
        const age = now - (v.lastSeen ?? now);
        const inMaster = v.root.currentVariantKeys?.has(id);
        if (roots.get(v.root.channel) === v.root && (v.root === newestRoot && inMaster || age < 900000 && (variants.size <= 256 || age < 120000))) continue;
        variants.delete(id);
        bump('variantsEvicted');
        if (sessions.delete(id)) bump('sessionsEvicted');
      }
      for (const[id, st]of sessions) if (!variants.has(id) && !st.busy) {
        sessions.delete(id);
        bump('sessionsEvicted');
      }
      cachePeaks();
    } finally {
      endWork(work);
    }
  }
  const startupBudget = 2600, normalBudget = 900;
  const retryCooldown = 4000, failedVariantCooldown = 12000, maxLosses = 3;
  const sweepInterval = 4000, masterRefreshInterval = 12000, parallelPerSource = 2;
  const types = ['embed', 'popout', 'autoplay', 'picture-by-picture'];
  const continuityTag = line => /^#EXT-X-DATERANGE:/i.test(line) && /\x73\x74\x69\x74\x63\x68\x65\x64|X-TV-TWITCH-\x41\x44-/i.test(line);
  const continuityTitle = line => /^#EXTINF:[^,]*,\s*(?:(?:Amazon|Twitch)\s+\x41\x64\b|\x61\x64(?:\x76\x65\x72\x74\x69\x73\x65\x6d\x65\x6e\x74)?\s*$|\x73\x74\x69\x74\x63\x68\x65\x64[- ]\x61\x64)/i.test(line);
  const markedSegments = new Map(), deniedSegments = new Map();
  let lastMarkerCleanup = -Infinity;

  function inspect(s, base = 'https://www.twitch.tv/') {
    const work = beginWork();
    try {
      const cacheable = s.length <= inspectMaxChars;
      if (cacheable) {
        const index = inspectCache.findIndex(x => x.base === base && x.text === s);
        if (index >= 0) {
          const entry = inspectCache[index];
          if (index !== inspectCache.length - 1) {
            inspectCache.splice(index, 1);
            inspectCache.push(entry);
          }
          bump('playlistReuse');
          return entry.info;
        }
      }
      bump('playlistParses');
      const info = parseMedia(s, base);
      if (cacheable) {
        if (inspectCache.length >= inspectLimit) inspectCache.shift();
        inspectCache.push({base, text: s, info});
        peak('peakParseCache', inspectCache.length);
      }
      return info;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function parseMedia(s, base) {
    const lines = s.split(/\r?\n/), ranges = [], segments = [];
    let ambiguous = false, cue = false, time = NaN, pending = null, byterange = false, roll = '';
    for (const line of lines) {
      if (!continuityTag(line)) continue;
      const t = Date.parse(attr(line, 'START-DATE'));
      const end = Date.parse(attr(line, 'END-DATE')), duration = Number(attr(line, 'DURATION'));
      if (Number.isFinite(t) && (Number.isFinite(end) && end > t || duration > 0)) ranges.push({start: t, end: Number.isFinite(end) && end > t ? end : t + duration * 1000}); else ambiguous = true;
      const type = attr(line, 'X-TV-TWITCH-\x41\x44-ROLL-TYPE').toLowerCase();
      if (type.includes('pre')) roll = '\x70\x72\x65\x2d\x72\x6f\x6c\x6c'; else if (type.includes('mid')) roll = '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c';
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^#EXT-X-CUE-OUT(?::|$)/i.test(line)) {
        cue = true;
        continue;
      }
      if (/^#EXT-X-CUE-IN(?::|$)/i.test(line)) {
        cue = false;
        continue;
      }
      if (/^#EXT-X-PROGRAM-DATE-TIME:/i.test(line)) {
        time = Date.parse(line.slice(line.indexOf(':') + 1));
        continue;
      }
      if (/^#EXT-X-BYTERANGE:/i.test(line)) {
        byterange = true;
        continue;
      }
      if (/^#EXTINF:/i.test(line)) {
        const duration = Number(line.slice(8).split(',')[0]);
        pending = {duration: Number.isFinite(duration) ? duration : 0, explicit: continuityTitle(line), index: i, start: time};
        continue;
      }
      if (!line || line.startsWith('#') || !pending) continue;
      const overlap = Number.isFinite(pending.start) && ranges.some(r => pending.start < r.end && pending.start + pending.duration * 1000 > r.start);
      let url = null;
      try {
        const u = new URL(line, base);
        if (u.protocol === 'https:' && /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(u.hostname)) url = u.href;
      } catch {}
      segments.push({
        url,
        index: pending.index,
        start: pending.start,
        duration: pending.duration,
        marked: pending.explicit || cue || overlap,
        explicit: pending.explicit,
        cued: cue,
        dated: overlap,
        range: byterange
      });
      if (Number.isFinite(time)) time += pending.duration * 1000;
      pending = null;
      byterange = false;
    }
    const marked = segments.filter(x => x.marked);
    const unknownTimeline = ranges.length > 0 && !segments.some(x => x.marked) && !Number.isFinite(time);
    const upcoming = Number.isFinite(time) ? ranges.filter(r => r.start >= time && r.start - time <= 12000).sort((a, b) => a.start - b.start)[0] : null;
    return{
      hasContinuityMarkers: ambiguous || marked.length > 0 || unknownTimeline || cue,
      roll,
      marked,
      segments,
      lines,
      ambiguous,
      unknownTimeline,
      rangeCount: ranges.length,
      openCue: cue,
      upcomingStart: upcoming?.start,
      upcomingSeconds: upcoming ? (upcoming.start - time) / 1000 : undefined
    };
  }

  function tally(info) {
    const work = beginWork();
    try {
      let newCount = 0;
      const now = Date.now();
      if (now - lastMarkerCleanup >= 10000 || now < lastMarkerCleanup) {
        lastMarkerCleanup = now;
        bump('markerCleanupRuns');
        for (const[u, t]of markedSegments) if (now - t > 180000) markedSegments.delete(u);
      }
      for (const x of info.marked) {
        if (!x.url) continue;
        const prior = markedSegments.get(x.url);
        if (prior === undefined || now - prior > 180000) newCount++;
        markedSegments.delete(x.url);
        markedSegments.set(x.url, now);
      }
      while (markedSegments.size > 600) markedSegments.delete(markedSegments.keys().next().value);
      if (newCount) report({segmentCount: newCount});
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function gapPlaylist(info, base) {
    const work = beginWork();
    try {
      if (info.segments.some(x => x.range)) return null;
      const ordinary = new Set(info.segments.filter(x => !x.marked).map(x => x.url));
      const safe = info.marked.filter(x => x.url && !ordinary.has(x.url));
      if (!safe.length) return null;
      const indices = new Set(safe.map(x => x.index));
      const lines = info.lines.flatMap((l, i) => indices.has(i) ? ['#EXT-X-GAP', l] : [l]);
      const now = Date.now();
      for (const x of safe) deniedSegments.set(x.url, now);
      while (deniedSegments.size > 600) deniedSegments.delete(deniedSegments.keys().next().value);
      return normalize(lines.join('\n'), base);
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }
  const master = s => /#EXT-X-STREAM-INF:/.test(s);
  const attrPatterns = new Map();

  function attr(s, name) {
    let pattern = attrPatterns.get(name);
    if (!pattern) {
      pattern = new RegExp('(?:^|[:,])' + name + '=(?:"([^"]*)"|([^,\\s]*))');
      if (attrPatterns.size >= 64) attrPatterns.delete(attrPatterns.keys().next().value);
      attrPatterns.set(name, pattern);
    }
    const match = pattern.exec(s);
    return match ? (match[1] ?? match[2] ?? '') : '';
  }
  const absolute = (u, base) => new URL(u, base).href;
  const key = u => {
    const x = new URL(u);
    return x.origin + x.pathname;
  };
  const endpointAliases = new Map(), hostAliases = new Map();
  let endpointCounter = 0, hostCounter = 0, tokenCounter = 0;

  function endpointInfo(url) {
    try {
      const u = new URL(url), host = u.hostname.toLowerCase();
      if (!/(^|\.)(ttvnw\.net|twitch\.tv)$/.test(host)) return{cdnGroup: 'other'};
      const k = u.origin + u.pathname;
      if (!endpointAliases.has(k)) {
        endpointAliases.set(k, 'stream-' + (++endpointCounter));
        if (endpointAliases.size > 512) endpointAliases.delete(endpointAliases.keys().next().value);
      }
      if (!hostAliases.has(host)) {
        hostAliases.set(host, 'host-' + (++hostCounter));
        if (hostAliases.size > 128) hostAliases.delete(hostAliases.keys().next().value);
      }
      const group = host === 'gql.twitch.tv' ? 'gql' : host.startsWith('usher.') ? 'usher' : host.startsWith('video-weaver') ? 'video-weaver' : host.startsWith('video') ? 'video' : (host === 'ttvnw.net' || host.endsWith('.ttvnw.net')) ? 'ttvnw' : 'twitch';
      return{endpoint: endpointAliases.get(k), cdnHost: hostAliases.get(host), cdnGroup: group};
    } catch {
      return{};
    }
  }
  let tokenSalt = null;
  try {
    tokenSalt = Array.from(scope.crypto.getRandomValues(new Uint8Array(16))).map(x => x.toString(16).padStart(2, '0')).join('');
  } catch {}
  const safeType = x => [
    'site',
    'popout',
    'embed',
    'autoplay',
    'picture-by-picture',
    'native',
    'native-variants',
    'frontpage',
    'mobile',
    'theatre',
    'unknown'
  ].includes(x) ? x : 'unknown';
  const safePlatform = x => ['web', 'android', 'ios', 'tv', 'desktop', 'mobile'].includes(x) ? x : 'unknown';

  function tokenMetadata(token, type, platform, kind, channel, method = 'master-query') {
    const work = beginWork();
    try {
      const tokenRef = 'token-' + (++tokenCounter);
      const value = typeof token?.value === 'string' ? token.value : '';
      const signed = typeof token?.signature === 'string' && token.signature.length > 0;
      const data = {
        tokenMetadata: true,
        tokenRef,
        type: safeType(type),
        platform: safePlatform(platform),
        kind,
        method,
        channel,
        tokenPresent: !!value,
        signed,
        tokenFormat: value ? 'opaque' : 'missing'
      };
      if (logState?.mode === 'minimal') {
        bump('engineLogSkipped');
        report(data);
        return tokenRef;
      }
      if (value && value.length <= 32768) {
        try {
          const claims = JSON.parse(value);
          if (claims && typeof claims === 'object' && !Array.isArray(claims)) {
            data.tokenFormat = 'json';
            const expiration = claims.expires ?? claims.exp ?? claims.expiration;
            if (typeof expiration === 'number' && Number.isFinite(expiration) && expiration > 0) {
              const expiresMs = expiration > 1e12 ? expiration : expiration * 1000;
              data.ttlSeconds = Math.round((expiresMs - Date.now()) / 1000);
            }
            const flags = [];
            for (const name of[
              '\x61\x64\x62\x6c\x6f\x63\x6b',
              '\x61\x64\x5f\x62\x6c\x6f\x63\x6b',
              '\x73\x68\x6f\x77\x5f\x61\x64\x73',
              '\x68\x69\x64\x65\x5f\x61\x64\x73',
              '\x61\x64\x5f\x66\x72\x65\x65',
              '\x69\x73\x5f\x61\x64\x5f\x66\x72\x65\x65',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x64\x65\x74\x65\x63\x74\x69\x6f\x6e',
              '\x64\x69\x73\x61\x62\x6c\x65\x5f\x61\x64\x73',
              '\x61\x64\x73\x5f\x65\x6e\x61\x62\x6c\x65\x64',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x78\x65\x6d\x70\x74'
            ]) {
              if (typeof claims[name] === 'boolean') flags.push(name + '=' + claims[name]);
            }
            for (const name of['\x61\x64', '\x61\x64\x73', '\x61\x64\x76\x65\x72\x74\x69\x73\x69\x6e\x67']) {
              const part = claims[name];
              if (part && typeof part === 'object') for (const k of[
                'enabled',
                'disabled',
                '\x73\x68\x6f\x77\x5f\x61\x64\x73',
                '\x68\x69\x64\x65\x5f\x61\x64\x73',
                '\x61\x64\x5f\x66\x72\x65\x65',
                '\x61\x64\x62\x6c\x6f\x63\x6b',
                '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64'
              ]) if (typeof part[k] === 'boolean') flags.push(name + '.' + k + '=' + part[k]);
            }
            data.continuityFlags = flags.join(',') || 'none observed';
            if (typeof claims.player_type === 'string') data.claimPlayer = safeType(claims.player_type);
            if (typeof claims.platform === 'string') data.claimPlatform = safePlatform(claims.platform);
          }
        } catch {}
      }
      report(data);
      if (tokenSalt && value && value.length <= 32768 && (!signed || token.signature.length <= 4096) && scope.crypto?.subtle) {
        try {
          const bytes = new TextEncoder().encode(tokenSalt + '|' + value + '|' + (signed ? token.signature : ''));
          void scope.crypto.subtle.digest('SHA-256', bytes).then(hash => {
            const fingerprint = Array.from(new Uint8Array(hash).slice(0, 12)).map(x => x.toString(16).padStart(2, '0')).join('');
            report({
              tokenFingerprint: true,
              tokenRef,
              fingerprint: 'fp-' + fingerprint,
              type: safeType(type),
              kind,
              channel
            });
          }).catch (() => {});
        } catch {}
      }
      return tokenRef;
    } finally {
      endWork(work);
    }
  }
  const staticMetricCache = new WeakMap();

  function timelineMetrics(info, s, url, original = null, originalInfo = null) {
    const work = beginWork();
    try {
      const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : undefined;
      const nativeEnd = original ? edge(original, url, originalInfo) : NaN;
      let cached = staticMetricCache.get(info);
      if (cached) bump('staticMetricReuse'); else {
        const first = info.segments[0], last = info.segments.at(-1);
        const start = first?.start, end = last?.start + last?.duration * 1000;
        const markers = info.lines.filter(continuityTag);
        const keys = [
          'ID',
          'CLASS',
          'START-DATE',
          'END-DATE',
          'DURATION',
          'PLANNED-DURATION',
          'X-TV-TWITCH-\x41\x44-ROLL-TYPE',
          'X-TV-TWITCH-\x41\x44-COUNT',
          'X-TV-TWITCH-\x41\x44-POD-LENGTH',
          'X-TV-TWITCH-\x41\x44-POD-POSITION'
        ];
        const markerKeys = keys.filter(k => markers.some(l => attr(l, k) !== '')).join(',');
        const hosts = new Set();
        for (const seg of info.segments) {
          try {
            if (seg.url) hosts.add(new URL(seg.url).hostname);
          } catch {}
        }
        const metrics = {
          firstPdt: round(start),
          lastPdt: round(end),
          windowSeconds: round(info.segments.reduce((n, x) => n + x.duration, 0)),
          markedSeconds: round(info.marked.reduce((n, x) => n + x.duration, 0)),
          upcomingSeconds: round(info.upcomingSeconds),
          markerKeys,
          continuityMarkerTags: markers.length,
          cueTags: info.lines.filter(l => /^#EXT-X-CUE-(?:OUT|IN)(?::|$)/i.test(l)).length,
          rangeCount: info.rangeCount,
          explicitMarked: info.marked.filter(x => x.explicit).length,
          cueMarked: info.marked.filter(x => x.cued).length,
          datedMarked: info.marked.filter(x => x.dated).length,
          ambiguousMarker: info.ambiguous,
          unknownTimeline: info.unknownTimeline,
          openCue: info.openCue,
          segmentHosts: hosts.size,
          targetDuration: Number((s.match(/#EXT-X-TARGETDURATION:([0-9.]+)/) || [])[1]) || undefined,
          hasMap: /#EXT-X-MAP:/.test(s),
          hasKey: /#EXT-X-KEY:/.test(s),
          hasParts: /#EXT-X-PART:/.test(s),
          hasGap: /#EXT-X-GAP/.test(s),
          discontinuities: info.lines.filter(l => l.trim() === '#EXT-X-DISCONTINUITY').length
        };
        cached = {end, metrics};
        staticMetricCache.set(info, cached);
      }
      return{
        ...endpointInfo(url),
        ...cached.metrics,
        edgeLagSeconds: round((nativeEnd - cached.end) / 1000),
        playlistAgeSeconds: round((Date.now() - cached.end) / 1000)
      };
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function samplePlaylist(kind, s, url, info, details = {}, original = null, originalInfo = null) {
    if (!diagnosticAllowed('playlist', {...details, kind}, info.hasContinuityMarkers || Number.isFinite(info.upcomingStart))) return;
    report({
      playlistSample: true,
      engineSampled: !!logState,
      kind,
      seq: seq(s, info),
      segments: info.segments.length,
      marked: info.marked.length,
      hasContinuityMarkers: info.hasContinuityMarkers,
      roll: info.roll,
      discontinuity: disc(s, info),
      ...timelineMetrics(info, s, url, original, originalInfo),
      ...details
    });
  }

  function masterDiagnostics(type, channel, tokenRef, list) {
    if (logState?.mode === 'minimal') {
      bump('engineLogSkipped');
      return;
    }
    report({
      masterMap: true,
      type,
      channel,
      tokenRef,
      count: list.length,
      variants: list.slice(0, 24).map(v => {
        const e = endpointInfo(v.url);
        return[variantLabel(v), e.endpoint, e.cdnGroup, e.cdnHost, 'bw=' + v.bandwidth, 'fresh-master=' + masterAvailable(v)].join(' | ');
      })
    });
  }

  function parse(s, base, sharedLines = null) {
    const work = beginWork();
    try {
      const lines = sharedLines || s.split(/\r?\n/), out = [];
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
        const h = lines[i];
        let j = i + 1;
        while (j < lines.length && (!lines[j].trim() || lines[j].startsWith('#'))) j++;
        if (j < lines.length) out.push({
          url: absolute(lines[j].trim(), base),
          resolution: attr(h, 'RESOLUTION'),
          codecs: attr(h, 'CODECS'),
          fps: attr(h, 'FRAME-RATE'),
          bandwidth: Number(attr(h, 'BANDWIDTH')) || 0
        });
      }
      return out;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }
  const normalizeLine = (l, base) => l && !l.startsWith('#') ? absolute(l.trim(), base) : l.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + absolute(u, base) + '"');

  function normalize(s, base) {
    return s.split(/\r?\n/).map(l => normalizeLine(l, base)).join('\n');
  }

  function normalizedMaster(raw, base, lines = null) {
    const work = beginWork();
    try {
      bump('masterNormalizations');
      return(lines || raw.split(/\r?\n/)).map(l => normalizeLine(l, base));
    } finally {
      endWork(work);
    }
  }

  function indexMaster(lines, renditions = null, rawLines = lines) {
    const work = beginWork();
    try {
      bump('masterIndexes');
      const parts = [], headers = new Map(), outputs = new Map();
      let safe = true;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('#EXT-X-STREAM-INF:')) {
          let j = i + 1;
          while (j < lines.length && (!lines[j].trim() || lines[j].startsWith('#'))) j++;
          if (j < lines.length) {
            const url = lines[j];
            parts.push({url, header: l});
            headers.set(url, attr(l, 'VIDEO'));
            if (renditions) {
              const h = rawLines[i];
              renditions.push({
                url,
                resolution: attr(h, 'RESOLUTION'),
                codecs: attr(h, 'CODECS'),
                fps: attr(h, 'FRAME-RATE'),
                bandwidth: Number(attr(h, 'BANDWIDTH')) || 0
              });
            }
          }
          i = j;
          continue;
        }
        if (l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI') || l.startsWith('#EXT-X-SESSION-KEY:')) {
          safe = false;
          continue;
        }
        if (l.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) continue;
        if (!l || l.startsWith('#')) parts.push({line: l, group: l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'VIDEO' ? attr(l, 'GROUP-ID') : null});
      }
      return{safe, parts, headers, outputs};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function readMaster(raw, base, withPlan) {
    if (!withPlan || !master(raw)) return{list: parse(raw, base), plan: null};
    const work = beginWork();
    try {
      const rawLines = raw.split(/\r?\n/);
      let unusual = false, waiting = false;
      for (const line of rawLines) {
        if (line && !line.trim()) unusual = true;
        if (line.startsWith('#EXT-X-STREAM-INF:')) {
          if (waiting) unusual = true;
          waiting = true;
        } else if (line.trim() && !line.startsWith('#')) waiting = false;
      }
      if (unusual) {
        const list = parse(raw, base, rawLines);
        return{list, plan: list.length ? indexMaster(normalizedMaster(raw, base, rawLines)) : null};
      }
      const normalized = normalizedMaster(raw, base, rawLines), list = [];
      const plan = indexMaster(normalized, list, rawLines);
      bump('masterCombinedParses');
      return{list, plan: list.length ? plan : null};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function masterAvailable(v) {
    return!!v && (typeof v.singleMaster === 'string' && !!v.singleMaster || !!v.masterPlan?.safe && v.masterPlan.headers.has(v.url));
  }

  function materializeMaster(v) {
    if (typeof v?.singleMaster === 'string') return v.singleMaster;
    if (!masterAvailable(v)) return null;
    const plan = v.masterPlan;
    if (plan.outputs.has(v.url)) {
      bump('masterOutputReuse');
      return plan.outputs.get(v.url);
    }
    const work = beginWork();
    try {
      const group = plan.headers.get(v.url), out = [];
      for (const part of plan.parts) {
        if (part.url !== undefined) {
          if (part.url === v.url) out.push(part.header, part.url);
        } else if (part.group === null || part.group === group) out.push(part.line);
      }
      const text = out.join('\n');
      plan.outputs.set(v.url, text);
      if (plan.outputs.size === plan.headers.size) plan.parts.length = 0;
      bump('masterOutputs');
      return text;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function singleMaster(raw, base, selected, normalized = null) {
    return materializeMaster({url: selected, masterPlan: indexMaster(normalized || normalizedMaster(raw, base))});
  }

  function cleanIndependent(s, url, info = null) {
    if (!s.startsWith('#EXTM3U') || master(s) || /#EXT-X-ENDLIST|#EXT-X-GAP|#EXT-X-SKIP:/.test(s)) return false;
    const x = info || inspect(s, url);
    if (info) bump('playlistReuse');
    return!x.hasContinuityMarkers && x.segments.length >= 2 && x.segments.every(z => z.url && z.duration > 0);
  }
  const masterGroups = new WeakMap(), optionalMasterExpiry = new WeakMap();

  function sourceGroup(base) {
    return nativeGroup(base, masterGroups.get(base?.masterPlan) || []);
  }

  function routeDescriptor(route) {
    const match = (route.renditionChoices || []).find(d => d.url === route.variant && d.tokenRef === route.tokenRef);
    if (match) return{...match, singleMaster: route.master};
    const item = parse(route.master, route.variant).find(d => d.url === route.variant);
    return item ? {...item, singleMaster: route.master, tokenRef: route.tokenRef} : null;
  }

  function catalogEndpoint(d) {
    try {
      const u = new URL(d.url);
      return u.protocol === 'https:' && isTwitchHost(u) && /\.m3u8$/i.test(u.pathname);
    } catch {
      return false;
    }
  }

  function catalogParts(d) {
    if (!catalogEndpoint(d) || !d.singleMaster || d.singleMaster.length > 100000) return null;
    const lines = d.singleMaster.split(/\r?\n/), common = [], video = [], streams = [];
    if (lines[0] !== '#EXTM3U') return null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const url = lines[++i];
        if (url !== d.url) return null;
        streams.push({header: l, url});
      } else if (l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'VIDEO') {
        if (attr(l, 'URI')) return null;
        video.push(l);
      } else if (l.startsWith('#EXT-X-SESSION-KEY:') || l.startsWith('#EXT-X-I-FRAME-STREAM-INF:') || l.startsWith('#EXT-X-DEFINE:') || l.startsWith('#EXT-X-MEDIA:') && attr(l, 'URI') || l && !l.startsWith('#')) return null; else if (l) common.push(l);
    }
    if (streams.length !== 1) return null;
    const h = streams[0].header, group = attr(h, 'VIDEO');
    if (attr(h, 'RESOLUTION') !== d.resolution || attr(h, 'CODECS') !== d.codecs || Number(attr(h, 'BANDWIDTH')) !== d.bandwidth || Number(attr(h, 'FRAME-RATE')) !== Number(d.fps)) return null;
    if (video.some(l => attr(l, 'GROUP-ID') !== group)) return null;
    return{common, video, stream: streams[0]};
  }

  function catalogCompatible(a, b) {
    if (!a.tokenRef || b.tokenRef !== a.tokenRef || !height(a) || !height(b) || height(b) < minFallbackHeight || !minFallbackHeight || !Number.isFinite(a.bandwidth) || a.bandwidth <= 0 || !Number.isFinite(b.bandwidth) || b.bandwidth <= 0 || !(Number(a.fps) > 0 && Number(b.fps) > 0)) return false;
    return(height(a) === height(b) ? compatible(a, b) : height(a) > height(b) ? lowerCompatible(a, b) : lowerCompatible(b, a)) && codecCompatible(a, b) && codecCompatible(b, a);
  }

  function independentRejection(s, info) {
    if (!s.startsWith('#EXTM3U') || master(s)) return'Invalid media playlist';
    if (/#EXT-X-ENDLIST/.test(s)) return'Playlist has ended';
    if (/#EXT-X-GAP/.test(s)) return'Playlist contains a media gap';
    if (/#EXT-X-SKIP:/.test(s)) return'Delta playlist not independently verified';
    if (info.hasContinuityMarkers) return'Continuity markers present';
    if (info.segments.length < 2) return'Fewer than two media segments';
    if (info.segments.some(z => !z.url || !(z.duration > 0))) return'Invalid segment URL or duration';
    return'Media playlist not independently verified';
  }

  function catalogAlignmentRejection(a, at, b, bt) {
    const ai = inspect(at, a.url), bi = inspect(bt, b.url);
    const unsafe = /#EXT-X-(?:KEY|BYTERANGE|PART|SKIP|PRELOAD-HINT|GAP)(?=:|\r?$)|#EXT-X-DISCONTINUITY(?:\r?$)/m;
    if (!cleanIndependent(at, a.url, ai)) return independentRejection(at, ai);
    if (!cleanIndependent(bt, b.url, bi)) return independentRejection(bt, bi);
    if (unsafe.test(at) || unsafe.test(bt)) return'Stateful HLS tags prevent safe catalog alignment';
    if ([ai, bi].some(i => Number.isFinite(i.upcomingSeconds) && i.upcomingSeconds <= 3)) return'Continuity marker imminent';
    const ah = playlistHeader(at, ai), bh = playlistHeader(bt, bi), ae = edge(at, a.url, ai), be = edge(bt, b.url, bi);
    if (!ah.hasSeq || !bh.hasSeq) return'Missing media sequence';
    if (ah.disc !== bh.disc) return'Discontinuity sequence mismatch';
    if (!Number.isFinite(ae) || !Number.isFinite(be)) return'Missing live edge timestamp';
    if (Math.abs(ae - be) > 2000) return'Live edges differ by more than two seconds';
    const start = Math.max(ah.seq, bh.seq),
      i = start - ah.seq,
      j = start - bh.seq,
      n = Math.min(ai.segments.length - i, bi.segments.length - j);
    if (n < 2) return'Fewer than two overlapping segments';
    for (let k = 0; k < n; k++) {
      const x = ai.segments[i + k], y = bi.segments[j + k];
      if (!Number.isFinite(x.start) || !Number.isFinite(y.start)) return'Missing overlapping segment timestamp';
      if (Math.abs(x.start - y.start) > 250) return'Overlapping segment timestamp mismatch';
      if (Math.abs(x.duration - y.duration) > 0.15) return'Overlapping segment duration mismatch';
    }
    return'';
  }

  function catalogAligned(a, at, b, bt) {
    return!catalogAlignmentRejection(a, at, b, bt);
  }

  function catalogTransitionAligned(prior, d, text, info, now) {
    if (!prior || prior.d.url === d.url || now - prior.at > 6000 || now < prior.at) return true;
    const old = playlistHeader(prior.text, prior.info),
      next = playlistHeader(text, info),
      a = edge(prior.text, prior.d.url, prior.info),
      b = edge(text, d.url, info);
    if (!old.hasSeq || !next.hasSeq || old.disc !== next.disc || !Number.isFinite(a) || !Number.isFinite(b) || b < a - 2000) return false;
    const i = Math.max(old.seq, next.seq) - old.seq,
      j = Math.max(old.seq, next.seq) - next.seq,
      n = Math.min(prior.info.segments.length - i, info.segments.length - j);
    for (let k = 0; k < n; k++) {
      const x = prior.info.segments[i + k], y = info.segments[j + k];
      if (!Number.isFinite(x.start) || !Number.isFinite(y.start) || Math.abs(x.start - y.start) > 250 || Math.abs(x.duration - y.duration) > 0.15) return false;
    }
    return n >= 2 || b > a;
  }

  async function verifiedCatalog(route, anchorText) {
    const anchor = routeDescriptor(route), fallback = reason => ({master: route.master, list: anchor ? [anchor] : [], reason: 'Single verified rendition: ' + reason});
    if (!anchor) return fallback('Missing anchor descriptor');
    if (route.forceSingle || route.staleSwitch || route.qualitySwitch || route.qualityRestoring) return fallback('Intentional recovery restriction');
    if (!route.tokenRef) return fallback('Missing session identity');
    const parts = catalogParts(anchor);
    if (!parts) return fallback('Anchor master structure unsupported');
    if (browserSupport(anchor) !== true) return fallback('Anchor codec support unconfirmed');
    if (!catalogAligned(anchor, anchorText, anchor, anchorText)) return fallback('Anchor timeline unverified');
    const local = route.nativePinned ? variants.get(key(anchor.url)) : null;
    const localGroup = local?.url === anchor.url && local.tokenRef === anchor.tokenRef ? sourceGroup(local) : [];
    const available = route.nativePinned ? nativeGroup(anchor, [...(route.renditionChoices || []), ...(route.nativeQualityVariants || []), ...localGroup]) : route.renditionChoices || [];
    const seen = new Set([key(anchor.url)]),
      heights = new Set([height(anchor)]),
      groupIds = new Set(parts.video.map(l => attr(l, 'GROUP-ID')));
    const candidates = [];
    for (const b of available.slice(0, 12).sort((a, b) => height(b) - height(a))) {
      if (candidates.length >= 5 || !catalogEndpoint(b) || seen.has(key(b.url)) || heights.has(height(b))) continue;
      const p = catalogParts(b);
      if (!p || !catalogCompatible(anchor, b) || p.common.join('\n') !== parts.common.join('\n') || p.video.some(l => groupIds.has(attr(l, 'GROUP-ID')))) continue;
      seen.add(key(b.url));
      heights.add(height(b));
      p.video.forEach(l => groupIds.add(attr(l, 'GROUP-ID')));
      candidates.push({b, p});
    }
    if (!candidates.length) return fallback(available.length <= 1 ? 'No retained same-session alternatives' : 'No structurally compatible alternatives');
    const controller = new AbortController(), parent = routeSignal(route), cancel = () => controller.abort(), verified = [];
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    let closed = false;
    try {
      const jobs = candidates.map(async({b, p}) => {
        try {
          await ensureBrowserSupport(b);
          if (closed || controller.signal.aborted || browserSupport(b) !== true) return;
          const text = await timed(b.url, {}, {
            type: 'routed-catalog',
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal: controller.signal,
            recovery: true
          });
          if (!closed && !controller.signal.aborted && activeRoute()?.id === route.id && catalogAligned(anchor, anchorText, b, text)) verified.push({b, p});
        } catch {}
      });
      await raceBudget(Promise.allSettled(jobs), 850);
    } finally {
      closed = true;
      controller.abort();
      parent.removeEventListener('abort', cancel);
    }
    if (activeRoute()?.id !== route.id || !verified.length) return fallback(activeRoute()?.id !== route.id ? 'Route changed during catalog verification' : 'No alternative passed fresh codec and timeline verification');
    const entries = [{b: anchor, p: parts}, ...verified].sort((a, b) => height(b.b) - height(a.b));
    const masterText = [...parts.common, ...entries.flatMap(({p}) => p.video), ...entries.flatMap(({p}) => [p.stream.header, p.stream.url])].join('\n') + '\n';
    return{master: masterText, list: entries.map(e => e.b), reason: 'Same-source clean aligned renditions'};
  }
  let catalogBinding = null, mediaSerial = 0;

  function bindCatalog(route, catalog) {
    catalogBinding = {
      id: route.id,
      entries: new Map(catalog.list.map(d => [new URL(d.url).href, d])),
      paths: new Set(catalog.list.map(d => key(d.url))),
      active: null,
      serial: 0,
      last: null
    };
    newQuietTimeline(route);
    routeEvent(route, 'catalog-ready', {
      count: Math.max(1, catalog.list.length),
      variants: catalog.list.map(d => height(d) + 'p'),
      reason: catalog.reason
    });
  }

  function mediaEntry(route, url) {
    if (!route || catalogBinding?.id !== route.id) return null;
    const d = catalogBinding.entries.get(url);
    if (d) return d;
    return catalogBinding.entries.size <= 1 && key(url) === key(route.variant) ? catalogBinding.entries.values().next().value || null : null;
  }

  function renditionView(route, d = catalogBinding?.id === route.id ? catalogBinding.active : null) {
    if (!d || catalogBinding?.id !== route.id || catalogBinding.entries.size <= 1) return route;
    return{
      ...route,
      variant: d.url,
      master: d.singleMaster,
      label: variantLabel(d),
      candidateHeight: height(d),
      candidateFps: Number(d.fps) || 0,
      ...(route.nativePinned ? {
        nativeHeight: height(d),
        nativeResolution: d.resolution,
        nativeFps: d.fps,
        nativeCodecs: d.codecs,
        nativeBandwidth: d.bandwidth
      } : {})
    };
  }

  async function recoverCatalogRendition(route, binding, rejected, reason, info = {}, optional = false, baseline = NaN) {
    if (!binding || binding.id !== route.id || !optional && binding.entries.size <= 1) return false;
    if (binding.recovering) return!optional;
    if (!optional) binding.recovering = true;
    const now = Date.now(), hasStandby = !route.nativePinned && (route.standbys || []).some(d => d.variant !== (rejected?.url || route.variant) && now - d.verifiedAt <= standbyTtl && now >= d.verifiedAt);
    if (hasStandby && !optional) {
      if (!await recoverStandby({...route, variant: rejected?.url || route.variant}, info, optional, baseline) && !optional && activeRoute()?.id === route.id) routeEvent(route, 'failed', {reason: 'No verified standby after catalog failure', roll: info.roll});
      return true;
    }
    if (!optional) routeEvent(route, 'catalog-fallback-checking', {reason, count: binding.entries.size - 1, roll: info.roll});
    const controller = new AbortController(), parent = routeSignal(route), cancel = () => controller.abort(), good = [];
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const base = rejected || routeDescriptor(route), pool = new Map(binding.entries);
    if (optional && base) for (const d of route.renditionChoices || route.nativeQualityVariants || []) {
      if (d.url !== base.url && catalogParts(d) && catalogCompatible(base, d)) pool.set(d.url, d);
    }
    const ordered = [...pool.values()].filter(d => d.url !== (rejected?.url || route.variant)).sort((a, b) => Number(b.url === route.variant) - Number(a.url === route.variant) || height(b) - height(a));
    const offset = optional && ordered.length > 3 ? (binding.passProbeCursor || 0) % ordered.length : 0;
    const choices = [...ordered.slice(offset), ...ordered.slice(0, offset)].slice(0, 3);
    if (optional && ordered.length > 3) binding.passProbeCursor = (offset + choices.length) % ordered.length;
    let closed = false;
    const checks = new Map(choices.map(d => [d, {outcome: 'not-completed', result: 'Verification deadline expired'}]));
    const stillCurrent = () => activeRoute()?.id === route.id && binding === catalogBinding;
    function failure(d, result, outcome = 'rejected', extra = {}) {
      if (!closed) checks.set(d, {outcome, result, ...extra});
    }
    try {
      await raceBudget(Promise.allSettled(choices.map(async d => {
        try {
          if (optional) {
            await ensureBrowserSupport(d);
            if (closed) return;
            if (controller.signal.aborted) {
              failure(d, 'Route work cancelled', 'obsolete');
              return;
            }
            if (browserSupport(d) !== true) {
              failure(d, 'Browser codec support not confirmed');
              return;
            }
          }
          const text = await timed(d.url, {}, {
            type: 'routed-catalog-fallback',
            channel: route.channel,
            tokenRef: d.tokenRef,
            signal: controller.signal,
            recovery: true
          }),
            info = inspect(text, d.url),
            e = edge(text, d.url, info);
          if (closed) return;
          if (controller.signal.aborted || !stillCurrent()) {
            failure(d, 'Route or catalog changed', 'obsolete');
            return;
          }
          if (!cleanIndependent(text, d.url, info)) {
            failure(d, independentRejection(text, info));
            return;
          }
          if (Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 3) {
            failure(d, 'Continuity marker imminent', 'rejected', {upcomingSeconds: info.upcomingSeconds});
            return;
          }
          if (!Number.isFinite(e)) {
            failure(d, 'Missing live edge timestamp');
            return;
          }
          const alignmentReason = catalogAlignmentRejection(d, text, d, text);
          if (alignmentReason) {
            failure(d, alignmentReason);
            return;
          }
          const previous = binding.last, priorEdge = previous ? edge(previous.text, previous.d.url, previous.info) : NaN;
          if (Number.isFinite(priorEdge) && e < priorEdge - 2000) {
            failure(d, 'Behind previously verified live edge', 'rejected', {edgeLagSeconds: (priorEdge - e) / 1000});
            return;
          }
          if (optional && Number.isFinite(baseline) && e < baseline - 2000) {
            failure(d, 'Behind optional recovery baseline', 'rejected', {edgeLagSeconds: (baseline - e) / 1000});
            return;
          }
          good.push({d, e});
          checks.set(d, {outcome: 'verified', result: 'Clean rendition freshly verified'});
        } catch (error) {
          if (closed) return;
          const message = error?.message || '';
          if (deferredRequest(error)) failure(d, message, 'deferred'); else if (controller.signal.aborted || !stillCurrent() || /^Obsolete (?:search|recovery)$/.test(message)) failure(d, 'Route work cancelled', 'obsolete'); else failure(d, /^(?:HTTP \d{3}|Timeout|Network\/CORS error)$/.test(message) ? message : 'Media verification error');
        }
      })), 1000);
    } finally {
      closed = true;
      controller.abort();
      parent.removeEventListener('abort', cancel);
      const current = stillCurrent();
      for (const d of ordered) {
        let outcome = checks.get(d) || {outcome: 'not-checked', result: 'Not checked: bounded probe limit'};
        if (!current && outcome.outcome === 'not-completed') outcome = {outcome: 'obsolete', result: 'Route or catalog changed'};
        bump(outcome.outcome === 'verified' ? 'catalogFallbackVerified' : outcome.outcome === 'not-checked' ? 'catalogFallbackNotChecked' : outcome.outcome === 'not-completed' ? 'catalogFallbackDeadline' : outcome.outcome === 'deferred' ? 'catalogFallbackDeferred' : outcome.outcome === 'obsolete' ? 'catalogFallbackObsolete' : 'catalogFallbackRejected');
        report({
          catalogFallbackCheck: true,
          kind: optional ? 'optional' : 'recovery',
          channel: route.channel,
          id: route.id,
          type: route.type,
          qualityHeight: height(d),
          label: variantLabel(d),
          tokenRef: d.tokenRef,
          ...endpointInfo(d.url),
          ...outcome
        });
      }
    }
    if (activeRoute()?.id !== route.id || binding !== catalogBinding) return true;
    const best = good.sort((a, b) => b.e - a.e || height(b.d) - height(a.d))[0];
    if (!best) {
      if (!optional && activeRoute()?.id === route.id) {
        if (info.hasContinuityMarkers && await recoverDirectBackup(route, binding, base, info)) return true;
        if (activeRoute()?.id === route.id && binding === catalogBinding) routeEvent(route, 'failed', {
          reason: 'No verified single rendition after catalog failure',
          roll: info.roll,
          \u0070\u0072\u0065Roll: info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined
        });
      }
      return!optional;
    }
    const d = best.d, meta = {
      variant: d.url,
      master: d.singleMaster,
      label: variantLabel(d),
      type: route.type,
      tokenRef: d.tokenRef,
      renditionChoices: [d],
      forceSingle: true,
      checkedEdge: best.e,
      candidateHeight: height(d),
      candidateFps: Number(d.fps) || 0
    };
    if (route.nativePinned) Object.assign(meta, {
      nativeHeight: height(d),
      nativeFps: d.fps,
      nativeResolution: d.resolution,
      nativeCodecs: d.codecs,
      nativeBandwidth: d.bandwidth
    });
    if (!optional || !binding.recovering && optionalPassRecoveryAllowed(route)) routeEvent(route, optional ? 'pass-recovery-ready' : 'catalog-fallback-ready', {reason, qualityHeight: height(d), candidate: meta, verifiedAt: Date.now()});
    return true;
  }
  const directBackupBudget = 1250, passIndependentInterval = 12000;
  let directBackupJob = null;

  function directBackupEligible(route, binding, optional = false) {
    const current = routeState?.current, p = freshPlaybackPolicy(route.channel, route.id);
    if (optional) return!!(freshOnly && route.nativePinned && route.playing && current?.id === route.id && current.playing && !current.backgroundHeld && !current.recovering && !current.qualitySwitch && !current.qualityRestoring && binding && binding === catalogBinding && !binding.recovering && p && !p.held && optionalPassRecoveryAllowed(route));
    return!!(freshOnly && route.nativePinned && route.playing && !current?.backgroundHeld && !current?.backgroundPass && !current?.qualitySwitch && !current?.qualityRestoring && current?.id === route.id && current.recovering && current.catalogSize > 1 && binding && binding === catalogBinding && binding.recovering && p && !p.hidden && !p.pip && !p.held && !p.pass && !p.intentionalPause);
  }

  async function recoverDirectBackup(route, binding, base, info, optional = false, baseline = NaN) {
    const root = roots.get(route.channel), now = Date.now();
    if (!root || !base || !directBackupEligible(route, binding, optional) || (!optional && binding.directAttempted) || optional && Number.isFinite(binding.passIndependentAt) && now - binding.passIndependentAt < passIndependentInterval) return false;
    if (directBackupJob) {
      if (optional || !directBackupJob.optional) return false;
      directBackupJob.controller.abort();
    }
    const last = binding.last, priorEdge = last ? edge(last.text, last.d.url, last.info) : NaN;
    const tail = info.segments?.at(-1), markedEdge = Number.isFinite(tail?.start) ? tail.start + tail.duration * 1000 : NaN;
    if (!Number.isFinite(markedEdge)) return false;
    if (optional) binding.passIndependentAt = now; else binding.directAttempted = true;
    const parent = routeSignal(route),
      controller = new AbortController(),
      signal = controller.signal,
      cancel = () => controller.abort();
    const current = () => !signal.aborted && directBackupEligible(route, binding, optional);
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const job = {id: route.id, controller, optional};
    directBackupJob = job;
    bump('directBackupChecks');
    const kind = optional ? 'optional' : 'recovery';
    routeEvent(route, 'direct-backup-checking', {
      kind,
      reason: optional ? 'Optional pass recovery: checking fresh independent sources' : 'Catalog exhausted; checking a fresh independent backup',
      roll: info.roll,
      intervalMs: directBackupBudget
    });
    const good = [];
    let checked = 0;
    try {
      const ordered = retryOrder(root, types), offset = optional ? (binding.passIndependentCursor || 0) % ordered.length : 0;
      const sources = [...ordered.slice(offset), ...ordered.slice(0, offset)].slice(0, 2);
      if (optional) binding.passIndependentCursor = (offset + sources.length) % ordered.length;
      const result = await raceBudget(Promise.allSettled(sources.map(async type => {
        let list;
        const warmed = Date.now() - root.warmed >= 0 && Date.now() - root.warmed <= 20000 && root.candidates?.find(x => x.type === type);
        try {
          list = await(warmed ? warmed.p : getMaster(root, type, signal));
        } catch {
          return;
        }
        if (!current()) return;
        const eligible = list.filter(d => d.tokenRef !== route.tokenRef && !binding.entries.has(d.url) && catalogEndpoint(d) && masterAvailable(d) && browserSupport(d) === true && (compatible(base, d) || lowerCompatible(base, d))).sort((a, b) => Number(compatible(base, b)) - Number(compatible(base, a)) || height(b) - height(a) || Number(b.fps) - Number(a.fps));
        const choices = eligible.slice(0, 2);
        await Promise.allSettled(choices.map(async b => {
          if (!current()) return;
          checked++;
          const text = await timed(b.url, {}, {
            type,
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal,
            recovery: true
          });
          if (!current()) return;
          const i = inspect(text, b.url), e = edge(text, b.url, i), now = Date.now();
          if (!cleanIndependent(text, b.url, i) || Number.isFinite(i.upcomingSeconds) && i.upcomingSeconds <= 3 || !Number.isFinite(e) || e < markedEdge - 6000 || Number.isFinite(priorEdge) && e < priorEdge - 2000 || optional && Number.isFinite(baseline) && e < baseline - 2000 || now - e > 12000 || e - now > 12000) return;
          good.push({v: {...b, type}, edge: e, at: now});
        }));
      })), directBackupBudget);
      const best = good.sort((a, b) => b.edge - a.edge || height(b.v) - height(a.v))[0];
      if (!current() || !best) {
        if (activeRoute()?.id !== route.id || binding !== catalogBinding) return false;
        bump('directBackupExhausted');
        routeEvent(route, 'direct-backup-exhausted', {
          kind,
          checked,
          outcome: !current() ? 'obsolete' : result?.timedOut ? 'not-completed' : 'rejected',
          reason: !current() ? 'Playback context changed' : result?.timedOut ? 'Independent verification deadline expired' : 'No freshly verified independent backup',
          roll: info.roll
        });
        return false;
      }
      const b = best.v, v = base;
      bump('directBackupVerified');
      routeEvent(route, 'direct-backup-ready', {
        kind,
        checked,
        reason: 'Independent backup freshly verified',
        roll: info.roll,
        \u0070\u0072\u0065Roll: info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c',
        verifiedAt: best.at,
        qualityHeight: height(b),
        candidate: {
          variant: b.url,
          master: materializeMaster(b),
          label: variantLabel(b),
          type: b.type,
          tokenRef: b.tokenRef,
          checkedEdge: best.edge,
          candidateHeight: height(b),
          candidateFps: Number(b.fps) || 0,
          nativeHeight: height(v),
          nativeUrl: v.url,
          nativeOriginal: nativeDescriptor(v),
          nativeOriginalVariants: nativeGroup(v, route.renditionChoices || []),
          renditionChoices: sourceGroup(b),
          standbys: standbyList(good, best)
        }
      });
      return true;
    } finally {
      controller.abort();
      parent.removeEventListener('abort', cancel);
      if (directBackupJob === job) directBackupJob = null;
    }
  }

  function freshPlaybackPolicy(channel, id = null) {
    const p = routeState?.backgroundPolicy, age = Date.now() - (p?.at ?? 0);
    return p && p.channel === channel && (p.routeId ?? null) === id && age >= 0 && age <= 10000 ? p : null;
  }

  function backgroundEvidence(channel, id = null) {
    const p = freshPlaybackPolicy(channel, id);
    return p?.hidden ? p : null;
  }
  let nativePassChannel = null;

  function backgroundSuppressNative(channel) {
    const p = freshPlaybackPolicy(channel, null);
    return!!(p && (p.hidden && (p.preserve || p.spent) || p.pip && (p.pass || nativePassChannel === channel) && (p.preserve || p.moving || p.intentionalPause)));
  }

  function passEvidence(route) {
    const p = freshPlaybackPolicy(route.channel, route.id);
    if (!p) return null;
    const continuing = backgroundPassId === route.id || p.pass;
    return p.hidden && (p.preserve || route.backgroundHeld) || continuing && (p.moving || p.intentionalPause || p.pip && p.preserve) ? p : null;
  }

  function optionalPassRecoveryAllowed(route) {
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(backgroundPassId === route.id && p && !p.hidden && !p.pip && p.moving && !p.intentionalPause && !p.tailReleased);
  }

  function canPreserveMarked(route, text, info) {
    if (strict || !info.hasContinuityMarkers || !text.startsWith('#EXTM3U') || master(text) || /#EXT-X-ENDLIST|#EXT-X-GAP|#EXT-X-SKIP:/.test(text) || info.segments.length < 2 || !info.segments.every(z => z.url && z.duration > 0)) return false;
    return!!passEvidence(route);
  }
  if (routeState) routeState.updateBackgroundPolicy = policy => {
    const old = routeState.backgroundPolicy;
    routeState.backgroundPolicy = policy;
    syncNativeReturnThrottle(routeState.current);
    if (directBackupJob && (!routeState.current || !directBackupEligible(routeState.current, catalogBinding, directBackupJob.optional))) directBackupJob.controller.abort();
    if (old?.held && !policy?.held && catalogBinding?.id === policy?.routeId) catalogBinding.recovering = false;
    const suppress = policy && (policy.hidden && (policy.preserve || policy.spent) || policy.pip && policy.pass && (policy.preserve || policy.moving || policy.intentionalPause));
    if (!suppress || old?.channel === policy.channel && (old.hidden && (old.preserve || old.spent) || old.pip && old.pass && (old.preserve || old.moving || old.intentionalPause))) return;
    if (idleSearch?.job.routeId == null) cancelIdleSearch();
    for (const[k, st]of sessions) if (variants.get(k)?.root.channel === policy.channel && st.busy) {
      st.epoch++;
      st.searchController?.abort();
      st.searchController = null;
      st.busy = null;
    }
  };
  let backgroundPassId = null, passProbe = null;
  let quietTimeline = null, quietEpoch = 0;
  const actualMediaHistory = new Map();

  function rememberActualMedia(info, id, channel, base) {
    for (const z of info.segments) {
      if (!z.url) continue;
      const known = actualMediaHistory.get(z.url);
      if (known?.id === id && known.channel === channel && known.kind === 'segment') continue;
      actualMediaHistory.delete(z.url);
      actualMediaHistory.set(z.url, {id, channel, kind: 'segment'});
    }
    for (const l of info.lines || []) if (l.startsWith('#EXT-X-MAP:')) {
      const uri = attr(l, 'URI');
      if (!uri) continue;
      try {
        const url = absolute(uri, base);
        actualMediaHistory.delete(url);
        actualMediaHistory.set(url, {id, channel, kind: 'initialization'});
      } catch {}
    }
    while (actualMediaHistory.size > 256) actualMediaHistory.delete(actualMediaHistory.keys().next().value);
  }

  function unmappedMediaReason(q, url) {
    const prior = actualMediaHistory.get(url);
    if (prior) {
      if (prior.kind === 'initialization') return'Unmapped media request: known initialization';
      if (prior.id !== q.id || prior.channel !== q.channel) return'Unmapped media request: prior playback generation';
      return'Unmapped media request: outside retained segment window';
    }
    try {
      const u = new URL(url), samePath = [...q.entries.keys()].some(x => key(x) === key(u.href));
      if (samePath) return'Unmapped media request: changed URL parameters';
      const ext = (u.pathname.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
      return'Unmapped media request: ' + (['ts', 'm4s', 'mp4', 'aac', 'm4a', 'cmfv', 'cmfa'].includes(ext) ? ext : 'unknown media') + (q.entries.size ? ' after playlist' : ' before playlist');
    } catch {
      return'Unmapped media request: unknown media';
    }
  }

  function quietSignal(q, kind, extra = {}) {
    report({
      quietTimeline: true,
      kind,
      id: q.id,
      channel: q.channel,
      tokenRef: q.tokenRef,
      epoch: q.epoch,
      serial: ++q.serial,
      at: Date.now(),
      ...extra
    });
  }

  function newQuietTimeline(route) {
    quietTimeline = strict ? null : {
      id: route.id,
      channel: route.channel,
      tokenRef: route.tokenRef,
      epoch: ++quietEpoch,
      serial: 0,
      entries: new Map(),
      firstPdt: null,
      deliveredEnd: null,
      markedEnd: null,
      markedDeliveredEnd: null,
      markedInflight: 0,
      cleanEnd: null,
      cleanCount: 0,
      cleanRanges: new Map(),
      invalid: false,
      edge: null,
      lastSignal: -Infinity,
      startupSignals: 0
    };
    if (quietTimeline) quietSignal(quietTimeline, 'reset');
  }

  function invalidateQuietTimeline(q, reason) {
    if (!q || q.invalid) return;
    q.invalid = true;
    quietSignal(q, 'invalid', {reason});
  }

  function observeQuietPlaylist(route, s, info, base = route.variant) {
    rememberActualMedia(info, route.id, route.channel, base);
    const q = quietTimeline;
    if (!q || q.invalid || q.id !== route.id || q.tokenRef !== route.tokenRef) return;
    const segs = info.segments;
    if (info.ambiguous || info.unknownTimeline || info.openCue || /#EXT-X-(?:GAP|SKIP|PART|BYTERANGE|KEY|MAP|ENDLIST)(?=:|\r?$)/m.test(s) || segs.length < 2 || segs.some((z, i) => !z.url || !Number.isFinite(z.start) || !Number.isFinite(z.duration) || z.duration <= 0 || z.duration > 12 || i > 0 && Math.abs(z.start - (segs[i - 1].start + segs[i - 1].duration * 1000)) > 250)) {
      invalidateQuietTimeline(q, 'Playlist timeline uncertain');
      return;
    }
    const end = segs.at(-1).start + segs.at(-1).duration * 1000;
    if (Number.isFinite(q.edge) && end < q.edge - 2000) {
      invalidateQuietTimeline(q, 'Playlist timeline regressed');
      return;
    }
    q.edge = Math.max(q.edge ?? -Infinity, end);
    for (const z of segs) {
      const item = {start: z.start, end: z.start + z.duration * 1000, marked: !!z.marked, duration: z.duration};
      const prior = q.entries.get(z.url);
      if (prior && (Math.abs(prior.start - item.start) > 250 || Math.abs(prior.end - item.end) > 250 || prior.marked && !item.marked)) {
        invalidateQuietTimeline(q, 'Segment identity changed');
        return;
      }
      q.entries.delete(z.url);
      q.entries.set(z.url, item);
    }
    while (q.entries.size > 192) q.entries.delete(q.entries.keys().next().value);
    if (info.hasContinuityMarkers) {
      if (!info.marked.length) {
        invalidateQuietTimeline(q, 'Unlocated marker');
        return;
      }
      const markedEnd = Math.max(...info.marked.map(z => z.start + z.duration * 1000));
      const extended = !Number.isFinite(q.markedEnd) || markedEnd > q.markedEnd + 250;
      if (extended) {
        q.markedEnd = markedEnd;
        q.cleanEnd = null;
        q.cleanCount = 0;
        q.cleanRanges.clear();
        q.markedDuration = Math.max(...info.marked.map(z => z.duration));
      } else q.markedDuration = Math.max(q.markedDuration || 0, ...info.marked.map(z => z.duration));
      const tail = segs.filter(z => z.start >= q.markedEnd - 10 && !z.marked);
      const safe = tail.length >= 2 && tail[0].start >= q.markedEnd - 10 && tail[0].start <= q.markedEnd + 250 && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 12);
      quietSignal(q, 'tail', {
        markedEnd: q.markedEnd,
        markedDuration: q.markedDuration,
        tailEnd: safe ? end : null,
        tailCount: safe ? tail.length : 0,
        extended,
        markedInflight: q.markedInflight,
        markedDeliveredEnd: q.markedDeliveredEnd,
        cleanDeliveredEnd: q.cleanEnd,
        cleanDeliveredCount: q.cleanCount,
        deliveredEnd: q.deliveredEnd
      });
    } else if (q.markedEnd !== null) {
      quietSignal(q, 'complete');
      q.markedEnd = null;
      q.cleanEnd = null;
      q.cleanCount = 0;
      q.cleanRanges.clear();
      q.markedDeliveredEnd = null;
      q.markedDuration = 0;
    }
  }

  function quietRequest(url, markedRequest, mediaRequest, method = 'GET') {
    const q = quietTimeline, route = routeState?.current;
    if (!q || q.invalid || q.id !== route?.id || !url || method === 'HEAD' || method === 'OPTIONS') return null;
    const z = q.entries.get(url);
    if (!z) {
      if (markedRequest || mediaRequest) invalidateQuietTimeline(q, unmappedMediaReason(q, url));
      return null;
    }
    if (q.firstPdt === null || z.start < q.firstPdt - 250) {
      if (q.firstPdt !== null && q.deliveredEnd !== null) {
        invalidateQuietTimeline(q, 'Earlier media request after startup');
        return null;
      }
      q.firstPdt = z.start;
      quietSignal(q, 'anchor', {firstPdt: q.firstPdt});
    }
    if (z.marked) {
      q.markedInflight++;
      q.cleanEnd = null;
      q.cleanCount = 0;
      q.cleanRanges.clear();
      quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
    }
    return{q, z};
  }

  function quietDelivery(request, ok) {
    if (!request) return;
    const{q, z} = request;
    if (z.marked) q.markedInflight = Math.max(0, q.markedInflight - 1);
    if (q !== quietTimeline || q.invalid || routeState?.current?.id !== q.id) return;
    if (!ok) {
      if (z.marked) quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
      return;
    }
    q.deliveredEnd = Math.max(q.deliveredEnd ?? -Infinity, z.end);
    if (z.marked) q.markedDeliveredEnd = Math.max(q.markedDeliveredEnd ?? -Infinity, z.end); else if (q.markedEnd !== null && z.start >= q.markedEnd - 10) {
      q.cleanRanges.set(z.start, z.end);
      while (q.cleanRanges.size > 32) q.cleanRanges.delete(q.cleanRanges.keys().next().value);
      let end = q.cleanEnd ?? q.markedEnd;
      for (const[a, b]of[...q.cleanRanges].sort((x, y) => x[0] - y[0])) {
        if (Math.abs(a - end) <= 250 && b > end + 250) {
          end = b;
          q.cleanCount++;
        }
      }
      if (end > q.markedEnd) q.cleanEnd = end;
    }
    const now = Date.now();
    if (q.markedEnd !== null || q.startupSignals < 6 || now - q.lastSignal >= 10000) {
      q.lastSignal = now;
      q.startupSignals++;
      quietSignal(q, 'delivery', {
        firstPdt: q.firstPdt,
        deliveredEnd: q.deliveredEnd,
        markedInflight: q.markedInflight,
        markedDeliveredEnd: q.markedDeliveredEnd,
        cleanDeliveredEnd: q.cleanEnd,
        cleanDeliveredCount: q.cleanCount
      });
    }
  }

  function probeAfterPiP(route, member, info, baseline, text) {
    if (!optionalPassRecoveryAllowed(route)) return;
    const now = Date.now();
    if (passProbe?.id === route.id && (passProbe.busy || now - passProbe.at < 4000)) return;
    const probe = {id: route.id, at: now, busy: true};
    passProbe = probe;
    routeEvent(route, 'pass-recovery-checking', {
      reason: 'Checking fresh clean alternatives without interrupting current playback',
      hidden: false,
      pip: false,
      context: 'foreground-no-pip'
    });
    const job = (async() => {
      const bound = catalogBinding?.id === route.id ? catalogBinding : null;
      if (bound) {
        const found = await recoverCatalogRendition(route, bound, member, 'Clean alternative verified after leaving PiP', info, true, baseline);
        if (found || !optionalPassRecoveryAllowed(route)) return;
      }
      const found = await recoverStandby({...route, variant: member?.url || route.variant}, info, true, baseline);
      if (!found && bound && route.nativePinned && optionalPassRecoveryAllowed(route) && await recoverDirectBackup(route, bound, member || routeDescriptor(route), info, true, baseline)) return;
      if (!found && optionalPassRecoveryAllowed(route) && !route.nativePinned) void checkNative({...route, variant: member?.url || route.variant}, text, true).catch (() => {});
      if (!found && optionalPassRecoveryAllowed(route)) routeEvent(route, 'pass-recovery-unavailable', {
        reason: 'No freshly verified clean alternative; keeping current playback',
        hidden: false,
        pip: false,
        context: 'foreground-no-pip'
      });
    })();
    void job.catch (() => {}).finally(() => {
      probe.busy = false;
    });
  }

  function beginBackgroundPass(route, member, order, info) {
    if (member && catalogBinding?.id === route.id) {
      if (order && order < catalogBinding.serial) return false;
      catalogBinding.serial = order || ++mediaSerial;
      catalogBinding.last = null;
      catalogBinding.active = member;
    }
    const first = backgroundPassId !== route.id;
    backgroundPassId = route.id;
    if (first) resumeNativeReturnMonitoring(route, 'Current source entered marked pass-through');
    if (first) {
      routedProgress?.probeController?.abort();
      routedProgress = null;
    }
    const p = freshPlaybackPolicy(route.channel, route.id);
    routeEvent(route, 'background-pass', {
      kind: first ? 'started' : 'continuing',
      reason: 'Keeping existing player; native media passes through',
      roll: info.roll,
      \u0070\u0072\u0065Roll: info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c',
      hidden: p?.hidden,
      pip: p?.pip,
      context: p ? (p.hidden ? 'background' : 'foreground') + (p.pip ? '-pip' : '-no-pip') : undefined
    });
    return true;
  }

  function endBackgroundPass(route) {
    if (backgroundPassId !== route.id) return;
    backgroundPassId = null;
    if (directBackupJob?.optional && directBackupJob.id === route.id) directBackupJob.controller.abort();
    if (catalogBinding?.id === route.id) catalogBinding.last = null;
    routedProgress?.probeController?.abort();
    routedProgress = null;
    routeEvent(route, 'background-pass-ended', {reason: 'Current source clean again; no player reset'});
  }
  const playlistResponse = (s, r) => new Response(s, {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
  let routeBound = null,
    lastRoutedRequestAt = 0,
    routeNative = null,
    nativeMonitors = [],
    routePollAt = 0,
    monitorBusy = false,
    upgradeAt = 0;
  const nativeReturnMaintenanceMs = 30000;
  let nativeReturnThrottle = null, monitorGeneration = 0, monitorController = null;

  function healthyBackgroundReturn(route) {
    if (!route || routeBound !== route.id || route.nativePinned || !route.playing || route.backgroundHeld || route.backgroundPass || backgroundPassId === route.id || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || catalogBinding?.recovering || routedProgress?.id === route.id && routedProgress.stagnant) return false;
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(p?.hidden && p.preserve && p.moving && !p.pass && !p.spent && !p.held && !p.intentionalPause);
  }

  function cancelNativeMonitorRound() {
    monitorGeneration++;
    monitorController?.abort();
    monitorController = null;
    monitorBusy = false;
  }

  function resetNativeReturnMonitoring() {
    nativeReturnThrottle = null;
    cancelNativeMonitorRound();
    routePollAt = 0;
  }

  function resumeNativeReturnMonitoring(route, reason) {
    const previous = nativeReturnThrottle;
    if (!previous) return;
    resetNativeReturnMonitoring();
    if (previous.monitors === nativeMonitors) for (const m of nativeMonitors) {
      m.clean = 0;
      m.lastEdge = NaN;
      m.lastSeq = null;
      m.lastPoll = 0;
    }
    if (route?.id === previous.id && route.channel === previous.channel) {
      bump('nativeReturnMonitorResumes');
      routeEvent(route, 'native-monitor-resumed', {reason});
    }
  }

  function syncNativeReturnThrottle(route, urgent = false, optional = false) {
    const st = nativeReturnThrottle;
    if (!st) return;
    if (st.id !== route?.id || st.channel !== route.channel || st.monitors !== nativeMonitors) {
      resetNativeReturnMonitoring();
      return;
    }
    if (!urgent && !optional && healthyBackgroundReturn(route)) return;
    const p = freshPlaybackPolicy(route.channel, route.id);
    resumeNativeReturnMonitoring(route, urgent ? 'Routed playlist no longer advancing' : optional ? 'Foreground pass recovery' : !p ? 'Playback evidence expired' : !p.hidden ? 'Foreground restored' : 'Healthy background playback evidence lost');
  }

  function nativeDescriptor(v) {
    return v?.url && masterAvailable(v) ? {
      url: v.url,
      singleMaster: materializeMaster(v),
      resolution: v.resolution,
      codecs: v.codecs,
      fps: v.fps,
      bandwidth: v.bandwidth,
      tokenRef: v.tokenRef
    } : null;
  }

  function nativeGroup(base, list = []) {
    if (!base?.url || !masterAvailable(base)) return[];
    const group = [base, ...list.filter(b => b?.tokenRef === base.tokenRef && b.url !== base.url)].filter(b => b?.url && masterAvailable(b));
    const byHeight = new Map();
    for (const b of group.sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0) || b.bandwidth - a.bandwidth)) {
      if (!byHeight.has(height(b))) byHeight.set(height(b), b);
    }
    byHeight.set(height(base), base);
    return[...byHeight.values()].slice(0, 8).map(nativeDescriptor);
  }

  function higherVariants(base, group) {
    return group.filter(b => height(b) > height(base) && browserSupport(b) !== false).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0));
  }

  function prepareNativeMonitors(route, selected, root) {
    const groups = route.nativePinned ? [
      [
        'quality',
        {
          url: route.variant,
          singleMaster: route.master,
          resolution: route.nativeResolution,
          codecs: route.nativeCodecs,
          fps: route.nativeFps,
          bandwidth: route.nativeBandwidth,
          tokenRef: route.tokenRef
        },
        route.nativeQualityVariants || []
      ]
    ] : [['original', route.nativeOriginal, route.nativeOriginalVariants || []], ['reset', nativeDescriptor(selected), sourceGroup(selected)]];
    const seen = new Set(), out = [];
    for (const[role, base, list]of groups) {
      if (!base?.url || !masterAvailable(base)) continue;
      const group = nativeGroup(base, list);
      const alternatives = higherVariants(base, group).slice(0, route.nativePinned ? 3 : 2);
      for (const b of route.nativePinned ? alternatives : [base, ...alternatives]) {
        if (seen.has(b.url)) continue;
        seen.add(b.url);
        const variant = {...b, root};
        void ensureBrowserSupport(variant);
        out.push({
          role,
          variant,
          group,
          higher: height(b) > height(base),
          clean: 0,
          lastEdge: NaN,
          lastSeq: null,
          lastPoll: 0
        });
      }
    }
    return out;
  }

  function nativeChoice(m, e) {
    const b = m.variant;
    return{
      variant: b.url,
      master: materializeMaster(b),
      label: variantLabel(b),
      type: 'verified-native',
      tokenRef: b.tokenRef,
      nativeHeight: height(b),
      nativeResolution: b.resolution,
      nativeCodecs: b.codecs,
      nativeFps: b.fps,
      nativeBandwidth: b.bandwidth,
      nativeQualityVariants: m.group,
      renditionChoices: m.group,
      checkedEdge: Number.isFinite(e) ? e : undefined
    };
  }
  const standbyTtl = 90000, standbyLimit = 6;
  let standbyBusy = null, standbyOptional = false;

  function standbyDescriptor(item) {
    const b = item.v;
    return{
      variant: b.url,
      master: materializeMaster(b),
      label: variantLabel(b),
      type: b.type,
      tokenRef: b.tokenRef,
      resolution: b.resolution,
      codecs: b.codecs,
      fps: b.fps,
      bandwidth: b.bandwidth,
      verifiedAt: item.at,
      renditionChoices: sourceGroup(b)
    };
  }

  function standbyList(items, selected) {
    const sorted = items.filter(x => x.v.url !== selected.v.url).sort((a, b) => height(b.v) - height(a.v) || b.at - a.at);
    const out = [], urls = new Set(), typesSeen = new Set([selected.v.type]);
    function add(x) {
      if (out.length < standbyLimit && !urls.has(x.v.url)) {
        out.push(standbyDescriptor(x));
        urls.add(x.v.url);
        typesSeen.add(x.v.type);
      }
    }
    for (const x of sorted) if (!typesSeen.has(x.v.type)) add(x);
    for (const x of sorted) add(x);
    return out;
  }

  async function recoverStandby(route, info, optional = false, baseline = NaN) {
    if (route.nativePinned || route.qualitySwitch || route.standbyHops >= 2 || standbyBusy === route.id) return false;
    const now = Date.now(), \u0070\u0072\u0065Roll = info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined;
    const shortlist = (route.standbys || []).filter(b => b.variant !== route.variant && now - b.verifiedAt <= standbyTtl && now >= b.verifiedAt).slice(0, standbyLimit);
    if (!shortlist.length) return false;
    standbyBusy = route.id;
    standbyOptional = optional;
    const signal = routeSignal(route);
    if (!optional) routeEvent(route, 'standby-checking', {count: shortlist.length, \u0070\u0072\u0065Roll, roll: info.roll});
    try {
      const verified = [], evidence = new Map();
      let closed = false, launched = 0;
      async function probe(b, wave) {
        launched++;
        const e = evidence.get(b.type) || {total: 0, finished: 0, clean: false};
        evidence.set(b.type, e);
        e.total++;
        let result = 'Request failed';
        try {
          await ensureBrowserSupport(b);
          if (closed || activeRoute()?.id !== route.id) {
            result = 'Deadline or route changed';
            return;
          }
          if (browserSupport(b) !== true) {
            result = 'Codec not confirmed';
            return;
          }
          const x = await timed(b.variant, {}, {
            type: b.type,
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal,
            recovery: true
          });
          if (closed || activeRoute()?.id !== route.id) {
            result = 'Deadline or route changed';
            return;
          }
          const p = inspect(x, b.variant);
          if (!cleanIndependent(x, b.variant, p)) {
            result = p.hasContinuityMarkers ? 'Continuity markers present' : 'Invalid playlist';
            return;
          }
          if (Number.isFinite(p.upcomingSeconds) && p.upcomingSeconds <= 2) {
            result = 'Continuity marker imminent';
            return;
          }
          const currentEdge = edge(x, b.variant, p);
          if (optional && (!Number.isFinite(currentEdge) || Number.isFinite(baseline) && currentEdge < baseline - 2000)) {
            result = 'Missing or stale timeline';
            return;
          }
          result = 'Clean reverified';
          e.clean = true;
          verified.push({...b, verifiedAt: Date.now(), edge: currentEdge});
        } catch (error) {
          if (deferredRequest(error)) result = error.message;
        } finally {
          if (!closed && !result.startsWith('Request deferred:')) e.finished++;
          report({
            standbyCheck: true,
            channel: route.channel,
            id: route.id,
            type: b.type,
            label: b.label,
            tokenRef: b.tokenRef,
            result,
            wave,
            late: closed,
            ...endpointInfo(b.variant)
          });
        }
      }
      const first = Promise.all(shortlist.slice(0, 4).map(b => probe(b, 1)));
      const plan = (async() => {
        await raceBudget(first, 450);
        if (!closed && activeRoute()?.id === route.id && !verified.length && shortlist.length > 4) {
          if (!optional) routeEvent(route, 'standby-wave', {count: shortlist.length - 4, wave: 2, reason: 'Checking remaining alternatives'});
          await Promise.all([first, Promise.all(shortlist.slice(4).map(b => probe(b, 2)))]);
        } else await first;
      })();
      const result = await raceBudget(plan, 1250);
      closed = true;
      if (activeRoute()?.id !== route.id) return true;
      const root = roots.get(route.channel);
      if (!optional) for (const[type, e]of evidence) if (e.clean || e.finished === e.total) noteRetry(root, type, e.clean, 'standby', e.finished);
      const good = verified.slice();
      const best = good.sort((a, b) => (Number.isFinite(b.edge) ? b.edge : -Infinity) - (Number.isFinite(a.edge) ? a.edge : -Infinity) || height(b) - height(a))[0];
      if (!best) {
        if (!optional) routeEvent(route, 'standby-exhausted', {
          reason: result?.timedOut ? 'Deadline expired' : 'No clean secondary backup',
          \u0070\u0072\u0065Roll,
          count: launched
        });
        return false;
      }
      if (!optional || optionalPassRecoveryAllowed(route)) routeEvent(route, optional ? 'pass-standby-ready' : 'standby-ready', {
        verifiedAt: best.verifiedAt,
        \u0070\u0072\u0065Roll,
        roll: info.roll,
        candidate: {
          variant: best.variant,
          master: best.master,
          label: best.label,
          type: best.type,
          tokenRef: best.tokenRef,
          renditionChoices: best.renditionChoices,
          candidateHeight: height(best),
          candidateFps: Number(best.fps) || 0
        },
        standbys: good.filter(b => b.variant !== best.variant).map(({edge, ...b}) => b),
        count: good.length
      });
      return true;
    } finally {
      if (standbyBusy === route.id) {
        standbyBusy = null;
        standbyOptional = false;
      }
    }
  }
  const routeWork = new Map();

  function cancelObsoleteRouteWork() {
    const id = routeState?.current?.id ?? null;
    if (id !== lastPlaybackRouteId) {
      lastCleanNative = null;
      lastPlaybackRouteId = id;
    }
    if (idleSearch && (idleSearch.job.routeId ?? null) !== id) cancelIdleSearch();
    for (const[old, controller]of routeWork) if (old !== id) {
      routeWork.delete(old);
      controller.abort();
    }
  }

  function routeSignal(route) {
    cancelObsoleteRouteWork();
    if (routeState?.current?.id !== route.id) {
      const controller = new AbortController();
      controller.abort();
      return controller.signal;
    }
    if (!routeWork.has(route.id)) routeWork.set(route.id, new AbortController());
    return routeWork.get(route.id).signal;
  }
  if (routeState) routeState.cancelObsolete = cancelObsoleteRouteWork;

  function activeRoute() {
    if (routeWork.size) cancelObsoleteRouteWork();
    return routeState?.current || null;
  }
  let fullRouteHeartbeat = null;

  function routeEvent(route, what, extra = {}) {
    const now = Date.now();
    let steady = false;
    if (what === 'playing') {
      bump('routeHeartbeatChecks');
      if (Object.keys(extra).length !== 0 || logState?.mode !== 'adaptive' || logState.paused) bump('routeHeartbeatDetailRequired'); else if (!route.playing || !route.playbackConfirmed) bump('routeHeartbeatUnconfirmed'); else if (route.recovering || route.stagnant || route.backgroundHeld || route.backgroundPass || route.qualitySwitch || route.qualityRestoring || route.staleSwitch || catalogBinding?.recovering) bump('routeHeartbeatTransition'); else if (logState.channel !== route.channel || logState.routeId !== route.id || !(logState.steady || healthyOptionalBackup(route))) bump('routeHeartbeatPolicyNotReady'); else {
        steady = true;
        bump('routeHeartbeatEligible');
      }
    }
    if (steady && fullRouteHeartbeat?.id === route.id && fullRouteHeartbeat.variant === route.variant && fullRouteHeartbeat.label === route.label && fullRouteHeartbeat.tokenRef === route.tokenRef && now >= fullRouteHeartbeat.at && now - fullRouteHeartbeat.at < 15000) {
      bump('compactRouteHeartbeats');
      report({
        routeEvent: 'playing',
        channel: route.channel,
        id: route.id,
        label: route.label,
        compactHeartbeat: true
      });
      return;
    }
    fullRouteHeartbeat = steady ? {
      id: route.id,
      variant: route.variant,
      label: route.label,
      tokenRef: route.tokenRef,
      at: now
    } : null;
    report({
      routeEvent: what,
      channel: route.channel,
      id: route.id,
      type: route.type,
      label: route.label,
      tokenRef: route.tokenRef,
      ...endpointInfo(extra.candidate?.variant || route.variant),
      ...extra
    });
  }
  const edge = (s, url, info = null) => {
    if (info) bump('playlistReuse');
    const z = (info || inspect(s, url)).segments.at(-1);
    return Number.isFinite(z?.start) ? z.start + z.duration * 1000 : NaN;
  };
  let routedProgress = null;

  function observeRoutedProgress(route, text, info, now = Date.now()) {
    const e = edge(text, route.variant, info), header = playlistHeader(text, info), sn = header.hasSeq ? header.seq : null;
    let st = routedProgress;
    if (!st || st.id !== route.id || now < st.advancedAt) {
      st?.probeController?.abort();
      st = routedProgress = {
        id: route.id,
        edge: e,
        seq: sn,
        advancedAt: now,
        repeats: 0,
        stagnant: false,
        lastNotice: -Infinity,
        lastProbe: -Infinity,
        probeController: null
      };
      return st;
    }
    const dated = Number.isFinite(e) && Number.isFinite(st.edge), sequenced = sn !== null && st.seq !== null;
    const advanced = dated ? e > st.edge : sequenced && sn > st.seq;
    if (advanced) {
      st.probeController?.abort();
      st.probeController = null;
      if (st.stagnant) {
        bump('playlistStagnationsRecovered');
        routeEvent(route, 'playlist-resumed', {seq: sn, elapsed: now - st.advancedAt, reason: 'Media edge advancing again'});
      }
      st.edge = e;
      st.seq = sn;
      st.advancedAt = now;
      st.repeats = 0;
      st.stagnant = false;
      return st;
    }
    if (!dated && !sequenced) {
      if (!st.stagnant) {
        st.edge = e;
        st.seq = sn;
        st.advancedAt = now;
        st.repeats = 0;
      }
      return st;
    }
    st.repeats++;
    const segmentSeconds = info.segments.at(-1)?.duration || 2;
    const threshold = Math.max(6000, Math.min(12000, segmentSeconds * 3000));
    if (st.repeats >= 2 && now - st.advancedAt >= threshold) {
      const first = !st.stagnant;
      st.stagnant = true;
      if (first) bump('playlistStagnations');
      if (first || now - st.lastNotice >= 4000) {
        st.lastNotice = now;
        routeEvent(route, 'playlist-stagnant', {
          seq: sn,
          lastPdt: st.edge,
          elapsed: now - st.advancedAt,
          playlistAgeSeconds: Number.isFinite(e) ? Math.max(0, (now - e) / 1000) : undefined,
          reason: 'Clean playlist edge is not advancing'
        });
      }
    }
    return st;
  }

  async function recoverStagnantNative(route, st) {
    const now = Date.now();
    if (!route.nativePinned || !route.playing || route.recovering || route.qualitySwitch || route.staleSwitch || !st.stagnant || !Number.isFinite(st.edge) || st.probeController || now - st.lastProbe < 12000 || now < (route.staleRecoveryAfter || 0)) return;
    const base = {
      url: route.variant,
      singleMaster: route.master,
      resolution: route.nativeResolution,
      codecs: route.nativeCodecs,
      fps: route.nativeFps,
      bandwidth: route.nativeBandwidth,
      tokenRef: route.tokenRef
    };
    const group = nativeGroup(base, route.nativeQualityVariants || []);
    const choices = group.filter(b => b.url !== route.variant && b.tokenRef === route.tokenRef && height(b) < height(base) && lowerCompatible(base, b)).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0)).slice(0, 3);
    st.lastProbe = now;
    if (!choices.length) return;
    const controller = new AbortController(), parent = routeSignal(route), signal = controller.signal, baseline = st.edge;
    st.probeController = controller;
    const cancel = () => controller.abort();
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const current = () => !signal.aborted && activeRoute()?.id === route.id && routedProgress === st && st.stagnant && st.edge === baseline;
    bump('stagnationSearches');
    routeEvent(route, 'stagnation-checking', {count: choices.length, reason: 'Checking lower same-session renditions'});
    try {
      async function poll(b) {
        const x = await timed(b.url, {}, {
          type: 'native',
          channel: route.channel,
          tokenRef: b.tokenRef,
          signal,
          recovery: true
        });
        const info = inspect(x, b.url), e = edge(x, b.url, info);
        if (!cleanIndependent(x, b.url, info) || !Number.isFinite(e) || Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) return null;
        return e;
      }
      async function probe(b) {
        try {
          await ensureBrowserSupport(b);
          if (!current() || browserSupport(b) !== true) return null;
          const first = await poll(b);
          if (first === null || !current()) return null;
          await new Promise(resolve => {
            let timer;
            const done = () => {
              clearTimeout(timer);
              signal.removeEventListener('abort', done);
              resolve();
            };
            timer = setTimeout(done, 2100);
            signal.addEventListener('abort', done, {once: true});
            if (signal.aborted) done();
          });
          if (!current()) return null;
          const second = await poll(b);
          if (!current() || second === null || second <= first || second < baseline + 2000) return null;
          return nativeChoice({variant: b, group}, second);
        } catch {
          return null;
        }
      }
      const ready = [];
      const result = await raceBudget(Promise.all(choices.map(async b => {
        const candidate = await probe(b);
        if (candidate && current()) ready.push(candidate);
        return candidate;
      })), 4500);
      if (!current()) return;
      const newest = Math.max(...ready.map(b => b.checkedEdge));
      const best = ready.filter(b => b.checkedEdge >= newest - 2000).sort((a, b) => b.nativeHeight - a.nativeHeight || b.checkedEdge - a.checkedEdge)[0];
      if (best) {
        bump('stagnationAlternativesVerified');
        routeEvent(route, 'stagnation-ready', {
          candidate: best,
          qualityHeight: best.nativeHeight,
          currentHeight: route.nativeHeight,
          reason: 'Verified advancing lower rendition',
          lastPdt: baseline
        });
      } else routeEvent(route, 'stagnation-exhausted', {reason: result?.timedOut ? 'Verification deadline expired' : 'No advancing compatible rendition'});
    } finally {
      parent.removeEventListener('abort', cancel);
      controller.abort();
      if (st.probeController === controller) st.probeController = null;
    }
  }

  function healthyOptionalBackup(route) {
    if (!route || routeBound !== route.id || route.nativePinned || !route.playing || !route.playbackConfirmed || route.backgroundHeld || route.backgroundPass || backgroundPassId === route.id || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || catalogBinding?.recovering || routedProgress?.id === route.id && routedProgress.stagnant) return false;
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(p?.moving && !p.pass && !p.spent && !p.held && !p.intentionalPause);
  }

  async function checkUpgrade(route, nativeText, backupText, urgent = false) {
    const target = routeNative, root = target?.root, now = Date.now(), elapsed = now - upgradeAt;
    bump('optionalUpgradeCalls');
    if (!root) {
      bump('optionalUpgradeNoRoot');
      return;
    }
    if (elapsed < 15000) {
      bump('optionalUpgradeCadenceHeld');
      return;
    }
    bump('optionalUpgradeChecksConsidered');
    const active = urgent ? null : activeRoute(), healthy = !urgent && healthyOptionalBackup(active);
    if (healthy) bump('optionalUpgradeHealthyChecks'); else if (urgent) bump('optionalUpgradeUrgentChecks'); else if (active && !active.playbackConfirmed) bump('optionalUpgradeUnconfirmedChecks'); else bump('optionalUpgradeUnhealthyChecks');
    if (healthy && elapsed < 30000) {
      bump('optionalUpgradeChecksSkipped');
      return;
    }
    upgradeAt = now;
    const signal = routeSignal(route);
    const current = () => !signal.aborted && activeRoute()?.id === route.id && routeNative === target;
    const liveEdge = edge(nativeText, target.url), backupEdge = edge(backupText, route.variant);
    if (!Number.isFinite(liveEdge) || !Number.isFinite(backupEdge) || liveEdge - backupEdge < 2000) {
      bump('optionalUpgradeEdgeNotEligible');
      return;
    }
    bump('optionalUpgradeVerificationRounds');
    const reuse = healthy && Array.isArray(root.candidates) && root.candidates.length > 0 && now >= root.warmed && now - root.warmed <= 60000;
    if (reuse) bump('optionalUpgradeMasterReuseEligible'); else {
      if (healthy) bump('optionalUpgradeMasterCatalogUnavailable');
      warm(root, true);
    }
    const results = await Promise.allSettled((root.candidates || []).map(async({type, p}) => {
      const eligible = list => list.filter(b => b.url !== route.variant && masterAvailable(b) && browserSupport(b) === true && (compatible(target, b) || lowerCompatible(target, b))).sort((a, b) => height(b) - height(a))[0];
      let list = await p;
      if (!current()) return null;
      const stillHealthy = reuse && healthyOptionalBackup(activeRoute());
      let reused = stillHealthy && (optionalMasterExpiry.get(list) || 0) > Date.now() + 10000;
      if (reused) bump('optionalUpgradeMasterReuses'); else if (reuse) {
        bump(stillHealthy ? 'optionalUpgradeMasterTokenUnavailable' : 'optionalUpgradeMasterStateChanged');
        bump('optionalUpgradeMasterRefreshes');
        list = await getMaster(root, type, signal);
      }
      if (!current()) return null;
      async function verify(b) {
        if (!b) return{refresh: true};
        let x;
        try {
          x = await timed(b.url, {}, {
            type,
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal,
            recovery: true
          });
        } catch (error) {
          return{refresh: !adaptiveRequestProtection || !deferredRequest(error) && !explicitRequestDenial(error)};
        }
        if (!current()) return{};
        const info = inspect(x, b.url), e = edge(x, b.url, info);
        if (!cleanIndependent(x, b.url, info)) return{refresh: !info.hasContinuityMarkers};
        if (!Number.isFinite(e) || !valid(x, nativeText, 0) || e < backupEdge + 2000 || e < liveEdge - 2000) return{};
        return{
          candidate: {
            variant: b.url,
            master: materializeMaster(b),
            label: variantLabel(b),
            type,
            tokenRef: b.tokenRef,
            edge: e,
            candidateHeight: height(b),
            candidateFps: Number(b.fps) || 0,
            renditionChoices: sourceGroup(b)
          }
        };
      }
      let result = await verify(eligible(list));
      if (reused && result.refresh && current()) {
        bump('optionalUpgradeMasterRefreshes');
        list = await getMaster(root, type, signal);
        if (!current()) return null;
        result = await verify(eligible(list));
      }
      return result.candidate || null;
    }));
    if (!current()) return;
    const best = results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value).sort((a, b) => b.edge - a.edge || sourceScore(root, b.type) - sourceScore(root, a.type))[0];
    if (best) routeEvent(route, 'upgrade', {candidate: best});
  }

  async function checkNative(route, backupText, optional = false, urgent = false) {
    syncNativeReturnThrottle(route, urgent, optional);
    const now = Date.now(), pinned = !!route.nativePinned;
    if (route.backgroundHeld || optional && !optionalPassRecoveryAllowed(route) || !optional && route.backgroundPass || pinned && catalogBinding?.id === route.id && catalogBinding.entries.size > 1) return;
    if (!nativeMonitors.length || monitorBusy || route.qualitySwitch || route.qualityRestoring || now - routePollAt < (pinned ? 10000 : 2500) || pinned && now < (route.qualityAfter || 0)) return;
    const maintenance = nativeReturnThrottle;
    if (maintenance && now < maintenance.nextAt) {
      if (now - maintenance.lastSkipAt >= 2500) {
        maintenance.lastSkipAt = now;
        bump('nativeReturnChecksSkipped');
      }
      return;
    }
    if (maintenance) bump('nativeReturnMaintenanceChecks');
    routePollAt = now;
    monitorBusy = true;
    const parent = routeSignal(route),
      controller = new AbortController(),
      signal = controller.signal,
      generation = ++monitorGeneration;
    monitorController = controller;
    const abort = () => controller.abort();
    if (parent.aborted) abort(); else parent.addEventListener('abort', abort, {once: true});
    const monitors = nativeMonitors, backupEdge = edge(backupText, route.variant);
    const current = () => generation === monitorGeneration && monitors === nativeMonitors && !signal.aborted && activeRoute()?.id === route.id;
    try {
      const due = maintenance ? [maintenance.monitor] : monitors.filter(m => pinned || !m.higher || now - m.lastPoll >= 6000);
      const results = await Promise.all(due.map(async m => {
        const b = m.variant;
        m.lastPoll = now;
        const quality = pinned || m.higher;
        const heightFields = {qualityHeight: height(b), currentHeight: route.nativeHeight || 0};
        function evidence(result, extra = {}) {
          report({
            nativeMonitor: true,
            qualityCheck: quality,
            channel: route.channel,
            id: route.id,
            monitorRole: m.role,
            tokenRef: b.tokenRef,
            label: variantLabel(b),
            cleanRounds: m.clean,
            result,
            ...heightFields,
            ...endpointInfo(b.url),
            ...extra
          });
        }
        try {
          const x = await timed(b.url, {}, {
            type: 'native',
            channel: route.channel,
            tokenRef: b.tokenRef,
            monitorRole: m.role,
            signal,
            recovery: true
          });
          if (!current()) return null;
          const info = inspect(x, b.url), e = edge(x, b.url, info), sn = seq(x, info);
          samplePlaylist('native-monitor', x, b.url, info, {
            channel: route.channel,
            id: route.id,
            label: variantLabel(b),
            tokenRef: b.tokenRef,
            monitorRole: m.role,
            ...heightFields
          });
          if (!cleanIndependent(x, b.url, info) || Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) {
            m.clean = 0;
            m.lastEdge = NaN;
            m.lastSeq = null;
            if (quality) evidence(info.hasContinuityMarkers ? 'Continuity markers present' : Number.isFinite(info.upcomingSeconds) ? 'Continuity marker imminent' : 'Invalid playlist');
            return{m, x, clean: false};
          }
          const forward = Number.isFinite(e) && Number.isFinite(m.lastEdge) ? e > m.lastEdge : m.lastSeq !== null && sn > m.lastSeq;
          const regressed = Number.isFinite(e) && Number.isFinite(m.lastEdge) ? e < m.lastEdge : m.lastSeq !== null && sn < m.lastSeq;
          if (!m.clean || regressed) m.clean = 1; else if (forward) m.clean++;
          m.lastEdge = e;
          m.lastSeq = sn;
          const comparable = Number.isFinite(e) && Number.isFinite(backupEdge);
          const recent = comparable ? e >= backupEdge - 2000 : !quality;
          const supported = browserSupport(b) === true;
          const ready = m.clean >= 2 && forward && recent && supported && (!optional || Number.isFinite(e));
          evidence(ready ? 'Verified advancing native' : !supported ? 'Codec not confirmed' : !recent ? (comparable ? 'Native behind current stream; hold' : 'Missing timeline; quality switch withheld') : !forward && m.clean > 1 ? 'Awaiting native advancement' : 'Checking native continuity');
          return{
            m,
            x,
            clean: true,
            ready,
            edge: e,
            verifiedAt: Date.now()
          };
        } catch (error) {
          if (!current()) return null;
          m.clean = 0;
          m.lastEdge = NaN;
          m.lastSeq = null;
          if (!deferredRequest(error)) evidence('Native monitor request failed');
          return null;
        }
      }));
      if (!current()) return;
      const ready = results.filter(r => r?.ready);
      const latest = Math.max(...ready.map(r => Number.isFinite(r.edge) ? r.edge : -Infinity));
      const best = ready.filter(r => Number.isFinite(latest) ? Number.isFinite(r.edge) && r.edge >= latest - 2000 : true).sort((a, b) => height(b.m.variant) - height(a.m.variant) || Number(b.m.variant.fps || 0) - Number(a.m.variant.fps || 0) || (Number.isFinite(b.edge) ? b.edge : -Infinity) - (Number.isFinite(a.edge) ? a.edge : -Infinity))[0];
      const healthy = !optional && !urgent && healthyBackgroundReturn(activeRoute()) && Number.isFinite(backupEdge);
      if (maintenance) {
        if (best && healthy && Number.isFinite(best.edge)) {
          maintenance.nextAt = Date.now() + nativeReturnMaintenanceMs;
          return;
        }
        resumeNativeReturnMonitoring(route, 'Maintenance candidate no longer freshly verified');
        return;
      }
      if (best) {
        if (healthy && Number.isFinite(best.edge)) {
          nativeReturnThrottle = {
            id: route.id,
            channel: route.channel,
            monitors,
            monitor: best.m,
            nextAt: Date.now() + nativeReturnMaintenanceMs,
            lastSkipAt: now
          };
          bump('nativeReturnMonitorThrottles');
          routeEvent(route, 'native-monitor-throttled', {
            reason: 'Verified native alternative; healthy background playback',
            intervalMs: nativeReturnMaintenanceMs,
            qualityHeight: height(best.m.variant)
          });
        }
        if (!pinned && Date.now() < (route.returnAfter || 0)) {
          routeEvent(route, 'live-deferred', {reason: 'Verified native return cooldown; keep clean backup', monitorRole: best.m.role});
          return;
        }
        if (!optional || optionalPassRecoveryAllowed(route)) routeEvent(route, optional ? 'pass-native-ready' : pinned ? 'quality-ready' : 'live-ready', {
          monitorRole: best.m.role,
          qualityHeight: height(best.m.variant),
          currentHeight: route.nativeHeight || 0,
          candidate: nativeChoice(best.m, best.edge),
          verifiedAt: best.verifiedAt
        });
      } else if (!pinned && !optional) {
        const reset = results.find(r => r?.m.role === 'reset' && !r.clean && r.m.variant.url === routeNative?.url) || results.find(r => r && !r.clean && r.m.variant.url === routeNative?.url);
        if (reset) void checkUpgrade(route, reset.x, backupText, urgent).catch (() => {});
      }
    } finally {
      parent.removeEventListener('abort', abort);
      if (generation === monitorGeneration && monitors === nativeMonitors) {
        monitorBusy = false;
        monitorController = null;
      }
    }
  }
  const heightCache = new Map();

  function height(v) {
    const key = v.resolution || '';
    if (heightCache.has(key)) {
      bump('renditionCacheHits');
      return heightCache.get(key);
    }
    const value = Number(key.match(/x(\d+)$/i)?.[1]) || 0;
    if (heightCache.size >= 128) heightCache.delete(heightCache.keys().next().value);
    heightCache.set(key, value);
    return value;
  }
  const codecLists = new Map(), canonicalCodecCache = new Map(), capabilities = new Map(), pendingCodecChecks = new Map();
  const cacheCodec = (map, k, value) => {
    if (!map.has(k) && map.size >= 128) map.delete(map.keys().next().value);
    map.set(k, value);
  };

  function codecList(x) {
    const key = x || '';
    if (codecLists.has(key)) {
      bump('codecCacheHits');
      return codecLists.get(key);
    }
    const list = key.toLowerCase().split(',').map(c => c.trim()).filter(Boolean).sort();
    cacheCodec(codecLists, key, list);
    peak('peakCodecCache', codecLists.size);
    return list;
  }

  function canonicalCodecs(value) {
    const key = value || '';
    if (canonicalCodecCache.has(key)) {
      bump('renditionCacheHits');
      return canonicalCodecCache.get(key);
    }
    const result = codecList(key).join(',');
    cacheCodec(canonicalCodecCache, key, result);
    return result;
  }

  function browserSupport(v) {
    const work = beginWork();
    try {
      const codecs = canonicalCodecs(v.codecs);
      if (!codecs) return null;
      if (capabilities.has(codecs)) {
        bump('codecCacheHits');
        return capabilities.get(codecs);
      }
      let answer = null;
      try {
        if (typeof scope.MediaSource?.isTypeSupported === 'function') {
          bump('codecChecks');
          answer = scope.MediaSource.isTypeSupported('video/mp4; codecs="' + codecs + '"');
        }
      } catch {}
      cacheCodec(capabilities, codecs, answer);
      return answer;
    } finally {
      endWork(work);
    }
  }

  async function ensureBrowserSupport(v) {
    if (browserSupport(v) !== null || !askMain) return;
    const codecs = canonicalCodecs(v.codecs);
    if (!codecs) return;
    if (pendingCodecChecks.has(codecs)) {
      bump('codecShared');
      return pendingCodecChecks.get(codecs);
    }
    const job = Promise.resolve().then(() => {
      bump('codecChecks');
      return askMain(codecs);
    }).then(answer => {
      if (typeof answer === 'boolean') cacheCodec(capabilities, codecs, answer);
    }).catch (() => {}).finally(() => {
      pendingCodecChecks.delete(codecs);
    });
    pendingCodecChecks.set(codecs, job);
    return job;
  }

  function supportLabel(v) {
    const checked = browserSupport(v);
    return checked === true ? 'MSE yes' : checked === false ? 'MSE no' : 'MSE unknown';
  }

  function variantLabel(v) {
    return(v.resolution || '?') + ' ' + (v.fps ? v.fps + 'fps ' : '') + (v.codecs || 'codecs missing') + ' [' + supportLabel(v) + ']';
  }
  const avc = c => /^(avc[13])\.(42|4d|64)[0-9a-f]{4}$/.exec(c);

  function codecCompatible(a, b) {
    const left = codecList(a.codecs), right = codecList(b.codecs), support = browserSupport(b);
    if (!left.length || !right.length || support === false) return false;
    if (left.join(',') === right.join(',')) return true;
    const oldAvc = left.filter(c => avc(c)), newAvc = right.filter(c => avc(c));
    if (oldAvc.length !== 1 || newAvc.length !== 1 || avc(oldAvc[0])[1] !== avc(newAvc[0])[1]) return false;
    if (left.filter(c => !avc(c)).join(',') !== right.filter(c => !avc(c)).join(',')) return false;
    if (support === true) return true;
    return oldAvc[0].slice(0, -2) === newAvc[0].slice(0, -2);
  }

  function compatible(a, b) {
    const fpsA = Number(a.fps), fpsB = Number(b.fps);
    return!!a.resolution && a.resolution.toLowerCase() === b.resolution.toLowerCase() && codecCompatible(a, b) && (a.fps === b.fps || (fpsA > 0 && fpsB > 0 && Math.abs(fpsA - fpsB) <= 0.15));
  }

  function lowerCompatible(a, b) {
    if (!minFallbackHeight || !height(a) || height(b) < minFallbackHeight || height(b) > height(a) || compatible(a, b) || !codecCompatible(a, b)) return false;
    if (!codecList(a.codecs).some(c => avc(c)) || !codecList(b.codecs).some(c => avc(c))) return false;
    const fpsA = Number(a.fps), fpsB = Number(b.fps);
    if (fpsA > 0 && fpsB > fpsA + 0.15) return false;
    return height(b) < height(a) || (fpsA > 0 && fpsB > 0 && fpsA - fpsB > 0.15);
  }
  const headerCache = new WeakMap();

  function playlistHeader(s, info) {
    if (info && headerCache.has(info)) {
      bump('headerCacheHits');
      return headerCache.get(info);
    }
    const match = s.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
    const result = {
      seq: Number(match?.[1] || 0),
      hasSeq: !!match,
      firstDate: Date.parse((s.match(/#EXT-X-PROGRAM-DATE-TIME:([^\r\n]+)/) || [])[1] || ''),
      disc: Number((s.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0)
    };
    if (info) headerCache.set(info, result);
    return result;
  }

  function seq(s, info = null) {
    return info ? playlistHeader(s, info).seq : Number((s.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0);
  }

  function disc(s, info = null) {
    return info ? playlistHeader(s, info).disc : Number((s.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0);
  }

  function alignment(s, original, last, candidateInfo = null, nativeInfo = null, metadataOnly = false) {
    const work = beginWork();
    try {
      if (metadataOnly) bump('independentAlignmentChecks');
      const fail = reason => {
        if (metadataOnly) bump('independentAlignmentRejected');
        return{reason};
      };
      if (!s.startsWith('#EXTM3U') || !/#EXTINF:/.test(s)) return fail('Invalid media playlist');
      const candidate = candidateInfo || inspect(s);
      if (candidateInfo) bump('playlistReuse');
      if (candidate.hasContinuityMarkers) {
        const count = candidate.marked.length;
        return fail('Continuity markers also present' + (count ? ' (' + count + '/' + candidate.segments.length + ' marked segments)' : ' (unresolved marker)'));
      }
      const ch = playlistHeader(s, candidate),
        nh = playlistHeader(original, nativeInfo),
        a = ch.firstDate,
        b = nh.firstDate,
        sn = ch.seq,
        on = nh.seq;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return fail('Missing timeline timestamps');
      if (ch.disc !== nh.disc) return fail('Discontinuity sequence mismatch');
      if (Math.abs(a - b) <= 750 && sn === on && sn >= last) {
        if (metadataOnly) bump('independentAlignmentNoTrimNeeded');
        return{text: s, mode: 'exact'};
      }
      const native = nativeInfo || inspect(original);
      if (nativeInfo) bump('playlistReuse');
      const offset = (a - b) / 1000, signed = (offset >= 0 ? '+' : '') + offset.toFixed(2) + 's';
      const windowText = ' (start ' + signed + '; ' + candidate.segments.length + '/' + native.segments.length + ' segments)';
      if (!ch.hasSeq || !nh.hasSeq) return fail('Missing media sequence' + windowText);
      const start = Math.max(sn, on, last), i = start - sn, j = start - on;
      const left = candidate.segments, right = native.segments;
      if (i + 1 >= left.length || j + 1 >= right.length) return fail('No two-segment overlap' + windowText);
      const count = Math.min(left.length - i, right.length - j);
      const matches = (x, y) => Number.isFinite(x.start) && Number.isFinite(y.start) && x.duration > 0 && y.duration > 0 && Math.abs(x.start - y.start) <= 750 && Math.abs(x.duration - y.duration) <= 0.25;
      for (let k = 0; k < count; k++) if (!matches(left[i + k], right[j + k])) return fail('Overlap timing/sequence mismatch' + windowText);
      const unsafe = /#EXT-X-(?:KEY|BYTERANGE|PART|SKIP|PRELOAD-HINT|GAP)(?=:|\r?$)|#EXT-X-DISCONTINUITY(?:\r?$)/m;
      if (unsafe.test(s) || unsafe.test(original)) return fail('Overlap found; stateful HLS tags prevent safe switch' + windowText);
      if (i === 0) {
        if (metadataOnly) bump('independentAlignmentNoTrimNeeded');
        return{text: s, mode: 'overlap', offset, count};
      }
      const lines = candidate.lines, first = left[0].index, target = left[i].index;
      const discarded = lines.slice(first, target);
      if (discarded.some(l => l.startsWith('#') && !/^#(?:EXTINF:|EXT-X-PROGRAM-DATE-TIME:|EXT-X-BITRATE:)/.test(l))) return fail('Overlap found; unsafe trim tags' + windowText);
      if (metadataOnly) {
        bump('unusedPlaylistBuildsAvoided');
        return{mode: 'overlap', offset, count};
      }
      const header = lines.slice(0, first).filter(l => !/^#EXT-X-PROGRAM-DATE-TIME:|^#EXT-X-BITRATE:/.test(l)).map(l => l.replace(/^#EXT-X-MEDIA-SEQUENCE:\d+/, '#EXT-X-MEDIA-SEQUENCE:' + start));
      const text = [...header, '#EXT-X-PROGRAM-DATE-TIME:' + new Date(left[i].start).toISOString(), ...lines.slice(target)].join('\n');
      return{text, mode: 'overlap', offset, count};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function rejection(s, original, last) {
    return alignment(s, original, last).reason || '';
  }

  function diagnose(type, reason) {
    stateDiagnostic({diagnostic: true, type, reason});
  }
  const requestCooldowns = new Map(), rejectionSamples = new Map();
  const rejectionCodes = new Set([401, 403, 429]);

  function rejectionStatusMessage(status) {
    return'Request deferred: HTTP ' + status;
  }

  function deferredRequest(error) {
    return/^Request deferred: HTTP (?:401|403|429)$/.test(error?.message || '');
  }

  function explicitRequestDenial(error) {
    return/^HTTP (?:401|403|429)$/.test(error?.message || '');
  }

  function protectionScope(url, kind, context, code) {
    try {
      const u = new URL(url);
      if (!isTwitchHost(u) || u.protocol !== 'https:') return null;
      if (code === 429) return{key: 'rate|' + u.origin, scope: 'origin'};
      if (kind === 'token' || kind === 'master') return{key: 'access|' + u.origin + '|' + kind + '|' + (context.channel || ''), scope: 'channel and endpoint'};
      u.hash = '';
      return{key: 'access|' + u.href, scope: 'exact media request'};
    } catch {
      return null;
    }
  }

  function retryAfterDelay(value, now = Date.now()) {
    if (typeof value !== 'string' || !value.trim() || value.length > 128) return null;
    const raw = value.trim();
    let ms;
    if (/^\d+$/.test(raw)) {
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds > Math.floor((Number.MAX_SAFE_INTEGER - now) / 1000)) return Number.MAX_SAFE_INTEGER - now;
      ms = seconds * 1000;
    } else {
      if (!/[A-Za-z]{3}/.test(raw) || !/:\d{2}:\d{2}/.test(raw)) return null;
      const at = Date.parse(raw);
      if (!Number.isFinite(at)) return null;
      ms = at - now;
    }
    return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER - now, Math.round(ms)));
  }

  function rememberBounded(map, key, value, now) {
    if (map.has(key)) map.delete(key); else if (map.size >= 256) {
      const expired = [...map].find(([, v]) => (v.until ?? v.at + 15000) <= now);
      map.delete(expired?.[0] ?? map.keys().next().value);
    }
    map.set(key, value);
  }

  function rejectionSample(key, now) {
    const prior = rejectionSamples.get(key);
    if (prior && now >= prior.at && now - prior.at < 15000) {
      bump('requestRejectionLogsSkipped');
      return false;
    }
    rememberBounded(rejectionSamples, key, {at: now}, now);
    return true;
  }

  function recordRequestRejection(url, kind, context, code, retryAfter = null, source = 'HTTP', began = Date.now()) {
    if (!rejectionCodes.has(code)) return;
    const now = Date.now(), scope = protectionScope(url, kind, context, code);
    const delay = retryAfterDelay(retryAfter, now);
    bump(code === 429 ? 'requestRateLimited' : code === 401 ? 'requestUnauthorized' : 'requestForbidden');
    let intervalMs = 0;
    if (adaptiveRequestProtection && scope) {
      const previous = requestCooldowns.get(scope.key), active = previous && now < previous.until;
      const rounds = active ? previous.rounds : previous && now >= previous.at && now - previous.at < 600000 ? Math.min(5, previous.rounds + 1) : 1;
      const fallback = code === 429 ? Math.min(300000, 30000 * Math.pow(2, rounds - 1)) : 60000;
      const requested = code === 429 ? Math.max(1000, delay ?? fallback) : Math.max(60000, delay ?? 0);
      let until = Math.min(Number.MAX_SAFE_INTEGER, now + requested);
      if (active) until = Math.max(until, previous.until);
      if (until > now && (!active || until > previous.until)) bump('requestCooldownsApplied');
      rememberBounded(requestCooldowns, scope.key, {
        code,
        scope: scope.scope,
        until,
        rounds,
        at: active ? previous.at : now
      }, now);
      intervalMs = Math.max(0, until - now);
    }
    const sampleKey = 'reject|' + source + '|' + code + '|' + (scope?.key || kind);
    if (!rejectionSample(sampleKey, now)) return;
    report({
      requestMetric: true,
      requestRejection: true,
      engineSampled: !!logState,
      kind,
      code,
      result: source + ' ' + code,
      reason: code === 429 ? 'Rate limited' : code === 401 ? 'Authorization required' : 'Access denied',
      ms: Math.max(0, now - began),
      intervalMs,
      ...(delay !== null ? {retryAfterMs: delay} : {}),
      backoffScope: scope?.scope || 'none',
      protectionEnabled: !!adaptiveRequestProtection,
      type: context.type,
      channel: context.channel,
      tokenRef: context.tokenRef,
      ...endpointInfo(url)
    });
  }

  function enforceRequestProtection(url, kind, context, now = Date.now()) {
    if (!adaptiveRequestProtection || !requestCooldowns.size) return;
    const rate = protectionScope(url, kind, context, 429), access = protectionScope(url, kind, context, 403);
    const r = rate && requestCooldowns.get(rate.key), a = access && requestCooldowns.get(access.key);
    const chosen = r && r.until > now && (!a || r.until >= a.until) ? rate : a && a.until > now ? access : null;
    if (!chosen) return;
    const state = requestCooldowns.get(chosen.key);
    bump('requestProtectionDeferred');
    if (rejectionSample('defer|' + chosen.key + '|' + state.code, now)) report({
      requestProtectionDeferred: true,
      kind,
      code: state.code,
      result: rejectionStatusMessage(state.code),
      intervalMs: Math.max(0, state.until - now),
      backoffScope: state.scope,
      protectionEnabled: true,
      type: context.type,
      channel: context.channel,
      ...endpointInfo(url)
    });
    throw Error(rejectionStatusMessage(state.code));
  }

  function explicitGraphQLRejection(payload) {
    if (!Array.isArray(payload?.errors)) return null;
    const codes = {
      UNAUTHENTICATED: 401,
      UNAUTHORIZED: 401,
      FORBIDDEN: 403,
      ACCESS_DENIED: 403,
      TOO_MANY_REQUESTS: 429,
      RATE_LIMITED: 429
    };
    const found = [];
    for (const error of payload.errors.slice(0, 20)) {
      const ext = error?.extensions;
      const status = ext?.http?.status ?? ext?.status ?? ext?.statusCode;
      if (rejectionCodes.has(status)) found.push(status); else if (typeof ext?.code === 'string' && Object.hasOwn(codes, ext.code)) found.push(codes[ext.code]);
    }
    return[429, 403, 401].find(code => found.includes(code)) ?? null;
  }
  const inflightSearch = new Map();

  function subscribeSearch(entry, signal) {
    return new Promise((resolve, reject) => {
      let finished = false;
      entry.users++;
      function release(cancelled) {
        if (finished) return false;
        finished = true;
        entry.users--;
        signal?.removeEventListener('abort', abort);
        if (cancelled && !entry.settled && entry.users === 0 && !entry.controller.signal.aborted) {
          entry.obsolete = true;
          bump(entry.recovery ? 'obsoleteRecoveryCancelled' : 'obsoleteRequestsCancelled');
          entry.controller.abort();
        }
        return true;
      }
      function abort() {
        if (release(true)) reject(Error(entry.recovery ? 'Obsolete recovery' : 'Obsolete search'));
      }
      entry.promise.then(value => {
        if (release(false)) resolve(value);
      }, error => {
        if (release(false)) reject(error);
      });
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, {once: true});
    });
  }

  function timed(url, opts = {}, context = {}) {
    if (context.signal?.aborted) return Promise.reject(Error(context.recovery ? 'Obsolete recovery' : 'Obsolete search'));
    if (!context.coalesce || Object.keys(opts).length) {
      if (!context.recovery || !context.signal) return timedRequest(url, opts, context);
      const entry = {
        controller: new AbortController(),
        users: 0,
        settled: false,
        obsolete: false,
        recovery: true
      };
      entry.promise = timedRequest(url, opts, context, entry).finally(() => {
        entry.settled = true;
      });
      return subscribeSearch(entry, context.signal);
    }
    const id = JSON.stringify([url, context.channel, context.type, context.tokenRef, activeRoute()?.id ?? null]);
    const existing = inflightSearch.get(id), now = Date.now();
    if (existing && !existing.controller.signal.aborted && now - existing.at >= 0 && now - existing.at <= 100) {
      bump('networkShared');
      return subscribeSearch(existing, context.signal);
    }
    const entry = {
      at: now,
      promise: null,
      controller: new AbortController(),
      users: 0,
      settled: false,
      obsolete: false
    };
    entry.promise = timedRequest(url, opts, context, entry).finally(() => {
      entry.settled = true;
      if (inflightSearch.get(id) === entry) inflightSearch.delete(id);
    });
    inflightSearch.set(id, entry);
    return subscribeSearch(entry, context.signal);
  }

  async function timedRequest(url, opts = {}, context = {}, entry = null) {
    const began = Date.now(), kind = opts.method === 'POST' ? 'token' : /\/channel\/hls\//i.test(url) ? 'master' : 'media';
    enforceRequestProtection(url, kind, context, began);
    bump('networkRequests');
    const c = entry?.controller || new AbortController(), t = setTimeout(() => c.abort(), 2000);
    let result = 'OK', size = null, estimated = false, rejected = false;
    if (typeof opts.body === 'string') bump('continuitySentBytes', utf8Bytes(opts.body));
    try {
      const r = await native(url, {...opts, cache: 'no-store', signal: c.signal});
      size = declaredBodySize(r, String(opts.method || 'GET').toUpperCase());
      if (!r.ok) {
        if (rejectionCodes.has(r.status)) {
          let retryAfter = null;
          try {
            retryAfter = r.headers?.get('retry-after') ?? null;
          } catch {}
          recordRequestRejection(url, kind, context, r.status, retryAfter, 'HTTP', began);
          rejected = true;
        }
        throw Error('HTTP ' + r.status);
      }
      const text = await r.text();
      if (size === null) {
        size = utf8Bytes(text);
        estimated = true;
      }
      return text;
    } catch (e) {
      result = entry?.obsolete ? (entry.recovery ? 'Obsolete recovery' : 'Obsolete search') : e.name === 'AbortError' ? 'Timeout' : /^HTTP \d+$/.test(e.message) ? e.message : 'Network/CORS error';
      throw Error(result);
    } finally {
      clearTimeout(t);
      traffic('continuity', size, estimated);
      if (!rejected) requestDiagnostic(kind, result, began, url, context);
    }
  }

  function cooldownWindow(candidate, text, now = Date.now()) {
    const info = inspect(text, candidate.variant);
    if (!cleanIndependent(text, candidate.variant, info)) return{reason: info.hasContinuityMarkers ? 'Continuity markers returned' : 'Invalid media playlist'};
    if (Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) return{reason: 'Continuity marker imminent'};
    const e = edge(text, candidate.variant, info),
      header = playlistHeader(text, info),
      sn = header.hasSeq ? header.seq : null,
      age = now - candidate.verifiedAt;
    const dates = Number.isFinite(candidate.verifiedEdge) && Number.isFinite(e), sequences = Number.isFinite(candidate.verifiedSeq) && Number.isFinite(sn);
    if (!Number.isFinite(age) || age < 0 || age > 20000) return{reason: 'Candidate descriptor expired'};
    if ((Number.isFinite(candidate.verifiedEdge) || Number.isFinite(candidate.verifiedSeq)) && !dates && !sequences) return{reason: 'Fresh playlist timeline no longer comparable'};
    if (dates && e < candidate.verifiedEdge || sequences && sn < candidate.verifiedSeq) return{reason: 'Media edge or sequence regressed'};
    const advanceAfter = Math.max(3000, Math.min(10000, (info.segments.at(-1)?.duration || 2) * 2000));
    if (age >= advanceAfter && !(dates && e > candidate.verifiedEdge || sequences && sn > candidate.verifiedSeq)) return{reason: 'Retained media window did not advance'};
    return{
      candidate: {
        ...candidate,
        verifiedAt: now,
        verifiedEdge: Number.isFinite(e) ? e : null,
        verifiedSeq: sn,
        cooldownReverified: true
      }
    };
  }

  async function reverifyCooldownCandidate(candidate, signal) {
    if (!candidate?.variant || typeof candidate.master !== 'string' || candidate.master.length > 65536 || signal?.aborted || activeRoute()) return{reason: 'Candidate no longer eligible'};
    try {
      const u = new URL(candidate.variant);
      if (u.protocol !== 'https:' || !isTwitchHost(u) || !/\.m3u8$/i.test(u.pathname)) return{reason: 'Candidate endpoint is not eligible'};
      const{list, plan} = readMaster(candidate.master, u.href, true);
      if (!list.length || !plan?.safe || list.some(b => b.url !== u.href || browserSupport(b) !== true) || !masterAvailable({url: u.href, masterPlan: plan})) return{reason: 'Candidate master or codec is not verified'};
      const text = await timed(u.href, {}, {
        type: candidate.type,
        channel: candidate.channel,
        tokenRef: candidate.tokenRef,
        signal,
        recovery: true
      });
      if (signal?.aborted || activeRoute()) return{reason: 'Candidate verification obsolete'};
      return cooldownWindow(candidate, text);
    } catch {
      return{reason: 'Fresh media request failed or expired'};
    }
  }
  if (routeState) routeState.reverifyCooldownCandidate = reverifyCooldownCandidate;

  async function getMaster(root, type, signal = null) {
    const recovery = !!signal;
    const query = 'query PlaybackAccessToken($login:String!,$playerType:String!,$platform:String!){streamPlaybackAccessToken(channelName:$login,params:{platform:$platform,playerBackend:"mediaplayer",playerType:$playerType}){value signature}}';
    const platform = type === 'autoplay' ? 'android' : 'web';
    const headers = {'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json'};
    let payload, token, method = 'direct';
    try {
      payload = JSON.parse(await timed('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers,
        body: JSON.stringify({query, variables: {login: root.channel, playerType: type, platform}})
      }, {type, channel: root.channel, signal, recovery}));
      token = payload.data?.streamPlaybackAccessToken;
      if (!token?.value || !token?.signature) {
        const denied = explicitGraphQLRejection(payload);
        if (denied) {
          recordRequestRejection('https://gql.twitch.tv/gql', 'token', {type, channel: root.channel}, denied, null, 'GraphQL');
          if (adaptiveRequestProtection) {
            tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
            diagnose(type, 'Token request: GraphQL ' + denied);
            return[];
          }
        }
        tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
        method = 'persisted';
        const persisted = {
          operationName: 'PlaybackAccessToken',
          variables: {
            isLive: true,
            login: root.channel,
            isVod: false,
            vodID: '',
            playerType: type,
            platform
          },
          extensions: {
            persistedQuery: {version: 1, sha256Hash: 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'}
          }
        };
        payload = JSON.parse(await timed('https://gql.twitch.tv/gql', {method: 'POST', headers, body: JSON.stringify(persisted)}, {type, channel: root.channel, signal, recovery}));
        token = payload.data?.streamPlaybackAccessToken;
        if (!token?.value || !token?.signature) {
          const denied = explicitGraphQLRejection(payload);
          if (denied) recordRequestRejection('https://gql.twitch.tv/gql', 'token', {type, channel: root.channel}, denied, null, 'GraphQL');
        }
      }
    } catch (e) {
      if (signal?.aborted) return[];
      tokenMetadata(null, type, platform, 'backup-access', root.channel, method);
      diagnose(type, 'Token request: ' + (/^(HTTP \d+|Timeout|Network\/CORS error)$/.test(e.message) || deferredRequest(e) ? e.message : 'Invalid JSON'));
      return[];
    }
    if (signal?.aborted) return[];
    const tokenRef = tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
    if (!token?.value || !token?.signature) {
      diagnose(type, payload?.errors ? 'Token API rejected query' : 'No playback token');
      return[];
    }
    const u = new URL(root.url);
    u.searchParams.set('token', token.value);
    u.searchParams.set('sig', token.signature);
    u.searchParams.set('player_type', type);
    u.searchParams.delete('parent_domains');
    u.searchParams.set('p', String(Math.floor(Math.random() * 1e6)));
    try {
      const raw = await timed(u.href, {}, {
        type,
        channel: root.channel,
        tokenRef,
        signal,
        recovery
      });
      if (signal?.aborted) return[];
      const{list, plan} = readMaster(raw, u.href, !!routeState);
      if (plan && list.length > 1) bump('masterReuse', list.length - 1);
      for (const item of list) {
        item.tokenRef = tokenRef;
        if (plan) item.masterPlan = plan;
      }
      if (plan) masterGroups.set(plan, list);
      await Promise.all(list.map(ensureBrowserSupport));
      if (signal?.aborted) return[];
      diagnose(type, list.length ? 'Master OK (' + list.length + ' variants)' : 'Master has no variants');
      stateDiagnostic({catalog: true, type, variants: list.slice(0, 12).map(variantLabel)}, root.channel);
      masterDiagnostics(type, root.channel, tokenRef, list);
      let expiry = 0;
      try {
        if (typeof token.value === 'string' && token.value.length <= 32768) {
          const c = JSON.parse(token.value), n = c?.expires ?? c?.exp ?? c?.expiration;
          if (typeof n === 'number' && Number.isFinite(n) && n > 0) expiry = n > 1e12 ? n : n * 1000;
        }
      } catch {}
      optionalMasterExpiry.set(list, expiry);
      return list;
    } catch (e) {
      if (signal?.aborted) return[];
      diagnose(type, 'Master request: ' + e.message);
      return[];
    }
  }
  const historyWindow = 8;

  function sourceHistory(root, type) {
    if (!root.sourceHistory) root.sourceHistory = new Map();
    if (!root.sourceHistory.has(type)) root.sourceHistory.set(type, []);
    return root.sourceHistory.get(type);
  }

  function sourceScore(root, type) {
    const history = sourceHistory(root, type);
    const clean = history.filter(Boolean).length;
    const priorClean = type === 'embed' ? 2 : 1, priorTotal = type === 'embed' ? 3 : 2;
    return(priorClean + clean) / (priorTotal + history.length);
  }

  function sourceOrder(root, names) {
    return[...names].sort((a, b) => sourceScore(root, b) - sourceScore(root, a) || Number(b === 'embed') - Number(a === 'embed'));
  }

  function retryState(root) {
    const now = Date.now();
    if (!root.retry || now - root.retry.at > 120000) root.retry = {
      at: now,
      streak: new Map(),
      last: new Map(),
      quick: new Map(),
      turn: 0
    };
    root.retry.at = now;
    return root.retry;
  }

  function clearRetry(root) {
    if (root) root.retry = null;
  }

  function penalty(root, type) {
    return Math.min(0.48, Math.max(0, (root.retry?.streak.get(type) || 0) - 1) * 0.16);
  }

  function retryScore(root, type) {
    return Math.max(0.02, sourceScore(root, type) - penalty(root, type));
  }

  function retryOrder(root, names) {
    retryState(root);
    return[...names].sort((a, b) => retryScore(root, b) - retryScore(root, a) || sourceScore(root, b) - sourceScore(root, a) || Number(b === 'embed') - Number(a === 'embed'));
  }

  function chooseQuick(root, ordered) {
    if (!ordered.length) return undefined;
    const state = retryState(root);
    const eligible = ordered.filter(type => types.includes(type));
    const candidates = (eligible.length ? eligible : ordered).slice();
    candidates.sort((a, b) => (state.quick.get(a) || 0) - (state.quick.get(b) || 0) || ordered.indexOf(a) - ordered.indexOf(b));
    const selected = candidates[0];
    state.quick.set(selected, ++state.turn);
    return selected;
  }

  function noteRetry(root, type, clean, kind, checked) {
    if (!root || ![...types, 'native-variants'].includes(type)) return;
    const state = retryState(root), old = state.streak.get(type) || 0;
    const prev = state.last.get(type), now = Date.now();
    const overlap = prev && now - prev.at < 1000 && kind !== 'route-loss';
    const streak = clean ? 0 : overlap ? old : Math.min(5, old + 1);
    state.streak.set(type, streak);
    if (!overlap || clean) state.last.set(type, {at: now, clean});
    report({
      sourceRetry: true,
      channel: root.channel,
      type,
      kind,
      checked,
      clean: !!clean,
      failureStreak: streak,
      baseScore: Math.round(sourceScore(root, type) * 100),
      penaltyPoints: Math.round(penalty(root, type) * 100),
      effectiveScore: Math.round(retryScore(root, type) * 100),
      result: clean ? 'Clean source verified' : 'No verified clean candidate'
    });
  }

  function learnSource(root, type, success) {
    const history = sourceHistory(root, type);
    if (!root.lastLearnAt) root.lastLearnAt = new Map();
    const now = Date.now(), previous = root.lastLearnAt.get(type);
    if (previous !== undefined && now - previous < 1500 && history.length) {
      if (!success || history.at(-1)) return;
      history[history.length - 1] = true;
    } else {
      history.push(!!success);
      if (history.length > historyWindow) history.shift();
      root.lastLearnAt.set(type, now);
    }
    report({
      sourceLearning: true,
      channel: root.channel,
      type,
      result: success ? 'Verified clean candidate' : 'No verified candidate',
      cleanRounds: history.filter(Boolean).length,
      totalRounds: history.length,
      score: Math.round(sourceScore(root, type) * 100)
    });
  }

  function warm(root, force = false) {
    if (root.pending || (!force && Date.now() - root.warmed < 20000)) {
      bump('warmReuse');
      return;
    }
    root.warmed = Date.now();
    root.pending = (freshOnly && routeState ? sourceOrder(root, types) : types).map(type => ({type, p: getMaster(root, type)}));
    const current = root.pending;
    Promise.allSettled(current.map(x => x.p)).then(() => {
      if (root.pending === current) root.pending = null;
    });
    root.candidates = current;
  }

  function prepareUpcoming(v, info) {
    if (!freshOnly || !routeState || info.hasContinuityMarkers || !Number.isFinite(info.upcomingStart)) return;
    const root = v.root, now = Date.now();
    if (!root) return;
    if (root.upcomingStart === info.upcomingStart || now - (root.upcomingAt ?? -Infinity) < 12000) return;
    root.upcomingStart = info.upcomingStart;
    root.upcomingAt = now;
    const reuse = !!root.pending || now - root.warmed < 3000;
    if (!reuse) warm(root, true);
    report({
      continuityPreparation: true,
      channel: root.channel,
      roll: info.roll,
      upcomingSeconds: Math.round(info.upcomingSeconds * 100) / 100,
      result: reuse ? 'Using recently warmed masters' : 'Refreshing backup masters',
      tokenRef: v.tokenRef,
      kind: v.kind || 'native'
    });
  }

  function register(channel, url, list, raw = null, requestUrl = null, masterPlan = null) {
    const work = beginWork();
    try {
      const existing = roots.get(channel);
      const root = existing || {
        channel,
        url,
        warmed: 0,
        pending: null,
        candidates: null
      };
      root.url = url;
      root.lastSeen = Date.now();
      newestRoot = root;
      roots.set(channel, root);
      if (raw && routeState) {
        const u = new URL(url),
          requestedRoot = requestUrl ? new URL(requestUrl) : u,
          req = /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(requestedRoot.hostname) && /\/channel\/hls\//i.test(requestedRoot.pathname) ? requestedRoot : u,
          tokenRef = tokenMetadata({
          value: req.searchParams.get('token') || u.searchParams.get('token'),
          signature: req.searchParams.get('sig') || u.searchParams.get('sig')
        }, req.searchParams.get('player_type') || u.searchParams.get('player_type') || 'native', req.searchParams.get('platform') || u.searchParams.get('platform') || 'web', 'native-master', channel);
        const plan = masterPlan || (list.length ? indexMaster(normalizedMaster(raw, url)) : null);
        if (plan && list.length > 1) bump('masterReuse', list.length - 1);
        for (const item of list) {
          item.tokenRef = tokenRef;
          item.masterPlan = plan;
        }
        if (plan) masterGroups.set(plan, list);
        root.nativeCandidates = list;
        masterDiagnostics('native-variants', channel, tokenRef, list);
      }
      root.currentVariantKeys = new Set(list.map(v => key(v.url)));
      for (const v of list) variants.set(key(v.url), {...v, root, lastSeen: Date.now()});
      cachePeaks();
      pruneCaches();
      return root;
    } finally {
      endWork(work);
    }
  }

  function raceBudget(p, ms) {
    let timer;
    return Promise.race([p, new Promise(resolve => {
      timer = setTimeout(() => resolve({timedOut: true}), ms);
    })]).finally(() => clearTimeout(timer));
  }

  function valid(s, original, last) {
    return!rejection(s, original, last);
  }
  const variantId = (b, type = b.type) => [type, b.resolution, b.codecs, b.fps].join('|');
  let lossSearchBurst = null;

  function useLossSearchBurst(channel, now) {
    const recovery = routeState?.recoverySearch;
    if (!recovery || recovery.channel !== channel || now >= recovery.until || now < recovery.at) return false;
    if (lossSearchBurst?.id !== recovery.id) lossSearchBurst = {id: recovery.id, count: 0};
    if (lossSearchBurst.count >= 3) return false;
    lossSearchBurst.count++;
    bump('lossPrioritySweeps');
    return true;
  }

  async function discover(v, s, st, idleJob = null) {
    const epoch = st.epoch;
    if (st.backup) {
      const candidate = st.backup;
      try {
        const x = await timed(candidate.url);
        if (st.epoch !== epoch) return null;
        const reason = rejection(x, s, st.last);
        if (!reason) return{x, v: candidate};
        st.failure = reason;
        diagnose(candidate.type || 'cached', reason);
      } catch (e) {
        if (st.epoch !== epoch) return null;
        st.failure = 'Media request: ' + e.message;
        diagnose(candidate.type || 'cached', st.failure);
      }
      if (st.epoch !== epoch) return null;
      st.backup = null;
      if (st.using) return null;
    }
    if (Date.now() < st.next) return null;
    const adaptive = freshOnly && !!routeState;
    const round = st.attempts++, began = Date.now();
    const lossPriority = adaptive && useLossSearchBurst(v.root.channel, began);
    const quick = adaptive && !idleJob && !lossPriority && round > 0 && began - (st.lastFullAt ?? -Infinity) < 6000;
    if (!quick) st.lastFullAt = began;
    const interval = adaptive ? 2000 : sweepInterval;
    st.next = began + interval;
    report({
      sweepStarted: 1,
      channel: v.root.channel,
      kind: quick ? 'preferred' : 'full',
      intervalMs: interval,
      lossPriority
    });
    warm(v.root, round > 0 && Date.now() - v.root.warmed >= masterRefreshInterval);
    let pools = [...(v.root.candidates || [])];
    if (freshOnly && routeState && v.root.nativeCandidates) {
      const other = v.root.nativeCandidates.filter(b => key(b.url) !== key(v.url) && masterAvailable(b));
      if (other.length) {
        pools.push({
          type: 'native-variants',
          p: Promise.all(other.map(async b => {
            await ensureBrowserSupport(b);
            return b;
          }))
        });
        stateDiagnostic({catalog: true, type: 'native-variants', variants: other.map(variantLabel)}, v.root.channel);
      }
    }
    if (adaptive) {
      const order = retryOrder(v.root, pools.map(pool => pool.type));
      pools.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
      const selected = quick ? chooseQuick(v.root, order) : order[0];
      report({
        sourcePriority: true,
        channel: v.root.channel,
        kind: quick ? 'preferred' : 'full',
        type: selected,
        order: order.join(' > '),
        variants: order.map(type => type + ': ' + Math.round(retryScore(v.root, type) * 100) + '% effective; ' + Math.round(sourceScore(v.root, type) * 100) + '% long-term; penalty ' + Math.round(penalty(v.root, type) * 100))
      });
      if (quick) pools = pools.filter(p => p.type === selected);
    }
    const eligible = (b, type) => Date.now() >= (st.avoid.get(variantId(b, type)) || 0);
    let best = null, delayed = null, stop = false, giveFirst;
    const searchController = new AbortController();
    st.searchController = searchController;
    let checked = 0, total = 0, continuityFound = 0, failures = 0;
    const originalInfo = inspect(s, v.url);
    const first = new Promise(resolve => {
      giveFirst = resolve;
    });
    const roundEvidence = new Map(), cleanAlternatives = [];
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    function outcome(type, b, message) {
      if (st.epoch !== epoch) return;
      report({
        probeResult: true,
        type,
        label: variantLabel(b),
        outcome: message,
        tokenRef: b.tokenRef,
        ...endpointInfo(b.url)
      });
      diagnose(type, b.resolution + ': ' + message);
    }
    function rank(a, b) {
      return Number(a.v.lower) - Number(b.v.lower) || height(b.v) - height(a.v) || Number(b.v.fps || 0) - Number(a.v.fps || 0) || (adaptive ? sourceScore(v.root, b.v.type) - sourceScore(v.root, a.v.type) : 0) || b.v.bandwidth - a.v.bandwidth;
    }
    async function probe(type, b, lower) {
      if (stop || st.epoch !== epoch) return;
      outcome(type, b, 'Checking media');
      report({probeStarted: 1});
      const evidence = roundEvidence.get(type);
      let x;
      try {
        x = await timed(b.url, {}, {
          type,
          channel: v.root.channel,
          tokenRef: b.tokenRef,
          coalesce: true,
          signal: searchController.signal
        });
      } catch (e) {
        if (stop || st.epoch !== epoch || searchController.signal.aborted) return;
        if (deferredRequest(e)) {
          outcome(type, b, e.message);
          return;
        }
        checked++;
        if (evidence) evidence.finished++;
        failures++;
        outcome(type, b, 'Media request: ' + e.message);
        return;
      }
      if (stop || st.epoch !== epoch || searchController.signal.aborted) return;
      checked++;
      if (evidence) evidence.finished++;
      const candidateInfo = inspect(x, b.url);
      if (routeState) samplePlaylist('candidate', x, b.url, candidateInfo, {channel: v.root.channel, type, label: variantLabel(b), tokenRef: b.tokenRef}, s, originalInfo);
      const aligned = alignment(x, s, st.last, candidateInfo, originalInfo, freshOnly);
      if (aligned.reason || freshOnly) {
        if (aligned.reason?.startsWith('Continuity markers also present')) continuityFound++;
        if (routeState && masterAvailable(b) && browserSupport(b) === true && cleanIndependent(x, b.url, candidateInfo) && (!idleJob || !(Number.isFinite(candidateInfo.upcomingSeconds) && candidateInfo.upcomingSeconds <= 2))) {
          if (evidence) evidence.clean = true;
          const header = playlistHeader(x, candidateInfo);
          const item = {
            x,
            v: {...b, type, lower},
            at: Date.now(),
            mode: 'independent',
            freshness: edge(x, b.url, candidateInfo),
            sequence: header.hasSeq ? header.seq : null
          };
          if (!stop) cleanAlternatives.push(item);
          const freshness = o => Number.isFinite(o.freshness) ? o.freshness : -Infinity;
          if (!delayed || freshness(item) > freshness(delayed) || freshness(item) === freshness(delayed) && rank(item, delayed) < 0) delayed = item;
          outcome(type, b, 'Clean independent source; ' + (aligned.reason || 'aligned, fresh player required'));
          giveFirst(item);
        } else {
          if (!aligned.reason?.startsWith('Continuity markers also present')) failures++;
          outcome(type, b, aligned.reason || 'Fresh player source unavailable or not verified');
        }
        return;
      }
      outcome(type, b, aligned.mode === 'overlap' ? 'Verified overlapping window (' + aligned.count + ' segments)' : 'Verified clean and aligned');
      if (stop) return;
      const result = {x, v: {...b, type, lower}, at: Date.now(), mode: aligned.mode};
      if (!best || rank(result, best) < 0) best = result;
      giveFirst(result);
    }
    const jobs = pools.map(async({type, p}, index) => {
      const list = adaptive && index > 0 ? (await Promise.all([p, wait(Math.min(180, 90 + 30 * (index - 1)))]))[0] : await p;
      if (!list.length || stop || st.epoch !== epoch) return;
      const exactCodec = x => canonicalCodecs(x.codecs) === canonicalCodecs(v.codecs) ? 0 : 1;
      const exact = list.filter(x => eligible(x, type) && compatible(v, x)).sort((a, b) => exactCodec(a) - exactCodec(b) || Math.abs(a.bandwidth - v.bandwidth) - Math.abs(b.bandwidth - v.bandwidth));
      const lower = list.filter(x => eligible(x, type) && lowerCompatible(v, x)).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0) || b.bandwidth - a.bandwidth);
      const ordered = new Map();
      const add = (b, isLower) => {
        if (b && !ordered.has(b.url)) ordered.set(b.url, {b, lower: isLower});
      };
      add(exact[0], false);
      add(lower.at(-1), true);
      for (const b of exact) add(b, false);
      for (const b of lower) add(b, true);
      const queue = quick ? [...ordered.values()].slice(0, 2) : [...ordered.values()];
      total += queue.length;
      if (adaptive) roundEvidence.set(type, {total: queue.length, finished: 0, clean: false});
      if (routeState) for (const b of list) if (!ordered.has(b.url)) report({
        probeResult: true,
        type,
        label: variantLabel(b),
        tokenRef: b.tokenRef,
        ...endpointInfo(b.url),
        outcome: !eligible(b, type) ? 'Temporary cooldown' : browserSupport(b) === false ? 'MSE unsupported' : height(b) < minFallbackHeight ? 'Below quality minimum' : height(b) > height(v) ? 'Above current resolution' : !codecCompatible(v, b) ? 'Different codec configuration' : 'Not eligible for current quality/frame rate'
      });
      if (!queue.length) diagnose(type, 'No eligible codec-compatible variant; available: ' + [...new Set(list.map(x => (height(x) || '?') + 'p'))].join(', '));
      for (let i = 0; i < queue.length; i += parallelPerSource) {
        if (stop || st.epoch !== epoch) return;
        await Promise.allSettled(queue.slice(i, i + parallelPerSource).map(({b, lower}) => probe(type, b, lower)));
      }
    });
    const done = Promise.allSettled(jobs);
    await Promise.race([first, done]);
    if (best?.v.lower || !best && delayed) {
      await Promise.race([done, wait(300)]);
    }
    stop = true;
    searchController.abort();
    if (st.searchController === searchController) st.searchController = null;
    if (st.epoch === epoch && adaptive) {
      for (const[type, e]of roundEvidence) {
        if (e.clean || !quick && e.total > 0 && e.finished >= e.total) learnSource(v.root, type, e.clean);
        if (e.clean || e.total > 0 && e.finished >= e.total) noteRetry(v.root, type, e.clean, quick ? 'preferred' : 'full', e.finished);
      }
    }
    if (st.epoch === epoch) {
      st.next = Math.max(st.next, Date.now() + interval);
      report({
        sweepFinished: true,
        channel: v.root.channel,
        kind: quick ? 'preferred' : 'full',
        intervalMs: interval,
        lossPriority,
        checked,
        total,
        continuityFound,
        failures,
        selected: best ? 'Aligned' : delayed ? 'Independent' : 'None'
      });
    }
    if (best && st.epoch === epoch) {
      diagnose(best.v.type, 'Selected ' + variantLabel(best.v));
      outcome(best.v.type, best.v, best.mode === 'overlap' ? 'Selected overlapping window' : 'Selected clean and aligned');
      return best;
    }
    if (delayed && st.epoch === epoch && !backgroundSuppressNative(v.root.channel)) {
      const standbys = standbyList(cleanAlternatives, delayed);
      report({
        routeCandidate: true,
        ...(idleJob ? {idleSearchId: idleJob.id} : {}),
        channel: v.root.channel,
        variant: delayed.v.url,
        master: materializeMaster(delayed.v),
        renditionChoices: sourceGroup(delayed.v),
        verifiedAt: delayed.at,
        verifiedEdge: Number.isFinite(delayed.freshness) ? delayed.freshness : null,
        verifiedSeq: delayed.sequence,
        candidateHeight: height(delayed.v),
        candidateFps: Number(delayed.v.fps) || 0,
        nativeHeight: height(v),
        nativeUrl: v.url,
        nativeOriginal: nativeDescriptor(v),
        nativeOriginalVariants: sourceGroup(v),
        standbys,
        count: standbys.length,
        label: variantLabel(delayed.v),
        type: delayed.v.type,
        tokenRef: delayed.v.tokenRef,
        ...endpointInfo(delayed.v.url),
        \u0070\u0072\u0065Roll: originalInfo.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c'
      });
      return{routeCandidateFound: true};
    }
    return null;
  }
  let idleSearch = null;

  function cancelIdleSearch(id = null) {
    if (!idleSearch || id !== null && idleSearch.job.id !== id) return;
    const old = idleSearch;
    idleSearch = null;
    old.controller.abort();
    if (old.st) {
      old.st.epoch++;
      old.st.searchController?.abort();
      old.st.searchController = null;
      if (old.st.busy === old.task) old.st.busy = null;
    }
  }

  async function runIdleSearch(job) {
    const v = variants.get(newestVariant), st = sessions.get(newestVariant), now = Date.now();
    const finish = (result) => report({idleSearchResult: true, id: job?.id, channel: job?.channel, result});
    if (job?.routeId != null) {
      const originalRoute = activeRoute(), route = originalRoute && renditionView(originalRoute);
      if (!freshOnly || !routeState || !Number.isInteger(job.id) || !route || route.id !== job.routeId || route.channel !== job.channel || routeBound !== route.id || !route.playing || route.recovering || route.backgroundHeld || route.backgroundPass || route.stagnant || idleSearch || monitorBusy || standbyBusy === route.id || now - lastRoutedRequestAt < 7000 || now - lastRoutedRequestAt > 120000) {
        finish('Not eligible; routed player requests take priority');
        return;
      }
      const controller = new AbortController(), entry = {job, controller, st: null};
      idleSearch = entry;
      const current = () => idleSearch === entry && !controller.signal.aborted && routeState.current?.id === route.id;
      let result = 'Fresh routed request failed';
      try {
        const x = await timed(route.variant, {}, {
          channel: job.channel,
          type: 'routed-idle',
          tokenRef: route.tokenRef,
          signal: controller.signal,
          recovery: true
        });
        if (!current()) return;
        const info = inspect(x, route.variant);
        samplePlaylist('routed-idle', x, route.variant, info, {channel: job.channel, id: route.id, tokenRef: route.tokenRef, ...endpointInfo(route.variant)});
        if (cleanIndependent(x, route.variant, info) && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2)) {
          result = 'Routed source still verified; player startup stalled';
        } else if (info.hasContinuityMarkers) {
          result = 'Routed source gained Continuity markers';
        } else result = 'Routed source invalid or marker imminent; await player evidence';
      } catch {} finally {
        if (current()) {
          idleSearch = null;
          finish(result);
        }
      }
      return;
    }
    if (!freshOnly || !routeState || !job || !Number.isInteger(job.id) || backgroundSuppressNative(job.channel) || activeRoute() || idleSearch || !v || !st || v.root.channel !== job.channel || roots.get(job.channel) !== v.root || now - (st.lastNativeAt ?? 0) < 7000 || now - (st.lastNativeAt ?? 0) > 120000 || st.busy || st.using || st.losses >= maxLosses || now < st.coolUntil || now < st.next) {
      finish('Not eligible; normal requests or search take priority');
      return;
    }
    const controller = new AbortController(), epoch = st.epoch, entry = {job, st, controller, task: null};
    idleSearch = entry;
    const current = () => idleSearch === entry && !controller.signal.aborted && st.epoch === epoch && !activeRoute() && variants.get(newestVariant) === v && roots.get(job.channel) === v.root;
    entry.task = (async() => {
      let result = 'No verified replacement';
      try {
        const x = await timed(v.url, {}, {
          channel: job.channel,
          type: 'native-idle',
          tokenRef: v.tokenRef,
          signal: controller.signal,
          recovery: true
        });
        if (!current()) return;
        const info = inspect(x, v.url);
        samplePlaylist('native-idle', x, v.url, info, {channel: job.channel, tokenRef: v.tokenRef, ...endpointInfo(v.url)});
        if (cleanIndependent(x, v.url, info) && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2)) {
          const e = edge(x, v.url, info), h = playlistHeader(x, info), sn = h.hasSeq ? h.seq : null, old = st.idleNative;
          const forward = old?.url === v.url && Date.now() - old.at <= 20000 && (Number.isFinite(e) && Number.isFinite(old.e) ? e > old.e : Number.isFinite(sn) && Number.isFinite(old.sn) && sn > old.sn);
          st.idleNative = {url: v.url, e, sn, at: Date.now()};
          if (forward && masterAvailable(v)) await ensureBrowserSupport(v);
          if (forward && masterAvailable(v) && browserSupport(v) === true && current()) {
            const candidate = nativeChoice({variant: v, group: nativeGroup(v, v.root.nativeCandidates || [])}, e);
            report({
              routeCandidate: true,
              idleSearchId: job.id,
              channel: job.channel,
              ...candidate,
              nativePinned: true,
              nativeUrl: v.url,
              candidateHeight: height(v),
              candidateFps: Number(v.fps) || 0,
              verifiedAt: Date.now(),
              verifiedEdge: Number.isFinite(e) ? e : null,
              verifiedSeq: sn,
              \u0070\u0072\u0065Roll: false,
              standbys: []
            });
            result = 'Verified advancing native candidate';
          } else result = 'Clean native observed; awaiting advancing verification';
        } else if (info.hasContinuityMarkers) {
          st.idleNative = null;
          if (await discover(v, x, st, job)) result = 'Verified backup candidate';
        } else {
          st.idleNative = null;
          result = 'Native playlist invalid or marker imminent';
        }
      } catch {
        result = 'Fresh native request failed';
      } finally {
        if (current()) {
          idleSearch = null;
          if (st.busy === entry.task) st.busy = null;
          finish(result);
        }
      }
    })();
    st.busy = entry.task;
    return entry.task;
  }
  if (routeState) {
    routeState.runIdleSearch = runIdleSearch;
    routeState.cancelIdleSearch = cancelIdleSearch;
  }
  scope.fetch = async function(input, init) {
    let requested = null;
    try {
      requested = new URL(typeof input === 'string' ? input : input.url || String(input), scope.location.href);
    } catch {}
    const requestTimeline = quietTimeline;
    let graphqlResponse = null;
    if (requested?.origin === 'https://gql.twitch.tv' && requested.pathname === '/gql' && !markedSegments.has(requested.href) && !deniedSegments.has(requested.href) && !requestTimeline?.entries.has(requested.href)) {
      const began = Date.now();
      try {
        graphqlResponse = await native(input, init);
      } catch (error) {
        auxiliaryFetchFailure('player-graphql', error, began, requested);
        throw error;
      }
      if (!graphqlResponse.redirected && (!graphqlResponse.url || graphqlResponse.url === requested.href) && !playbackMime(graphqlResponse)) {
        bump('graphqlFetchFastPaths');
        return graphqlResponse;
      }
    }
    let requestedBinding = null, requestedRendition = null, requestOrder = 0, mismatchedCatalogRequest = false;
    if (requested) {
      const current = routeState?.current;
      if (current && routeBound === current.id && /\.m3u8$/i.test(requested.pathname)) {
        requestedRendition = mediaEntry(current, requested.href);
        if (requestedRendition) {
          requestedBinding = catalogBinding;
          requestOrder = ++mediaSerial;
        } else if (catalogBinding?.id === current.id && catalogBinding.entries.size > 1 && catalogBinding.paths.has(key(requested.href))) {
          requestedBinding = catalogBinding;
          mismatchedCatalogRequest = true;
        }
      }
      if (current && routeBound === current.id && (requestedRendition || (!catalogBinding || catalogBinding.entries.size <= 1) && key(requested.href) === key(current.variant))) {
        lastRoutedRequestAt = Date.now();
        if (idleSearch?.job.routeId === current.id) cancelIdleSearch();
      }
      if (idleSearch && variants.get(key(requested.href))?.root.channel === idleSearch.job.channel) cancelIdleSearch();
    }
    if (blockContinuityEndpoint) {
      if (requested && /^(?:https?):$/.test(requested.protocol) && requested.hostname.toLowerCase() === '\x65\x64\x67\x65\x2e\x61\x64\x73\x2e\x74\x77\x69\x74\x63\x68\x2e\x74\x76') {
        report({continuityEndpointBlocked: 1});
        return new Response(null, {status: 200, statusText: 'OK'});
      }
    }
    if (strict) {
      try {
        const address = requested?.href;
        const stamp = deniedSegments.get(address);
        if (stamp && Date.now() - stamp < 90000) {
          report({strictDenied: 1});
          return new Response(null, {status: 410, statusText: 'Marked segment blocked'});
        }
        if (stamp) deniedSegments.delete(address);
      } catch {}
    }
    const twitch = isTwitchHost(requested);
    const path = twitch ? requested.pathname : '';
    const isPlaylist = twitch && /\.m3u8$/i.test(path), mediaRequest = twitch && /\.(?:ts|m4s|mp4|aac|m4a|cmfv|cmfa)$/i.test(path);
    const markTime = twitch ? markedSegments.get(requested.href) : null;
    const markedRequest = !!markTime && Date.now() - markTime < 180000;
    const requestStarted = Date.now();
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    const quietMediaRequest = graphqlResponse ? null : quietRequest(requested?.href, markedRequest, mediaRequest, method);
    let r,
      playbackTracked = isPlaylist || mediaRequest || markedRequest || twitch && playbackPath(path),
      playbackSize = null,
      playbackEstimated = false;
    try {
      r = graphqlResponse ?? await native(input, init);
    } catch (e) {
      quietDelivery(quietMediaRequest, false);
      if (playbackTracked) traffic('playback', null);
      if (isPlaylist) requestDiagnostic('player-playlist', e?.name === 'AbortError' ? 'Aborted' : 'Network error', requestStarted, requested?.href);
      else if (!markedRequest && !mediaRequest) auxiliaryFetchFailure(playbackTracked ? 'player-media-other' : 'player-auxiliary', e, requestStarted, requested);
      if (markedRequest || mediaRequest) report({
        segmentDelivery: true,
        kind: markedRequest ? 'marked-continuity' : 'media-failure',
        result: e?.name === 'AbortError' ? 'Aborted' : 'Network error',
        ms: Date.now() - requestStarted,
        ...endpointInfo(requested.href)
      });
      throw e;
    }
    if (r.ok && method !== 'HEAD' && method !== 'OPTIONS' && quietTimeline && !quietTimeline.invalid && quietTimeline.id === routeState?.current?.id) {
      const mime = (r.headers?.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const media = mediaRequest || markedRequest || ((twitch || (() => {
        try {
          return isTwitchHost(new URL(r.url));
        } catch {
          return false;
        }
      })()) && /^(?:audio|video)\//.test(mime));
      if (media && requestTimeline !== quietTimeline) invalidateQuietTimeline(quietTimeline, 'Unmapped media request: in-flight prior playback generation'); else if (media && !quietMediaRequest) invalidateQuietTimeline(quietTimeline, quietTimeline.entries.has(requested?.href) ? 'Unmapped media request: requested before timeline mapping' : unmappedMediaReason(quietTimeline, requested?.href));
    }
    quietDelivery(quietMediaRequest, r.ok);
    if (markedRequest || mediaRequest && !r.ok) report({
      segmentDelivery: true,
      kind: markedRequest ? 'marked-continuity' : 'media-failure',
      result: 'HTTP ' + r.status,
      ms: Date.now() - requestStarted,
      ...endpointInfo(requested.href)
    });
    if (isPlaylist) requestDiagnostic('player-playlist', 'HTTP ' + r.status, requestStarted, requested.href);
    try {
      const responseUrl = r.url, redirected = !!responseUrl && responseUrl !== requested?.href;
      const u = redirected ? new URL(responseUrl, scope.location.href) : requested;
      const responseTwitch = redirected ? isTwitchHost(u) : twitch;
      const responsePlaylist = redirected ? responseTwitch && /\.m3u8$/i.test(u.pathname) : isPlaylist;
      if (!playbackTracked && !responseTwitch) {
        bump('ordinaryFetchFastPaths');
        return r;
      }
      playbackTracked = playbackTracked || responseTwitch && (redirected && playbackPath(u.pathname) || playbackMime(r));
      if (playbackTracked) {
        playbackSize = declaredBodySize(r, method);
      }
      if (!r.ok || !responsePlaylist) return r;
      const s = await r.clone().text();
      if (playbackTracked && playbackSize === null) {
        playbackSize = utf8Bytes(s);
        playbackEstimated = true;
      }
      if (!s.startsWith('#EXTM3U')) return r;
      if (master(s)) {
        const channel = (u.pathname.match(/\/channel\/hls\/([^/]+)\.m3u8/i) || [])[1];
        if (channel) {
          cancelIdleSearch();
          const{list, plan} = readMaster(s, u.href, !!routeState), root = register(channel, u.href, list, s, requested?.href, plan);
          const route = activeRoute();
          if (route && route.channel === channel.toLowerCase()) {
            if (catalogBinding?.id === route.id && catalogBinding.recovering && !route.backgroundHeld) return new Response(null, {status: 409, statusText: 'Rendition recovery in progress'});
            const preferred = Math.max(route.nativeHeight || 0, root.highestObservedHeight || 0);
            const targetList = list.filter(masterAvailable);
            const selected = (targetList.length ? targetList : list).slice().sort((a, b) => Math.abs(height(a) - preferred) - Math.abs(height(b) - preferred))[0];
            if (selected) void ensureBrowserSupport(selected);
            routeNative = selected ? {...selected, root} : {url: route.nativeUrl};
            resetNativeReturnMonitoring();
            routeBound = route.id;
            backgroundPassId = null;
            nativePassChannel = null;
            catalogBinding = null;
            routedProgress?.probeController?.abort();
            routedProgress = null;
            lastRoutedRequestAt = 0;
            nativeMonitors = prepareNativeMonitors(route, selected, root);
            upgradeAt = Date.now();
            try {
              const x = await timed(route.variant, {}, {type: route.type, channel: route.channel, tokenRef: route.tokenRef});
              const freshEdge = route.qualitySwitch || route.qualityRestoring || route.staleSwitch || route.catalogFallback || route.directBackup ? edge(x, route.variant) : NaN;
              const imminent = route.staleSwitch || route.qualitySwitch || route.qualityRestoring || route.catalogFallback || route.directBackup ? inspect(x, route.variant).upcomingSeconds : undefined;
              const staleVerified = !route.staleSwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge && freshEdge >= route.staleBaselineEdge + 2000 && !(Number.isFinite(imminent) && imminent <= 2);
              const queuedVerified = !(route.cooldownReverified || route.idleSearchId) || !!cooldownWindow(route, x).candidate;
              const catalogFallbackVerified = !(route.catalogFallback || route.directBackup) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000 && !(Number.isFinite(imminent) && imminent <= 3) && (!route.directBackup || Math.abs(Date.now() - freshEdge) <= 12000);
              if (activeRoute()?.id === route.id && cleanIndependent(x, route.variant) && staleVerified && queuedVerified && catalogFallbackVerified && (!route.qualitySwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000) && (!(route.qualitySwitch || route.qualityRestoring) || !(Number.isFinite(imminent) && imminent <= 2)) && (!route.qualityRestoring || !Number.isFinite(route.checkedEdge) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000)) {
                const catalog = await verifiedCatalog(route, x);
                if (activeRoute()?.id !== route.id || routeBound !== route.id) return r;
                bindCatalog(route, catalog);
                routeEvent(route, 'master-routed');
                return playlistResponse(catalog.master, r);
              }
            } catch {}
            routeEvent(route, 'failed', {reason: 'Backup no longer verified at reset'});
          }
          for (const v of list) ensureBrowserSupport(v);
          warm(root);
          report('Master detected; warming backups');
        }
        return r;
      }
      const anchorRoute = activeRoute();
      if (requestedBinding && (requestedBinding !== catalogBinding || anchorRoute?.id !== requestedBinding.id)) return r;
      const member = requestedBinding ? requestedRendition : anchorRoute && routeBound === anchorRoute.id ? mediaEntry(anchorRoute, u.href) : null;
      if (mismatchedCatalogRequest && anchorRoute && requestedBinding === catalogBinding) {
        resumeNativeReturnMonitoring(anchorRoute, 'Rendition session mismatch');
        invalidateQuietTimeline(quietTimeline, 'Rendition session mismatch');
        const bad = [...catalogBinding.entries.values()].find(d => key(d.url) === key(requested.href));
        if (!anchorRoute.backgroundHeld) await recoverCatalogRendition(anchorRoute, catalogBinding, bad, 'Routed rendition request no longer matches verified session');
        return new Response(null, {status: 409, statusText: 'Unverified rendition session'});
      }
      if (anchorRoute && routeBound === anchorRoute.id && (member || (!catalogBinding || catalogBinding.entries.size <= 1) && key(u.href) === key(anchorRoute.variant))) {
        const route = renditionView(anchorRoute, member), info = inspect(s, u.href);
        tally(info);
        samplePlaylist(route.nativePinned ? 'verified-native' : 'independent', s, u.href, info, {
          channel: route.channel,
          id: route.id,
          label: route.label,
          type: route.type,
          tokenRef: route.tokenRef
        });
        const bg = backgroundEvidence(route.channel, route.id);
        if (route.backgroundHeld && catalogBinding?.id === route.id) catalogBinding.recovering = false;
        if (canPreserveMarked(anchorRoute, s, info)) {
          if (beginBackgroundPass(route, member, requestOrder, info)) {
            observeQuietPlaylist(route, s, info, u.href);
            probeAfterPiP(anchorRoute, member, info, edge(s, u.href, info), s);
          }
          return r;
        }
        if (catalogBinding?.id === route.id && catalogBinding.recovering) return new Response(null, {status: 409, statusText: 'Rendition recovery in progress'});
        if (standbyBusy === route.id && !standbyOptional || route.recovering) return r;
        if (cleanIndependent(s, u.href, info) && !(catalogBinding?.entries.size > 1 && Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 && !passEvidence(anchorRoute) && !route.backgroundHeld)) {
          if (!member || !requestOrder || catalogBinding?.serial <= requestOrder) endBackgroundPass(route);
          if (member && catalogBinding?.id === route.id) {
            const order = requestOrder || ++mediaSerial;
            if (order < catalogBinding.serial) return r;
            if (catalogBinding.entries.size > 1 && !catalogTransitionAligned(catalogBinding.last, member, s, info, Date.now())) {
              resumeNativeReturnMonitoring(route, 'Rendition alignment uncertain');
              invalidateQuietTimeline(quietTimeline, 'Rendition alignment uncertain');
              if (!anchorRoute.backgroundHeld) await recoverCatalogRendition(anchorRoute, catalogBinding, member, 'Routed rendition timeline no longer aligned');
              return new Response(null, {status: 409, statusText: 'Unverified rendition timeline'});
            }
            catalogBinding.serial = order;
            catalogBinding.last = {d: member, text: s, info, at: Date.now()};
            if (catalogBinding.active?.url !== member.url) {
              const previous = catalogBinding.active;
              catalogBinding.active = member;
              if (previous) {
                resumeNativeReturnMonitoring(route, 'Player requested a different rendition');
                routedProgress?.probeController?.abort();
                routedProgress = null;
                routeEvent(route, 'rendition-requested', {
                  qualityHeight: height(member),
                  currentHeight: height(previous),
                  fps: Number(member.fps) || 0,
                  reason: 'Player requested a different verified rendition'
                });
              } else routeEvent(route, 'rendition-requested', {qualityHeight: height(member), fps: Number(member.fps) || 0, reason: 'First requested verified rendition'});
            }
          }
          observeQuietPlaylist(route, s, info, u.href);
          if (route.nativePinned) clearRetry(roots.get(route.channel));
          prepareUpcoming({
            root: roots.get(route.channel),
            tokenRef: route.tokenRef,
            kind: route.nativePinned ? 'verified-native' : 'independent'
          }, info);
          const progress = observeRoutedProgress(route, s, info);
          if (progress.stagnant) {
            if (route.nativePinned && !route.backgroundHeld) void recoverStagnantNative(route, progress).catch (() => {}); else void checkNative(route, s, false, true);
          } else {
            routeEvent(route, 'playing');
            void checkNative(route, s);
          }
        } else {
          resumeNativeReturnMonitoring(route, 'Routed media no longer verified');
          if (quietTimeline?.id === route.id) invalidateQuietTimeline(quietTimeline, 'Routed media no longer verified');
          if (route.backgroundHeld && bg) {
            return new Response(null, {status: 409, statusText: 'Awaiting verified rendition'});
          }
          if (catalogBinding?.id === route.id && catalogBinding.entries.size > 1) {
            await recoverCatalogRendition(anchorRoute, catalogBinding, member, info.hasContinuityMarkers ? 'Exposed rendition gained Continuity markers' : 'Exposed rendition no longer verified', info);
            return new Response(null, {status: 409, statusText: 'Unverified rendition'});
          }
          if (routedProgress?.id === route.id) {
            routedProgress.probeController?.abort();
            routedProgress = null;
          }
          if (!route.nativePinned && info.hasContinuityMarkers) {
            noteRetry(roots.get(route.channel), route.type, false, 'route-loss', 1);
            if (await recoverStandby(route, info)) return r;
          }
          routeEvent(route, 'failed', {
            reason: info.hasContinuityMarkers ? (route.nativePinned ? 'Verified native gained Continuity markers' : 'Backup gained Continuity markers') : Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 ? 'Routed rendition marker imminent' : 'Routed playlist became invalid',
            \u0070\u0072\u0065Roll: info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined,
            roll: info.roll
          });
        }
        return r;
      }
      const v = variants.get(key(u.href));
      if (!v) {
        const info = inspect(s, u.href);
        samplePlaylist('unmapped', s, u.href, info);
        if (info.hasContinuityMarkers) report('Continuity event detected; variant unknown');
        return r;
      }
      cancelIdleSearch();
      const k = key(u.href);
      v.lastSeen = v.root.lastSeen = Date.now();
      newestRoot = v.root;
      newestVariant = k;
      let st = sessions.get(k);
      if (!st) {
        st = {
          last: 0,
          next: 0,
          backup: null,
          cached: null,
          busy: null,
          attempts: 0,
          seen: false,
          epoch: 0,
          using: false,
          active: null,
          losses: 0,
          coolUntil: 0,
          avoid: new Map(),
          failure: ''
        };
        sessions.set(k, st);
      }
      st.lastNativeAt = Date.now();
      st.idleNative = null;
      cachePeaks();
      pruneCaches();
      const first = !st.seen;
      st.seen = true;
      v.root.highestObservedHeight = Math.max(v.root.highestObservedHeight || 0, height(v));
      const inspection = inspect(s, u.href);
      tally(inspection);
      rememberActualMedia(inspection, null, v.root.channel, u.href);
      samplePlaylist('native', s, u.href, inspection, {channel: v.root.channel, label: variantLabel(v), tokenRef: v.tokenRef});
      prepareUpcoming(v, inspection);
      if (strict) for (const segment of inspection.segments) if (segment.url && !segment.marked) deniedSegments.delete(segment.url);
      if (!inspection.hasContinuityMarkers) {
        if (nativePassChannel === v.root.channel) nativePassChannel = null;
        if (routeState?.recoverySearch?.channel === v.root.channel) {
          lossSearchBurst = {id: routeState.recoverySearch.id, count: 3};
        }
        if (!activeRoute()) clearRetry(v.root);
        st.epoch++;
        st.searchController?.abort();
        st.searchController = null;
        st.backup = null;
        st.cached = null;
        st.last = seq(s, inspection);
        st.next = 0;
        st.attempts = 0;
        st.lastFullAt = -Infinity;
        st.using = false;
        st.active = null;
        st.losses = 0;
        st.coolUntil = 0;
        st.avoid.clear();
        st.failure = '';
        st.busy = null;
        nativePlaybackReport({status: 'Native playback', channel: v.root.channel, playback: 'clean'}, v.url);
        return r;
      }
      function nativeContinuity(message, reason = '', backgroundPass = nativePassChannel === v.root.channel) {
        st.last = Math.max(st.last, seq(s, inspection));
        if (st.using) {
          st.losses++;
          if (st.active) {
            st.avoid.set(variantId(st.active), Date.now() + failedVariantCooldown);
            const lossReason = 'Backup lost: ' + (reason || st.failure || 'No aligned playlist');
            diagnose(st.active.type, lossReason);
            report({probeResult: true, type: st.active.type, label: variantLabel(st.active), outcome: lossReason});
          }
          st.epoch++;
          st.searchController?.abort();
          st.searchController = null;
          st.busy = null;
          st.backup = null;
          st.cached = null;
          st.active = null;
          st.using = false;
          st.coolUntil = Date.now() + retryCooldown;
          st.next = st.coolUntil;
          st.failure = '';
          report({backupLoss: 1});
          message = st.losses >= maxLosses ? 'Quiet fallback: retry limit reached' : 'Backup lost; retry after 4s cooldown';
        }
        const gapped = strict ? gapPlaylist(inspection, u.href) : null;
        nativePlaybackReport({
          status: gapped ? 'Strict mode: marked segments skipped' : message,
          channel: v.root.channel,
          playback: 'native-continuity',
          backgroundPass,
          \u0070\u0072\u0065Roll: inspection.roll ? inspection.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : first
        });
        if (gapped) return new Response(gapped, {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
        return r;
      }
      if (backgroundSuppressNative(v.root.channel)) {
        if (st.busy) {
          st.epoch++;
          st.searchController?.abort();
          st.searchController = null;
          st.busy = null;
        }
        const p = freshPlaybackPolicy(v.root.channel, null), carry = !strict && !!(p && (p.preserve || p.pip && (p.pass || nativePassChannel === v.root.channel) && (p.moving || p.intentionalPause)));
        if (carry) nativePassChannel = v.root.channel;
        return nativeContinuity('Retaining current native player', '', carry);
      }
      if (nativePassChannel === v.root.channel) {
        const p = freshPlaybackPolicy(v.root.channel, null);
        if (!p || !p.moving && !p.intentionalPause) nativePassChannel = null; else if (p.intentionalPause) return nativeContinuity('Viewer paused; retaining current native player', '', true);
      }
      if (st.losses >= maxLosses) return nativeContinuity('Quiet fallback: retry limit reached');
      if (Date.now() < st.coolUntil) return nativeContinuity('Backup retry in ' + Math.ceil((st.coolUntil - Date.now()) / 1000) + 's');
      if (st.coolUntil) {
        st.coolUntil = 0;
        st.next = 0;
        st.failure = '';
        warm(v.root, true);
        report({retrySearch: 1});
      }
      stateDiagnostic({sourceCodec: true, channel: v.root.channel, label: variantLabel(v)}, v.root.channel);
      const searchStatus = (inspection.roll || (first ? '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : 'Continuity event')) + ' detected; checking backups';
      if (!st.using) nativePlaybackReport({
        status: searchStatus,
        channel: v.root.channel,
        playback: 'native-continuity',
        \u0070\u0072\u0065Roll: inspection.roll ? inspection.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : first
      }); else report(searchStatus);
      if (!st.busy) {
        const epoch = st.epoch;
        const task = discover(v, s, st).then(result => {
          if (result && st.epoch === epoch) {
            if (result.x) {
              st.backup = result.v;
              st.cached = {...result, at: Date.now()};
            }
            return result;
          }
          return null;
        }).catch (() => null);
        st.busy = task;
        task.finally(() => {
          if (st.busy === task) st.busy = null;
        });
      }
      const requestEpoch = st.epoch;
      const cached = st.cached;
      const result = cached && !cached.used && Date.now() - cached.at < 2000 && valid(cached.x, s, st.last) ? cached : await raceBudget(st.busy, first ? startupBudget : st.using ? 1950 : normalBudget);
      if (st.epoch !== requestEpoch) return r;
      const aligned = result?.x ? alignment(result.x, s, st.last) : null;
      if (!freshOnly && aligned?.text) {
        const replacement = new Response(normalize(aligned.text, result.v.url), {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
        const reacquired = !st.using && st.losses > 0;
        st.last = seq(aligned.text);
        st.using = true;
        st.backup = result.v;
        st.active = result.v;
        if (reacquired) report({backupReacquired: 1});
        if (st.cached?.x === result.x) st.cached.used = true;
        if (aligned.mode === 'overlap') report({overlapReplacement: 1});
        nativePlaybackReport({
          playback: 'backup',
          status: result.v.lower ? 'Quality fallback active: ' + result.v.resolution : 'Compatible backup active',
          channel: v.root.channel,
          replaced: true,
          \u0070\u0072\u0065Roll: first
        });
        return replacement;
      }
      return nativeContinuity(result?.routeCandidateFound ? 'Verified backup candidate found; evaluating switch' : result?.timedOut ? 'Backup search still in progress; quiet fallback' : 'No verified backup; native Continuity fallback', result?.timedOut ? 'Playlist fetch exceeded wait budget' : st.failure || 'Timeline or marker check failed');
    } catch {
      report({engineError: true, kind: 'playlist-processing'});
      return r;
    } finally {
      if (playbackTracked) traffic('playback', playbackSize, playbackEstimated);
    }
  };
}
let status = 'Waiting for HLS', intercepted = 0, stalls = 0, total = 0, start = 0;
let replaced = 0, interceptedEvents = 0;
const diagnostic = new Map();
const catalogs = new Map();
const probeResults = new Map();
let probeCount = 0, overlapReplacements = 0, sweeps = 0, lastSweep = 'Waiting';
let sweepChannel = '';
let sourceCodecLabel = 'Waiting for playlist';
const recentEvents = new Map();
const playbackState = new Map();

function createConfigurableOptions(storage) {
  const key = 'twitch-continuity-options-v1';
  const defaults = Object.freeze({
    minFallbackHeight: 144,
    independentBackup: true,
    quietFallback: true,
    blockEndpoint: true,
    strictSegments: false,
    autoRecovery: true,
    adaptiveRequestProtection: true,
    loggingMode: 'adaptive'
  });
  const heights = [0, 144, 160, 360, 480, 720], modes = ['minimal', 'adaptive', 'verbose'];
  const valid = (name, value) => Object.hasOwn(defaults, name) && (name === 'minFallbackHeight' ? heights.includes(value) : name === 'loggingMode' ? modes.includes(value) : typeof value === 'boolean');
  let saved = {...defaults};
  try {
    const data = JSON.parse(storage?.getItem(key) || 'null');
    if (data && typeof data === 'object') for (const name of Object.keys(defaults)) if (valid(name, data[name])) saved[name] = data[name];
  } catch {}
  const active = Object.freeze({...saved});
  function persist(next) {
    try {
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(key, JSON.stringify(next));
      saved = next;
      return true;
    } catch {
      return false;
    }
  }
  return{
    defaults,
    active,
    get saved() {
      return{...saved};
    },
    get pending() {
      return Object.keys(defaults).some(name => name !== 'loggingMode' && saved[name] !== active[name]);
    },
    set(name, value) {
      return valid(name, value) && persist({...saved, [name]: value});
    },
    reset() {
      return persist({...defaults});
    }
  };
}
let configStorage = null;
try {
  configStorage = window.localStorage;
} catch {}
const configurableOptions = createConfigurableOptions(configStorage);
const QUIET_CONTINUITY_EVENTS = configurableOptions.active.quietFallback;
const STRICT_CONTINUITY_SEGMENTS = configurableOptions.active.strictSegments;
const BLOCK_CONTINUITY_ENDPOINT = configurableOptions.active.blockEndpoint;
let continuityEndpointRequests = 0;
let backupLosses = 0, retrySearches = 0, reacquiredBackups = 0;
const AUTO_RECOVERY = configurableOptions.active.autoRecovery;
const ADAPTIVE_REQUEST_PROTECTION = configurableOptions.active.adaptiveRequestProtection;
let markedSegmentsCount = 0, strictDenied = 0, recoveryAttempts = 0, lastRecoveryStatus = 'Ready';
const lastBackupAt = new Map();
const performanceTotals = {
  optionalUpgradeCalls: 0,
  optionalUpgradeNoRoot: 0,
  optionalUpgradeCadenceHeld: 0,
  routeConfirmationPublishes: 0,
  routeHeartbeatChecks: 0,
  routeHeartbeatEligible: 0,
  routeHeartbeatDetailRequired: 0,
  routeHeartbeatUnconfirmed: 0,
  routeHeartbeatTransition: 0,
  routeHeartbeatPolicyNotReady: 0,
  optionalUpgradeChecksConsidered: 0,
  optionalUpgradeHealthyChecks: 0,
  optionalUpgradeUrgentChecks: 0,
  optionalUpgradeUnconfirmedChecks: 0,
  optionalUpgradeUnhealthyChecks: 0,
  optionalUpgradeEdgeNotEligible: 0,
  optionalUpgradeVerificationRounds: 0,
  optionalUpgradeMasterReuseEligible: 0,
  optionalUpgradeMasterCatalogUnavailable: 0,
  optionalUpgradeMasterTokenUnavailable: 0,
  optionalUpgradeMasterStateChanged: 0,
  independentAlignmentChecks: 0,
  independentAlignmentRejected: 0,
  independentAlignmentNoTrimNeeded: 0,
  catalogFallbackVerified: 0,
  catalogFallbackRejected: 0,
  catalogFallbackNotChecked: 0,
  catalogFallbackDeadline: 0,
  catalogFallbackDeferred: 0,
  catalogFallbackObsolete: 0,
  requestRateLimited: 0,
  requestUnauthorized: 0,
  requestForbidden: 0,
  requestCooldownsApplied: 0,
  requestProtectionDeferred: 0,
  requestRejectionLogsSkipped: 0,
  optionalUpgradeChecksSkipped: 0,
  optionalUpgradeMasterReuses: 0,
  optionalUpgradeMasterRefreshes: 0,
  compactRouteHeartbeats: 0,
  unusedPlaylistBuildsAvoided: 0,
  steadyNativeReportsSkipped: 0,
  videoLayoutChecksAvoided: 0,
  overlayRefreshesSkipped: 0,
  qualityControllerScans: 0,
  qualityControllerCacheHits: 0,
  qualityControllerCacheInvalidations: 0,
  qualityControllerFibersScanned: 0,
  qualityControllerObjectsScanned: 0,
  directBackupChecks: 0,
  directBackupVerified: 0,
  directBackupExhausted: 0,
  directBackupSwitches: 0,
  directBackupRouted: 0,
  nativeReturnMonitorThrottles: 0,
  nativeReturnMaintenanceChecks: 0,
  nativeReturnChecksSkipped: 0,
  nativeReturnMonitorResumes: 0,
  steadyRouteLogsSkipped: 0,
  steadyVideoLogsSkipped: 0,
  pausedWorkerDiagnosticsSkipped: 0,
  telemetryPolicyMessages: 0,
  backgroundPolicyMessages: 0,
  qualityRollbacksRendered: 0,
  optionalResetsDeferred: 0,
  playbackNudgeObsolete: 0,
  playbackNudgePending: 0,
  startupNudges: 0,
  idleSearches: 0,
  idleSearchCandidates: 0,
  idleSearchCancelled: 0,
  nativeReturnsDeferred: 0,
  monitorEventTicks: 0,
  routeBackgroundClockConfirmed: 0,
  routesRendered: 0,
  routeClockAdvanced: 0,
  routeRenderPending: 0,
  routeRenderFallbacks: 0,
  bufferedStalls: 0,
  bufferedStallsEnded: 0,
  playbackNudges: 0,
  playbackNudgeResolved: 0,
  playbackNudgeRejected: 0,
  lossPrioritySweeps: 0,
  cooldownCandidatesQueued: 0,
  cooldownCandidatesUpdated: 0,
  cooldownCandidatesCancelled: 0,
  cooldownRechecks: 0,
  cooldownVerified: 0,
  cooldownRejected: 0,
  cooldownSwitches: 0,
  cooldownRouted: 0,
  playlistStagnations: 0,
  playlistStagnationsRecovered: 0,
  stagnationSearches: 0,
  stagnationAlternativesVerified: 0,
  stagnationSwitches: 0,
  stagnationSwitchesSucceeded: 0,
  stagnationSwitchesRendered: 0,
  redundantDiagnosticsSkipped: 0,
  masterCombinedParses: 0,
  ordinaryFetchFastPaths: 0,
  graphqlFetchFastPaths: 0,
  monitorFastTicks: 0,
  monitorSteadyTicks: 0,
  engineLogSkipped: 0,
  masterIndexes: 0,
  masterOutputs: 0,
  masterOutputReuse: 0,
  renditionCacheHits: 0,
  headerCacheHits: 0,
  obsoleteRecoveryCancelled: 0,
  channelCacheHits: 0,
  workerBootstrapReuse: 0,
  videoSnapshotsBuilt: 0,
  videoSnapshotsAvoided: 0,
  overlayBodiesAvoided: 0,
  catalogBuilds: 0,
  catalogBuildsAvoided: 0,
  obsoleteRequestsCancelled: 0,
  playlistWorkUs: 0,
  loggingWorkUs: 0,
  monitorWorkUs: 0,
  overlayWorkUs: 0,
  workerMessages: 0,
  workerBatches: 0,
  workerEventsBatched: 0,
  workerImmediateMessages: 0,
  logSuppressed: 0,
  staticMetricReuse: 0,
  markerCleanupRuns: 0,
  styleWritesAvoided: 0,
  playlistParses: 0,
  playlistReuse: 0,
  masterNormalizations: 0,
  masterReuse: 0,
  codecCacheHits: 0,
  codecChecks: 0,
  codecShared: 0,
  networkRequests: 0,
  networkShared: 0,
  warmReuse: 0,
  rootsEvicted: 0,
  variantsEvicted: 0,
  sessionsEvicted: 0,
  peakParseCache: 0,
  peakCodecCache: 0,
  peakRoots: 0,
  peakVariants: 0,
  peakSessions: 0,
  monitorTicks: 0,
  videoScans: 0,
  videoCacheHits: 0,
  qualityReads: 0,
  overlayRenders: 0,
  overlayWrites: 0,
  pageStateEvictions: 0,
  engineWorkUs: 0,
  pageWorkUs: 0,
  playbackRequests: 0,
  playbackBytes: 0,
  playbackUnknown: 0,
  playbackEstimatedBytes: 0,
  playbackEstimatedCount: 0,
  continuityResponses: 0,
  continuityReceivedBytes: 0,
  continuitySentBytes: 0,
  continuityUnknown: 0,
  continuityEstimatedBytes: 0,
  continuityEstimatedCount: 0
};

function receivePerformance(event) {
  for (const[obj, peak]of[[event.counters, false], [event.peaks, true]]) {
    if (!obj || typeof obj !== 'object') continue;
    for (const[name, value]of Object.entries(obj)) {
      if (!Object.hasOwn(performanceTotals, name) || !Number.isSafeInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER || name.startsWith('peak') !== peak) continue;
      if (peak) performanceTotals[name] = Math.max(performanceTotals[name], value); else if (![
        'routeConfirmationPublishes',
        'steadyRouteLogsSkipped',
        'steadyVideoLogsSkipped',
        'telemetryPolicyMessages',
        'backgroundPolicyMessages',
        'startupNudges',
        'idleSearches',
        'idleSearchCandidates',
        'idleSearchCancelled',
        'nativeReturnsDeferred',
        'monitorEventTicks',
        'routeBackgroundClockConfirmed',
        'routesRendered',
        'routeClockAdvanced',
        'routeRenderPending',
        'routeRenderFallbacks',
        'bufferedStalls',
        'bufferedStallsEnded',
        'playbackNudges',
        'playbackNudgeResolved',
        'playbackNudgeRejected',
        'cooldownCandidatesQueued',
        'cooldownCandidatesUpdated',
        'cooldownCandidatesCancelled',
        'cooldownRechecks',
        'cooldownVerified',
        'cooldownRejected',
        'cooldownSwitches',
        'cooldownRouted',
        'stagnationSwitches',
        'stagnationSwitchesSucceeded',
        'stagnationSwitchesRendered',
        'monitorFastTicks',
        'monitorSteadyTicks',
        'monitorTicks',
        'videoScans',
        'videoCacheHits',
        'qualityReads',
        'overlayRenders',
        'overlayWrites',
        'pageStateEvictions',
        'pageWorkUs',
        'loggingWorkUs',
        'monitorWorkUs',
        'overlayWorkUs',
        'workerMessages',
        'workerBatches',
        'workerEventsBatched',
        'workerImmediateMessages',
        'logSuppressed',
        'styleWritesAvoided',
        'channelCacheHits',
        'workerBootstrapReuse',
        'videoSnapshotsBuilt',
        'videoSnapshotsAvoided',
        'overlayBodiesAvoided',
        'catalogBuilds',
        'catalogBuildsAvoided'
      ].includes(name)) performanceTotals[name] = Math.min(Number.MAX_SAFE_INTEGER, performanceTotals[name] + value);
    }
  }
}

function createWorkerCategoryCounter() {
  const counts = Object.create(null);
  function classify(e) {
    if (!e || typeof e !== 'object') return'other';
    if (e.performanceCounters) return'performance';
    if (e.quietTimeline) return'quietTimeline';
    if (e.routeEvent) return e.routeEvent === 'playing' ? 'routePlaying' : 'routeTransition';
    if (e.routeCandidate || e.nativeMonitor || e.standbyCheck || e.catalogFallbackCheck || e.idleSearchResult || e.continuityPreparation || e.backupLoss || e.backupReacquired || e.retrySearch) return'recovery';
    if (e.playback || e.status || e.engineError) return'playbackState';
    if (e.segmentDelivery || e.segmentCount || e.strictDenied || e.continuityEndpointBlocked || e.overlapReplacement) return'segments';
    if (e.requestMetric || e.requestProtectionDeferred) return'requests';
    if (e.playlistSample) return'playlists';
    if (e.probeResult || e.probeStarted || e.sweepStarted || e.sweepFinished || e.sourcePriority || e.sourceLearning || e.sourceRetry || e.diagnostic) return'search';
    if (e.catalog || e.masterMap || e.tokenMetadata || e.tokenFingerprint || e.sourceCodec) return'catalog';
    return'other';
  }
  return{
    record(event, batched = false) {
      const kind = classify(event), c = counts[kind] ??= {immediateEvents: 0, batchedEvents: 0};
      c[batched ? 'batchedEvents' : 'immediateEvents']++;
    },
    snapshot: () => Object.fromEntries(Object.entries(counts).map(([kind, c]) => [kind, {...c}]))
  };
}
const workerEventCategories = createWorkerCategoryCounter();
const performanceStartedAt = performance.now(), usageHistory = [{at: performanceStartedAt, work: 0, playback: 0, extra: 0}];

function usageSample(now = performance.now()) {
  return{
    at: now,
    work: performanceTotals.engineWorkUs + performanceTotals.pageWorkUs,
    playback: performanceTotals.playbackBytes,
    extra: performanceTotals.continuityReceivedBytes + performanceTotals.continuitySentBytes
  };
}

function recordPageWork(start) {
  const us = Math.round(Math.max(0, performance.now() - start) * 1000);
  if (Number.isSafeInteger(us)) performanceTotals.pageWorkUs += us;
}

function sampleUsage(now = performance.now()) {
  if (now - usageHistory.at(-1).at < 1000) return;
  usageHistory.push(usageSample(now));
  while (usageHistory.length > 2 && usageHistory[1].at <= now - 10000) usageHistory.shift();
  while (usageHistory.length > 16) usageHistory.shift();
}

function networkPayloadCoverage(total, unknown, estimated) {
  const responses = Math.max(0, total || 0);
  const unknownCount = Math.min(responses, Math.max(0, unknown || 0));
  const sizedCount = responses - unknownCount;
  const estimatedCount = Math.min(sizedCount, Math.max(0, estimated || 0));
  const percent = value => responses ? Math.round(value / responses * 10000) / 100 : null;
  return{
    responses,
    sizedCount,
    unknownCount,
    estimatedCount,
    knownNonEstimatedCount: sizedCount - estimatedCount,
    sizeAvailablePercent: percent(sizedCount),
    unknownPercent: percent(unknownCount),
    estimatedPercent: percent(estimatedCount)
  };
}

function performanceSnapshot(now = performance.now()) {
  const current = usageSample(now), old = usageHistory[0];
  const ms = Math.max(0, current.at - old.at), totalMs = Math.max(0, current.at - performanceStartedAt);
  const percent = (work, elapsed) => elapsed > 0 ? Math.round(Math.max(0, work) / (elapsed * 1000) * 10000) / 100 : null;
  const rate = (bytes, elapsed) => elapsed > 0 ? Math.round(Math.max(0, bytes) * 8 / (elapsed * 1000) * 100) / 100 : null;
  return{
    ...performanceTotals,
    workerEventCategories: workerEventCategories.snapshot(),
    trackedAdditionalBytes: current.extra,
    observedTotalBytes: current.playback + current.extra,
    networkCoverage: {
      playback: networkPayloadCoverage(performanceTotals.playbackRequests, performanceTotals.playbackUnknown, performanceTotals.playbackEstimatedCount),
      continuity: networkPayloadCoverage(performanceTotals.continuityResponses, performanceTotals.continuityUnknown, performanceTotals.continuityEstimatedCount),
      basis: 'Response-count coverage only, not byte coverage. Estimated sizes are included among sized responses.'
    },
    cpuEstimatedRecentPercent: percent(current.work - old.work, ms),
    cpuEstimatedAveragePercent: percent(current.work, totalMs),
    sampledWorkSeconds: Math.round(current.work / 10000) / 100,
    recentWindowSeconds: Math.round(ms / 100) / 10,
    elapsedSeconds: Math.round(totalMs / 1000),
    playbackObservedMbps: rate(current.playback - old.playback, ms),
    continuityObservedMbps: rate(current.extra - old.extra, ms),
    cpuBasis: 'Instrumented synchronous elapsed time, single-core equivalent; not actual process CPU.',
    networkBasis: 'Observed fetch payload sizes (known or decoded-text estimates). Unknown-size responses are excluded from byte totals; response-count coverage is not byte coverage. These totals cannot establish actual bandwidth overhead.'
  };
}

function createDebugLog(clock = () => Date.now(), limit = 4000, priorityLimit = 1000) {
  const fields = new Set('kind result ms status playback \u0070\u0072\u0065Roll type reason label outcome checked total continuityFound failures selected id seq segments marked hasContinuityMarkers roll discontinuity count from to event video present time frames dropped width height ready network paused seeking ended muted volume buffered ahead errorCode hidden shield route session channel code repeat elapsed stall age endpoint cdnHost cdnGroup tokenRef fingerprint platform method tokenPresent signed tokenFormat ttlSeconds continuityFlags claimPlayer claimPlatform firstPdt lastPdt windowSeconds markedSeconds edgeLagSeconds playlistAgeSeconds rangeCount explicitMarked cueMarked datedMarked ambiguousMarker unknownTimeline openCue segmentHosts targetDuration hasMap hasKey hasParts hasGap discontinuities markerKeys continuityMarkerTags cueTags score cleanRounds totalRounds order monitorRole upcomingSeconds quietCurrentSeconds quietTotalSeconds quietLastSeconds qualityHeight currentHeight intervalMs wave late clean failureStreak baseScore penaltyPoints effectiveScore observedFps expectedFps lossPriority pip context idleSearchId attemptId requestContext outcomeContext requestHidden requestPip routeId binding targetInPlayerCatalog shieldMode visualShieldApplied backgroundPass bound markedEnd tailEnd cleanDeliveredCount retryAfterMs backoffScope protectionEnabled'.split(' '));
  const credentialNames = '(?:proxy[-_ ]*authorization|authorization|set[-_ ]*cookie|cookie|(?:access|refresh|id|auth|oauth|playback|csrf|xsrf)[-_ ]*token|token|client[-_ ]*(?:secret|id|integrity)|(?:x[-_ ]*)?device[-_ ]*id|session[-_ ]*(?:id|token)|(?:x[-_ ]*)?api[-_ ]*key|signature|sig|password|passwd|secret|private[-_ ]*key|credentials?)';
  const credentialLabel = new RegExp('(?:^|[^a-z0-9_])' + credentialNames + '\\s*(?:["\\x27]\\s*)?[:=]', 'i');
  const credentialKey = new RegExp('^' + credentialNames + '$', 'i');
  const credentialScheme = /\b(?:OAuth|Bearer|Basic)(?:\s+|\+)[A-Za-z0-9._~+/%=-]{4,}/i;
  const credentialFormats = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-|live-|test-)?|(?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{35}\b/;
  const urlPattern = /(?:https?:\/\/|blob:|data:|wss?:\/\/)[^\s]+/gi;
  function cleanText(value, maxLength = 260) {
    let text = String(value);
    if (text.length > 16384) return'[redacted]';
    text = text.replace(urlPattern, '[redacted-url]');
    let probe = text;
    for (let pass = 0; pass < 2 && /%[0-9a-f]{2}|\\(?:u[0-9a-f]{4}|x[0-9a-f]{2}|["'])/i.test(probe); pass++) {
      const decoded = probe.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(["'])/g, '$1');
      if (decoded === probe) break;
      probe = decoded;
    }
    if (credentialLabel.test(probe) || credentialScheme.test(probe) || credentialFormats.test(probe)) return'[redacted]';
    if (probe !== text && (/(?:https?:\/\/|blob:|data:|wss?:\/\/)/i.test(probe) || /[A-Za-z0-9_+/%=.-]{40,}/.test(probe))) return'[redacted]';
    return text.replace(/[A-Za-z0-9_+/%=.-]{40,}/g, '[redacted]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength);
  }
  function exportReplacer(key, value) {
    if (credentialKey.test(key)) return'[redacted]';
    return typeof value === 'string' ? cleanText(value, Infinity) : value;
  }
  const scalar = value => typeof value === 'string' ? cleanText(value) : typeof value === 'boolean' ? value : typeof value === 'number' && Number.isFinite(value) ? value : null;
  function project(data) {
    const safe = {};
    if (!data || typeof data !== 'object') return safe;
    for (const key of fields) if (Object.hasOwn(data, key)) {
      if (key === 'channel' && !/^channel-\d+$/.test(data[key])) continue;
      const value = scalar(data[key]);
      if (value !== null) safe[key] = value;
    }
    if (Array.isArray(data.variants)) safe.variants = data.variants.slice(0, 24).filter(x => typeof x === 'string').map(value => cleanText(value));
    return safe;
  }
  function ring(capacity) {
    const items = new Array(Math.max(0, capacity));
    let head = 0, length = 0;
    return{
      get length() {
        return length;
      },
      at(i) {
        return i >= 0 && i < length ? items[(head + i) % items.length] : undefined;
      },
      push(value) {
        if (!items.length) return value;
        if (length < items.length) {
          items[(head + length++) % items.length] = value;
          return null;
        }
        const removed = items[head];
        items[head] = value;
        head = (head + 1) % items.length;
        return removed;
      },
      values() {
        return Array.from({length}, (_, i) => items[(head + i) % items.length]);
      },
      clear() {
        items.fill(undefined);
        head = length = 0;
      }
    };
  }
  const entries = ring(limit), priorityEntries = ring(priorityLimit);
  let recentDiscarded = 0, priorityDiscarded = 0, ordinal = 0;
  let retainedBytes = 0, entryWeights = new WeakMap();
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  function eventBytes(entry) {
    const text = JSON.stringify(entry, null, 2);
    let lines = 1, bytes = encoder ? encoder.encode(text).length : text.length;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10) lines++;
      if (!encoder && c > 127) {
        if (c >= 0xd800 && c <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
          bytes += 2;
          i++;
        } else bytes += c <= 0x7ff ? 1 : 2;
      }
    }
    return bytes + lines * 4 + 2;
  }
  function pushRetained(ring, entry) {
    let weight = entryWeights.get(entry);
    if (!weight) {
      weight = {refs: 0, bytes: eventBytes(entry)};
      entryWeights.set(entry, weight);
      retainedBytes += weight.bytes;
    }
    weight.refs++;
    const removed = ring.push(entry);
    if (!removed) return false;
    const old = entryWeights.get(removed);
    if (old && !--old.refs) {
      retainedBytes -= old.bytes;
      entryWeights.delete(removed);
    }
    return true;
  }
  const important = name => /^(?:session-start|worker-created|audio-restore-|route-(?!playing$)|background-recovery-|diagnostic-recording-|player-reset-|quiet-fallback-|quiet-tail-|shield-release-check|quality-capability-probe|quality-playlist-routed|quality-recovered|quality-rollback|native-quality-rendered|search-finished|continuity-preparation|standby-check|catalog-fallback-check|request-rejection|user-marked-issue|no-playback-progress|playback-progress-resumed|media-error|buffer-underflow-|buffered-stall-|recovery-|render-starvation-|stagnation-switch-|visibility|picture-in-picture-change|idle-search-|page-frozen|page-resumed|pagehide|log-export-request)/.test(name);
  const page = 1;
  const recent = new Map(), aliases = new Map();
  function alias(channel) {
    if (!channel) return undefined;
    if (!aliases.has(channel)) aliases.set(channel, 'channel-' + (aliases.size + 1));
    return aliases.get(channel);
  }
  let eventAt = null;
  function add(event, data = {}, source = 'page', dedupMs = 0) {
    const at = eventAt ?? clock(), safe = project(data), name = cleanText(event), origin = cleanText(source);
    if (dedupMs) {
      const key = origin + '|' + name + '|' + JSON.stringify(safe), prior = recent.get(key);
      if (prior !== undefined && at - prior < dedupMs) return;
      recent.set(key, at);
      if (recent.size > 512) recent.delete(recent.keys().next().value);
    }
    const priority = important(name), entry = {
      at,
      page,
      ordinal: ++ordinal,
      source: origin,
      event: name,
      data: safe,
      ...(priority ? {priority: true} : {})
    };
    if (pushRetained(entries, entry)) recentDiscarded++;
    if (priority && pushRetained(priorityEntries, entry)) priorityDiscarded++;
  }
  const projectedFields = 'endpoint cdnHost cdnGroup tokenRef fingerprint platform method tokenPresent signed tokenFormat ttlSeconds continuityFlags claimPlayer claimPlatform firstPdt lastPdt windowSeconds markedSeconds edgeLagSeconds playlistAgeSeconds rangeCount explicitMarked cueMarked datedMarked ambiguousMarker unknownTimeline openCue segmentHosts targetDuration hasMap hasKey hasParts hasGap discontinuities markerKeys continuityMarkerTags cueTags score cleanRounds totalRounds order count monitorRole upcomingSeconds qualityHeight currentHeight intervalMs wave late clean failureStreak baseScore penaltyPoints effectiveScore lossPriority idleSearchId code retryAfterMs backoffScope protectionEnabled'.split(' ');
  function record(e, source, at) {
    eventAt = Number.isFinite(at) ? at : null;
    try {
      recordEvent(e, source);
    } finally {
      eventAt = null;
    }
  }
  function recordEvent(e, source) {
    if (typeof e === 'string') {
      add('engine-status', {status: e}, source, 3000);
      return;
    }
    if (!e || typeof e !== 'object') return;
    const channel = alias(typeof e.channel === 'string' ? e.channel : '');
    const data = {
      channel,
      kind: e.kind,
      result: e.result,
      ms: e.ms,
      status: e.status,
      playback: e.playback,
      \u0070\u0072\u0065Roll: e.\u0070\u0072\u0065Roll,
      type: e.type,
      reason: e.reason,
      label: e.label,
      outcome: e.outcome,
      checked: e.checked,
      total: e.total,
      continuityFound: e.continuityFound,
      failures: e.failures,
      selected: e.selected,
      id: e.id,
      seq: e.seq,
      segments: e.segments,
      marked: e.marked,
      hasContinuityMarkers: e.hasContinuityMarkers,
      roll: e.roll,
      discontinuity: e.discontinuity
    };
    for (const k of projectedFields) if (e[k] !== undefined) data[k] = e[k];
    if (e.sourceRetry) add('source-retry', data, source); else if (e.standbyCheck) add('standby-check', data, source); else if (e.catalogFallbackCheck) add('catalog-fallback-check', data, source); else if (e.continuityPreparation) add('continuity-preparation', data, source); else if (e.nativeMonitor) add(e.qualityCheck ? 'quality-check' : 'native-monitor-check', data, source); else if (e.sourcePriority) add('source-priority', {...data, variants: e.variants}, source); else if (e.sourceLearning) add('source-learning', data, source); else if (e.tokenMetadata) add('token-metadata', data, source); else if (e.tokenFingerprint) add('token-fingerprint', data, source); else if (e.masterMap) add('master-map', {...data, variants: e.variants}, source); else if (e.segmentDelivery) add('segment-delivery', data, source); else if (e.routeCandidate) add('route-candidate', data, source); else if (e.routeEvent) add('route-' + e.routeEvent, {
      ...data,
      ...(e.routeEvent === 'catalog-ready' ? {variants: e.variants} : {}),
      label: e.candidate?.label || e.label,
      type: e.candidate?.type || e.type,
      tokenRef: e.candidate?.tokenRef || e.tokenRef
    }, source, e.routeEvent === 'playing' ? 3000 : e.routeEvent === 'background-pass' ? 5000 : 0); else if (e.requestRejection) add('request-rejection', data, source); else if (e.requestProtectionDeferred) add('request-protection-deferred', data, source); else if (e.requestMetric) add('request', data, source); else if (e.playlistSample) add('playlist', data, source, 1000); else if (e.engineError) add('engine-error', data, source); else if (e.sweepStarted) add('search-start', data, source); else if (e.sweepFinished) add('search-finished', data, source); else if (e.probeResult) add('probe-result', data, source); else if (e.catalog) add('codec-catalog', {...data, variants: e.variants}, source); else if (e.diagnostic) add('backup-diagnostic', data, source, 3000); else if (e.sourceCodec) add('source-codec', data, source, 3000); else if (e.status) add(e.replaced ? 'playlist-replacement' : 'playback-status', data, source, e.replaced ? 0 : 3000); else for (const name of[
      'backupLoss',
      'retrySearch',
      'backupReacquired',
      'continuityEndpointBlocked',
      'segmentCount',
      'strictDenied',
      'overlapReplacement',
      'probeStarted'
    ]) if (typeof e[name] === 'number') add(name, {count: e[name]}, source);
  }
  function clear() {
    entries.clear();
    priorityEntries.clear();
    recentDiscarded = 0;
    priorityDiscarded = 0;
    ordinal = 0;
    retainedBytes = 0;
    entryWeights = new WeakMap();
    recent.clear();
  }
  function size() {
    const first = entries.at(0)?.ordinal ?? Infinity;
    let lo = 0, hi = priorityEntries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (priorityEntries.at(mid).ordinal < first) lo = mid + 1; else hi = mid;
    }
    return entries.length + lo;
  }
  function snapshot() {
    const merged = [...new Set([...priorityEntries.values(), ...entries.values()])].sort((a, b) => a.ordinal - b.ordinal);
    return{
      schema: 3,
      page,
      discarded: ordinal - merged.length,
      retained: merged.length,
      recentRetained: entries.length,
      recentDiscarded,
      priorityRetained: priorityEntries.length,
      priorityDiscarded,
      storage: 'ram-only',
      sessionStorage: false,
      entries: merged
    };
  }
  return{
    add,
    record,
    alias,
    clear,
    snapshot,
    size,
    retainedBytes: () => retainedBytes,
    exportReplacer
  };
}
const debugLog = createDebugLog();

function createContinuityTracker(clock = () => Date.now(), limit = 100) {
  let active = null, completed = [], discarded = 0, count = 0;
  const seconds = ms => Math.round(Math.max(0, ms) / 10) / 100;
  function snapshotOne(b, now) {
    if (!b) return null;
    const{
      quietAt,
      quietMs,
      nativeReady,
      lastLossAt,
      lastLossSource,
      ...safe
    } = b;
    return{
      ...safe,
      viewingState: b.endedAt !== undefined ? 'Event ended' : quietAt !== null ? 'Suppressed' : b.quietTailActive ? 'Restored (verified clean tail)' : 'Not suppressed',
      durationSeconds: seconds((b.endedAt ?? now) - b.startedAt),
      quietSeconds: seconds(quietMs + (quietAt === null ? 0 : now - quietAt)),
      timeToFirstBackupSeconds: b.firstBackupAt === null ? null : seconds(b.firstBackupAt - b.startedAt)
    };
  }
  function finish(reason) {
    if (!active) return;
    const now = clock();
    if (active.quietAt !== null) {
      active.quietMs += Math.max(0, now - active.quietAt);
      active.quietAt = null;
    }
    active.endedAt = now;
    active.quietTailActive = false;
    active.outcome = reason;
    completed.push(active);
    active = null;
    if (completed.length > limit) {
      completed.shift();
      discarded++;
    }
  }
  function observe(name, channel, data = {}) {
    if (!/^channel-\d+$/.test(channel || '')) return;
    const now = clock();
    if (active && active.channel !== channel) {
      if (name === 'continuity-event' || name === 'channel-change') finish('Channel changed'); else return;
    }
    if (name === 'continuity-event') {
      const roll = ['\x70\x72\x65\x2d\x72\x6f\x6c\x6c', '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c'].includes(data.roll) ? data.roll : data.\u0070\u0072\u0065Roll === true ? '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : data.\u0070\u0072\u0065Roll === false ? '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c' : 'unknown';
      if (!active) active = {
        id: ++count,
        channel,
        startedAt: now,
        roll,
        searchRounds: 0,
        fullRounds: 0,
        preferredRounds: 0,
        checked: 0,
        continuityFound: 0,
        otherRejections: 0,
        passRecovery: {
          rounds: 0,
          unavailable: 0,
          catalogChecked: 0,
          catalogMarked: 0,
          catalogVerified: 0,
          catalogOtherRejected: 0,
          catalogNotChecked: 0,
          catalogDeferred: 0,
          catalogDeadline: 0,
          catalogObsolete: 0,
          independentRounds: 0,
          independentChecked: 0,
          independentVerified: 0,
          independentUnavailable: 0,
          independentDeadline: 0,
          independentCancelled: 0,
          independentSwitchRequests: 0
        },
        quietTailActive: false,
        quietTailReleases: 0,
        quietTailReengagements: 0,
        lastQuietTailReleaseAt: null,
        backupSwitches: 0,
        backupLosses: 0,
        firstBackupSource: null,
        lastBackupSource: null,
        firstRecoveredSource: null,
        recoveries: [],
        sourceResults: {},
        lastLossAt: null,
        lastLossSource: null,
        standbyChecks: 0,
        standbySwitches: 0,
        markedContinuityRequests: 0,
        markedContinuityHttpSuccess: 0,
        qualityRecoveries: 0,
        nativeHeight: 0,
        renderedHeight: 0,
        firstBackupAt: null,
        quietAt: null,
        quietMs: 0,
        nativeReady: false,
        outcome: 'Active'
      };
      if (active.roll === 'unknown' && roll !== 'unknown') active.roll = roll;
      active.nativeReady = false;
      return;
    }
    if (name === 'quality-recovered' || name === 'native-quality-rendered') {
      const b = active || completed.at(-1);
      if (b?.channel === channel && (!b.endedAt || now - b.endedAt <= 60000)) {
        if (name === 'quality-recovered') b.qualityRecoveries++; else b.renderedHeight = Number(data.qualityHeight) || b.renderedHeight;
      }
      return;
    }
    if (!active || active.channel !== channel) return;
    const b = active, p = b.passRecovery;
    if (name === 'pass-recovery-checking') p.rounds++;
    if (name === 'pass-recovery-unavailable') p.unavailable++;
    if (name === 'pass-catalog-check') {
      if (data.outcome === 'not-checked') p.catalogNotChecked++; else {
        p.catalogChecked++;
        if (data.outcome === 'verified') p.catalogVerified++; else if (data.outcome === 'deferred') p.catalogDeferred++; else if (data.outcome === 'not-completed') p.catalogDeadline++; else if (data.outcome === 'obsolete') p.catalogObsolete++; else if (data.result === 'Continuity markers present') p.catalogMarked++; else p.catalogOtherRejected++;
      }
    }
    if (name === 'pass-independent-checking') p.independentRounds++;
    if (name === 'pass-independent-ready' || name === 'pass-independent-exhausted') {
      p.independentChecked += Number(data.checked) || 0;
      if (name === 'pass-independent-ready') p.independentVerified++; else if (data.outcome === 'obsolete') p.independentCancelled++; else if (data.outcome === 'not-completed') p.independentDeadline++; else p.independentUnavailable++;
    }
    if (name === 'pass-independent-switch') p.independentSwitchRequests++;
    if (name === 'quiet-tail-released') {
      b.quietTailActive = true;
      b.quietTailReleases++;
      b.lastQuietTailReleaseAt = now;
    }
    if (name === 'quiet-tail-reengaged') {
      b.quietTailActive = false;
      b.quietTailReengagements++;
    }
    if (name === 'search-start') {
      b.searchRounds++;
      if (data.kind === 'preferred') b.preferredRounds++; else b.fullRounds++;
    }
    if (name === 'search-finished') {
      b.checked += Number(data.checked) || 0;
      b.continuityFound += Number(data.continuityFound) || 0;
      b.otherRejections += Number(data.failures) || 0;
    }
    const source = ['embed', 'popout', 'autoplay', 'picture-by-picture', 'native-variants'].includes(data.type) ? data.type : 'unknown';
    if (name === 'source-retry') {
      const item = b.sourceResults[source] ??= {
        fullRounds: 0,
        preferredRounds: 0,
        standbyRounds: 0,
        cleanRounds: 0,
        failedRounds: 0,
        checked: 0,
        routeLosses: 0
      };
      if (data.kind === 'route-loss') item.routeLosses++; else {
        if (data.kind === 'preferred') item.preferredRounds++; else if (data.kind === 'standby') item.standbyRounds++; else item.fullRounds++;
        item.checked += Number(data.checked) || 0;
        if (data.clean === true) item.cleanRounds++; else item.failedRounds++;
      }
    }
    if (name === 'standby-check') b.standbyChecks++;
    if (name === 'backup-loss') {
      b.backupLosses++;
      b.lastLossAt = now;
      b.lastLossSource = source;
    }
    if (name === 'backup-playing') {
      b.backupSwitches++;
      if (data.standby) b.standbySwitches++;
      b.firstBackupAt ??= now;
      b.firstBackupSource ??= source;
      b.lastBackupSource = source;
      b.nativeReady = false;
      if (b.lastLossAt !== null) {
        b.firstRecoveredSource ??= source;
        if (b.recoveries.length < 16) b.recoveries.push({lostSource: b.lastLossSource, source, seconds: seconds(now - b.lastLossAt), standby: !!data.standby});
        b.lastLossAt = null;
        b.lastLossSource = null;
      }
    }
    if (name === 'marked-continuity') {
      b.markedContinuityRequests++;
      if (/^HTTP 2\d\d$/.test(data.result || '')) b.markedContinuityHttpSuccess++;
    }
    if (name === 'quiet-start' && b.quietAt === null) {
      b.quietAt = now;
      b.quietTailActive = false;
    }
    if (name === 'native-clean') {
      b.quietTailActive = false;
      b.nativeReady = true;
      b.nativeHeight = Number(data.nativeHeight) || b.nativeHeight;
      if (b.quietAt === null) finish('Verified native');
    }
    if (name === 'quiet-release') {
      if (b.quietAt !== null) {
        b.quietMs += Math.max(0, now - b.quietAt);
        b.quietAt = null;
      }
      if (b.nativeReady) finish('Verified native');
    }
    if (name === 'channel-change') finish('Channel changed');
  }
  return{
    observe,
    finish,
    count: () => count,
    snapshot: () => ({
      detected: count,
      discarded,
      completed: completed.map(b => snapshotOne(b, clock())),
      active: snapshotOne(active, clock())
    })
  };
}
const continuityTracker = createContinuityTracker();

function trackContinuity(name, data = {}, channel = currentChannel()) {
  try {
    continuityTracker.observe(name, debugLog.alias(channel), data);
  } catch {}
}
let tokenLogCount = 0,
  markedDeliveryCount = 0,
  preferredSource = 'embed',
  adaptiveOrder = 'embed (initial preference)',
  priorityChannel = '',
  priorityKind = '',
  earlyPreparations = 0,
  lastPreparation = 'None',
  qualityChecks = 0,
  qualityAttempts = 0,
  qualitySuccesses = 0,
  qualityRollbacks = 0,
  lastQuality = 'Waiting for verified native',
  standbyChecks = 0,
  standbySwitches = 0;

function createDiagnosticPauseGate(emit) {
  let playing = null, candidate = null, active = null, interaction = null, episodes = 0, totalMs = 0, suppressed = 0;
  const match = (s, v, channel, id) => !!s && s.video === v && s.channel === channel && s.id === id;
  function finish(now, reason) {
    if (!active) return;
    const old = active;
    active = null;
    candidate = null;
    playing = null;
    interaction = null;
    const elapsed = Math.max(0, now - old.at);
    totalMs += elapsed;
    emit('resumed', {channel: old.channel, video: old.video, reason, elapsed});
  }
  function manual(v, channel, id, now) {
    if (v && channel && !v.paused && !v.ended) interaction = {video: v, channel, id, at: now};
  }
  function sample(v, channel, id, now, {safe = false, underflow = false} = {}) {
    if (active) {
      if (match(active, v, channel, id) && v.paused && !v.ended && !v.error) return true;
      finish(now, !match(active, v, channel, id) ? 'Player or channel changed' : v.ended || v.error ? 'Playback ended or failed' : 'Playback resumed');
    }
    if (!v || !channel || v.ended || v.error) {
      playing = null;
      candidate = null;
      interaction = null;
      return false;
    }
    if (playing && !match(playing, v, channel, id)) playing = null;
    if (interaction && (!match(interaction, v, channel, id) || now - interaction.at > 2000)) interaction = null;
    if (!v.paused) {
      candidate = null;
      if (safe && !underflow && !v.seeking && v.readyState >= 2 && Number.isFinite(v.currentTime)) {
        if (!playing) playing = {
          video: v,
          channel,
          id,
          time: v.currentTime,
          advanced: false
        }; else if (v.currentTime - playing.time > 0.015) playing.advanced = true;
      }
      return false;
    }
    const explicit = !!interaction && match(interaction, v, channel, id);
    const qualified = !v.seeking && !underflow && ((safe && playing?.advanced && v.readyState >= 3) || (explicit && v.readyState >= 2));
    if (!qualified) {
      candidate = null;
      return false;
    }
    if (!match(candidate, v, channel, id)) {
      candidate = {
        video: v,
        channel,
        id,
        at: now,
        lastAt: now,
        samples: 1,
        explicit
      };
      return false;
    }
    if (now - candidate.lastAt >= 150) {
      candidate.lastAt = now;
      candidate.samples++;
    }
    if (now - candidate.at < 750 || candidate.samples < 2) return false;
    active = {video: v, channel, id, at: now};
    episodes++;
    candidate = null;
    emit('paused', {
      channel,
      video: v,
      reason: explicit ? 'Viewer playback interaction' : 'Previously advancing buffered player paused'
    });
    return true;
  }
  function permits(event) {
    if (!active || event === 'diagnostic-recording-paused' || event === 'diagnostic-recording-resumed') return true;
    suppressed++;
    return false;
  }
  return{
    sample,
    manual,
    finish,
    permits,
    get paused() {
      return!!active;
    },
    snapshot: now => ({
      paused: !!active,
      episodes,
      pausedSeconds: Math.round((totalMs + (active ? Math.max(0, now - active.at) : 0)) / 10) / 100,
      suppressed
    })
  };
}
const diagnosticPauseGate = createDiagnosticPauseGate((kind, data) => {
  debug('diagnostic-recording-' + kind, {
    channel: debugLog.alias(data.channel),
    reason: data.reason,
    elapsed: data.elapsed,
    ...playbackContext(data.video)
  });
  if (typeof publishDiagnosticPolicy === 'function') publishDiagnosticPolicy(false, currentChannel(), routeState.current?.id ?? null, kind === 'paused');
});
let loggingMode = typeof configurableOptions === 'undefined' ? 'adaptive' : configurableOptions.active.loggingMode, detailedUntil = 0;
const engineLogState = {
  mode: loggingMode,
  steady: false,
  paused: false,
  channel: '',
  routeId: null
};
const logSamples = new Map(), routeLogSamples = new Map();

function allowSteadyRouteLog(e, origin, now) {
  const key = origin + '|' + e.id + '|' + (e.tokenRef || '') + '|' + (e.label || '') + '|' + (e.endpoint || '');
  const last = routeLogSamples.get(key);
  if (last !== undefined && now >= last && now - last < 15000) {
    performanceTotals.steadyRouteLogsSkipped = (performanceTotals.steadyRouteLogsSkipped || 0) + 1;
    return false;
  }
  if (!routeLogSamples.has(key) && routeLogSamples.size >= 32) routeLogSamples.delete(routeLogSamples.keys().next().value);
  routeLogSamples.set(key, now);
  return true;
}

function measurePageCategory(name, start) {
  const us = Math.round(Math.max(0, performance.now() - start) * 1000);
  if (Number.isSafeInteger(us)) performanceTotals[name] = (performanceTotals[name] || 0) + us;
}

function shouldLogWorker(e, origin, now = Date.now()) {
  if (e?.hasContinuityMarkers || e?.playback === 'native-continuity' || e?.playback === 'backup' || e?.sweepStarted || e?.routeCandidate || e?.continuityPreparation || e?.routeEvent && e.routeEvent !== 'playing') detailedUntil = now + 15000;
  if (e?.routeEvent && e.routeEvent !== 'playing') routeLogSamples.clear();
  if (e?.compactHeartbeat && e.routeEvent === 'playing') {
    performanceTotals.steadyRouteLogsSkipped = (performanceTotals.steadyRouteLogsSkipped || 0) + 1;
    return false;
  }
  if (loggingMode === 'verbose') return true;
  if (loggingMode === 'adaptive' && e?.routeEvent === 'playing' && engineLogState.steady && e.channel === engineLogState.channel && e.id === engineLogState.routeId && now > detailedUntil && typeof routeState !== 'undefined' && routeState.current?.id === e.id && routeState.current.playbackConfirmed) return allowSteadyRouteLog(e, origin, now);
  const routine = e && (e.requestMetric || e.playlistSample || e.diagnostic || e.catalog || e.masterMap || e.probeResult || e.probeStarted || e.sourceCodec || e.tokenMetadata || e.tokenFingerprint);
  if (!routine) return true;
  const failedRequest = e.requestMetric && e.result !== 'OK' && !/^HTTP 2\d\d$/.test(e.result || '') && e.result !== 'Obsolete search' && e.result !== 'Obsolete recovery';
  if (loggingMode === 'minimal') return!!failedRequest;
  if (e.engineSampled) return true;
  if (now <= detailedUntil || playbackState.get(currentChannel())?.kind === 'native-continuity' || playbackState.get(currentChannel())?.kind === 'backup') return true;
  if (failedRequest || e.tokenMetadata || e.tokenFingerprint || e.masterMap) return true;
  const key = origin + '|' + (e.kind || e.type || '') + '|' + (e.requestMetric ? 'request' : e.playlistSample ? 'playlist' : e.catalog ? 'catalog' : e.sourceCodec ? 'codec' : 'diagnostic');
  if (logSamples.has(key) && now - logSamples.get(key) < 8000) return false;
  if (logSamples.size >= 128) logSamples.delete(logSamples.keys().next().value);
  logSamples.set(key, now);
  return true;
}

function logWorker(event, origin, at) {
  const started = performance.now();
  try {
    if ((typeof diagnosticPauseGate === 'undefined' || diagnosticPauseGate.permits('worker')) && shouldLogWorker(event, origin)) debugLog.record(event, origin, at); else performanceTotals.logSuppressed++;
  } finally {
    measurePageCategory('loggingWorkUs', started);
  }
}

function debug(event, data = {}, source = 'page', dedupMs = 0) {
  try {
    if (event === 'player-reset-request' && typeof diagnosticPauseGate !== 'undefined') diagnosticPauseGate.finish(performance.now(), 'Player reset requested');
    if (event === 'player-reset-request' || event === 'player-reset-failed') {
      try {
        recordRestartDiagnostic(event, data);
      } catch {}
    }
    const started = performance.now();
    try {
      if ((typeof diagnosticPauseGate !== 'undefined' && !diagnosticPauseGate.permits(event)) || loggingMode === 'minimal' && event === 'video-state') performanceTotals.logSuppressed++; else debugLog.add(event, data, source, dedupMs);
    } finally {
      measurePageCategory('loggingWorkUs', started);
    }
    if (event === 'quiet-fallback-start') continuityTracker.observe('quiet-start', data.channel, data); else if (event === 'quiet-fallback-released') continuityTracker.observe('quiet-release', debugLog.alias(quietChannel || currentChannel()), data); else if (event === 'quality-recovered' || event === 'native-quality-rendered') trackContinuity(event, data); else if ((event === 'quiet-tail-released' || event === 'quiet-tail-reengaged') && routeState.current?.id === data.id && routeState.current.channel === currentChannel() && routeState.current.backgroundPass) {
      trackContinuity(event, data, routeState.current.channel);
      status = event === 'quiet-tail-released' ? 'Viewing restored through verified clean tail' : 'Quiet fallback re-engaged; awaiting verified clean media';
      routePhase = status;
    }
  } catch {}
}
debug('session-start', {kind: '1.1.0', result: 'Edge ' + (navigator.userAgent.match(/Edg\/([\d.]+)/)?.[1] || 'not detected')});
const report = (event, origin = 'page', at) => {
  if (event?.performanceCounters === true) {
    receivePerformance(event);
    return;
  }
  if (event?.quietTimeline === true) {
    try {
      const route = routeState.current;
      if (QUIET_CONTINUITY_EVENTS && route?.id === event.id && route.channel === currentChannel()) {
        const v = event.kind === 'anchor' ? mainVideo(false, route.channel) : null;
        if (quietTailGate.accept(event, route, v, origin) && route.backgroundPass) {
          if (['marked-request', 'invalid', 'tail', 'reset'].includes(event.kind)) protect(v || mainVideo(false, route.channel), route.channel, performance.now());
          signalMonitor(false);
        }
      }
    } catch {}
    return;
  }
  try {
    logWorker(event, origin, at);
  } catch {}
  if (event?.sourcePriority && event.channel?.toLowerCase() === currentChannel()) {
    priorityChannel = currentChannel();
    priorityKind = event.kind || '';
    preferredSource = event.type || 'embed';
    adaptiveOrder = event.order || preferredSource;
  }
  if (event?.continuityPreparation && event.channel?.toLowerCase() === currentChannel()) {
    earlyPreparations++;
    lastPreparation = event.roll + ' warning; ' + event.result + ' (' + event.upcomingSeconds + 's from edge)';
  }
  if (event?.nativeMonitor && event.qualityCheck && event.channel?.toLowerCase() === currentChannel()) {
    qualityChecks++;
    lastQuality = (event.qualityHeight || '?') + 'p: ' + event.result;
  }
  if (event?.tokenMetadata) tokenLogCount++;
  if (event?.segmentDelivery && event.kind === 'marked-continuity') {
    markedDeliveryCount++;
    trackContinuity('marked-continuity', event);
  }
  if (event?.standbyCheck && event.channel?.toLowerCase() === currentChannel()) {
    standbyChecks++;
    trackContinuity('standby-check', event, event.channel);
  }
  if (event?.sourceRetry && event.channel?.toLowerCase() === currentChannel()) trackContinuity('source-retry', event, event.channel);
  if (event?.id != null && event.id === routeState.current?.id && event.channel === currentChannel() && event.channel === routeState.current?.channel) {
    if (event.catalogFallbackCheck && event.kind === 'optional') trackContinuity('pass-catalog-check', event, event.channel);
    if (['pass-recovery-checking', 'pass-recovery-unavailable'].includes(event.routeEvent)) trackContinuity(event.routeEvent, event, event.channel);
    if (event.kind === 'optional' && ['direct-backup-checking', 'direct-backup-ready', 'direct-backup-exhausted'].includes(event.routeEvent)) trackContinuity(event.routeEvent.replace('direct-backup', 'pass-independent'), event, event.channel);
  }
  if (event?.idleSearchResult) {
    const job = idleSearchCoordinator.finish(event.id, event.channel, origin, event.result);
    if (job?.routeId != null && Date.now() - job.at <= 12000 && routeState.current?.id === job.routeId && event.result === 'Routed source gained Continuity markers' && currentChannel() === job.channel && mainVideo()?.readyState < 2 && routeRenderWatchdog.wantsPlayback(job.channel)) {
      endRoute('Fresh routed-idle check detected Continuity markers; rediscovering', false);
    }
    return;
  }
  if (event?.routeCandidate) {
    if (event.idleSearchId) {
      if (!idleSearchCoordinator.accept(event.idleSearchId, event.channel, origin, Date.now())) return;
      performanceTotals.idleSearchCandidates++;
      idleSearchCoordinator.finish(event.idleSearchId, event.channel, origin, 'Verified candidate delivered');
    }
    requestDelayed(event);
    if (typeof signalMonitor === 'function') signalMonitor(true);
    return;
  }
  if (event?.routeEvent) {
    if (event.routeEvent === 'playing' && routeState.current?.id === event.id && event.channel === currentChannel()) {
      routedIdleOwner = {id: event.id, channel: event.channel, origin, at: Date.now()};
      idleSearchCoordinator.stop('Routed playlist activity resumed');
    }
    handleRouteEvent(event);
    if (typeof signalMonitor === 'function' && event.channel === currentChannel()) signalMonitor(event.routeEvent !== 'playing');
    return;
  }
  if (event?.overlapReplacement) {
    overlapReplacements += event.overlapReplacement;
    return;
  }
  if (event?.sweepStarted) {
    if (event.channel.toLowerCase() !== currentChannel()) return;
    if (sweepChannel !== event.channel) {
      probeResults.clear();
      catalogRevision++;
      sweepChannel = event.channel;
      sweeps = 0;
    }
    sweeps++;
    trackContinuity('search-start', event, event.channel);
    lastSweep = event.kind === 'preferred' ? 'Rotating preferred-source check' : 'Searching all eligible variants';
    return;
  }
  if (event?.sweepFinished) {
    if (event.channel.toLowerCase() !== currentChannel()) return;
    trackContinuity('search-finished', event, event.channel);
    lastSweep = (event.kind === 'preferred' ? 'Preferred: ' : 'Full: ') + event.checked + '/' + event.total + ' checked; ' + event.continuityFound + ' with Continuity markers; ' + event.failures + ' other rejections; ' + event.selected;
    return;
  }
  if (event?.probeReset) {
    return;
  }
  if (event?.probeStarted) {
    probeCount += event.probeStarted;
    return;
  }
  if (event?.probeResult === true) {
    if (!probeResults.has(event.type)) probeResults.set(event.type, new Map());
    const map = probeResults.get(event.type);
    if (map.get(event.label) !== event.outcome) {
      map.set(event.label, event.outcome);
      catalogRevision++;
    }
    return;
  }
  if (event?.backupLoss) {
    backupLosses += event.backupLoss;
    return;
  }
  if (event?.retrySearch) {
    retrySearches += event.retrySearch;
    return;
  }
  if (event?.backupReacquired) {
    reacquiredBackups += event.backupReacquired;
    return;
  }
  if (event?.continuityEndpointBlocked === 1) {
    continuityEndpointRequests++;
    return;
  }
  if (event?.segmentCount) {
    markedSegmentsCount += event.segmentCount;
    return;
  }
  if (event?.strictDenied) {
    strictDenied += event.strictDenied;
    return;
  }
  if (event?.catalog === true) {
    const prior = catalogs.get(event.type);
    if (!prior || prior.length !== event.variants.length || prior.some((v, i) => v !== event.variants[i])) {
      catalogs.set(event.type, event.variants);
      catalogRevision++;
    }
    return;
  }
  if (event?.sourceCodec === true) {
    sourceCodecLabel = event.label;
    return;
  }
  if (event?.diagnostic === true) {
    if (diagnostic.get(event.type) !== event.reason) {
      diagnostic.set(event.type, event.reason);
      diagnosticRevision++;
    }
    return;
  }
  if (typeof event === 'string') {
    if (!routeState.current) status = event;
    intercepted++;
    return;
  }
  if (!event || typeof event.status !== 'string') return;
  intercepted++;
  if (event.channel && event.channel.toLowerCase() !== currentChannel()) return;
  if (routeState.current?.channel === currentChannel()) return;
  status = event.status;
  if (event.playback && typeof event.channel === 'string') {
    const channel = event.channel.toLowerCase(), old = playbackState.get(channel);
    if (routeState.current?.channel === channel) return;
    if (returningChannel === channel && event.playback === 'clean') {
      if (Date.now() - routeSince < 700) return;
      returningChannel = '';
      routePhase = 'Native live playlist verified';
    } else if (returningChannel === channel && event.playback === 'native-continuity') {
      returningChannel = '';
      routePhase = 'Native still contains Continuity markers; quiet fallback';
    }
    const \u0070\u0072\u0065Roll = typeof event.\u0070\u0072\u0065Roll === 'boolean' ? event.\u0070\u0072\u0065Roll : !!(event.playback === 'native-continuity' && old?.kind === 'native-continuity' && old.\u0070\u0072\u0065Roll);
    const backgroundPass = event.playback === 'native-continuity' && event.backgroundPass === true;
    playbackState.set(channel, {kind: event.playback, at: Date.now(), \u0070\u0072\u0065Roll, backgroundPass});
    if (!!old?.backgroundPass !== backgroundPass && typeof backgroundGate !== 'undefined') backgroundGate.broadcast(true);
    if (event.playback === 'native-continuity') idleSearchOwner = {channel, origin};
    if (typeof idleSearchCoordinator !== 'undefined') idleSearchCoordinator.stop('Player playlist activity resumed');
    if (event.playback !== 'native-continuity' && typeof cooldownQueue !== 'undefined') cooldownQueue.check();
    if (typeof signalMonitor === 'function') signalMonitor(old?.kind !== event.playback);
    if (event.playback === 'native-continuity') trackContinuity('continuity-event', {\u0070\u0072\u0065Roll}, channel); else if (event.playback === 'clean') trackContinuity('native-clean', {}, channel);
    if (event.playback === 'native-continuity' && channel === currentChannel()) protect(mainVideo(), channel, performance.now());
  }
  if (event.replaced === true && typeof event.channel === 'string') {
    replaced++;
    lastBackupAt.set(event.channel.toLowerCase(), Date.now());
    const now = Date.now(), previous = recentEvents.get(event.channel) || 0;
    if (now - previous > 30000) interceptedEvents++;
    recentEvents.set(event.channel, now);
  }
};
const MIN_FALLBACK_HEIGHT = configurableOptions.active.minFallbackHeight;
const ALLOW_INDEPENDENT_BACKUP = configurableOptions.active.independentBackup;
const routeState = {current: null, recoverySearch: null};
let routeId = 0, routePhase = 'Ready', routeSince = 0, delaySwitches = 0, liveReturns = 0, routeCooldown = 0, returningChannel = '';
const routedWorkers = new Set(), workerOrigins = new Map(), nativeReturnHold = new Map();
let idleSearchOwner = null, routedIdleOwner = null;

function createCooldownCandidateQueue({
  clock = () => Date.now(),
  schedule = setTimeout,
  cancelTimer = clearTimeout,
  deadline,
  block,
  verify,
  ready,
  emit
}) {
  let pending = null, timer = null, inflight = null;
  function disarm() {
    if (timer !== null) {
      cancelTimer(timer);
      timer = null;
    }
  }
  function cancel(reason) {
    if (!pending) return;
    const old = pending;
    pending = null;
    disarm();
    inflight?.abort();
    inflight = null;
    emit('cancelled', old, reason);
  }
  function validAge(c, now = clock()) {
    return Number.isFinite(c.verifiedAt) && now >= c.verifiedAt && now - c.verifiedAt <= 20000;
  }
  function preferred(next, old) {
    if (!validAge(old)) return true;
    if (next.variant === old.variant && next.tokenRef === old.tokenRef && next.verifiedAt <= old.verifiedAt) return false;
    if (Number.isFinite(next.verifiedEdge) && Number.isFinite(old.verifiedEdge) && Math.abs(next.verifiedEdge - old.verifiedEdge) > 2000) return next.verifiedEdge > old.verifiedEdge;
    if (next.verifiedAt - old.verifiedAt >= 3000) return true;
    if (old.verifiedAt - next.verifiedAt >= 3000) return false;
    return(next.candidateHeight || 0) > (old.candidateHeight || 0) || (next.candidateHeight || 0) === (old.candidateHeight || 0) && ((next.candidateFps || 0) > (old.candidateFps || 0) || (next.candidateFps || 0) === (old.candidateFps || 0) && next.verifiedAt >= old.verifiedAt);
  }
  function arm() {
    if (timer !== null || inflight || !pending) return;
    timer = schedule(() => {
      timer = null;
      void flush();
    }, Math.max(0, deadline() - clock()));
  }
  async function flush() {
    const entry = pending;
    if (!entry || inflight) return;
    const reason = block(entry);
    if (reason) {
      cancel(reason);
      return;
    }
    if (!validAge(entry)) {
      cancel('Candidate descriptor expired');
      return;
    }
    if (clock() < deadline()) {
      arm();
      return;
    }
    const controller = new AbortController();
    inflight = controller;
    emit('recheck', entry, 'Cooldown expired; fresh verification');
    let result;
    try {
      result = await verify(entry, controller.signal);
    } catch {
      result = {reason: 'Fresh media verification failed'};
    }
    if (pending !== entry || inflight !== controller || controller.signal.aborted) return;
    inflight = null;
    const changed = block(entry);
    if (changed) {
      cancel(changed);
      return;
    }
    if (clock() < deadline()) {
      arm();
      return;
    }
    if (!result?.candidate || !validAge(result.candidate) || result.candidate.variant !== entry.variant || result.candidate.tokenRef !== entry.tokenRef || result.candidate.channel !== entry.channel || result.candidate.cooldownReverified !== true) {
      pending = null;
      emit('rejected', entry, result?.reason || 'Fresh verification did not confirm the candidate');
      return;
    }
    pending = null;
    emit('verified', result.candidate, 'Exact rendition freshly verified');
    ready(result.candidate);
  }
  function offer(candidate) {
    if (!candidate?.variant || !candidate.master || !validAge(candidate) || block(candidate) || clock() >= deadline()) return false;
    if (pending && pending.channel !== candidate.channel) cancel('Channel changed');
    if (pending && !preferred(candidate, pending)) return true;
    const update = !!pending;
    if (inflight) {
      inflight.abort();
      inflight = null;
    }
    pending = candidate;
    emit(update ? 'updated' : 'queued', candidate, 'Retained until cooldown expiry');
    arm();
    return true;
  }
  function check() {
    if (pending) {
      const reason = block(pending);
      if (reason) cancel(reason); else if (!validAge(pending)) cancel('Candidate descriptor expired');
    }
  }
  return{offer, cancel, check, pending: () => !!pending};
}

function cooldownBlock(candidate) {
  if (!ALLOW_INDEPENDENT_BACKUP) return'Independent backup disabled';
  if (typeof backgroundGate !== 'undefined' && (backgroundGate.blocked(candidate.channel) || backgroundGate.preserve(candidate.channel, null))) return'Background playback retained or restart allowance used';
  if (candidate.channel !== currentChannel()) return'Channel changed';
  if (routeState.current) return'Route already active';
  if (returningChannel) return'Returning to native';
  if (playbackState.get(candidate.channel)?.kind !== 'native-continuity') return'Native playback no longer needs recovery';
  return'';
}
const cooldownQueue = createCooldownCandidateQueue({
  deadline: () => routeCooldown,
  block: cooldownBlock,
  verify: (candidate, signal) => routeState.reverifyCooldownCandidate?.(candidate, signal),
  ready: candidate => requestDelayed(candidate),
  emit: (kind, candidate, reason) => {
    const counter = {
      queued: 'cooldownCandidatesQueued',
      updated: 'cooldownCandidatesUpdated',
      cancelled: 'cooldownCandidatesCancelled',
      recheck: 'cooldownRechecks',
      verified: 'cooldownVerified',
      rejected: 'cooldownRejected'
    }[kind];
    if (counter) performanceTotals[counter]++;
    debug('route-cooldown-' + kind, {
      channel: debugLog.alias(candidate.channel),
      type: candidate.type,
      label: candidate.label,
      tokenRef: candidate.tokenRef,
      qualityHeight: candidate.candidateHeight,
      elapsed: Math.max(0, Date.now() - candidate.verifiedAt),
      reason
    }, 'page');
  }
});

function publishRoute() {
  routeState.cancelObsolete?.();
  if (typeof publishDiagnosticPolicy === 'function') {
    const channel = currentChannel(), id = routeState.current?.id ?? null;
    if (engineLogState.channel !== channel || engineLogState.routeId !== id) publishDiagnosticPolicy(false, channel, id, false);
  }
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityRoute: routeState.current, __continuityRecoverySearch: routeState.recoverySearch});
    } catch {}
  }
  try {
    if (typeof backgroundGate !== 'undefined') backgroundGate.broadcast(true);
  } catch {}
}

function publishLoggingMode() {
  engineLogState.mode = loggingMode;
  routeLogSamples.clear();
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityLogging: loggingMode});
    } catch {}
  }
}

function publishDiagnosticPolicy(steady, channel, routeId, paused = false) {
  steady = !!steady;
  paused = !!paused;
  routeId = routeId ?? null;
  if (engineLogState.steady === steady && engineLogState.paused === paused && engineLogState.channel === channel && engineLogState.routeId === routeId) return false;
  const policy = {steady, paused, channel, routeId};
  if (!steady || engineLogState.channel !== channel || engineLogState.routeId !== routeId || engineLogState.paused !== paused) routeLogSamples.clear();
  if (engineLogState.updateTelemetry) engineLogState.updateTelemetry(policy); else Object.assign(engineLogState, policy);
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityTelemetry: policy});
      performanceTotals.telemetryPolicyMessages++;
    } catch {}
  }
  return true;
}

function findReset() {
  const roots = [];
  const host = document.querySelector('#root');
  if (host) for (const k of Object.keys(host)) {
    if (k.startsWith('__reactContainer$')) roots.push(host[k]?.stateNode?.current || host[k]);
    if (k === '_reactRootContainer') roots.push(host[k]?._internalRoot?.current || host[k]?.current);
  }
  const v = mainVideo();
  for (let el = v, n = 0; el && n < 12; el = el.parentElement, n++) for (const k of Object.keys(el)) if (k.startsWith('__reactFiber$')) {
    let node = el[k];
    while (node?.return) node = node.return;
    roots.push(node);
  }
  const seen = new Set(), stack = roots.filter(Boolean);
  while (stack.length && seen.size < 40000) {
    const node = stack.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const state = node.stateNode;
    if (typeof state?.setSrc === 'function' && typeof state?.setInitialPlaybackSettings === 'function') return() => state.setSrc({isNewMediaPlayerInstance: true, refreshAccessToken: true});
    if (node.sibling) stack.push(node.sibling);
    if (node.child) stack.push(node.child);
  }
  return null;
}

function qualityProbeData(obj, key) {
  try {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
    for (let node = obj, depth = 0; node && depth < 6; node = Object.getPrototypeOf(node), depth++) {
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    }
  } catch {}
  return undefined;
}

function qualityProbeMethod(obj, key) {
  const value = qualityProbeData(obj, key);
  return typeof value === 'function' ? value : null;
}

function safeQualityDescriptor(value) {
  const bounded = (x, max) => Number.isFinite(x) && x >= 0 && x <= max ? Math.round(x) : null;
  const rawName = typeof value === 'string' ? value : qualityProbeData(value, 'name');
  const name = typeof rawName === 'string' && /^(?:auto|source|chunked|audio_only|\d{2,4}p(?:\d{1,3})?)$/i.test(rawName) ? rawName.toLowerCase() : null;
  const namedHeight = name && /^(\d{2,4})p/.exec(name);
  const height = bounded(qualityProbeData(value, 'height'), 8192) ?? (namedHeight ? Number(namedHeight[1]) : null);
  const width = bounded(qualityProbeData(value, 'width'), 16384);
  const bitrate = bounded(qualityProbeData(value, 'bitrate'), 100000000);
  if (!name && height === null && width === null && bitrate === null) return null;
  return{
    shape: typeof value === 'string' ? 'string' : 'object',
    name,
    height,
    width,
    bitrate
  };
}

function inspectQualityController(obj, video, requireVerified = false) {
  const set = qualityProbeMethod(obj, 'setQuality'),
    get = qualityProbeMethod(obj, 'getQuality'),
    list = qualityProbeMethod(obj, 'getQualities');
  if (!set || !get || !list) return null;
  let binding = 'unconfirmed';
  const getVideo = qualityProbeMethod(obj, 'getHTMLVideoElement');
  if (getVideo) {
    try {
      const bound = getVideo.call(obj);
      binding = bound === video ? 'verified' : bound ? 'different-video' : 'unconfirmed';
    } catch {}
  }
  if (binding === 'unconfirmed') {
    if (['videoElement', 'video', 'htmlVideoElement'].some(key => qualityProbeData(obj, key) === video)) binding = 'field-match';
  }
  const auto = qualityProbeMethod(obj, 'isAutoQualityMode');
  const autoSet = qualityProbeMethod(obj, 'setAutoQualityMode');
  const autoMax = qualityProbeMethod(obj, 'setAutoMaxQuality');
  const capabilities = {
    binding,
    hasSetQuality: true,
    hasGetQualities: true,
    hasGetQuality: true,
    hasGetHTMLVideoElement: !!getVideo,
    hasAutoQualityGetter: !!auto,
    hasAutoQualitySetter: !!autoSet,
    hasAutoMaxQualitySetter: !!autoMax,
    declaredSetQualityArity: Number.isInteger(set.length) && set.length <= 8 ? set.length : null
  };
  if (binding !== 'verified' && (requireVerified || binding !== 'field-match')) return capabilities;
  let catalog = null, catalogCount = null, current = null, autoMode = null, version = null;
  try {
    const result = list.call(obj);
    if (Array.isArray(result)) {
      catalogCount = Math.min(1000, result.length);
      catalog = result.slice(0, 24).map(safeQualityDescriptor).filter(Boolean);
    }
  } catch {}
  try {
    current = safeQualityDescriptor(get.call(obj));
  } catch {}
  try {
    const value = auto?.call(obj);
    if (typeof value === 'boolean') autoMode = value;
  } catch {}
  try {
    const value = qualityProbeMethod(obj, 'getVersion')?.call(obj);
    if (typeof value === 'string' && /^\d{1,4}(?:\.\d{1,4}){1,3}$/.test(value)) version = value;
  } catch {}
  return{
    ...capabilities,
    catalog,
    catalogCount,
    current,
    autoMode,
    version
  };
}

function locateQualityController(video, doc = document, onVerified = null) {
  if (!video) return{result: 'No video', searchedFibers: 0, searchedObjects: 0};
  const fields = [
    'mediaPlayerInstance',
    'mediaPlayer',
    'player',
    'videoPlayer',
    'playerInstance',
    'mediaPlayerRef',
    'playerRef',
    'current',
    'core',
    'instance',
    'props',
    'state'
  ];
  const examined = new Set(), fibers = new Set(), roots = [];
  let examinedObjects = 0, examinedFibers = 0, unbound = null, fieldMatched = null;
  function discover(seed, depth = 0) {
    if (!seed || (typeof seed !== 'object' && typeof seed !== 'function') || examined.has(seed) || examinedObjects >= 320 || depth > 3) return null;
    examined.add(seed);
    examinedObjects++;
    const inspected = inspectQualityController(seed, video);
    if (inspected?.binding === 'verified') {
      onVerified?.(seed);
      return inspected;
    }
    if (inspected?.binding === 'field-match') fieldMatched ??= inspected;
    if (inspected?.binding === 'unconfirmed') unbound ??= inspected;
    if (inspected?.binding === 'different-video') return null;
    for (const key of fields) {
      const hit = discover(qualityProbeData(seed, key), depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  function scan(node, ancestor) {
    if (!node || fibers.has(node)) return null;
    fibers.add(node);
    examinedFibers++;
    const state = qualityProbeData(node, 'stateNode'), props = qualityProbeData(node, 'memoizedProps');
    const likely = ancestor || qualityProbeMethod(state, 'setSrc') && qualityProbeMethod(state, 'setInitialPlaybackSettings') || qualityProbeMethod(state, 'getQualities') || fields.slice(0, 8).some(key => qualityProbeData(props, key));
    if (!likely) return null;
    const hit = discover(state) || discover(props);
    if (hit) return hit;
    if (ancestor) {
      for (let hook = qualityProbeData(node, 'memoizedState'), i = 0; hook && i < 16; hook = qualityProbeData(hook, 'next'), i++) {
        const found = discover(qualityProbeData(hook, 'memoizedState'));
        if (found) return found;
      }
    }
    return null;
  }
  function finish(result, controller = null) {
    return{result, searchedFibers: examinedFibers, searchedObjects: examinedObjects, controller};
  }
  try {
    for (let el = video, n = 0; el && n < 12; el = el.parentElement, n++) {
      for (const key of Object.keys(el)) {
        if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactInternalInstance$')) continue;
        let last = null;
        for (let node = qualityProbeData(el, key), i = 0; node && i < 100; node = qualityProbeData(node, 'return'), i++) {
          last = node;
          const hit = scan(node, true);
          if (hit) return finish('Bound controller found on active video ancestry', hit);
        }
        if (last) roots.push(last);
      }
    }
    const host = doc.querySelector?.('#root');
    if (host) for (const key of Object.keys(host)) {
      if (key.startsWith('__reactContainer$')) {
        const node = qualityProbeData(host, key);
        roots.push(qualityProbeData(qualityProbeData(node, 'stateNode'), 'current') || node);
      }
      if (key === '_reactRootContainer') {
        const root = qualityProbeData(host, key);
        roots.push(qualityProbeData(qualityProbeData(root, '_internalRoot'), 'current') || qualityProbeData(root, 'current'));
      }
    }
    const walked = new Set(), stack = roots.filter(Boolean);
    while (stack.length && walked.size < 4000 && examinedObjects < 320) {
      const node = stack.pop();
      if (!node || walked.has(node)) continue;
      walked.add(node);
      const hit = scan(node, false);
      if (hit) return finish('Bound controller found in bounded player tree', hit);
      const child = qualityProbeData(node, 'child'), sibling = qualityProbeData(node, 'sibling');
      if (sibling) stack.push(sibling);
      if (child) stack.push(child);
    }
  } catch {}
  if (fieldMatched) return finish('Controller field matches video; explicit binding unavailable', fieldMatched);
  if (unbound) return finish('Quality methods found; video binding unconfirmed', unbound);
  return finish('No matching controller found within bounded scan');
}

function createCachedQualityLocator(locate, inspect, emit = () => {}, clock = () => performance.now(), WeakRefImpl = typeof WeakRef === 'function' ? WeakRef : null) {
  let entry = null;
  function invalidate() {
    if (entry) {
      entry = null;
      emit('invalidated');
    }
  }
  function lookup(video, scope) {
    const now = clock(), cached = entry?.controller.deref();
    if (entry && cached && entry.video.deref() === video && entry.scope === scope && now >= entry.at && now - entry.at < 120000) {
      let value;
      try {
        value = inspect(cached, video, true);
      } catch {}
      if (value?.binding === 'verified' && value.catalogCount !== null && value.catalogCount !== undefined && value.current) {
        emit('hit');
        return{result: 'Revalidated cached bound controller', searchedFibers: 0, searchedObjects: 0, controller: value};
      }
    }
    invalidate();
    let verified = null;
    const answer = locate(video, controller => {
      verified = controller;
    });
    emit('scan', answer);
    if (WeakRefImpl && verified && answer?.controller?.binding === 'verified') {
      try {
        entry = {video: new WeakRefImpl(video), controller: new WeakRefImpl(verified), scope, at: now};
      } catch {}
    }
    return answer;
  }
  lookup.invalidate = invalidate;
  return lookup;
}

function createQualityCapabilityProbe(locate, emit, clock = () => performance.now()) {
  const samples = [];
  let previousKey = '', lastAt = -Infinity, lastTarget = null, lastVideo = null, pendingTarget = null;
  function heightFromDescriptor(d) {
    const m = typeof d?.resolution === 'string' && /^\d{1,5}x(\d{1,5})$/i.exec(d.resolution);
    return m ? Number(m[1]) : null;
  }
  function sample(video, channel, context, route, reason = 'periodic', targetHeight = null) {
    if (!video || !channel || video.readyState < 2 || video.paused || video.seeking || video.ended) return null;
    const now = clock(),
      mode = context.context,
      routeKind = route ? route.nativePinned ? 'verified-native' : 'independent-backup' : 'native-unrouted';
    const key = [channel, mode, route?.id ?? 0, routeKind, video.videoHeight].join('|');
    if (Number.isFinite(targetHeight)) pendingTarget = {channel, id: route?.id ?? null, height: targetHeight, at: now}; else if (pendingTarget?.channel === channel && pendingTarget.id === (route?.id ?? null) && now - pendingTarget.at <= 20000) {
      targetHeight = pendingTarget.height;
      reason = 'deferred quality follow-up';
    }
    const newTarget = Number.isFinite(targetHeight) && (targetHeight !== lastTarget || key !== previousKey);
    if (video === lastVideo && now - lastAt < 3000) return null;
    if (video === lastVideo && key === previousKey && !newTarget && now - lastAt < 45000) return null;
    previousKey = key;
    lastAt = now;
    lastVideo = video;
    if (Number.isFinite(targetHeight)) {
      lastTarget = targetHeight;
      pendingTarget = null;
    }
    let answer;
    try {
      answer = locate(video, [channel, route?.id ?? 0, routeKind].join('|'));
    } catch {
      answer = {result: 'Controller probe unavailable', searchedFibers: 0, searchedObjects: 0};
    }
    const known = route?.nativeQualityVariants || route?.nativeOriginalVariants;
    const expectedNativeHeights = [...new Set((Array.isArray(known) ? known : []).map(heightFromDescriptor).filter(Number.isFinite))].sort((a, b) => a - b).slice(0, 16);
    const \u0061\u0064vertisedMasterVariants = Number.isFinite(route?.catalogSize) && route.catalogSize > 0 ? route.catalogSize : typeof route?.master === 'string' ? (route.master.match(/^#EXT-X-STREAM-INF:/gm) || []).length : null;
    const controller = answer.controller || null, catalog = controller?.catalog || null;
    const result = {
      at: Date.now(),
      reason,
      routeKind,
      routeId: route?.id ?? null,
      context: mode,
      renderedHeight: video.videoHeight || 0,
      renderedWidth: video.videoWidth || 0,
      ready: video.readyState,
      \u0061\u0064vertisedMasterVariants,
      knownNativeHeights: expectedNativeHeights,
      targetHeight: Number.isFinite(targetHeight) ? targetHeight : null,
      targetInPlayerCatalog: Number.isFinite(targetHeight) && catalog ? (catalog.some(q => q.height === targetHeight) ? true : controller.catalogCount === catalog.length && catalog.every(q => Number.isFinite(q.height)) ? false : null) : null,
      result: answer.result,
      searchedFibers: answer.searchedFibers,
      searchedObjects: answer.searchedObjects,
      controller
    };
    if (samples.length >= 48) samples.shift();
    samples.push(result);
    emit(result);
    return result;
  }
  return{
    sample,
    snapshot: () => ({
      mode: 'read-only',
      note: 'Identifies the active player and available quality catalog. No setter is invoked; method presence does not prove adaptive behavior.',
      samples: samples.slice()
    })
  };
}
const qualityCapabilityProbe = createQualityCapabilityProbe((v, scope) => cachedQualityLocator(v, scope), sample => {
  debug('quality-capability-probe', {
    kind: sample.routeKind,
    id: sample.routeId,
    context: sample.context,
    reason: sample.reason,
    result: sample.result,
    height: sample.renderedHeight,
    qualityHeight: sample.targetHeight,
    count: sample.controller?.catalogCount,
    checked: sample.\u0061\u0064vertisedMasterVariants,
    binding: sample.controller?.binding,
    targetInPlayerCatalog: sample.targetInPlayerCatalog
  });
});
const cachedQualityLocator = createCachedQualityLocator((video, onVerified) => locateQualityController(video, document, onVerified), inspectQualityController, (kind, answer) => {
  if (kind === 'hit') performanceTotals.qualityControllerCacheHits++; else if (kind === 'invalidated') performanceTotals.qualityControllerCacheInvalidations++; else if (kind === 'scan') {
    performanceTotals.qualityControllerScans++;
    performanceTotals.qualityControllerFibersScanned += answer?.searchedFibers || 0;
    performanceTotals.qualityControllerObjectsScanned += answer?.searchedObjects || 0;
  }
});

function shieldChannel(channel, \u0070\u0072\u0065Roll = false) {
  playbackState.set(channel, {kind: 'native-continuity', at: Date.now(), \u0070\u0072\u0065Roll});
}

function createRenditionPlaybackTracker(emit) {
  let state = null, last = null;
  function sample(v, route, now, c, frames, shield = false) {
    if (!v || !route || route.catalogSize <= 1 || !route.playing || shield || v.paused || v.seeking || v.ended || v.readyState < 2 || !route.catalogHeights?.includes(v.videoHeight + 'p') || !Number.isFinite(v.currentTime)) {
      state = null;
      if (!route || route?.id !== last?.id) last = null;
      return;
    }
    const h = v.videoHeight, t = v.currentTime;
    if (!state || state.id !== route.id || state.video !== v || state.height !== h || state.context !== c.context || t < state.time || now - state.lastAt > 2000) {
      state = {
        id: route.id,
        video: v,
        height: h,
        context: c.context,
        time: t,
        frames,
        at: now,
        lastAt: now,
        samples: 1
      };
      return;
    }
    if (now - state.lastAt < 200) return;
    state.lastAt = now;
    state.samples++;
    const frameKnown = Number.isFinite(frames) && Number.isFinite(state.frames);
    if (state.samples < 3 || t - state.time < 0.5 || c.visual && frameKnown && frames <= state.frames) return;
    const evidence = c.visual && frameKnown ? 'rendered' : 'clock-advanced';
    if (last?.id === route.id && last.video === v && last.height === h && (last.evidence === 'rendered' || last.evidence === evidence)) return;
    const previousHeight = last?.id === route.id && last.video === v ? last.height : null;
    last = {id: route.id, video: v, height: h, evidence};
    emit(route, {
      id: route.id,
      qualityHeight: h,
      currentHeight: previousHeight,
      width: v.videoWidth,
      context: c.context,
      hidden: c.hidden,
      pip: c.pip,
      elapsed: now - state.at,
      result: evidence
    });
  }
  return{sample};
}
const renditionPlaybackTracker = createRenditionPlaybackTracker((route, data) => {
  route.renderedRenditionHeight = data.qualityHeight;
  debug('route-rendition-' + data.result, data);
});

function createIdleSearchCoordinator(send, cancel, emit) {
  let state = null, serial = 0, active = null;
  function stop(reason) {
    if (active) {
      const old = active;
      active = null;
      cancel(old);
      emit('cancelled', old, reason);
    }
  }
  function sample({
    channel,
    owner,
    now,
    keep,
    eligible,
    context,
    routeId = null
  }) {
    if (!keep || !channel) {
      stop('Playback resumed or context changed');
      state = null;
      return;
    }
    if (state?.channel !== channel || state?.routeId !== routeId) {
      stop('Channel or route changed');
      state = {
        channel,
        routeId,
        count: 0,
        next: now,
        started: now
      };
    }
    if (active && (active.owner !== owner || !eligible || now - active.at > 12000)) stop('Native playback, owner, or deadline changed');
    if (!eligible || !owner || active || state.count >= 6 || now < state.next || now - state.started > 70000) return;
    const job = {
      id: ++serial,
      channel,
      owner,
      routeId,
      at: now,
      context
    };
    state.count++;
    state.next = now + 8000;
    active = job;
    emit('started', job, 'No player playlist activity; fresh bounded search');
    if (!send(job)) {
      active = null;
      emit('cancelled', job, 'Player worker unavailable');
    }
  }
  return{
    sample,
    stop,
    accept(id, channel, owner, now = null) {
      return!!active && active.id === id && active.channel === channel && active.owner === owner && (now === null || now >= active.at && now - active.at <= 12000);
    },
    finish(id, channel, owner, result) {
      if (!this.accept(id, channel, owner)) return null;
      const job = active;
      active = null;
      emit('finished', job, result);
      return job;
    }
  };
}

function sendIdleJob(job, cancel = false) {
  if (job.owner === 'page') {
    if (cancel) routeState.cancelIdleSearch?.(job.id); else if (routeState.runIdleSearch) void routeState.runIdleSearch({id: job.id, channel: job.channel, routeId: job.routeId}); else return false;
    return true;
  }
  const worker = workerOrigins.get(job.owner)?.deref();
  if (!worker) return false;
  try {
    worker.postMessage(cancel ? {__continuityIdleCancel: job.id} : {__continuityIdleSearch: {id: job.id, channel: job.channel, routeId: job.routeId}});
    return true;
  } catch {
    return false;
  }
}
const idleSearchCoordinator = createIdleSearchCoordinator(sendIdleJob, job => sendIdleJob(job, true), (kind, job, reason) => {
  if (kind === 'started') {
    performanceTotals.idleSearches++;
    recordRecoveryVisibility('idleSearches', job.context.hidden, job.context.pip);
  } else if (kind === 'cancelled') performanceTotals.idleSearchCancelled++;
  debug('idle-search-' + kind, {id: job.id, channel: debugLog.alias(job.channel), reason, ...job.context});
});

function createBackgroundRestartGuard(emit, clock = () => performance.now()) {
  let channel = '',
    hidden = false,
    pip = false,
    used = false,
    held = false,
    suspected = false,
    attemptAt = 0,
    attemptSamples = 0,
    previous = null,
    lastProgress = -Infinity,
    stable = 0,
    progressSamples = 0;
  const totals = {
    attempts: 0,
    blocked: 0,
    holds: 0,
    rearmedByProgress: 0,
    rearmedByForeground: 0,
    suspectedStartups: 0,
    passThroughs: 0,
    passThroughEnded: 0
  };
  function emitState(kind, data = {}) {
    emit(kind, {...data, hidden, pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')});
  }
  function resetBudget() {
    used = false;
    held = false;
    suspected = false;
    attemptAt = 0;
    attemptSamples = 0;
    stable = 0;
    progressSamples = 0;
  }
  function context(next, visibility, isPip) {
    if (next !== channel) {
      channel = next;
      resetBudget();
      previous = null;
      lastProgress = -Infinity;
    }
    const returning = hidden && !visibility && (used || held);
    hidden = !!visibility;
    pip = !!isPip;
    if (returning) {
      totals.rearmedByForeground++;
      emitState('rearmed-foreground', {reason: 'Viewer returned to foreground'});
      resetBudget();
    }
  }
  function allow(kind) {
    if (!hidden) return true;
    if (used || held) {
      if (!held) {
        totals.blocked++;
        emitState('reset-blocked', {kind, reason: 'Restart allowance already used; wait for playback or foreground'});
      }
      return false;
    }
    used = true;
    attemptAt = clock();
    attemptSamples = 0;
    stable = 0;
    progressSamples = 0;
    lastProgress = -Infinity;
    previous = null;
    totals.attempts++;
    emitState('reset-allowed', {kind, reason: 'One background restart for this playback episode'});
    return true;
  }
  function hold(reason) {
    if (!hidden || held) return false;
    held = true;
    used = true;
    totals.holds++;
    emitState('held', {reason});
    return true;
  }
  function sample(v, routeId, now, frames, visual, eligible, expected) {
    const time = v?.currentTime, valid = !!v && !v.paused && !v.seeking && !v.ended && v.readyState >= 2 && Number.isFinite(time);
    const current = {
      v,
      id: routeId,
      now,
      time,
      frames,
      valid
    };
    const old = previous;
    if (old?.v === v && old.id === routeId && now - old.now >= 0 && now - old.now < 100 && old.valid === valid) return null;
    previous = current;
    const dt = old ? now - old.now : 0,
      delta = old ? time - old.time : NaN,
      frameDelta = old && Number.isFinite(frames) && Number.isFinite(old.frames) ? frames - old.frames : null;
    const coherent = !!(old && old.v === v && old.id === routeId && old.valid && valid && dt > 0 && Number.isFinite(delta) && (dt <= 2500 || dt <= 10000 && delta >= dt / 1000 * .65) && delta <= Math.max(0.35, dt / 1000 * 2.5) && delta >= 0);
    const advancing = eligible && coherent && delta > 0.015 && (!visual || frameDelta === null || frameDelta > 0);
    if (advancing) {
      lastProgress = now;
      stable += Math.min(dt, delta * 1000);
      progressSamples++;
      if (hidden && (used || held) && stable >= 8000 && progressSamples >= 4) {
        totals.rearmedByProgress++;
        emitState('rearmed-progress', {id: routeId, elapsed: Math.round(stable), reason: 'Actual sustained playback recovered'});
        resetBudget();
        return'recovered';
      }
    } else if (!coherent || !eligible || !valid || now - lastProgress > 1500) {
      stable = 0;
      progressSamples = 0;
      if (!valid || !coherent) lastProgress = -Infinity;
    }
    if (hidden && used && !suspected && expected && v && v.readyState < 2 && now - attemptAt >= 8000) {
      if (!old || old.now !== now) attemptSamples++;
      if (attemptSamples >= 3) {
        suspected = true;
        totals.suspectedStartups++;
        emitState('startup-suspected', {
          id: routeId,
          ready: v.readyState,
          elapsed: Math.round(now - attemptAt),
          reason: 'Player remains uninitialized after background restart'
        });
      }
    } else if (valid || !expected) attemptSamples = 0;
    return null;
  }
  function recent(v, routeId, now) {
    return!!(v && previous?.v === v && previous.id === routeId && !v.paused && !v.seeking && !v.ended && v.readyState >= 2 && now - lastProgress <= 2500);
  }
  function preserve(v, routeId, now, expected = true, continuingPiP = false) {
    return!!((hidden || pip && continuingPiP) && v && previous?.v === v && previous.id === routeId && !v.seeking && !v.ended && v.readyState >= 2 && (recent(v, routeId, now) || v.paused && !expected));
  }
  function pass(start, routeId) {
    if (start) totals.passThroughs++; else totals.passThroughEnded++;
  }
  return{
    context,
    allow,
    hold,
    sample,
    recent,
    preserve,
    pass,
    get used() {
      return hidden && used;
    },
    get held() {
      return hidden && held;
    },
    get hidden() {
      return hidden;
    },
    snapshot: () => ({
      policy: 'One background restart before sustained playback or foreground',
      allowanceUsed: !!(hidden && used),
      waitingForPlayback: !!(hidden && held),
      startupSuspected: !!(hidden && suspected),
      ...totals
    })
  };
}
const backgroundRestartGuard = createBackgroundRestartGuard((kind, data) => debug('background-recovery-' + kind, data));
const backgroundGate = (() => {
  let lastPolicy = null, lastBroadcast = -Infinity, passStall = null;
  function sync(channel = currentChannel(), v = mainVideo()) {
    const c = playbackContext(v);
    backgroundRestartGuard.context(currentChannel(), c.hidden, c.pip);
    return c;
  }
  function preserveSample(channel, route, v, c, now, expected) {
    const state = playbackState.get(channel), pass = route ? !!route.backgroundPass : !!state?.backgroundPass;
    if (!c.hidden && !(c.pip && pass)) return false;
    const qualified = route ? route.channel === channel && !!route.playing : ['clean', 'native-continuity'].includes(state?.kind);
    return!!(qualified && backgroundRestartGuard.preserve(v, route?.id ?? null, now, expected, pass));
  }
  function preserve(channel, route = routeState.current, v = mainVideo()) {
    if (currentChannel() !== channel) return false;
    const c = sync(channel, v);
    return preserveSample(channel, route, v, c, performance.now(), routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused);
  }
  function broadcast(force = false, sample = null) {
    const channel = sample ? sample.channel : currentChannel(),
      v = sample ? sample.v : mainVideo(false, channel),
      c = sample ? sample.c : sync(channel, v),
      route = routeState.current;
    const now = performance.now(),
      routeId = route?.id ?? null,
      spent = backgroundRestartGuard.used,
      held = backgroundRestartGuard.held;
    const expected = sample ? sample.expected : routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused;
    const retaining = preserveSample(channel, route, v, c, now, expected);
    const pass = route ? route.channel === channel && !!route.backgroundPass : !!playbackState.get(channel)?.backgroundPass;
    const moving = backgroundRestartGuard.recent(v, routeId, now);
    const tailReleased = !!(pass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(route));
    const intentionalPause = !!(pass && v?.paused && !expected && !v.seeking && !v.ended && v.readyState >= 2);
    const renewal = c.hidden || pass ? 2500 : route?.channel === channel && !route.nativePinned && route.playing && route.playbackConfirmed && moving ? 5000 : Infinity;
    if (!force && lastPolicy && lastPolicy.channel === channel && lastPolicy.hidden === c.hidden && lastPolicy.pip === c.pip && lastPolicy.routeId === routeId && lastPolicy.preserve === retaining && lastPolicy.spent === spent && lastPolicy.held === held && lastPolicy.pass === pass && lastPolicy.moving === moving && lastPolicy.intentionalPause === intentionalPause && lastPolicy.tailReleased === tailReleased && now - lastBroadcast < renewal) return;
    const policy = {
      channel,
      hidden: c.hidden,
      pip: c.pip,
      routeId,
      preserve: retaining,
      pass,
      moving,
      intentionalPause,
      tailReleased,
      spent,
      held,
      at: Date.now()
    };
    lastPolicy = policy;
    lastBroadcast = now;
    routeState.updateBackgroundPolicy?.(policy);
    routeState.backgroundPolicy = policy;
    for (const ref of routedWorkers) {
      const worker = ref.deref();
      if (!worker) {
        routedWorkers.delete(ref);
        continue;
      }
      try {
        worker.postMessage({__continuityBackgroundPolicy: policy});
        performanceTotals.backgroundPolicyMessages++;
      } catch {}
    }
  }
  function blocked(channel) {
    if (currentChannel() !== channel) return false;
    sync(channel);
    return backgroundRestartGuard.used;
  }
  function allow(kind, channel) {
    if (currentChannel() !== channel) return false;
    sync(channel);
    const allowed = backgroundRestartGuard.allow(kind);
    if (!allowed || backgroundRestartGuard.used) broadcast(true);
    return allowed;
  }
  function hold(route, reason) {
    const channel = route?.channel || currentChannel();
    if (!sync(channel).hidden || channel !== currentChannel()) return false;
    backgroundRestartGuard.hold(reason);
    if (route && routeState.current?.id === route.id) {
      route.backgroundHeld = true;
      route.recovering = false;
      routeSince = Date.now();
    }
    status = 'Background playback startup stalled';
    routePhase = 'Waiting for playback or foreground tab';
    routeState.recoverySearch = null;
    if (typeof cooldownQueue !== 'undefined') cooldownQueue.cancel('Background restart allowance exhausted');
    if (typeof idleSearchCoordinator !== 'undefined') idleSearchCoordinator.stop('Background player recovery held');
    publishRoute();
    return true;
  }
  function foreground() {
    const v = mainVideo(), channel = currentChannel(), c = sync(channel, v), route = routeState.current;
    if (!c.hidden && route?.backgroundHeld) {
      route.backgroundHeld = false;
      route.foregroundRecoveryAt = performance.now() + 3500;
      route.recovering = false;
      routeSince = Date.now();
      status = 'Foreground restored; checking playback';
      routePhase = status;
      transportTimedOut.rebase();
      routeRenderWatchdog.rebase();
      publishRoute();
    }
    broadcast(true);
  }
  function sample(v, channel, route, now, c, frames) {
    backgroundRestartGuard.context(channel, c.hidden, c.pip);
    const state = playbackState.get(channel), eligible = !!(state && (state.kind === 'clean' || state.kind === 'backup' || state.kind === 'native-continuity') && (!route || route.playing || route.backgroundHeld || route.backgroundPass));
    const expected = routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused;
    const result = backgroundRestartGuard.sample(v, route?.id ?? null, now, frames, c.visual, eligible, expected);
    if (result === 'recovered' && route?.backgroundHeld && routeState.current?.id === route.id) {
      route.backgroundHeld = false;
      routeSince = Date.now();
      status = 'Background playback recovered';
      routePhase = status;
      publishRoute();
    }
    if (!c.hidden && route?.foregroundRecoveryAt) {
      const moving = backgroundRestartGuard.recent(v, route.id, now);
      if (moving || v?.paused && !expected) {
        route.foregroundRecoveryAt = 0;
      } else if (now >= route.foregroundRecoveryAt) {
        route.foregroundRecoveryAt = 0;
        if (expected && !v?.ended && !v?.seeking) endRoute('Foreground recovery after background startup stalled', false);
      }
    }
    if (route?.backgroundPass && !route.backgroundHeld && AUTO_RECOVERY && expected && v && !v.seeking && !v.ended && !backgroundRestartGuard.recent(v, route.id, now)) {
      if (!passStall || passStall.id !== route.id || passStall.video !== v || now - passStall.last > 10000 || now < passStall.last) passStall = {
        id: route.id,
        video: v,
        at: now,
        last: now,
        count: 1
      }; else if (now - passStall.last >= 200) {
        passStall.last = now;
        passStall.count++;
      }
      if (passStall.count >= 3 && now - passStall.at >= 8000) {
        passStall = null;
        debug('background-recovery-pass-stalled', {id: route.id, reason: 'No observed playback progress during retained interruption', ...c});
        endRoute('Retained interruption stopped advancing; returning to native', false);
      }
    } else passStall = null;
    if (routeState.current === route) broadcast(false, {channel, v, c, expected}); else broadcast();
  }
  return{
    sync,
    broadcast,
    blocked,
    allow,
    hold,
    preserve,
    foreground,
    sample,
    pass: (start, id) => backgroundRestartGuard.pass(start, id),
    snapshot: () => backgroundRestartGuard.snapshot()
  };
})();

function requestDelayed(event) {
  const channel = String(event.channel || '').toLowerCase();
  if (!ALLOW_INDEPENDENT_BACKUP || channel !== currentChannel() || routeState.current || returningChannel) {
    debug('route-candidate-declined', {
      channel: debugLog.alias(channel),
      tokenRef: event.tokenRef,
      type: event.type,
      reason: !ALLOW_INDEPENDENT_BACKUP ? 'Disabled' : channel !== currentChannel() ? 'Other channel' : routeState.current ? 'Route already active' : 'Returning to native',
      label: event.label
    }, 'page', 2000);
    return;
  }
  if (typeof backgroundGate !== 'undefined' && (backgroundGate.blocked(channel) || backgroundGate.preserve(channel, null))) {
    debug('route-candidate-declined', {reason: 'Background playback retained or restart allowance used'}, 'page', 5000);
    return;
  }
  const last = playbackState.get(channel);
  if (last?.kind === 'backup' || last?.kind === 'clean') {
    debug('route-candidate-declined', {
      reason: last.kind === 'clean' ? 'Native already clean' : 'Already using backup',
      channel: debugLog.alias(channel)
    });
    return;
  }
  if (Date.now() < routeCooldown) {
    if (!cooldownQueue.offer({...event, channel})) debug('route-candidate-declined', {
      channel: debugLog.alias(channel),
      tokenRef: event.tokenRef,
      type: event.type,
      reason: 'Cooldown; no eligible retained candidate',
      label: event.label
    }, 'page', 2000);
    return;
  }
  cooldownQueue.cancel('A fresh backup candidate is taking priority');
  const reset = findReset();
  if (!reset) {
    debug('player-reset-unavailable', {kind: 'backup'});
    routePhase = 'Player reset unavailable; quiet fallback';
    routeCooldown = Date.now() + 8000;
    return;
  }
  const carrying = !!last?.backgroundPass, carryVideo = carrying ? mainVideo() : null;
  if (carrying && carryVideo?.paused && !routeRenderWatchdog.wantsPlayback(channel)) return;
  if (carrying && backgroundRestartGuard.recent(carryVideo, null, performance.now()) && (!Number.isFinite(event.verifiedAt) || Date.now() - event.verifiedAt < 0 || Date.now() - event.verifiedAt > 2000)) return;
  const route = {...event, channel, id: ++routeId, returnAfter: nativeReturnHold.get(channel) || 0};
  if (event.cooldownReverified) {
    performanceTotals.cooldownSwitches++;
    debug('route-cooldown-switch', {id: route.id, channel: debugLog.alias(channel), type: route.type, label: route.label});
  }
  if (typeof idleSearchCoordinator !== 'undefined') idleSearchCoordinator.stop('Verified route selected');
  routeState.recoverySearch = null;
  routeState.current = route;
  status = 'Verified backup found; switching player';
  routePhase = 'Resetting to ' + event.label;
  routeSince = Date.now();
  shieldChannel(channel, event.\u0070\u0072\u0065Roll);
  protect(mainVideo(), channel, performance.now());
  publishRoute();
  setTimeout(() => {
    if (routeState.current?.id !== route.id || currentChannel() !== channel) return;
    if (carrying) {
      const c = playbackContext(carryVideo);
      if (carryVideo?.paused && !routeRenderWatchdog.wantsPlayback(channel) || (c.pip || c.hidden) && backgroundRestartGuard.recent(carryVideo, null, performance.now())) {
        routeState.current = null;
        playbackState.set(channel, last);
        publishRoute();
        return;
      }
    }
    if (typeof backgroundGate !== 'undefined' && (backgroundGate.preserve(channel, null) || !backgroundGate.allow('backup', channel))) {
      routeState.current = null;
      publishRoute();
      return;
    }
    try {
      debug('player-reset-request', {kind: 'backup', id: route.id, label: route.label});
      reset();
      debug('player-reset-returned', {kind: 'backup', id: route.id});
    } catch {
      debug('player-reset-failed', {kind: 'backup', id: route.id});
      routeState.current = null;
      publishRoute();
      routeCooldown = Date.now() + 12000;
      routePhase = 'Player reset failed; quiet fallback';
    }
  }, 100);
}

function endRoute(reason, goLive, \u0070\u0072\u0065RollOverride) {
  const route = routeState.current;
  if (!route) return;
  if (typeof backgroundGate !== 'undefined' && route.backgroundPass && backgroundGate.preserve(route.channel, route)) return;
  if (typeof backgroundGate !== 'undefined' && backgroundGate.blocked(route.channel)) {
    backgroundGate.hold(route, reason);
    return;
  }
  if (route.qualitySwitch && route.qualityRollback && currentChannel() === route.channel) {
    const reset = findReset(), old = route.qualityRollback;
    if (reset) {
      if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('quality-rollback', route.channel)) {
        backgroundGate.hold(route, reason);
        return;
      }
      qualityRollbacks++;
      lastQuality = 'Upgrade failed; restoring previous verified rendition';
      debug('quality-rollback', {id: route.id, reason, label: old.label, tokenRef: old.tokenRef});
      routeState.current = {
        ...route,
        ...old,
        id: ++routeId,
        backgroundHeld: false,
        backgroundPass: false,
        foregroundRecoveryAt: 0,
        transportReady: false,
        playbackConfirmed: false,
        catalogFallback: false,
        renderedRenditionHeight: null,
        catalogSize: 0,
        catalogHeights: [],
        activeRenditionHeight: null,
        playing: false,
        qualitySwitch: false,
        qualityRollback: null,
        qualityRestoring: true,
        qualityAfter: Date.now() + 60000,
        checkedEdge: old.checkedEdge,
        \u0070\u0072\u0065Roll: false
      };
      status = 'Restoring previous verified quality';
      routePhase = status;
      routeSince = Date.now();
      shieldChannel(route.channel, false);
      protect(mainVideo(), route.channel, performance.now());
      publishRoute();
      try {
        debug('player-reset-request', {kind: 'quality-rollback', id: routeState.current.id});
        reset();
        debug('player-reset-returned', {kind: 'quality-rollback'});
        return;
      } catch {
        debug('player-reset-failed', {kind: 'quality-rollback'});
        return endRoute('Quality rollback failed; returning to native', false, false);
      }
    }
  }
  const reset = currentChannel() === route.channel ? findReset() : null;
  if (reset && typeof backgroundGate !== 'undefined' && !backgroundGate.allow('native', route.channel)) {
    backgroundGate.hold(route, reason);
    return;
  }
  if (route.nativePinned) nativeReturnHold.set(route.channel, Date.now() + 30000);
  const lostAt = Date.now();
  routeState.recoverySearch = !goLive && !route.nativePinned ? {id: route.id, channel: route.channel, at: lostAt, until: lostAt + 12000} : null;
  routeState.current = null;
  publishRoute();
  routeCooldown = lostAt + (goLive ? 0 : route.nativePinned ? 0 : 12000);
  routePhase = reason;
  status = reason;
  routeSince = Date.now();
  if (currentChannel() !== route.channel) return;
  returningChannel = route.channel;
  shieldChannel(route.channel, typeof \u0070\u0072\u0065RollOverride === 'boolean' ? \u0070\u0072\u0065RollOverride : !!(!route.playing && route.\u0070\u0072\u0065Roll));
  protect(mainVideo(), route.channel, performance.now());
  debug('route-ending', {id: route.id, reason, kind: goLive ? 'live' : 'fallback'});
  if (reset) {
    try {
      debug('player-reset-request', {kind: 'native', id: route.id});
      reset();
      debug('player-reset-returned', {kind: 'native', id: route.id});
      if (goLive) liveReturns++;
    } catch {
      debug('player-reset-failed', {kind: 'native', id: route.id});
      routePhase = 'Return reset failed; reload channel';
    }
  } else {
    debug('player-reset-unavailable', {kind: 'native'});
    routePhase = 'Return reset unavailable; reload channel';
  }
}

function deferOptionalReset(context) {
  return!!context.hidden;
}

function deferRouteReset(route, kind, event) {
  const c = playbackContext(mainVideo());
  if (!deferOptionalReset(c)) return false;
  const now = Date.now(), last = route.optionalDeferredAt?.[kind];
  if (!Number.isFinite(last) || now - last >= 10000) {
    (route.optionalDeferredAt ??= {})[kind] = now;
    performanceTotals.optionalResetsDeferred++;
    recordRecoveryVisibility('optionalResetsDeferred', c.hidden, c.pip);
    if (kind === 'verified-native') {
      performanceTotals.nativeReturnsDeferred++;
      recordRecoveryVisibility('deferredReturns', c.hidden, c.pip);
    }
    debug('route-optional-deferred', {
      id: route.id,
      kind,
      reason: 'Background playback takes priority; await fresh verification in foreground',
      qualityHeight: event.candidate?.nativeHeight,
      ...c
    });
    try {
      if (kind === 'quality' && typeof qualityCapabilityProbe !== 'undefined') qualityCapabilityProbe.sample(mainVideo(), route.channel, c, route, 'deferred quality upgrade', event.candidate?.nativeHeight);
    } catch {}
  }
  return true;
}

function canCommitPassRecovery(route, event) {
  const v = mainVideo(), c = playbackContext(v), age = Date.now() - event.verifiedAt;
  return!!(route.backgroundPass && !(typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(route)) && !route.recovering && !c.hidden && !c.pip && v && !v.paused && !v.seeking && !v.ended && v.readyState >= 2 && age >= 0 && age <= 2000 && backgroundRestartGuard.recent(v, route.id, performance.now()));
}

function handleRouteEvent(event) {
  const route = routeState.current;
  if (!route || route.id !== event.id || route.channel !== event.channel || currentChannel() !== route.channel) return;
  if (event.routeEvent === 'background-pass') {
    const first = !route.backgroundPass;
    route.backgroundPass = true;
    route.recovering = false;
    route.stagnant = false;
    routeSince = Date.now();
    if (first) {
      if (typeof backgroundGate !== 'undefined') backgroundGate.pass(true, route.id);
      trackContinuity('continuity-event', event, route.channel);
      status = 'Retaining existing player through interruption';
      routePhase = 'Native media progressing through interruption';
    }
    shieldChannel(route.channel, !!event.\u0070\u0072\u0065Roll);
    protect(mainVideo(), route.channel, performance.now());
    if (first) publishRoute();
    return;
  }
  if (event.routeEvent === 'background-pass-ended') {
    if (route.backgroundPass && typeof backgroundGate !== 'undefined') backgroundGate.pass(false, route.id);
    route.backgroundPass = false;
    route.recovering = false;
    routeSince = Date.now();
    if (route.nativePinned) trackContinuity('native-clean', {nativeHeight: route.activeRenditionHeight || route.nativeHeight}, route.channel);
    playbackState.set(route.channel, {kind: route.nativePinned ? 'clean' : 'backup', at: Date.now(), \u0070\u0072\u0065Roll: false});
    status = 'Existing source clean again; waiting for playback evidence';
    routePhase = status;
    publishRoute();
    return;
  }
  if (route.backgroundPass && ['upgrade', 'live-ready', 'quality-ready', 'stagnation-ready'].includes(event.routeEvent)) return;
  if (event.routeEvent === 'catalog-ready') {
    route.catalogSize = Math.max(1, Math.min(6, Number(event.count) || 1));
    route.catalogHeights = (event.variants || []).filter(v => typeof v === 'string' && /^\d{1,4}p$/.test(v)).slice(0, 6);
    route.activeRenditionHeight = null;
    lastQuality = route.catalogSize > 1 ? 'Player-managed quality: ' + route.catalogHeights.join(', ') : 'Single verified rendition';
    return;
  }
  if (event.routeEvent === 'rendition-requested') {
    if (Number.isFinite(event.qualityHeight)) {
      route.activeRenditionHeight = event.qualityHeight;
      route.activeRenditionFps = Number(event.fps) || null;
      route.stagnant = false;
      route.stagnantEdge = undefined;
    }
    return;
  }
  if (event.routeEvent === 'catalog-fallback-checking') {
    if (route.backgroundHeld && typeof backgroundGate !== 'undefined' && backgroundGate.blocked(route.channel)) return;
    route.backgroundPass = false;
    if (route.catalogSize > 1 && !route.recovering) {
      route.recovering = true;
      routeSince = Date.now();
      status = 'Rendition no longer verified; checking single-quality fallback';
      routePhase = status;
      if (event.roll || /gained Continuity markers/i.test(event.reason || '')) {
        trackContinuity('continuity-event', event, route.channel);
        if (!route.nativePinned) trackContinuity('backup-loss', {type: route.type}, route.channel);
      }
      shieldChannel(route.channel, event.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c');
      protect(mainVideo(), route.channel, performance.now());
      publishRoute();
    }
    return;
  }
  if (event.routeEvent === 'direct-backup-ready') {
    const optional = event.kind === 'optional',
      next = event.candidate,
      v = mainVideo(),
      c = playbackContext(v),
      age = Date.now() - event.verifiedAt;
    if (!route.nativePinned || (!optional && !route.recovering) || optional && (!canCommitPassRecovery(route, event) || !route.playing)) return;
    if (!optional && route.backgroundPass || route.backgroundHeld || route.qualitySwitch || route.qualityRestoring || c.hidden || c.pip || !v || v.seeking || v.ended || v.paused && !routeRenderWatchdog.wantsPlayback(route.channel) || age < 0 || age > 2000 || !Number.isFinite(age) || !next?.variant || !next.master || next.tokenRef === route.tokenRef || !Number.isFinite(next.checkedEdge)) {
      if (optional) return;
      endRoute('Direct backup no longer eligible; returning to native', false, event.\u0070\u0072\u0065Roll);
      return;
    }
    const reset = findReset();
    if (!reset) {
      if (optional) return;
      endRoute('Direct backup reset unavailable', false, event.\u0070\u0072\u0065Roll);
      return;
    }
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('direct-backup', route.channel)) {
      if (!optional) backgroundGate.hold(route, 'Direct backup restart unavailable');
      return;
    }
    const returnAfter = Date.now() + 30000;
    nativeReturnHold.set(route.channel, returnAfter);
    routeState.recoverySearch = null;
    routeState.current = {
      ...next,
      channel: route.channel,
      id: ++routeId,
      nativePinned: false,
      directBackup: true,
      returnAfter,
      playing: false,
      \u0070\u0072\u0065Roll: !!event.\u0070\u0072\u0065Roll
    };
    status = 'Switching directly to freshly verified backup';
    routePhase = status;
    routeSince = Date.now();
    shieldChannel(route.channel, !!event.\u0070\u0072\u0065Roll);
    protect(v, route.channel, performance.now());
    publishRoute();
    performanceTotals.directBackupSwitches++;
    if (optional) trackContinuity('pass-independent-switch', event, route.channel);
    try {
      debug('player-reset-request', {kind: 'direct-backup', id: routeState.current.id});
      reset();
      debug('player-reset-returned', {kind: 'direct-backup'});
    } catch {
      debug('player-reset-failed', {kind: 'direct-backup'});
      endRoute('Direct backup reset failed; returning to native', false, event.\u0070\u0072\u0065Roll);
    }
    return;
  }
  if (event.routeEvent === 'catalog-fallback-ready' || event.routeEvent === 'pass-recovery-ready') {
    const optional = event.routeEvent === 'pass-recovery-ready', next = event.candidate;
    if (optional && !canCommitPassRecovery(route, event)) return;
    if (!optional && (route.catalogSize <= 1 || !route.recovering) || !next?.variant || !next.master || next.tokenRef !== route.tokenRef || !Number.isFinite(next.checkedEdge)) return;
    const reset = findReset();
    if (!reset) {
      if (!optional) endRoute('Verified catalog fallback unavailable', false);
      return;
    }
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('catalog-fallback', route.channel)) {
      backgroundGate.hold(route, 'No second background restart for catalog fallback');
      return;
    }
    routeState.current = {
      ...route,
      ...next,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      playing: false,
      recovering: false,
      catalogFallback: true,
      forceSingle: true,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      renderedRenditionHeight: null,
      stagnant: false,
      stagnantEdge: undefined,
      \u0070\u0072\u0065Roll: false,
      qualityAfter: Date.now() + 60000
    };
    status = 'Restoring verified single rendition';
    routePhase = status;
    routeSince = Date.now();
    shieldChannel(route.channel, false);
    protect(mainVideo(), route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {kind: 'catalog-fallback', id: routeState.current.id, qualityHeight: event.qualityHeight});
      reset();
      debug('player-reset-returned', {kind: 'catalog-fallback', id: routeState.current.id});
    } catch {
      debug('player-reset-failed', {kind: 'catalog-fallback', id: routeState.current.id});
      endRoute('Single-rendition fallback reset failed', false);
    }
    return;
  }
  if (event.routeEvent === 'playlist-stagnant') {
    route.stagnant = true;
    route.stagnantEdge = event.lastPdt;
    routeSince = Date.now();
    status = 'Routed playlist is not advancing';
    routePhase = 'Waiting for new media; ' + route.label;
    return;
  }
  if (event.routeEvent === 'playlist-resumed') {
    route.stagnant = false;
    routeSince = Date.now();
    status = 'Playlist advancing again';
    return;
  }
  if (event.routeEvent === 'stagnation-checking' || event.routeEvent === 'stagnation-exhausted') return;
  if (event.routeEvent === 'stagnation-ready') {
    const next = event.candidate, now = Date.now(), v = mainVideo();
    if (!AUTO_RECOVERY || !route.nativePinned || !route.playing || !route.stagnant || route.recovering || route.qualitySwitch || route.staleSwitch || now < (route.staleRecoveryAfter || 0) || shielded || !v || v.seeking || v.ended || !bufferTracker.canSwitch(v, route.channel, performance.now(), bufferedAhead(v)) || !next?.variant || !next?.master || next.tokenRef !== route.tokenRef || !MIN_FALLBACK_HEIGHT || !Number.isFinite(next.nativeHeight) || next.nativeHeight < MIN_FALLBACK_HEIGHT || next.nativeHeight >= (route.activeRenditionHeight || route.nativeHeight) || !Number.isFinite(next.checkedEdge) || !Number.isFinite(event.lastPdt) || next.checkedEdge < event.lastPdt + 2000 || route.stagnantEdge !== event.lastPdt) {
      debug('stagnation-switch-deferred', {id: route.id, reason: 'No current eligible buffering episode or verified alternative'});
      return;
    }
    const reset = findReset();
    if (!reset) {
      debug('stagnation-switch-deferred', {id: route.id, reason: 'Player reset unavailable'});
      return;
    }
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('stagnation', route.channel)) {
      backgroundGate.hold(route, 'Stagnation recovery already attempted in background');
      return;
    }
    performanceTotals.stagnationSwitches++;
    recordRecoveryVisibility('stagnationSwitches', document.hidden, playbackContext(v).pip);
    routeState.current = {
      ...route,
      ...next,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      catalogFallback: false,
      renderedRenditionHeight: null,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      staleRecoveryId: routeId,
      playing: false,
      stagnant: false,
      staleSwitch: true,
      staleBaselineEdge: event.lastPdt,
      staleRecoveryAfter: now + 60000,
      qualityAfter: now + 30000,
      \u0070\u0072\u0065Roll: false
    };
    status = 'Recovering through a verified advancing lower rendition';
    routePhase = status;
    routeSince = now;
    shieldChannel(route.channel, false);
    protect(v, route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {
        kind: 'stagnation',
        id: routeState.current.id,
        qualityHeight: next.nativeHeight,
        currentHeight: route.nativeHeight,
        hidden: document.hidden
      });
      reset();
      debug('player-reset-returned', {kind: 'stagnation'});
    } catch {
      debug('player-reset-failed', {kind: 'stagnation'});
      endRoute('Stagnation recovery reset failed; returning to native', false, false);
    }
    return;
  }
  if (event.routeEvent === 'master-routed') {
    status = 'Verified playlist routed; waiting for playback';
    routePhase = route.nativePinned ? 'Verified native master routed; waiting for media' : 'Backup master routed; waiting for media';
    routeSince = Date.now();
  }
  if (event.routeEvent === 'standby-checking') {
    if (route.backgroundHeld && typeof backgroundGate !== 'undefined' && backgroundGate.blocked(route.channel)) return;
    route.backgroundPass = false;
    if (!route.recovering) {
      route.recovering = true;
      routeSince = Date.now();
      status = 'Checking recent backup alternatives';
      routePhase = status;
      trackContinuity('continuity-event', event, route.channel);
      trackContinuity('backup-loss', {type: route.type}, route.channel);
      shieldChannel(route.channel, event.\u0070\u0072\u0065Roll === true);
      protect(mainVideo(), route.channel, performance.now());
      publishRoute();
    }
    return;
  }
  if (event.routeEvent === 'standby-ready' && route.recovering || event.routeEvent === 'pass-standby-ready') {
    const optional = event.routeEvent === 'pass-standby-ready';
    if (optional && !canCommitPassRecovery(route, event)) return;
    const next = event.candidate, reset = findReset();
    if (!reset || !next?.variant || !next?.master) {
      if (!optional) endRoute('Secondary backup reset unavailable', false, event.\u0070\u0072\u0065Roll);
      return;
    }
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('standby', route.channel)) {
      backgroundGate.hold(route, 'Standby recovery already attempted in background');
      return;
    }
    routeState.current = {
      ...route,
      ...next,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      catalogFallback: false,
      renderedRenditionHeight: null,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      forceSingle: route.catalogSize > 1,
      playing: false,
      recovering: false,
      standbySwitch: true,
      standbyHops: (route.standbyHops || 0) + 1,
      standbys: event.standbys || [],
      \u0070\u0072\u0065Roll: !!event.\u0070\u0072\u0065Roll
    };
    status = 'Switching directly to reverified backup';
    routePhase = status;
    routeSince = Date.now();
    shieldChannel(route.channel, !!event.\u0070\u0072\u0065Roll);
    protect(mainVideo(), route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {kind: 'standby', id: routeState.current.id, label: next.label, tokenRef: next.tokenRef});
      reset();
      debug('player-reset-returned', {kind: 'standby'});
    } catch {
      debug('player-reset-failed', {kind: 'standby'});
      endRoute('Secondary backup reset failed', false, event.\u0070\u0072\u0065Roll);
    }
    return;
  }
  if (event.routeEvent === 'playing') {
    if (route.recovering) return;
    route.transportReady = true;
    if (route.backgroundPass && typeof backgroundGate !== 'undefined') backgroundGate.pass(false, route.id);
    route.backgroundPass = false;
    route.stagnant = false;
    route.stagnantEdge = undefined;
    if (!route.playing) {
      route.playing = true;
      if (route.cooldownReverified) {
        performanceTotals.cooldownRouted++;
        route.cooldownReverified = false;
        debug('route-cooldown-routed', {id: route.id, channel: debugLog.alias(route.channel), type: route.type, label: route.label});
      }
      if (!route.nativePinned) {
        trackContinuity('backup-playing', {standby: !!route.standbySwitch, type: route.type}, route.channel);
        if (route.standbySwitch) {
          standbySwitches++;
          route.standbySwitch = false;
        }
      } else trackContinuity('native-clean', {nativeHeight: route.nativeHeight}, route.channel);
      if (route.catalogFallback) {
        route.catalogFallback = false;
        lastQuality = 'Verified single rendition restored';
      } else if (route.staleSwitch) {
        performanceTotals.stagnationSwitchesSucceeded++;
        lastQuality = 'Recovered through ' + route.nativeHeight + 'p; higher quality will be rechecked';
        debug('stagnation-switch-playing', {id: route.id, qualityHeight: route.nativeHeight});
      } else if (route.qualitySwitch) {
        lastQuality = 'Verified ' + route.nativeHeight + 'p playlist; awaiting playback';
        debug('quality-playlist-routed', {id: route.id, label: route.label, qualityHeight: route.nativeHeight, tokenRef: route.tokenRef});
      } else if (route.qualityRestoring) {
        lastQuality = 'Rollback playlist routed; awaiting playback';
        debug('quality-rollback-routed', {id: route.id, label: route.label});
      } else if (!route.nativePinned) {
        delaySwitches++;
        const now = Date.now();
        if (now - (recentEvents.get(route.channel) || 0) > 30000) interceptedEvents++;
        recentEvents.set(route.channel, now);
      } else liveReturns++;
      if (route.directBackup) {
        route.directBackup = false;
        performanceTotals.directBackupRouted++;
      }
      route.\u0070\u0072\u0065Roll = false;
      route.staleSwitch = false;
      route.stagnant = false;
      route.idleSearchId = null;
      publishRoute();
    }
    status = route.backgroundHeld ? 'Background player awaiting playback' : route.playbackConfirmed ? (route.nativePinned ? 'Verified native playback' : 'Verified clean backup playback') : 'Verified playlist; awaiting actual playback';
    routePhase = route.backgroundHeld ? 'Waiting for playback or foreground tab' : (route.nativePinned ? 'Verified native live: ' : 'Independent backup: ') + (event.label || route.label) + (route.playbackConfirmed ? '' : ' (awaiting playback)');
    routeSince = Date.now();
    lastBackupAt.set(route.channel, Date.now());
    playbackState.set(route.channel, {kind: route.nativePinned ? 'clean' : 'backup', at: Date.now(), \u0070\u0072\u0065Roll: false});
  }
  if (event.routeEvent === 'upgrade' && !route.nativePinned && !route.recovering && !route.stagnant && route.playing && Date.now() - (route.upgradedAt || 0) > 15000) {
    if (deferRouteReset(route, 'backup-upgrade', event)) return;
    const reset = findReset();
    if (!reset) return;
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('upgrade', route.channel)) {
      backgroundGate.hold(route, 'Backup upgrade deferred after background restart');
      return;
    }
    routeState.current = {
      ...route,
      ...event.candidate,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      catalogFallback: false,
      renderedRenditionHeight: null,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      forceSingle: false,
      playing: false,
      upgradedAt: Date.now()
    };
    status = 'Switching to newer verified backup';
    routePhase = 'Switching to newer compatible backup';
    routeSince = Date.now();
    shieldChannel(route.channel, route.\u0070\u0072\u0065Roll);
    protect(mainVideo(), route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {kind: 'upgrade', id: routeState.current.id});
      reset();
      debug('player-reset-returned', {kind: 'upgrade'});
    } catch {
      debug('player-reset-failed', {kind: 'upgrade'});
      endRoute('Backup upgrade reset failed', false);
    }
  }
  if ((event.routeEvent === 'live-ready' || event.routeEvent === 'pass-native-ready') && !route.nativePinned && !route.recovering) {
    if (event.routeEvent === 'pass-native-ready' && (!canCommitPassRecovery(route, event) || !Number.isFinite(event.candidate?.checkedEdge))) return;
    if (!(route.stagnant && bufferTracker.canSwitch(mainVideo(), route.channel, performance.now(), bufferedAhead(mainVideo()))) && deferRouteReset(route, 'verified-native', event)) return;
    const next = event.candidate;
    if (!next?.variant || !next?.master) {
      debug('verified-return-deferred', {reason: 'No verified native master'});
      return;
    }
    const reset = findReset();
    if (!reset) {
      debug('verified-return-deferred', {reason: 'Player reset unavailable'});
      return;
    }
    if (typeof backgroundGate !== 'undefined' && !backgroundGate.allow('verified-native', route.channel)) {
      backgroundGate.hold(route, 'Native return deferred after background restart');
      return;
    }
    routeState.current = {
      ...route,
      ...next,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      catalogFallback: false,
      renderedRenditionHeight: null,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      forceSingle: false,
      nativePinned: true,
      playing: false,
      \u0070\u0072\u0065Roll: false,
      qualityAfter: Date.now() + 8000
    };
    status = 'Returning to verified native playback';
    routePhase = 'Returning through verified ' + (event.monitorRole || 'native') + ' session';
    routeSince = Date.now();
    shieldChannel(route.channel, route.\u0070\u0072\u0065Roll);
    protect(mainVideo(), route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {kind: 'verified-native', id: routeState.current.id, tokenRef: next.tokenRef});
      reset();
      debug('player-reset-returned', {kind: 'verified-native'});
    } catch {
      debug('player-reset-failed', {kind: 'verified-native'});
      endRoute('Verified native reset failed', false);
    }
  }
  if (event.routeEvent === 'quality-ready' && !(route.catalogSize > 1) && route.nativePinned && route.playing && !route.stagnant && !route.qualitySwitch && !route.qualityRestoring && routeRenderWatchdog.hasConfirmed(route) && Date.now() >= (route.qualityAfter || 0)) {
    const next = event.candidate;
    if (!next?.variant || !next?.master || next.tokenRef !== route.tokenRef || next.nativeHeight <= route.nativeHeight || !Number.isFinite(next.checkedEdge)) {
      debug('quality-declined', {reason: 'Not a higher rendition of the pinned native session', qualityHeight: next?.nativeHeight});
      return;
    }
    if (deferRouteReset(route, 'quality', event)) return;
    const reset = findReset();
    if (reset && typeof backgroundGate !== 'undefined' && !backgroundGate.allow('quality', route.channel)) {
      backgroundGate.hold(route, 'Quality recovery deferred after background restart');
      return;
    }
    if (!reset) {
      lastQuality = 'Player reset unavailable; keeping current quality';
      debug('quality-declined', {reason: 'Player reset unavailable'});
      route.qualityAfter = Date.now() + 30000;
      publishRoute();
      return;
    }
    const old = {
      variant: route.variant,
      master: route.master,
      label: route.label,
      type: route.type,
      tokenRef: route.tokenRef,
      checkedEdge: route.checkedEdge,
      nativeHeight: route.nativeHeight,
      nativeResolution: route.nativeResolution,
      nativeCodecs: route.nativeCodecs,
      nativeFps: route.nativeFps,
      nativeBandwidth: route.nativeBandwidth,
      nativeQualityVariants: route.nativeQualityVariants,
      renditionChoices: route.renditionChoices
    };
    qualityAttempts++;
    lastQuality = 'Switching to verified ' + next.nativeHeight + 'p';
    routeState.current = {
      ...route,
      ...next,
      id: ++routeId,
      backgroundHeld: false,
      backgroundPass: false,
      foregroundRecoveryAt: 0,
      transportReady: false,
      playbackConfirmed: false,
      catalogFallback: false,
      renderedRenditionHeight: null,
      catalogSize: 0,
      catalogHeights: [],
      activeRenditionHeight: null,
      playing: false,
      \u0070\u0072\u0065Roll: false,
      qualitySwitch: true,
      qualityRollback: old,
      qualityAfter: Date.now() + 20000
    };
    status = 'Recovering higher verified native quality';
    routePhase = lastQuality;
    routeSince = Date.now();
    shieldChannel(route.channel, false);
    protect(mainVideo(), route.channel, performance.now());
    publishRoute();
    try {
      debug('player-reset-request', {
        kind: 'quality',
        id: routeState.current.id,
        qualityHeight: next.nativeHeight,
        currentHeight: route.nativeHeight,
        tokenRef: next.tokenRef
      });
      reset();
      debug('player-reset-returned', {kind: 'quality'});
    } catch {
      debug('player-reset-failed', {kind: 'quality'});
      endRoute('Quality reset failed', false, false);
    }
  }
  if (event.routeEvent === 'failed') {
    if (event.roll || /gained Continuity markers/i.test(event.reason || '')) {
      trackContinuity('continuity-event', event, route.channel);
      if (!route.nativePinned && !route.recovering && /gained Continuity markers/i.test(event.reason || '')) trackContinuity('backup-loss', {type: route.type}, route.channel);
    }
    endRoute(event.reason + '; returning to native', false, event.\u0070\u0072\u0065Roll);
  }
}
install(window, report, MIN_FALLBACK_HEIGHT, null, STRICT_CONTINUITY_SEGMENTS, BLOCK_CONTINUITY_ENDPOINT, ALLOW_INDEPENDENT_BACKUP ? routeState : null, true, engineLogState, ADAPTIVE_REQUEST_PROTECTION);

function makeWorkerCodecProbe() {
  let counter = 0;
  const pending = new Map();
  self.addEventListener('message', event => {
    const data = event.data;
    if (!data || !Object.hasOwn(data, '__continuityCodecAnswer')) return;
    const item = pending.get(data.__continuityCodecAnswer);
    if (!item) return;
    event.stopImmediatePropagation();
    clearTimeout(item.timer);
    pending.delete(data.__continuityCodecAnswer);
    item.resolve(typeof data.supported === 'boolean' ? data.supported : null);
  }, true);
  return codecs => new Promise(resolve => {
    const id = ++counter;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(null);
    }, 400);
    pending.set(id, {timer, resolve});
    self.postMessage({__continuityCodecQuestion: id, codecs});
  });
}

function makeWorkerReporter(post, delay = 150, limit = 32) {
  let queue = [], timer = null;
  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    post({__localContinuityBatch: batch});
  }
  const send = event => {
    const diagnostic = event && typeof event === 'object' && !event.playback && !event.status && !event.routeEvent && !event.routeCandidate && !event.continuityPreparation && !event.engineError && (event.requestMetric || event.playlistSample || event.diagnostic || event.catalog || event.probeResult || event.probeStarted || event.masterMap || event.tokenMetadata || event.tokenFingerprint || event.sourceCodec || event.requestProtectionDeferred || event.catalogFallbackCheck || event.performanceCounters === true && event.periodic === true);
    const at = Date.now();
    if (!diagnostic) {
      flush();
      post({__localContinuity: event, __continuityAt: at});
      return;
    }
    queue.push({at, event});
    if (queue.length >= limit) flush(); else if (timer === null) timer = setTimeout(flush, delay);
  };
  send.flush = flush;
  return send;
}
let workerStaticSource = null;

function workerBootstrap(source) {
  if (workerStaticSource === null) {
    workerStaticSource = 'self.addEventListener("message",e=>{const d=e.data;if(!d)return;if(Object.hasOwn(d,"__continuityRoute")){e.stopImmediatePropagation();__tcRoute.current=d.__continuityRoute;__tcRoute.recoverySearch=d.__continuityRecoverySearch;__tcRoute.cancelObsolete?.();}else if(Object.hasOwn(d,"__continuityBackgroundPolicy")){e.stopImmediatePropagation();if(__tcRoute.updateBackgroundPolicy)__tcRoute.updateBackgroundPolicy(d.__continuityBackgroundPolicy);else __tcRoute.backgroundPolicy=d.__continuityBackgroundPolicy;}else if(Object.hasOwn(d,"__continuityIdleSearch")){e.stopImmediatePropagation();void __tcRoute.runIdleSearch?.(d.__continuityIdleSearch);}else if(Object.hasOwn(d,"__continuityIdleCancel")){e.stopImmediatePropagation();__tcRoute.cancelIdleSearch?.(d.__continuityIdleCancel);}else if(Object.hasOwn(d,"__continuityLogging")){e.stopImmediatePropagation();if(["minimal","adaptive","verbose"].includes(d.__continuityLogging))__tcLog.mode=d.__continuityLogging;}else if(Object.hasOwn(d,"__continuityTelemetry")){e.stopImmediatePropagation();__tcLog.updateTelemetry?.(d.__continuityTelemetry);}else if(Number.isInteger(d.__continuityFlushPerformance)){e.stopImmediatePropagation();__tcLog.flushPerformance?.();__tcReport.flush?.();self.postMessage({__continuityPerformanceFlushed:d.__continuityFlushPerformance});}},true);' + 'const __tcReport=(' + makeWorkerReporter.toString() + ')(s=>self.postMessage(s));(' + install.toString() + ')(self,__tcReport,' + MIN_FALLBACK_HEIGHT + ',(' + makeWorkerCodecProbe.toString() + ')(),' + STRICT_CONTINUITY_SEGMENTS + ',' + BLOCK_CONTINUITY_ENDPOINT + ',' + ALLOW_INDEPENDENT_BACKUP + '?__tcRoute:null,true,__tcLog,' + ADAPTIVE_REQUEST_PROTECTION + ');';
  } else performanceTotals.workerBootstrapReuse++;
  const log = typeof engineLogState === 'undefined' ? {mode: loggingMode} : {
    mode: loggingMode,
    steady: engineLogState.steady,
    paused: engineLogState.paused,
    channel: engineLogState.channel,
    routeId: engineLogState.routeId
  };
  return'const __tcRoute={current:' + JSON.stringify(routeState.current) + ',recoverySearch:' + JSON.stringify(routeState.recoverySearch || null) + ',backgroundPolicy:' + JSON.stringify(routeState.backgroundPolicy || null) + '};const __tcLog=' + JSON.stringify(log) + ';' + workerStaticSource + 'importScripts(' + JSON.stringify(source) + ');';
}
let performanceFlushId = 0;
const performanceFlushPending = new Map();

function flushPerformanceForExport(timeoutMs = 750) {
  engineLogState.flushPerformance?.();
  const refs = [];
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    refs.push([ref, worker]);
  }
  if (!refs.length) return Promise.resolve({requested: 0, responded: 0, unavailable: 0, timedOut: 0});
  const id = ++performanceFlushId, pending = new Set(refs.map(([ref]) => ref));
  return new Promise(resolve => {
    const result = {requested: refs.length, responded: 0, unavailable: 0, timedOut: 0};
    let timer = null, done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      performanceFlushPending.delete(id);
      result.timedOut = pending.size;
      resolve(result);
    };
    const ack = ref => {
      if (pending.delete(ref)) {
        result.responded++;
        if (!pending.size) finish();
      }
    };
    performanceFlushPending.set(id, ack);
    timer = setTimeout(finish, timeoutMs);
    for (const[ref, worker]of refs) try {
      worker.postMessage({__continuityFlushPerformance: id});
    } catch {
      if (pending.delete(ref)) result.unavailable++;
    }
    if (!pending.size) finish();
  });
}
const NativeWorker = window.Worker;
let debugWorkerCounter = 0;
window.Worker = class extends NativeWorker{constructor(url, opts) {
  let wrapper = null;
  const source = String(url);
  if (source.startsWith('blob:') && opts?.type !== 'module') {
    try {
      wrapper = URL.createObjectURL(new Blob([workerBootstrap(source)], {type: 'text/javascript'}));
    } catch {}
  }
  super(wrapper || url, opts);
  if (wrapper) {
    const origin = 'worker-' + (++debugWorkerCounter);
    debug('worker-created', {}, origin);
    const ref = new WeakRef(this);
    routedWorkers.add(ref);
    workerOrigins.set(origin, ref);
    this.addEventListener('message', e => {
      const data = e.data;
      if (data && Number.isInteger(data.__continuityPerformanceFlushed)) {
        e.stopImmediatePropagation();
        performanceFlushPending.get(data.__continuityPerformanceFlushed)?.(ref);
        return;
      }
      if (data && Object.hasOwn(data, '__localContinuityBatch')) {
        e.stopImmediatePropagation();
        const started = performance.now();
        try {
          if (Array.isArray(data.__localContinuityBatch) && data.__localContinuityBatch.length <= 32) {
            performanceTotals.workerMessages++;
            performanceTotals.workerBatches++;
            performanceTotals.workerEventsBatched += data.__localContinuityBatch.length;
            for (const item of data.__localContinuityBatch) {
              workerEventCategories.record(item.event, true);
              report(item.event, origin, item.at);
            }
          }
        } finally {
          recordPageWork(started);
        }
        return;
      }
      if (data && Object.hasOwn(data, '__localContinuity')) {
        const started = performance.now();
        try {
          e.stopImmediatePropagation();
          performanceTotals.workerMessages++;
          performanceTotals.workerImmediateMessages++;
          workerEventCategories.record(data.__localContinuity);
          report(data.__localContinuity, origin, data.__continuityAt);
        } finally {
          recordPageWork(started);
        }
        return;
      }
      if (data && Number.isInteger(data.__continuityCodecQuestion) && typeof data.codecs === 'string' && /^[a-z0-9.,-]{1,180}$/i.test(data.codecs)) {
        e.stopImmediatePropagation();
        let supported = null;
        try {
          if (typeof window.MediaSource?.isTypeSupported === 'function') supported = window.MediaSource.isTypeSupported('video/mp4; codecs="' + data.codecs + '"');
        } catch {}
        this.postMessage({__continuityCodecAnswer: data.__continuityCodecQuestion, supported});
      }
    }, true);
    setTimeout(() => URL.revokeObjectURL(wrapper), 60000);
  }
}};
let panel = null,
  panelText = null,
  panelLayout = null,
  catalogDetails = null,
  catalogSummary = null,
  catalogText = null,
  catalogOpen = false;
const overlaySections = new Map(), overlayOpen = new Map();
let catalogRevision = 0, diagnosticRevision = 0;
let previous = null, lastTime = 0, lastFrames = null, sameSince = 0;
let shielded = null, shieldStarted = 0, quietCount = 0, quietChannel = '', releaseAt = 0;
let quietTotalMs = 0, quietLastMs = 0;
let audioSnapshot = null, manualBypass = false, restoring = false, releaseCheck = null;
let channelCacheKey = '', channelCacheValue = '';

function currentChannel() {
  const player = location.hostname === 'player.twitch.tv', key = player ? location.href : location.hostname + location.pathname;
  if (key === channelCacheKey) {
    performanceTotals.channelCacheHits++;
    return channelCacheValue;
  }
  channelCacheKey = key;
  channelCacheValue = player ? (new URL(location.href).searchParams.get('channel') || '').toLowerCase() : (location.pathname.split('/').filter(Boolean)[0] || '').toLowerCase();
  return channelCacheValue;
}
let videoCache = null,
  videoCacheUntil = -Infinity,
  videoCacheChannel = '',
  videoCacheRouteId = null,
  videoCacheAt = -Infinity,
  videoCacheLayoutAt = -Infinity;

function playbackContext(v, doc = document) {
  const hidden = !!doc.hidden, pip = !!v && (doc.pictureInPictureElement === v || v.webkitPresentationMode === 'picture-in-picture');
  return{hidden, pip, visual: !hidden || pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')};
}

function mainVideo(force = false, channel = currentChannel()) {
  const pip = document.pictureInPictureElement;
  if (pip?.tagName === 'VIDEO' && pip.isConnected) return pip;
  const now = performance.now();
  const route = routeState.current, id = route?.id ?? null, state = playbackState.get(channel)?.kind;
  const critical = !!shielded || !!returningChannel || !!route && (!route.playing || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || route.backgroundPass || route.backgroundHeld) || state === 'native-continuity';
  const healthy = v => !critical && state === 'clean' && (!route || route.channel === channel && route.playbackConfirmed) && v?.isConnected && !v.paused && !v.seeking && !v.ended && v.readyState >= 3;
  const stable = healthy(videoCache);
  if (!force && !critical && channel === videoCacheChannel && id === videoCacheRouteId && now >= videoCacheAt && now < videoCacheUntil && (stable || now - videoCacheAt < 1000) && videoCache?.isConnected) {
    if (stable && now - videoCacheLayoutAt >= 0 && now - videoCacheLayoutAt < 1000) {
      performanceTotals.videoCacheHits++;
      performanceTotals.videoLayoutChecksAvoided++;
      return videoCache;
    }
    if (videoCache.clientWidth > 0 && videoCache.clientHeight > 0) {
      videoCacheLayoutAt = now;
      performanceTotals.videoCacheHits++;
      return videoCache;
    }
  }
  performanceTotals.videoScans++;
  let best = null, area = 0;
  for (const v of document.querySelectorAll('video')) {
    if (!v.isConnected) continue;
    if (v.webkitPresentationMode === 'picture-in-picture') return v;
    const width = v.clientWidth, height = v.clientHeight;
    if (width > 0 && height > 0 && width * height > area) {
      area = width * height;
      best = v;
    }
  }
  videoCache = best;
  videoCacheChannel = channel;
  videoCacheRouteId = id;
  videoCacheAt = videoCacheLayoutAt = now;
  videoCacheUntil = now + (healthy(best) ? 3000 : 1000);
  return best;
}
window.addEventListener('resize', () => {
  videoCacheUntil = -Infinity;
  if (typeof wakeMonitor === 'function') wakeMonitor();
});

function savedMutePreference() {
  try {
    const raw = localStorage.getItem('video-muted');
    if (raw === null) return null;
    const value = JSON.parse(raw);
    if (typeof value === 'boolean') return value;
    if (typeof value?.default === 'boolean') return value.default;
  } catch {}
  return null;
}

function captureAudio(v, state) {
  const pref = savedMutePreference();
  const muted = pref !== null ? pref : (state?.\u0070\u0072\u0065Roll ? false : v.muted);
  return{muted, volume: v.volume};
}

function restoreVisual() {
  if (!shielded || shielded.visualApplied === false) return;
  const{video, opacity, priority} = shielded;
  if (video.style.getPropertyValue('opacity') === '0') {
    if (opacity) video.style.setProperty('opacity', opacity, priority); else video.style.removeProperty('opacity');
  }
  shielded.visualApplied = false;
}

// Browser policy is not always exposed. Only positive permission or trusted
// user activation authorizes an automatic transition to audible playback.
function audioPolicyAllows(video, gesture = false) {
  try {
    if (gesture || navigator.userActivation?.isActive === true) return true;
    if (typeof navigator.getAutoplayPolicy === 'function') {
      const policy = navigator.getAutoplayPolicy(video);
      if (policy === 'allowed') return true;
      if (policy === 'allowed-muted' || policy === 'disallowed') return false;
    }
  } catch {}
  try { return navigator.userActivation?.hasBeenActive === true; } catch { return false; }
}

function createAudioRestoreGate(allows, preference, emit) {
  let pending = null;
  function cancel(reason) {
    if (!pending) return;
    pending = null;
    emit('cancelled', {reason});
  }
  function apply(video, original) {
    // Restore the previously audible volume only if the current volume is zero.
    const wasPlaying = !video.paused;
    if (!original.muted && video.volume === 0 && original.volume > 0) video.volume = original.volume;
    if (video.muted !== original.muted) video.muted = original.muted;
    if (original.muted || !wasPlaying || !video.paused) return true;
    // The policy check is advisory. If making this *playing* element audible
    // synchronously caused a pause, restore muted playback once, not in a loop.
    video.muted = true;
    try {
      const resumed = video.play();
      if (resumed && typeof resumed.catch === 'function') resumed.catch(() => emit('resume-rejected', {reason: 'Muted playback resume rejected'}));
    } catch { emit('resume-rejected', {reason: 'Muted playback resume rejected'}); }
    emit('blocked', {reason: 'Browser paused during audio restoration; manual unmute required'});
    return false;
  }
  function request(video, channel, original, gesture = false) {
    cancel('Superseded audio restoration');
    if (!video || !original || video.isConnected === false || video.ended) return;
    if (original.muted) { apply(video, original); return; }
    if (!video.muted && (video.volume > 0 || original.volume === 0)) return;
    if ((gesture || !video.paused) && allows(video, gesture)) {
      if (apply(video, original)) return;
      pending = {video, channel, original: {...original}, preference: preference(), volume: video.volume, manualOnly: true};
      return;
    }
    pending = {video, channel, original: {...original}, preference: preference(), volume: video.volume};
    emit('deferred', {reason: video.paused ? 'Playback paused' : 'Audible autoplay permission unconfirmed', muted: video.muted});
  }
  function poll(video, channel) {
    if (!pending) return;
    if (channel !== pending.channel || video && video !== pending.video || pending.video.isConnected === false || pending.video.ended) {
      cancel('Playback context changed');
      return;
    }
    if (!video) return;
    if (!video.muted && video.volume > 0) { cancel('Player restored audio'); return; }
    // Respect a changed mute preference or a new zero-volume selection rather
    // than overriding the viewer. A paused video is never restarted here.
    if (preference() === true && pending.preference !== true || pending.volume > 0 && video.volume === 0) {
      cancel('Audio preference changed');
      return;
    }
    if (pending.manualOnly || video.paused || !allows(video)) return;
    const attempt = pending;
    pending = null;
    if (apply(video, attempt.original)) emit('completed', {muted: video.muted});
    else pending = {...attempt, volume: video.volume, manualOnly: true};
  }
  function carry(video, channel) {
    if (!pending) return null;
    const original = pending.video === video && pending.channel === channel && !(preference() === true && pending.preference !== true) ? pending.original : null;
    cancel('Quiet suppression resumed');
    return original;
  }
  return {request, poll, carry, cancel};
}
const audioRestoreGate = createAudioRestoreGate(audioPolicyAllows, () => savedMutePreference(), (kind, data) => debug('audio-restore-' + kind, data));

function applyQuietVisual(v, context = null) {
  if (!shielded || shielded.video !== v) return;
  const pip = (context || playbackContext(v)).pip;
  if (pip) {
    restoreVisual();
    return;
  }
  if (!shielded.visualApplied) {
    shielded.opacity = v.style.getPropertyValue('opacity');
    shielded.priority = v.style.getPropertyPriority('opacity');
    shielded.visualApplied = true;
  }
  if (v.style.getPropertyValue('opacity') !== '0' || v.style.getPropertyPriority('opacity') !== 'important') v.style.setProperty('opacity', '0', 'important'); else performanceTotals.styleWritesAvoided++;
}

function shieldMode() {
  return shielded ? (shielded.visualApplied ? 'hidden-and-muted-inline' : 'muted-only-pip') : 'inactive';
}

function quietStats(now = performance.now()) {
  const current = audioSnapshot ? Math.max(0, now - shieldStarted) : 0;
  const seconds = ms => Math.round(ms / 10) / 100;
  return{
    quietCurrentSeconds: seconds(current),
    quietTotalSeconds: seconds(quietTotalMs + current),
    quietLastSeconds: seconds(quietLastMs)
  };
}

function restore(target = null, forceSound = false, gesture = false) {
  if (!shielded && !audioSnapshot) return;
  const original = audioSnapshot, releasedMode = shieldMode();
  if (original) {
    quietLastMs = Math.max(0, performance.now() - shieldStarted);
    quietTotalMs += quietLastMs;
  }
  restoreVisual();
  shielded = null;
  audioSnapshot = null;
  releaseAt = 0;
  releaseCheck = null;
  debug('quiet-fallback-released', {
    muted: original?.muted,
    kind: forceSound ? 'manual' : 'automatic',
    hidden: document.hidden,
    shieldMode: releasedMode,
    visualShieldApplied: false,
    ...quietStats()
  });
  restoring = true;
  try {
    // Never unmute an obsolete player during channel navigation or replacement.
    if (target && original) {
      const desired = forceSound ? {muted: false, volume: original.volume || 0.5} : original;
      audioRestoreGate.request(target, quietChannel, desired, gesture);
    }
  } finally {
    restoring = false;
  }
}
document.addEventListener('volumechange', e => {
  if (restoring || manualBypass || shielded?.video !== e.target) return;
  if (!e.target.muted) {
    try {
      e.target.muted = true;
      debug('shield-unmute-corrected', {kind: 'volumechange'}, 'page', 1000);
    } catch {}
  }
  e.stopImmediatePropagation();
}, true);

function readVideoQuality(v) {
  try {
    if (v && typeof v.getVideoPlaybackQuality === 'function') {
      performanceTotals.qualityReads++;
      return v.getVideoPlaybackQuality();
    }
  } catch {}
  return null;
}

function presentedFrames(v) {
  try {
    const q = readVideoQuality(v);
    return Number.isFinite(q?.totalVideoFrames) ? q.totalVideoFrames - (q.droppedVideoFrames || 0) : null;
  } catch {
    return null;
  }
}

function createQuietTailGate(emit, clock = () => performance.now(), wall = () => Date.now()) {
  let st = null;
  const totals = {
    earlyReleases: 0,
    reengaged: 0,
    rejected: 0,
    mappedRoutes: 0,
    startupRecalibrations: 0
  };
  function ranges(v) {
    try {
      const b = v?.buffered;
      if (!b || b.length > 1) return null;
      return b.length === 0 ? {empty: true} : Number.isFinite(b.start(0)) && Number.isFinite(b.end(0)) && b.end(0) > b.start(0) ? {start: b.start(0), end: b.end(0)} : null;
    } catch {
      return null;
    }
  }
  function revoke(reason, permanent = false) {
    if (!st) return;
    const wasReleased = st.released;
    st.released = false;
    st.calibrated = 0;
    st.calibrationPdt = null;
    st.calibrationEnd = null;
    st.progress = null;
    if (wasReleased) {
      totals.reengaged++;
      emit('reengaged', {id: st.id, reason});
    }
    if (permanent && !st.invalid) {
      st.invalid = true;
      totals.rejected++;
      emit('rejected', {id: st.id, reason});
    }
  }
  function accepts(event, route, v, origin) {
    if (!route || event.id !== route.id || event.channel !== route.channel || event.tokenRef !== route.tokenRef || !Number.isSafeInteger(event.epoch) || !Number.isSafeInteger(event.serial)) return false;
    if (event.kind === 'reset') {
      if (st?.id === route.id && st.origin !== origin) {
        revoke('Different worker rebound the source', true);
        return true;
      }
      if (st?.id === route.id && st.epoch >= event.epoch) return false;
      revoke('Source rebound');
      st = {
        id: route.id,
        channel: route.channel,
        origin,
        epoch: event.epoch,
        serial: event.serial,
        createdAt: clock(),
        startupSeek: false,
        startupSeeking: false,
        video: null,
        firstPdt: null,
        mediaStart: null,
        invalid: false,
        released: false,
        calibrated: 0,
        startupCalibrated: 0,
        startupPdt: null,
        markerPolls: 0,
        markedEnd: null,
        tailEnd: null,
        tailAt: -Infinity,
        markedInflight: 0,
        cleanDeliveredCount: 0
      };
      return true;
    }
    if (!st || st.id !== route.id || st.origin !== origin || st.epoch !== event.epoch || event.serial <= st.serial) return false;
    st.serial = event.serial;
    if (st.invalid) return false;
    if (event.kind === 'invalid') {
      revoke(event.reason || 'Timeline invalidated', true);
      return true;
    }
    if (event.kind === 'anchor') {
      const b = ranges(v);
      if (!st.video && v) st.video = v;
      if (st.video !== v || !v || !b?.empty || v.readyState >= 2 || !Number.isFinite(v.currentTime) || Math.abs(v.currentTime) > 1 || !Number.isFinite(event.firstPdt)) {
        revoke('No empty startup buffer for timeline anchor', true);
        return true;
      }
      st.firstPdt = st.firstPdt === null ? event.firstPdt : Math.min(st.firstPdt, event.firstPdt);
      return true;
    }
    if (event.kind === 'complete') {
      st.markedEnd = null;
      st.tailEnd = null;
      st.markerPolls = 0;
      st.released = false;
      st.calibrated = 0;
      st.progress = null;
      return true;
    }
    if (event.kind === 'marked-request') {
      st.markedInflight = event.markedInflight;
      st.cleanDeliveredCount = 0;
      st.cleanDeliveredEnd = null;
      revoke('Marked media requested again');
      return true;
    }
    if (event.kind === 'tail') {
      if (!Number.isFinite(event.markedEnd) || event.tailCount < 0) {
        revoke('Unknown marked boundary', true);
        return true;
      }
      if (st.markedEnd === null || event.markedEnd > st.markedEnd + 250) {
        revoke('Marked boundary advanced');
        st.markerPolls = 0;
      }
      st.markedEnd = event.markedEnd;
      st.markedDuration = event.markedDuration;
      st.tailEnd = event.tailCount >= 2 ? event.tailEnd : null;
      st.tailAt = event.at;
      if (st.tailEnd === null) {
        st.markerPolls = 0;
        revoke('Clean suffix not established');
      } else st.markerPolls++;
    }
    if (event.kind === 'tail' || event.kind === 'delivery') {
      st.markedInflight = event.markedInflight;
      st.markedDeliveredEnd = event.markedDeliveredEnd;
      st.cleanDeliveredEnd = event.cleanDeliveredEnd;
      st.cleanDeliveredCount = event.cleanDeliveredCount;
      st.deliveredEnd = event.deliveredEnd;
      return true;
    }
    return false;
  }
  function allow(v, route, channel, now = clock(), visual = true) {
    if (!st || st.id !== route?.id || st.channel !== channel || st.invalid) return false;
    if (st.firstPdt === null) return false;
    if (!v || st.video !== v || v.ended) {
      revoke('Video changed or sought', true);
      return false;
    }
    if (v.seeking && st.mediaStart !== null) {
      if (!st.startupSeeking) revoke('Video changed or sought', true);
      return false;
    }
    if (!route.backgroundPass && st.mediaStart !== null && st.startupCalibrated >= 2) return false;
    if (v.seeking) return false;
    const b = ranges(v);
    if (st.startupSeek && st.startupCalibrated < 2) {
      if (st.startupSeeking) return false;
      if (route.backgroundPass || now - st.createdAt > 8000 || !b || b.empty || Math.abs(b.start - st.mediaStart) > 0.1 || v.currentTime < st.mediaStart - 0.1) {
        revoke('Startup seek mapping no longer reliable', true);
        return false;
      }
    }
    if (st.firstPdt !== null && st.mediaStart === null && b && !b.empty) {
      st.mediaStart = b.start;
      emit('anchor', {id: st.id, firstPdt: st.firstPdt, time: b.start});
    }
    if (!route.backgroundPass) {
      if (b && !b.empty && Number.isFinite(st.mediaStart) && Number.isFinite(st.deliveredEnd) && st.startupPdt !== st.deliveredEnd && (!st.startupSeek || st.deliveredEnd > st.startupSeekPdt)) {
        const predicted = st.mediaStart + (st.deliveredEnd - st.firstPdt) / 1000;
        if (Math.abs(b.end - predicted) <= 0.5) {
          st.startupPdt = st.deliveredEnd;
          st.startupCalibrated++;
          if (st.startupCalibrated === 2) {
            totals.mappedRoutes++;
            emit('mapped', {id: st.id, time: v.currentTime, firstPdt: st.firstPdt});
          }
        }
      }
      return false;
    }
    if (st.startupCalibrated < 2) {
      if (st.markerPolls >= 2 && !st.mappingReported) {
        st.mappingReported = true;
        emit('fallback', {id: st.id, reason: 'Startup media-time mapping not confirmed; wait for a fully clean playlist'});
      }
      return false;
    }
    if (!Number.isFinite(st.mediaStart) || !Number.isFinite(st.firstPdt) || !b || b.empty || !Number.isFinite(st.markedEnd) || !Number.isFinite(st.tailEnd) || wall() - st.tailAt > 10000 || wall() - st.tailAt < 0 || st.markedInflight !== 0 || st.markerPolls < 2 || st.cleanDeliveredCount < 2 || !Number.isFinite(st.markedDeliveredEnd) || st.markedDeliveredEnd < st.markedEnd - 250 || !Number.isFinite(st.cleanDeliveredEnd) || st.cleanDeliveredEnd <= st.markedEnd || !Number.isFinite(st.deliveredEnd) || Math.abs(st.cleanDeliveredEnd - st.deliveredEnd) > 250 || st.cleanDeliveredEnd > st.tailEnd + 250 || !Number.isFinite(st.markedDuration) || st.markedDuration <= 0 || st.markedDuration > 12) {
      revoke('Insufficient fresh clean-tail evidence');
      return false;
    }
    const predicted = st.mediaStart + (st.deliveredEnd - st.firstPdt) / 1000;
    if (!Number.isFinite(predicted) || b.end > predicted + 0.75) {
      revoke('Buffered timeline differs from delivered segments');
      return false;
    }
    if (Math.abs(b.end - predicted) <= 0.5 && st.cleanDeliveredEnd !== st.calibrationPdt && (!Number.isFinite(st.calibrationEnd) || b.end > st.calibrationEnd + 0.25)) {
      st.calibrationPdt = st.cleanDeliveredEnd;
      st.calibrationEnd = b.end;
      st.calibrated++;
    }
    const bound = st.mediaStart + (st.markedEnd - st.firstPdt) / 1000 + Math.max(1.5, st.markedDuration + 0.5);
    const time = v.currentTime;
    if (!Number.isFinite(time) || !Number.isFinite(bound) || time < bound || b.end < bound + 0.25 || b.start > time + 0.1) {
      if (st.released) revoke('Playback before the safe boundary');
      return false;
    }
    if (st.released) return true;
    if (st.calibrated < 2 || v.paused || v.readyState < 3) return false;
    const frames = visual ? presentedFrames(v) : null, old = st.progress;
    st.progress = {now, time, frames};
    const dt = old ? now - old.now : 0, delta = old ? time - old.time : 0;
    if (!old || dt < 200 || dt > 2500 || delta < 0.1 || delta > Math.max(0.5, dt / 1000 * 2.5) || visual && (!Number.isFinite(frames) || !Number.isFinite(old.frames) || frames <= old.frames)) return false;
    st.released = true;
    totals.earlyReleases++;
    emit('released', {
      id: st.id,
      time,
      bound,
      markedEnd: st.markedEnd,
      tailEnd: st.tailEnd,
      cleanDeliveredCount: st.cleanDeliveredCount
    });
    return true;
  }
  function invalidate(video, reason, route = null, now = clock()) {
    if (st?.video !== video || st.mediaStart === null || st.invalid) return;
    const b = ranges(video);
    if (reason === 'Media seeking' && route?.id === st.id && route.channel === st.channel && !route.backgroundPass && !st.startupSeek && !st.released && st.startupCalibrated < 2 && now - st.createdAt >= 0 && now - st.createdAt <= 4000 && video.readyState <= 2 && b && !b.empty && Math.abs(b.start - st.mediaStart) <= 0.1 && Number.isFinite(video.currentTime) && Math.abs(video.currentTime - st.mediaStart) <= 0.25 && Number.isFinite(st.firstPdt) && !Number.isFinite(st.markedEnd)) {
      st.startupSeek = true;
      st.startupSeeking = true;
      st.startupCalibrated = 0;
      st.startupPdt = null;
      st.startupSeekPdt = st.deliveredEnd ?? st.firstPdt;
      revoke('Startup seek; rebuild calibration');
      totals.startupRecalibrations++;
      emit('startup-recalibrating', {
        id: st.id,
        time: video.currentTime,
        reason: 'Initial seek within anchored first frame; require two fresh append confirmations'
      });
      return;
    }
    revoke(reason, true);
  }
  function seeked(video, route, now = clock()) {
    if (!st?.startupSeeking || st.video !== video || st.invalid) return;
    const b = ranges(video);
    if (route?.id !== st.id || route.channel !== st.channel || route.backgroundPass || now - st.createdAt > 4000 || video.seeking || video.ended || !Number.isFinite(video.currentTime) || !b || b.empty || Math.abs(b.start - st.mediaStart) > 0.1 || Math.abs(video.currentTime - st.mediaStart) > 0.25) {
      revoke('Startup seek changed anchored timeline', true);
      return;
    }
    st.startupSeeking = false;
    st.startupSeekPdt = Math.max(st.startupSeekPdt, st.deliveredEnd ?? st.firstPdt);
  }
  return{
    accept: accepts,
    allow,
    invalidate,
    seeked,
    get active() {
      return!!st?.released;
    },
    activeFor: route => !!(st?.released && st.id === route?.id && st.channel === route?.channel),
    snapshot: route => ({...totals, active: !!(st?.released && st.id === route?.id && st.channel === route?.channel)})
  };
}
const quietTailGate = createQuietTailGate((kind, data) => {
  debug('quiet-tail-' + kind, data);
  if (kind === 'released' || kind === 'reengaged') try {
    backgroundGate.broadcast(true);
  } catch {}
});

function protect(v, channel, now, context = null) {
  const state = playbackState.get(channel);
  const switching = routeState.current?.channel === channel && !routeState.current.playing || returningChannel === channel;
  const nativeContinuity = QUIET_CONTINUITY_EVENTS && (switching || state?.kind === 'native-continuity');
  if (quietChannel !== channel) {
    audioRestoreGate.cancel('Channel changed');
    restore();
    quietChannel = channel;
    manualBypass = false;
  }
  if (!nativeContinuity) manualBypass = false;
  const route = routeState.current;
  const tailClear = QUIET_CONTINUITY_EVENTS && !manualBypass && typeof quietTailGate !== 'undefined' && quietTailGate.allow(v, route, channel, now, (context || playbackContext(v)).visual);
  if (tailClear && nativeContinuity && !switching && !manualBypass) {
    if (shielded || audioSnapshot) {
      debug('shield-release-check', {kind: 'Verified draining clean tail', time: v.currentTime, hidden: document.hidden});
      restore(v);
    }
    audioRestoreGate.poll(v, channel);
    return;
  }
  const blocking = nativeContinuity && !manualBypass;
  if (blocking && v) {
    releaseAt = 0;
    releaseCheck = null;
    if (state?.kind === 'native-continuity' && Date.now() - state.at >= 30000) debug('shield-held', {
      kind: 'Continuity status stale; waiting for clean evidence',
      age: Math.floor((Date.now() - state.at) / 15000) * 15
    }, 'page', 15000);
    const quietStarted = !audioSnapshot;
    if (quietStarted) {
      audioSnapshot = audioRestoreGate.carry(v, channel) || captureAudio(v, state);
      quietCount++;
      shieldStarted = now;
    }
    if (shielded?.video !== v) {
      restoreVisual();
      shielded = {
        video: v,
        opacity: v.style.getPropertyValue('opacity'),
        priority: v.style.getPropertyPriority('opacity'),
        visualApplied: false
      };
    }
    if (!v.muted) v.muted = true;
    applyQuietVisual(v, context);
    if (quietStarted) debug('quiet-fallback-start', {
      channel: debugLog.alias(channel),
      \u0070\u0072\u0065Roll: state?.\u0070\u0072\u0065Roll,
      muted: audioSnapshot.muted,
      ...(context || playbackContext(v)),
      shieldMode: shieldMode(),
      visualShieldApplied: !!shielded.visualApplied,
      ...quietStats(now)
    });
  } else if (shielded || audioSnapshot) {
    if (v && !manualBypass) {
      if (shielded?.video !== v) {
        restoreVisual();
        shielded = {
          video: v,
          opacity: v.style.getPropertyValue('opacity'),
          priority: v.style.getPropertyPriority('opacity'),
          visualApplied: false
        };
      }
      if (!v.muted) {
        v.muted = true;
        debug('shield-unmute-corrected', {kind: 'release-wait'}, 'page', 1000);
      }
      applyQuietVisual(v, context);
    }
    if (!releaseAt || releaseCheck?.video !== v) {
      releaseAt = now + 2000;
      releaseCheck = {video: v, time: v?.currentTime, frames: presentedFrames(v), started: now};
      debug('shield-release-wait', {playback: state?.kind, kind: 'waiting for playback progress'});
    }
    if (now >= releaseAt && v && (state?.kind === 'clean' || state?.kind === 'backup') && !switching) {
      const frames = presentedFrames(v);
      const progressed = v.readyState >= 2 && !v.seeking && !v.paused && v.currentTime - releaseCheck.time >= 0.25 && (!(context || playbackContext(v)).visual || frames === null || releaseCheck.frames === null || frames > releaseCheck.frames);
      const timedOut = now - releaseCheck.started >= 8000;
      if (progressed || timedOut) {
        debug('shield-release-check', {
          kind: progressed ? 'Playback advancing' : 'Verified source; progress timeout',
          time: v.currentTime,
          frames,
          ready: v.readyState,
          paused: v.paused,
          hidden: document.hidden
        });
        restore(v);
      }
    }
  } else {
    audioRestoreGate.poll(v, channel);
  }
}

function manualRestore(gesture = false) {
  debug('manual-audio-restore');
  manualBypass = true;
  const v = mainVideo();
  const hadShield = !!(shielded || audioSnapshot);
  if (hadShield) restore(v, true, gesture);
  else if (v) audioRestoreGate.request(v, currentChannel(), {muted: false, volume: v.volume || 0.5}, gesture);
}
window.addEventListener('pagehide', () => {
  idleSearchCoordinator.stop('Page closing');
  cooldownQueue.cancel('Page closing');
  audioRestoreGate.cancel('Page closing');
  restore();
  debug('pagehide');
});

function createRouteRenderWatchdog(emit, act) {
  let state = null, intent = {channel: '', expected: false}, lastReset = -Infinity, manualChannel = '', manualAt = -Infinity;
  function manual(channel, now) {
    manualChannel = channel;
    manualAt = now;
    intent = {channel, expected: false};
    if (state?.channel === channel) state.expected = false;
  }
  function sample(v, channel, route, now, {
    hidden = false,
    pip = false,
    shield = false,
    frames = null,
    safe = true,
    underflow = false
  } = {}) {
    const visual = !hidden || pip;
    if (!route || route.channel !== channel) {
      if (state?.channel === channel) intent = {channel, expected: state.expected};
      state = null;
      if (v && !v.seeking && !v.ended && (manualChannel !== channel || now - manualAt >= 5000) && (!shield || !v.paused)) intent = {channel, expected: !v.paused};
      return;
    }
    if (state?.id !== route.id || state.channel !== channel) {
      const expected = state?.channel === channel ? state.expected : intent.channel === channel && intent.expected;
      state = {
        id: route.id,
        channel,
        expected,
        video: null,
        baseline: null,
        confirmed: false,
        rendered: false,
        clockOnly: false,
        backgroundConfirmed: false,
        reported: false,
        nudgedAt: null,
        reset: false,
        hidden,
        pip
      };
    }
    if (!v || !route.playing || !safe || v.seeking || v.ended) {
      state.baseline = null;
      return;
    }
    if (state.video !== v) {
      if (state.video !== null) {
        state.confirmed = false;
        state.rendered = false;
        state.clockOnly = false;
        state.backgroundConfirmed = false;
        state.reported = false;
      }
      state.video = v;
      state.baseline = null;
    }
    if (state.hidden !== hidden || state.pip !== pip) {
      state.hidden = hidden;
      state.pip = pip;
      state.baseline = null;
    }
    if (state.confirmed && !shield && (manualChannel !== channel || now - manualAt >= 5000)) state.expected = !v.paused || underflow;
    const time = v.currentTime;
    if (!Number.isFinite(time)) return;
    if (!state.baseline || time < state.baseline.time || (visual && Number.isFinite(frames) && Number.isFinite(state.baseline.frames) && frames < state.baseline.frames)) {
      state.baseline = {
        at: now,
        time,
        frames,
        observed: 1,
        lastAt: now
      };
      state.lastClockTime = time;
      state.lastClockAt = now;
      return;
    }
    const base = state.baseline;
    if (now - base.lastAt >= 200) {
      base.observed++;
      base.lastAt = now;
    }
    if (Math.abs(time - state.lastClockTime) >= 0.04 && (!(route.qualitySwitch || route.qualityRestoring) || v.videoHeight === route.nativeHeight)) {
      state.lastClockTime = time;
      state.lastClockAt = now;
    }
    const frameAvailable = Number.isFinite(frames) && Number.isFinite(base.frames);
    const correctHeight = !(route.qualitySwitch || route.qualityRestoring) || v.videoHeight === route.nativeHeight;
    const clockAdvanced = correctHeight && !v.paused && v.readyState >= 2 && time - base.time >= 0.25;
    const visuallyAdvanced = clockAdvanced && visual && frameAvailable && frames > base.frames;
    if (!shield && clockAdvanced && (!visual || !frameAvailable || visuallyAdvanced)) {
      const data = {
        elapsed: now - base.at,
        time,
        frames,
        ready: v.readyState,
        paused: v.paused,
        hidden,
        pip,
        context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip'),
        width: v.videoWidth,
        height: v.videoHeight
      };
      if (!visual && !state.backgroundConfirmed) {
        state.backgroundConfirmed = true;
        emit('background-clock', route, data);
      } else if (visual && !frameAvailable && !state.clockOnly && !state.rendered) {
        state.clockOnly = true;
        emit('clock-advanced', route, data);
      }
      if (visuallyAdvanced && !state.rendered) {
        state.rendered = true;
        emit('rendered', route, data);
      }
      state.confirmed = true;
      if (manualChannel !== channel || now - manualAt >= 5000) state.expected = true;
    }
    if (state.confirmed) return;
    if (clockAdvanced && (!visual || !frameAvailable || visuallyAdvanced) && shield) {
      state.baseline = {
        at: now,
        time,
        frames,
        observed: 1,
        lastAt: now
      };
      return;
    }
    const elapsed = now - base.at, stalledElapsed = now - state.lastClockAt;
    if (elapsed >= 3000 && base.observed >= 3 && !state.reported) {
      state.reported = true;
      emit('pending', route, {
        elapsed,
        time,
        frames,
        ready: v.readyState,
        paused: v.paused,
        hidden,
        pip,
        context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')
      });
    }
    if (base.observed < 3 || !state.expected || !safe) return;
    if (stalledElapsed >= 5000 && state.nudgedAt === null) {
      state.nudgedAt = now;
      act('play', route, v, hidden, pip);
      return;
    }
    if (stalledElapsed >= 8000 && (state.nudgedAt === null || now - state.nudgedAt >= 5000) && !state.reset && now - lastReset >= 30000) {
      state.reset = true;
      lastReset = now;
      act('reset', route, v, hidden, pip);
    }
  }
  return{
    sample,
    manual,
    wantsPlayback(channel) {
      return state?.channel === channel ? state.expected : intent.channel === channel && intent.expected;
    },
    hasConfirmed(route) {
      return!!(route && state?.id === route.id && state.confirmed);
    },
    hasRecentClock(route, now) {
      return!!(route && state?.id === route.id && state.confirmed && now - state.lastClockAt <= 2500);
    },
    rebase() {
      if (state) state.baseline = null;
    },
    status: () => !state ? '—' : state.hidden && !state.pip && state.backgroundConfirmed ? 'Playback confirmed (background clock)' : state.rendered ? 'Rendered' : state.confirmed ? (state.clockOnly ? 'Playback advancing (frame count unavailable)' : 'Playback advancing (clock evidence)') : state.reported ? 'Verified playlist; awaiting playback' : 'Awaiting playback confirmation'
  };
}

function createBufferedStallTracker(emit, nudge) {
  let state = null, lastNudge = -Infinity, manualUntil = -Infinity;
  function close(now, reason, hidden = state?.hidden ?? false, pip = state?.pip ?? false) {
    if (state?.reported) emit('end', {elapsed: Math.max(0, now - state.at), reason, hidden, pip});
    state = null;
  }
  function sample(v, channel, now, {
    eligible = false,
    frames = null,
    ahead = 0,
    hidden = false,
    pip = false
  } = {}) {
    if (!eligible || !v || now < manualUntil) {
      close(now, 'Playback context changed', hidden, pip);
      return;
    }
    const time = v.currentTime;
    if (!Number.isFinite(time)) {
      close(now, 'Clock unavailable', hidden, pip);
      return;
    }
    function reset() {
      state = {
        video: v,
        channel,
        at: now,
        time,
        frames,
        reported: false,
        attempted: false,
        observed: 1,
        lastAt: now,
        hidden,
        pip
      };
    }
    if (state?.video !== v || state.channel !== channel) {
      close(now, 'Playback context changed', hidden, pip);
      reset();
      return;
    }
    state.hidden = hidden;
    state.pip = pip;
    if (Math.abs(time - state.time) >= 0.04) {
      close(now, 'Playback advanced', hidden, pip);
      reset();
      return;
    }
    if (ahead < 0.75) {
      close(now, 'Insufficient buffered media', hidden, pip);
      return;
    }
    if (now - state.lastAt >= 200) {
      state.observed++;
      state.lastAt = now;
    }
    const elapsed = now - state.at;
    if (elapsed >= 2000 && state.observed >= 3 && !state.reported) {
      state.reported = true;
      emit('start', {
        elapsed,
        ahead,
        time,
        frames,
        ready: v.readyState,
        hidden,
        pip
      });
    }
    if (elapsed >= 5000 && state.observed >= 3 && !state.attempted && now - lastNudge >= 8000) {
      state.attempted = true;
      lastNudge = now;
      nudge(v, hidden, pip);
    }
  }
  return{
    sample,
    manual(now) {
      close(now, 'Viewer interaction');
      manualUntil = now + 5000;
    },
    rebase(now) {
      close(now, 'Page lifecycle suspension');
    }
  };
}

function createPlaybackHealthTracker() {
  const modes = ['foreground-no-pip', 'foreground-pip', 'background-no-pip', 'background-pip'];
  const buckets = Object.fromEntries(modes.map(mode => [
    mode,
    {
      timeMs: 0,
      playingMs: 0,
      suppressedPlayingMs: 0,
      stalledMs: 0,
      waitingMs: 0,
      pausedMs: 0,
      unknownMs: 0,
      stallEpisodes: 0,
      frameMs: 0,
      frames: 0,
      restartsRequested: 0,
      restartsSucceeded: 0,
      restartsFailed: 0,
      restartsSuperseded: 0,
      restartsTimedOut: 0,
      restartLateRecoveries: 0,
      restartsConfirmedHere: 0,
      playbackResumed: 0,
      playbackFailed: 0,
      playbackSuperseded: 0,
      playbackTimedOut: 0,
      playbackLateResumptions: 0,
      playbackConfirmedHere: 0
    }
  ]));
  let last = null, stall = null, restart = null, serial = 0;
  const bucket = mode => buckets[mode] || null;
  function clearStall() {
    stall = null;
  }
  function rebase(now, mode) {
    if (last && now >= last.now) {
      const b = bucket(last.mode);
      if (b) {
        b.timeMs += now - last.now;
        b.unknownMs += now - last.now;
      }
    }
    last = {now, mode};
    clearStall();
  }
  function finishRestart(result, mode) {
    if (!restart) return;
    const b = bucket(restart.mode);
    if (!restart.playbackResumed && !restart.playbackTimedOut) {
      if (result === 'superseded') b.playbackSuperseded++; else if (result === 'failed') b.playbackFailed++;
    }
    if (result === 'success') {
      if (restart.timedOut) b.restartLateRecoveries++; else b.restartsSucceeded++;
      bucket(mode).restartsConfirmedHere++;
    } else if (!restart.timedOut) {
      if (result === 'superseded') b.restartsSuperseded++; else b.restartsFailed++;
    }
    restart = null;
  }
  function reset(now, mode, kind, id, channel) {
    if (restart) finishRestart('superseded', mode);
    const b = bucket(mode);
    if (!b) return;
    b.restartsRequested++;
    restart = {
      serial: ++serial,
      now,
      mode,
      kind,
      id,
      channel,
      routeId: kind === 'native' ? null : id ?? null,
      timedOut: false,
      progressMs: 0,
      playbackResumed: false,
      playbackTimedOut: false,
      playbackProgressMs: 0
    };
    rebase(now, mode);
  }
  function resetFailed(mode, kind, id) {
    if (restart && restart.kind === kind && (id == null || restart.id === id)) finishRestart('failed', mode);
  }
  function sample(now, mode, v, channel, {
    expected = false,
    shield = false,
    frames = null,
    routeId = null,
    verified = false
  } = {}) {
    if (!bucket(mode) || !Number.isFinite(now)) return;
    const time = v?.currentTime, ready = v?.readyState ?? 0, paused = !!v?.paused, valid = !!v && !v.seeking && !v.ended;
    const current = {
      now,
      mode,
      v,
      channel,
      time,
      ready,
      paused,
      valid,
      expected,
      shield,
      frames,
      routeId,
      verified
    };
    if (restart && restart.channel !== channel) finishRestart('superseded', mode);
    if (restart && !restart.timedOut && now - restart.now >= 20000) {
      restart.timedOut = true;
      const b = bucket(restart.mode);
      b.restartsFailed++;
      b.restartsTimedOut++;
    }
    if (restart && !restart.playbackResumed && !restart.playbackTimedOut && now - restart.now >= 20000) {
      restart.playbackTimedOut = true;
      const b = bucket(restart.mode);
      b.playbackFailed++;
      b.playbackTimedOut++;
    }
    const b = last && bucket(last.mode), dt = last ? now - last.now : 0;
    if (b && dt > 0) {
      b.timeMs += dt;
      const same = last.mode === mode && last.channel === channel && last.v === v && last.routeId === routeId && last.valid && valid;
      const clockDelta = Number.isFinite(time) && Number.isFinite(last.time) ? time - last.time : NaN;
      const frameDelta = Number.isFinite(frames) && Number.isFinite(last.frames) ? frames - last.frames : NaN;
      const visual = mode !== 'background-no-pip';
      const advancing = same && !paused && ready >= 2 && clockDelta > 0.015 && clockDelta <= Math.max(0.5, dt / 1000 * 2.5) && (!visual || !Number.isFinite(frameDelta) || frameDelta > 0);
      const coherent = dt <= 2000 || advancing && clockDelta >= dt / 1000 * 0.75;
      if (!same || !coherent || clockDelta < 0) {
        b.unknownMs += dt;
        clearStall();
        if (restart) {
          restart.progressMs = 0;
          restart.playbackProgressMs = 0;
        }
      } else {
        if (restart && !restart.playbackResumed) {
          if (advancing && restart.routeId === routeId && last.now >= restart.now) {
            restart.playbackProgressMs += dt;
            if (restart.playbackProgressMs >= 500) {
              restart.playbackResumed = true;
              const requested = bucket(restart.mode);
              if (restart.playbackTimedOut) requested.playbackLateResumptions++; else requested.playbackResumed++;
              bucket(mode).playbackConfirmedHere++;
            }
          } else restart.playbackProgressMs = 0;
        }
        if (visual && expected && Number.isFinite(frameDelta) && frameDelta >= 0) {
          b.frameMs += dt;
          b.frames += frameDelta;
        }
        if (advancing && !shield && !last.shield) {
          b.playingMs += dt;
          clearStall();
          if (restart && verified && restart.routeId === routeId && last.now >= restart.now) {
            restart.progressMs += dt;
            if (restart.progressMs >= 500) finishRestart('success', mode);
          }
        } else if (advancing && (shield || last.shield)) {
          b.suppressedPlayingMs += dt;
          clearStall();
          if (restart) restart.progressMs = 0;
        } else if (!expected || !last.expected) {
          b.pausedMs += dt;
          clearStall();
          if (restart) restart.progressMs = 0;
        } else {
          if (restart) restart.progressMs = 0;
          if (!stall || stall.mode !== mode) stall = {mode, ms: 0, samples: 0, confirmed: false};
          stall.ms += dt;
          stall.samples++;
          if (stall.confirmed) b.stalledMs += dt; else {
            b.waitingMs += dt;
            if (stall.ms >= 2500 && stall.samples >= 3) {
              b.waitingMs -= stall.ms;
              b.stalledMs += stall.ms;
              b.stallEpisodes++;
              stall.confirmed = true;
            }
          }
        }
      }
    }
    last = current;
  }
  function snapshot() {
    return Object.fromEntries(modes.map(mode => {
      const b = buckets[mode], seconds = ms => Math.round(ms / 10) / 100;
      return[
        mode,
        {
          timeSeconds: seconds(b.timeMs),
          playingSeconds: seconds(b.playingMs),
          suppressedPlayingSeconds: seconds(b.suppressedPlayingMs),
          stalledSeconds: seconds(b.stalledMs),
          waitingSeconds: seconds(b.waitingMs),
          pausedSeconds: seconds(b.pausedMs),
          unknownSeconds: seconds(b.unknownMs),
          stallEpisodes: b.stallEpisodes,
          observedFrameSeconds: seconds(b.frameMs),
          observedFps: b.frameMs ? Math.round(b.frames * 10000 / b.frameMs) / 10 : null,
          restartsRequested: b.restartsRequested,
          restartsSucceeded: b.restartsSucceeded,
          restartsFailed: b.restartsFailed,
          restartsSuperseded: b.restartsSuperseded,
          restartsTimedOut: b.restartsTimedOut,
          restartsPending: restart?.mode === mode && !restart.timedOut ? 1 : 0,
          restartLateRecoveries: b.restartLateRecoveries,
          restartsConfirmedHere: b.restartsConfirmedHere,
          restartPlayback: {
            requested: b.restartsRequested,
            resumed: b.playbackResumed,
            failed: b.playbackFailed,
            superseded: b.playbackSuperseded,
            timedOut: b.playbackTimedOut,
            pending: restart?.mode === mode && !restart.playbackResumed && !restart.playbackTimedOut ? 1 : 0,
            lateResumptions: b.playbackLateResumptions,
            confirmedHere: b.playbackConfirmedHere
          },
          verifiedViewingRecovery: {
            requested: b.restartsRequested,
            succeeded: b.restartsSucceeded,
            failed: b.restartsFailed,
            superseded: b.restartsSuperseded,
            timedOut: b.restartsTimedOut,
            pending: restart?.mode === mode && !restart.timedOut ? 1 : 0,
            lateRecoveries: b.restartLateRecoveries,
            confirmedHere: b.restartsConfirmedHere
          }
        }
      ];
    }));
  }
  return{
    sample,
    rebase,
    reset,
    resetFailed,
    snapshot,
    cancelRestart: mode => finishRestart('superseded', mode)
  };
}
const playbackHealth = createPlaybackHealthTracker();

function recordRestartDiagnostic(event, data) {
  if (event !== 'player-reset-request' && event !== 'player-reset-failed') return;
  const c = playbackContext(mainVideo()), now = performance.now();
  if (event === 'player-reset-request') playbackHealth.reset(now, c.context, data.kind, data.id, currentChannel()); else playbackHealth.resetFailed(c.context, data.kind, data.id);
}

function createNudgeTracker(emit, clock = () => performance.now()) {
  let serial = 0;
  const pending = new Map(),
    outcomes = {
    accepted: 0,
    rejected: 0,
    obsolete: 0,
    pendingReported: 0,
    lateObsoleteSettlements: 0
  },
    byOutcomeContext = {};
  const contextName = c => c.context || (c.hidden ? 'background' : 'foreground') + (c.pip ? '-pip' : '-no-pip');
  function log(kind, r, c, extra = {}) {
    const requestContext = contextName(r.context), outcomeContext = contextName(c);
    emit(kind, {
      ...extra,
      kind: r.kind,
      id: r.id,
      attemptId: r.serial,
      channel: r.channel,
      elapsed: Math.max(0, Math.round(clock() - r.at)),
      requestContext,
      outcomeContext,
      requestHidden: r.context.hidden,
      requestPip: r.context.pip,
      hidden: c.hidden,
      pip: c.pip,
      context: outcomeContext
    });
  }
  function outcome(kind, r, c, extra = {}) {
    pending.delete(r.serial);
    r.status = kind;
    outcomes[kind]++;
    const mode = contextName(c), stats = byOutcomeContext[mode] ??= {accepted: 0, rejected: 0, obsolete: 0};
    stats[kind]++;
    log(kind, r, c, extra);
  }
  function begin({
    kind,
    id,
    channel,
    context,
    current
  }) {
    const r = {
      serial: ++serial,
      kind,
      id,
      channel,
      context,
      current,
      at: clock(),
      status: 'pending',
      reported: false
    };
    if (pending.size >= 16) {
      const old = pending.values().next().value;
      outcome('obsolete', old, context, {reason: 'Bounded pending attempt history'});
    }
    pending.set(r.serial, r);
    return r;
  }
  function settle(r, accepted, c, reason) {
    if (r.status === 'obsolete') {
      outcomes.lateObsoleteSettlements++;
      log('obsolete-settled', r, c, {result: accepted ? 'Resolved' : 'Rejected', reason});
      return false;
    }
    if (r.status !== 'pending') return false;
    if (!r.current()) {
      outcome('obsolete', r, c, {reason: 'Route, video, or playback intent changed'});
      outcomes.lateObsoleteSettlements++;
      log('obsolete-settled', r, c, {result: accepted ? 'Resolved' : 'Rejected', reason});
      return false;
    }
    outcome(accepted ? 'accepted' : 'rejected', r, c, {reason});
    return true;
  }
  function sweep(c) {
    for (const r of pending.values()) {
      if (!r.current()) {
        outcome('obsolete', r, c, {reason: 'Route, video, or playback intent changed'});
        continue;
      }
      if (!r.reported && clock() - r.at >= 5000) {
        r.reported = true;
        outcomes.pendingReported++;
        log('pending', r, c, {reason: 'play() has not settled'});
      }
    }
  }
  function snapshot() {
    const byRequestContext = {};
    for (const r of pending.values()) {
      const mode = contextName(r.context);
      byRequestContext[mode] = (byRequestContext[mode] || 0) + 1;
    }
    return{
      ...outcomes,
      pending: pending.size,
      pendingByRequestContext: byRequestContext,
      byOutcomeContext: Object.fromEntries(Object.entries(byOutcomeContext).map(([k, v]) => [k, {...v}]))
    };
  }
  return{
    begin,
    settle,
    sweep,
    snapshot,
    invalidate(c, reason) {
      for (const r of pending.values()) outcome('obsolete', r, c, {reason});
    }
  };
}

function recoveryErrorName(error) {
  const name = error?.name;
  return['AbortError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'NetworkError', 'SecurityError', 'TypeError'].includes(name) ? name : 'OtherError';
}
const recoveryCounterFields = {
  clockConfirmations: 0,
  renderConfirmations: 0,
  pending: 0,
  bufferedStalls: 0,
  bufferedStallsEnded: 0,
  underflows: 0,
  underflowPauses: 0,
  underflowsEnded: 0,
  stagnationSwitches: 0,
  nudges: 0,
  startupNudges: 0,
  accepted: 0,
  rejected: 0,
  fallbacks: 0,
  idleSearches: 0,
  deferredReturns: 0,
  optionalResetsDeferred: 0,
  obsolete: 0
};
const recoveryVisibilityStats = Object.fromEntries(['foreground', 'background'].map(mode => [mode, {...recoveryCounterFields}]));
const recoveryContextStats = Object.fromEntries(['foreground-no-pip', 'foreground-pip', 'background-no-pip', 'background-pip'].map(mode => [mode, {...recoveryCounterFields}]));

function recordRecoveryVisibility(metric, hidden, pip = false) {
  const mode = hidden ? 'background' : 'foreground',
    bucket = recoveryVisibilityStats[mode],
    context = recoveryContextStats[mode + (pip ? '-pip' : '-no-pip')];
  if (Object.hasOwn(bucket, metric)) {
    bucket[metric]++;
    context[metric]++;
  }
}
const playbackNudgeTracker = createNudgeTracker((kind, data) => {
  if (kind === 'accepted') {
    performanceTotals.playbackNudgeResolved++;
    recordRecoveryVisibility('accepted', data.hidden, data.pip);
  } else if (kind === 'rejected') {
    performanceTotals.playbackNudgeRejected++;
    recordRecoveryVisibility('rejected', data.hidden, data.pip);
  } else if (kind === 'obsolete') {
    performanceTotals.playbackNudgeObsolete++;
    recordRecoveryVisibility('obsolete', data.hidden, data.pip);
  } else if (kind === 'pending') performanceTotals.playbackNudgePending++;
  const event = {
    accepted: 'recovery-play-accepted',
    rejected: 'recovery-failed',
    obsolete: 'recovery-obsolete',
    pending: 'recovery-play-pending',
    'obsolete-settled': 'recovery-obsolete-settled'
  }[kind];
  debug(event, {...data, channel: debugLog.alias(data.channel)});
});

function nudgePlayback(v, kind, channel, id, hidden = document.hidden, pip = playbackContext(v).pip) {
  recoveryAttempts++;
  lastRecoveryStatus = 'Playback resume requested';
  performanceTotals.playbackNudges++;
  recordRecoveryVisibility('nudges', hidden, pip);
  if (kind === 'startup-empty') {
    performanceTotals.startupNudges++;
    recordRecoveryVisibility('startupNudges', hidden, pip);
  }
  const requestContext = {hidden, pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')};
  const current = () => currentChannel() === channel && mainVideo() === v && (id == null ? !routeState.current : routeState.current?.id === id);
  const attempt = playbackNudgeTracker.begin({
    kind,
    id,
    channel,
    context: requestContext,
    current
  });
  debug('recovery-attempt', {
    kind,
    id,
    attemptId: attempt.serial,
    channel: debugLog.alias(channel),
    count: recoveryAttempts,
    hidden,
    pip,
    context: requestContext.context,
    requestContext: requestContext.context,
    ready: v.readyState
  });
  const complete = (accepted, error) => {
    const c = playbackContext(mainVideo()), reason = accepted ? undefined : recoveryErrorName(error);
    if (playbackNudgeTracker.settle(attempt, accepted, c, reason)) lastRecoveryStatus = accepted ? 'Play accepted; awaiting actual progress' : 'Resume rejected (' + reason + '); use player controls';
  };
  try {
    const p = v.play();
    if (p?.then) Promise.resolve(p).then(() => complete(true), error => complete(false, error)); else complete(true);
  } catch (error) {
    complete(false, error);
  }
}

function confirmQualityPlayback(kind, route, data) {
  if (kind === 'pending' || !(route.qualitySwitch || route.qualityRestoring) || data.height !== route.nativeHeight || routeState.current?.id !== route.id) return;
  if (route.qualitySwitch) {
    qualitySuccesses++;
    lastQuality = 'Recovered ' + route.nativeHeight + 'p';
    debug('quality-recovered', {
      ...data,
      id: route.id,
      label: route.label,
      qualityHeight: route.nativeHeight,
      tokenRef: route.tokenRef,
      result: kind === 'rendered' ? 'Expected rendition rendered' : 'Expected rendition clock advancing'
    });
  } else {
    performanceTotals.qualityRollbacksRendered++;
    lastQuality = 'Previous verified quality restored';
    debug('quality-rollback-confirmed', {
      ...data,
      id: route.id,
      label: route.label,
      qualityHeight: route.nativeHeight,
      tokenRef: route.tokenRef,
      result: kind
    });
  }
  route.qualitySwitch = false;
  route.qualityRestoring = false;
  route.qualityRollback = null;
  publishRoute();
  return true;
}

function confirmRoutePlayback(kind, route, data) {
  const current = routeState.current;
  if (kind === 'pending' || !current || current.id !== route.id || current.channel !== route.channel) return false;
  const newlyConfirmed = !current.playbackConfirmed;
  current.playbackConfirmed = true;
  if (!current.backgroundPass && !current.backgroundHeld) {
    status = current.nativePinned ? 'Verified native playback' : 'Verified clean backup playback';
    routePhase = (current.nativePinned ? 'Verified native live: ' : 'Independent backup: ') + current.label;
  }
  const qualityPublished = confirmQualityPlayback(kind, current, data);
  if (newlyConfirmed) {
    performanceTotals.routeConfirmationPublishes = (performanceTotals.routeConfirmationPublishes || 0) + 1;
    if (!qualityPublished) publishRoute();
  }
  return newlyConfirmed;
}
const routeRenderWatchdog = createRouteRenderWatchdog((kind, route, data) => {
  confirmRoutePlayback(kind, route, data);
  if (kind === 'rendered') {
    performanceTotals.routesRendered++;
    recordRecoveryVisibility('renderConfirmations', data.hidden, data.pip);
  } else if (kind === 'pending') {
    performanceTotals.routeRenderPending++;
    recordRecoveryVisibility('pending', data.hidden, data.pip);
  } else if (kind === 'background-clock') {
    performanceTotals.routeBackgroundClockConfirmed++;
    recordRecoveryVisibility('clockConfirmations', true, false);
  } else {
    performanceTotals.routeClockAdvanced++;
    recordRecoveryVisibility('clockConfirmations', data.hidden, data.pip);
  }
  debug('route-render-' + (kind === 'rendered' ? 'confirmed' : kind), {
    ...data,
    id: route.id,
    channel: debugLog.alias(route.channel),
    type: route.type,
    label: route.label
  });
}, (kind, route, v, hidden, pip) => {
  if (!AUTO_RECOVERY || routeState.current?.id !== route.id || currentChannel() !== route.channel || mainVideo() !== v || v.seeking || v.ended || route.backgroundHeld || route.backgroundPass || route.foregroundRecoveryAt) return;
  if (kind === 'play') nudgePlayback(v, v.readyState < 2 ? 'startup-empty' : 'route-start', route.channel, route.id, hidden, pip); else {
    performanceTotals.routeRenderFallbacks++;
    recordRecoveryVisibility('fallbacks', hidden, pip);
    debug('route-render-fallback', {
      id: route.id,
      channel: debugLog.alias(route.channel),
      reason: 'Verified playlist without playback clock progress',
      hidden,
      pip
    });
    endRoute('Verified route did not advance playback; returning to native', false);
  }
});
const bufferedStallTracker = createBufferedStallTracker((kind, data) => {
  if (kind === 'start') {
    performanceTotals.bufferedStalls++;
    recordRecoveryVisibility('bufferedStalls', data.hidden, data.pip);
  } else {
    performanceTotals.bufferedStallsEnded++;
    recordRecoveryVisibility('bufferedStallsEnded', data.hidden, data.pip);
  }
  debug('buffered-stall-' + kind, {...data, channel: debugLog.alias(currentChannel())});
}, (v, hidden, pip) => {
  if (AUTO_RECOVERY && mainVideo() === v && !v.paused && !v.ended && !v.seeking) nudgePlayback(v, 'buffered-stall', currentChannel(), routeState.current?.id, hidden, pip);
});

function bufferedAhead(v) {
  try {
    const buffered = v.buffered, time = v.currentTime;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= time && buffered.end(i) >= time) return buffered.end(i) - time;
  } catch {}
  return 0;
}

function createBufferTracker(emit) {
  let episode = null, episodes = 0, autoPauses = 0, totalMs = 0, lastMs = 0, manualUntil = -Infinity;
  function finish(now, reason) {
    if (!episode) return;
    const old = episode;
    episode = null;
    lastMs = Math.max(0, now - old.started);
    totalMs += lastMs;
    emit('buffer-underflow-end', {channel: old.channel, elapsed: lastMs, reason, paused: old.autoPaused});
  }
  function match(v, channel) {
    return!!episode && episode.video === v && episode.channel === channel;
  }
  function event(name, v, channel, now, eligible, ahead) {
    if (episode && !match(v, channel)) finish(now, 'Video or channel changed');
    if (!eligible) {
      finish(now, 'Playback transition');
      return;
    }
    if ((name === 'waiting' || name === 'stalled') && !episode && now >= manualUntil && !v.paused && v.readyState <= 2 && ahead <= 0.75) {
      episode = {
        video: v,
        channel,
        started: now,
        lastWait: now,
        autoPaused: false
      };
      episodes++;
      emit('buffer-underflow-start', {channel, ahead, ready: v.readyState});
    } else if (match(v, channel)) {
      if ((name === 'waiting' || name === 'stalled') && !v.paused && ahead <= 0.75 && v.readyState <= 2) episode.lastWait = now;
      if (name === 'pause') {
        if (now - episode.lastWait <= 1000 && ahead <= 0.75 && v.readyState <= 2) {
          if (!episode.autoPaused) {
            episode.autoPaused = true;
            autoPauses++;
            emit('buffer-underflow-paused', {channel, ahead, elapsed: now - episode.started});
          }
        } else finish(now, 'Pause without recent low-buffer waiting');
      }
      if (name === 'playing') finish(now, 'Player resumed'); else if (['seeking', 'emptied', 'ended', 'error'].includes(name)) finish(now, 'Playback changed');
    }
  }
  function sample(v, channel, now, eligible, progressed, ahead) {
    if (!episode) return false;
    if (!match(v, channel) || !eligible) {
      finish(now, 'Playback context changed');
      return false;
    }
    if (v.paused && !episode.autoPaused) {
      finish(now, 'Pause not attributed to buffering');
      return false;
    }
    if (!v.paused && progressed && v.readyState >= 3 && ahead >= 0.75) {
      finish(now, 'Buffer and playback recovered');
      return false;
    }
    return true;
  }
  function canSwitch(v, channel, now, ahead) {
    return match(v, channel) && now - episode.started >= 3000 && (!v.paused || episode.autoPaused) && v.readyState <= 2 && ahead <= 0.75;
  }
  return{
    event,
    sample,
    canSwitch,
    active: match,
    finish,
    manual: now => {
      manualUntil = now + 1500;
      finish(now, 'Viewer playback interaction');
    },
    snapshot: (now) => ({
      episodes,
      autoPauses,
      totalSeconds: Math.round((totalMs + (episode ? Math.max(0, now - episode.started) : 0)) / 10) / 100,
      lastSeconds: Math.round(lastMs / 10) / 100,
      activeSeconds: episode ? Math.round(Math.max(0, now - episode.started) / 10) / 100 : 0
    })
  };
}
const bufferTracker = createBufferTracker((name, data) => {
  const{hidden, pip} = playbackContext(mainVideo());
  recordRecoveryVisibility(name === 'buffer-underflow-start' ? 'underflows' : name === 'buffer-underflow-paused' ? 'underflowPauses' : 'underflowsEnded', hidden, pip);
  debug(name, {...data, channel: debugLog.alias(data.channel), hidden, pip});
});

function bufferingEligible(v, channel) {
  const route = routeState.current, state = playbackState.get(channel);
  return!!(v && !shielded && !audioSnapshot && !returningChannel && !v.seeking && !v.ended && (!route || route.channel === channel && route.playing && !route.recovering && !route.qualitySwitch && !route.staleSwitch) && (state?.kind === 'clean' || state?.kind === 'backup'));
}

function createRenderStarvationTracker(emit) {
  let window = null, active = false;
  return(v, channel, now, eligible, time, frames, nominal) => {
    if (!eligible || !Number.isFinite(time) || !Number.isFinite(frames) || !(nominal >= 15) || window?.video !== v || window?.channel !== channel || (window && (time < window.time || frames < window.frames || now < window.at))) {
      if (active) emit('render-starvation-end', {channel: window?.channel || channel, reason: 'Playback context changed'});
      active = false;
      window = eligible && Number.isFinite(time) && Number.isFinite(frames) && nominal >= 15 ? {
        video: v,
        channel,
        at: now,
        time,
        frames
      } : null;
      return active;
    }
    if (now - window.at < 4000) return active;
    const delta = time - window.time, observed = delta >= 3 ? (frames - window.frames) / delta : null, elapsed = now - window.at;
    window = {
      video: v,
      channel,
      at: now,
      time,
      frames
    };
    if (observed === null) return active;
    if (!active && observed < nominal * 0.15) {
      active = true;
      emit('render-starvation-start', {
        channel,
        elapsed,
        observedFps: Math.round(observed * 100) / 100,
        expectedFps: nominal,
        reason: 'Media clock advancing but very few video frames'
      });
    } else if (active && observed >= nominal * 0.5) {
      active = false;
      emit('render-starvation-end', {
        channel,
        elapsed,
        observedFps: Math.round(observed * 100) / 100,
        expectedFps: nominal,
        reason: 'Frame cadence recovered'
      });
    }
    return active;
  };
}
const renderStarvation = createRenderStarvationTracker((name, data) => debug(name, {...data, channel: debugLog.alias(data.channel)}));

function maybeRecover(v, channel, now, quality, noTime, context = playbackContext(v), frames = Number.isFinite(quality?.totalVideoFrames) ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : null) {
  const route = routeState.current, state = playbackState.get(channel);
  const eligible = !!(v && v.readyState >= 2 && !v.paused && !v.ended && !v.seeking && !shielded && !audioSnapshot && !returningChannel && (state?.kind === 'clean' || state?.kind === 'backup') && (!route || route.playing && !route.recovering && !route.stagnant && routeRenderWatchdog.hasConfirmed(route)) && Date.now() - (lastBackupAt.get(channel) || 0) <= 20000);
  bufferedStallTracker.sample(v, channel, now, {eligible, frames, ahead: eligible && noTime ? bufferedAhead(v) : 0, ...context});
}
let logVideo = null,
  logVideoCounter = 0,
  logVideoIds = new WeakMap(),
  logSampleAt = -Infinity,
  logProgressAt = 0,
  logTime = null,
  logFrames = null,
  logPresented = null,
  logStateKey = null,
  logNoProgress = false,
  lastSteadyVideoSkip = -Infinity;
let lastRenderedNativeRoute = null;

function debugVideoId(v) {
  if (!v) return 0;
  if (!logVideoIds.has(v)) logVideoIds.set(v, ++logVideoCounter);
  return logVideoIds.get(v);
}

function videoSnapshot(v, channel, quality = readVideoQuality(v), includeAhead = true, context = playbackContext(v)) {
  const frames = quality?.totalVideoFrames, dropped = quality?.droppedVideoFrames;
  const round = x => Number.isFinite(x) ? Math.round(x * 100) / 100 : null;
  return{
    ...quietStats(),
    channel: debugLog.alias(channel),
    video: debugVideoId(v),
    present: !!v,
    time: round(v?.currentTime),
    frames,
    dropped,
    width: v?.videoWidth,
    height: v?.videoHeight,
    ready: v?.readyState,
    network: v?.networkState,
    paused: v?.paused,
    seeking: v?.seeking,
    ended: v?.ended,
    muted: v?.muted,
    volume: round(v?.volume),
    ahead: includeAhead && v ? round(bufferedAhead(v)) : null,
    errorCode: v?.error?.code,
    ...context,
    shield: !!shielded,
    shieldMode: shielded ? (shielded.visualApplied ? 'hidden-and-muted-inline' : 'muted-only-pip') : 'inactive',
    visualShieldApplied: !!shielded?.visualApplied,
    route: routePhase,
    playback: playbackState.get(channel)?.kind,
    stall: logNoProgress
  };
}

function sampleDiagnosticPause(v, channel, now) {
  const route = routeState.current;
  return diagnosticPauseGate.sample(v, channel, route?.channel === channel ? route.id : null, now, {safe: bufferingEligible(v, channel), underflow: bufferTracker.active(v, channel)});
}

function observePlayback(v, channel, now, quality = readVideoQuality(v), underflow = false, context = playbackContext(v), presented = Number.isFinite(quality?.totalVideoFrames) ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : null, steady = false) {
  const time = v?.currentTime;
  const sample = {
    video: debugVideoId(v),
    time: Number.isFinite(time) ? Math.round(time * 100) / 100 : null,
    frames: quality?.totalVideoFrames,
    width: v?.videoWidth,
    height: v?.videoHeight,
    ready: v?.readyState,
    network: v?.networkState,
    paused: v?.paused,
    seeking: v?.seeking,
    muted: v?.muted,
    errorCode: v?.error?.code,
    ...context,
    shield: !!shielded,
    route: routePhase,
    playback: playbackState.get(channel)?.kind,
    stall: logNoProgress
  };
  let fullSnapshot = null;
  const withAhead = () => {
    if (!fullSnapshot) {
      fullSnapshot = videoSnapshot(v, channel, quality, true, context);
      performanceTotals.videoSnapshotsBuilt++;
    }
    return{...fullSnapshot, ...sample};
  };
  if (v !== logVideo) {
    logVideo = v;
    logTime = sample.time;
    logFrames = sample.frames;
    logPresented = presented;
    logProgressAt = now;
    logNoProgress = false;
    debug('video-changed', withAhead());
  }
  const progressed = (sample.time !== null && logTime !== null && sample.time - logTime > 0.04) || (sample.visual && Number.isFinite(presented) && Number.isFinite(logPresented) && presented > logPresented);
  if (progressed || (sample.time !== null && logTime !== null && Math.abs(sample.time - logTime) > 0.04)) logProgressAt = now;
  const presentedProgress = Number.isFinite(presented) && Number.isFinite(logPresented) && presented > logPresented;
  const route = routeState.current;
  if (route?.nativePinned && route.playing && route.id !== lastRenderedNativeRoute && route.channel === channel && sample.height === route.nativeHeight && sample.ready >= 2 && !sample.paused && !sample.seeking && !sample.shield && progressed && presentedProgress && sample.visual) {
    lastRenderedNativeRoute = route.id;
    if (route.staleRecoveryId === route.id) performanceTotals.stagnationSwitchesRendered++;
    debug('native-quality-rendered', {
      ...withAhead(),
      id: route.id,
      label: route.label,
      qualityHeight: route.nativeHeight,
      tokenRef: route.tokenRef
    });
  }
  logTime = sample.time;
  logFrames = sample.frames;
  logPresented = presented;
  const stalled = !!v && (!v.paused || underflow) && !v.seeking && !v.ended && now - logProgressAt >= 3000;
  if (stalled !== logNoProgress) {
    logNoProgress = stalled;
    sample.stall = stalled;
    debug(stalled ? 'no-playback-progress' : 'playback-progress-resumed', {...withAhead(), elapsed: Math.round(now - logProgressAt)});
  }
  const key = [
    sample.video,
    sample.width,
    sample.height,
    sample.ready,
    sample.network,
    sample.paused,
    sample.muted,
    sample.shield,
    sample.route,
    sample.playback,
    sample.hidden,
    sample.pip,
    sample.stall,
    sample.errorCode
  ];
  const relaxed = steady && loggingMode === 'adaptive' && (typeof detailedUntil === 'undefined' || Date.now() > detailedUntil) && !stalled;
  const interval = relaxed ? 15000 : 5000;
  if (!logStateKey || key.some((value, i) => value !== logStateKey[i]) || now - logSampleAt >= interval) {
    logStateKey = key;
    logSampleAt = now;
    lastSteadyVideoSkip = now;
    if (typeof diagnosticPauseGate !== 'undefined' && diagnosticPauseGate.paused) {
      diagnosticPauseGate.permits('video-state');
      performanceTotals.logSuppressed++;
    } else if (loggingMode === 'minimal') performanceTotals.logSuppressed++; else debug('video-state', withAhead());
  } else if (relaxed && now - logSampleAt >= 5000 && now - lastSteadyVideoSkip >= 5000) {
    lastSteadyVideoSkip = now;
    performanceTotals.steadyVideoLogsSkipped = (performanceTotals.steadyVideoLogsSkipped || 0) + 1;
  }
  if (!fullSnapshot) performanceTotals.videoSnapshotsAvoided++;
}
for (const name of[
  'playing',
  'waiting',
  'stalled',
  'error',
  'loadedmetadata',
  'canplay',
  'pause',
  'play',
  'seeking',
  'seeked',
  'emptied',
  'resize',
  'ended'
]) {
  document.addEventListener(name, e => {
    const v = e.target;
    if (v?.tagName !== 'VIDEO') return;
    videoCacheUntil = -Infinity;
    if (v === logVideo || v === mainVideo(true)) {
      const channel = currentChannel(), now = performance.now();
      if (['emptied', 'loadedmetadata', 'error'].includes(name)) cachedQualityLocator.invalidate();
      if (['seeking', 'emptied', 'error'].includes(name)) {
        quietTailGate.invalidate(v, 'Media ' + name, routeState.current, now);
        if (routeState.current?.backgroundPass) protect(v, channel, now);
      }
      if (name === 'seeked') quietTailGate.seeked(v, routeState.current, now);
      if (name === 'play' && routeState.current?.channel === channel) routeSince = Date.now();
      if (diagnosticPauseGate.paused) sampleDiagnosticPause(v, channel, now);
      if (['waiting', 'stalled', 'pause', 'playing', 'seeking', 'emptied', 'ended', 'error'].includes(name)) {
        bufferTracker.event(name, v, channel, now, bufferingEligible(v, channel), bufferedAhead(v));
      }
      sampleDiagnosticPause(v, channel, now);
      if (!diagnosticPauseGate.paused) debug('media-' + name, videoSnapshot(v, channel), 'page', 200); else {
        diagnosticPauseGate.permits('media-' + name);
        performanceTotals.logSuppressed++;
      }
      signalMonitor(true);
    }
  }, true);
}
for (const name of['timeupdate', 'progress']) document.addEventListener(name, e => {
  const v = e.target;
  if (v?.tagName === 'VIDEO' && (v === logVideo || v === mainVideo())) signalMonitor(false);
}, true);
document.addEventListener('pointerdown', e => {
  if (e.isTrusted && (e.target?.tagName === 'VIDEO' || e.target?.closest?.('[data-a-target="player-play-pause-button"],[aria-label="Pause"],[aria-label="Play"]'))) {
    diagnosticPauseGate.manual(mainVideo(), currentChannel(), routeState.current?.channel === currentChannel() ? routeState.current.id : null, performance.now());
    bufferTracker.manual(performance.now());
    routeRenderWatchdog.manual(currentChannel(), performance.now());
    bufferedStallTracker.manual(performance.now());
    idleSearchCoordinator.stop('Viewer playback interaction');
    const c = playbackContext(mainVideo());
    playbackNudgeTracker.invalidate(c, 'Viewer playback interaction');
    playbackHealth.cancelRestart(c.context);
  }
}, true);
document.addEventListener('keydown', e => {
  if (e.isTrusted && !e.altKey && !e.ctrlKey && !e.metaKey && ['Space', 'KeyK', 'MediaPlayPause', 'MediaPause', 'MediaPlay'].includes(e.code) && !e.target?.isContentEditable && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) {
    diagnosticPauseGate.manual(mainVideo(), currentChannel(), routeState.current?.channel === currentChannel() ? routeState.current.id : null, performance.now());
    bufferTracker.manual(performance.now());
    routeRenderWatchdog.manual(currentChannel(), performance.now());
    bufferedStallTracker.manual(performance.now());
    idleSearchCoordinator.stop('Viewer playback interaction');
    const c = playbackContext(mainVideo());
    playbackNudgeTracker.invalidate(c, 'Viewer playback interaction');
    playbackHealth.cancelRestart(c.context);
  }
}, true);
for (const name of['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) document.addEventListener(name, e => {
  if (e.target?.tagName !== 'VIDEO') return;
  videoCacheUntil = -Infinity;
  routeRenderWatchdog.rebase();
  playbackHealth.rebase(performance.now(), playbackContext(e.target).context);
  signalMonitor(true);
  if (shielded?.video === e.target) applyQuietVisual(e.target);
  debug('picture-in-picture-change', {
    kind: name,
    ...playbackContext(e.target),
    shieldMode: shieldMode(),
    visualShieldApplied: !!shielded?.visualApplied
  });
  try {
    if (typeof backgroundGate !== 'undefined') backgroundGate.broadcast(true);
  } catch {}
}, true);
document.addEventListener('visibilitychange', () => {
  videoCacheUntil = -Infinity;
  overlayRefreshPolicy.reset();
  routeRenderWatchdog.rebase();
  playbackHealth.rebase(performance.now(), playbackContext(mainVideo()).context);
  signalMonitor(true);
  debug('visibility', playbackContext(mainVideo()));
  try {
    if (typeof backgroundGate !== 'undefined') backgroundGate.foreground();
  } catch {}
  if (!document.hidden) refreshOverlayNow();
});
document.addEventListener('freeze', () => {
  const now = performance.now();
  playbackHealth.rebase(now, playbackContext(mainVideo()).context);
  routeRenderWatchdog.rebase();
  transportTimedOut.rebase();
  idleSearchCoordinator.stop('Browser lifecycle freeze');
  bufferedStallTracker.rebase(now);
  bufferTracker.finish(now, 'Browser lifecycle freeze');
  if (start) {
    total += Math.max(0, now - start);
    start = 0;
  }
  sameSince = now;
  stallSampleCount = 0;
  debug('page-frozen', {hidden: document.hidden});
});
document.addEventListener('resume', () => {
  const now = performance.now();
  playbackHealth.rebase(now, playbackContext(mainVideo()).context);
  routeRenderWatchdog.rebase();
  transportTimedOut.rebase();
  bufferedStallTracker.rebase(now);
  logProgressAt = now;
  sameSince = now;
  stallSampleCount = 0;
  start = 0;
  signalMonitor(true);
  debug('page-resumed', {hidden: document.hidden});
});

async function exportDebugLog() {
  try {
    const performanceFlush = await flushPerformanceForExport();
    if (!diagnosticPauseGate.paused) {
      try {
        qualityCapabilityProbe.sample(mainVideo(), currentChannel(), playbackContext(mainVideo()), routeState.current, 'log export');
      } catch {}
      debug('log-export-request', videoSnapshot(mainVideo(), currentChannel()));
    }
    const payload = {
      script: 'Twitch Continuity Original',
      version: '1.1.0',
      loggingMode,
      configurableOptions: {...configurableOptions.active, loggingMode},
      exportedAt: new Date().toISOString(),
      timeFormat: 'Unix epoch milliseconds',
      performanceFlush,
      diagnosticRecording: diagnosticPauseGate.snapshot(performance.now()),
      quietFallback: {
        ...quietStats(),
        tailRelease: quietTailGate.snapshot(routeState.current),
        shieldMode: shieldMode(),
        visualShieldApplied: !!shielded?.visualApplied,
        basis: 'Script-managed audio suppression time; not proof of hidden video'
      },
      qualityCapabilityProbe: qualityCapabilityProbe.snapshot(),
      renditionCatalog: {
        mode: routeState.current ? 'verified routed catalog' : 'ordinary native master',
        routeId: routeState.current?.id ?? null,
        \u0061\u0064vertisedCount: routeState.current?.catalogSize || null,
        \u0061\u0064vertisedHeights: routeState.current?.catalogHeights || [],
        lastRequestedHeight: routeState.current?.activeRenditionHeight || null,
        playbackConfirmedHeight: routeState.current?.renderedRenditionHeight || null,
        forceSingle: !!routeState.current?.forceSingle
      },
      backgroundRecovery: backgroundGate.snapshot(),
      playbackHealth: {
        byContext: playbackHealth.snapshot(),
        note: 'Observed monitor intervals; suppressedPlayingSeconds is advancing playback during quiet fallback, separate from normal playing and waiting. Unobserved or discontinuous intervals counted separately. restartPlayback records sustained player-clock/frame progression even during quiet fallback; verifiedViewingRecovery and the legacy flat restarts fields require verified unsuppressed playback. Each has its own 20-second observation timeout. Outcomes are credited by request context; confirmations also counted by outcome context.'
      },
      playbackRecovery: {
        byVisibility: recoveryVisibilityStats,
        byContext: recoveryContextStats,
        nudgeOutcomes: playbackNudgeTracker.snapshot(),
        optionalResetsDeferred: performanceTotals.optionalResetsDeferred,
        backgroundClockConfirmations: performanceTotals.routeBackgroundClockConfirmed,
        startupNudges: performanceTotals.startupNudges,
        idleSearches: performanceTotals.idleSearches,
        idleSearchCandidates: performanceTotals.idleSearchCandidates,
        idleSearchCancelled: performanceTotals.idleSearchCancelled,
        nativeReturnsDeferred: performanceTotals.nativeReturnsDeferred,
        routesRendered: performanceTotals.routesRendered,
        clockAdvancedWithoutFrameCount: performanceTotals.routeClockAdvanced,
        renderPending: performanceTotals.routeRenderPending,
        renderFallbacks: performanceTotals.routeRenderFallbacks,
        bufferedStalls: performanceTotals.bufferedStalls,
        nudges: performanceTotals.playbackNudges,
        accepted: performanceTotals.playbackNudgeResolved,
        rejected: performanceTotals.playbackNudgeRejected
      },
      bufferingRecovery: {
        ...bufferTracker.snapshot(performance.now()),
        switchAttempts: performanceTotals.stagnationSwitches,
        verifiedRoutedSwitches: performanceTotals.stagnationSwitchesSucceeded,
        renderedSwitches: performanceTotals.stagnationSwitchesRendered
      },
      qualityRecovery: {
        checks: qualityChecks,
        attempts: qualityAttempts,
        successes: qualitySuccesses,
        rollbacks: qualityRollbacks,
        rollbacksConfirmed: performanceTotals.qualityRollbacksRendered,
        pending: !!(routeState.current?.qualitySwitch || routeState.current?.qualityRestoring)
      },
      standbyRecovery: {checks: standbyChecks, switches: standbySwitches},
      continuityEvents: continuityTracker.snapshot(),
      performance: performanceSnapshot(),
      ...debugLog.snapshot()
    };
    const blob = new Blob([JSON.stringify(payload, debugLog.exportReplacer, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url;
    a.download = 'Twitch-Continuity-Debug-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    document.documentElement.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    logNotice = '';
  } catch {
    logNotice = 'Export failed; try again';
  }
  refreshOverlayNow();
}
let logNotice = '', lastPagePrune = -Infinity;

function prunePageState(channel, now) {
  if (now - lastPagePrune < 30000) return;
  lastPagePrune = now;
  const protectChannel = key => key === channel || key === routeState.current?.channel || key === returningChannel || key === quietChannel;
  for (const[map, timestamp]of[[recentEvents, x => x], [lastBackupAt, x => x], [playbackState, x => x.at]]) {
    for (const[key, value]of[...map].sort((a, b) => timestamp(a[1]) - timestamp(b[1]))) {
      const age = now - timestamp(value);
      if (!protectChannel(key) && (age > 900000 || map.size > 64 && age > 120000)) {
        map.delete(key);
        performanceTotals.pageStateEvictions++;
      }
    }
  }
  for (const[key, value]of nativeReturnHold) if (value <= now) {
    nativeReturnHold.delete(key);
    performanceTotals.pageStateEvictions++;
  }
  for (const ref of routedWorkers) if (!ref.deref()) routedWorkers.delete(ref);
  for (const[origin, ref]of workerOrigins) if (!ref.deref()) workerOrigins.delete(origin);
}

function createMonitorScheduler(tick, clock = () => performance.now(), schedule = setTimeout, cancel = clearTimeout, enqueue = fn => Promise.resolve().then(fn)) {
  let timer = null,
    due = Infinity,
    delay = 250,
    running = false,
    woken = false,
    lastRun = -Infinity,
    queued = false,
    criticalQueued = false;
  function arm(ms) {
    if (timer !== null) cancel(timer);
    delay = ms;
    due = clock() + ms;
    timer = schedule(() => run('timer'), ms);
  }
  function run(source) {
    if (timer !== null) cancel(timer);
    timer = null;
    due = Infinity;
    running = true;
    woken = false;
    lastRun = clock();
    let next = 250;
    try {
      next = tick(delay, source) === 500 ? 500 : 250;
    } finally {
      running = false;
      arm(woken ? 250 : next);
    }
  }
  function wake() {
    if (running) {
      woken = true;
      return;
    }
    if (timer === null || due - clock() > 250) arm(250);
  }
  function signal(critical = false) {
    if (running) {
      if (critical) woken = true;
      return;
    }
    if (!critical && !queued && clock() - lastRun < delay) return;
    if (critical) criticalQueued = true;
    if (queued) return;
    queued = true;
    enqueue(() => {
      queued = false;
      const urgent = criticalQueued;
      criticalQueued = false;
      if (running) {
        if (urgent) woken = true;
        return;
      }
      if (clock() - lastRun >= (urgent ? 250 : delay)) {
        run('event');
        return;
      }
      if (urgent) wake();
    });
  }
  return{start: () => {
    if (timer === null && !running) arm(250);
  }, wake, signal};
}

function createStableMonitorPolicy() {
  let since = null;
  return(healthy, channel, video, now) => {
    if (!healthy || !since || since.channel !== channel || since.video !== video || now < since.at) {
      since = healthy ? {channel, video, at: now} : null;
      return 250;
    }
    return now - since.at >= 3000 ? 500 : 250;
  };
}

function createTransportTimeoutPolicy() {
  let state = null;
  const check = (route, v, now, lastTransport, wall, underflow) => {
    if (!route || wall - lastTransport <= 15000 || route.playing && v?.paused && !underflow || v?.seeking || v?.ended) {
      state = null;
      return false;
    }
    const time = v?.currentTime;
    if (!state || state.id !== route.id || state.video !== v || state.transport !== lastTransport || Number.isFinite(time) && Number.isFinite(state.time) && Math.abs(time - state.time) >= 0.04) {
      state = {
        id: route.id,
        video: v,
        time,
        transport: lastTransport,
        at: now,
        lastAt: now,
        observed: 1
      };
      return false;
    }
    if (now - state.lastAt >= 200) {
      state.observed++;
      state.lastAt = now;
    }
    return state.observed >= 3 && now - state.at >= 2000;
  };
  check.rebase = () => {
    state = null;
  };
  return check;
}
const transportTimedOut = createTransportTimeoutPolicy();
const stableMonitorDelay = createStableMonitorPolicy();
let stallSampleCount = 0;

function wakeMonitor() {
  monitorScheduler.wake();
  stableMonitorDelay(false, '', null, performance.now());
}

function signalMonitor(critical = false) {
  if (critical) stableMonitorDelay(false, '', null, performance.now());
  monitorScheduler.signal(critical);
}

function monitorTick(cadence, source = 'timer') {
  const started = performance.now();
  let monitorMeasured = false;
  try {
    performanceTotals.monitorTicks++;
    if (source === 'event') performanceTotals.monitorEventTicks++;
    if (cadence === 500) performanceTotals.monitorSteadyTicks++; else performanceTotals.monitorFastTicks++;
    const channel = currentChannel(), now = performance.now(), v = mainVideo(false, channel);
    prunePageState(channel, Date.now());
    if (quietChannel && quietChannel !== channel) trackContinuity('channel-change', {}, channel);
    if (typeof cooldownQueue !== 'undefined' && cooldownQueue.pending()) cooldownQueue.check();
    if (routeState.current && routeState.current.channel !== channel) {
      routeState.recoverySearch = null;
      routeState.current = null;
      publishRoute();
      routePhase = 'Ready';
      lastQuality = 'Waiting for verified native';
    }
    if (returningChannel && returningChannel !== channel) returningChannel = '';
    if (routeState.recoverySearch && routeState.recoverySearch.channel !== channel) {
      routeState.recoverySearch = null;
      publishRoute();
    }
    const diagnosticSampleRouteId = routeState.current?.id ?? null;
    if (typeof sampleDiagnosticPause === 'function') sampleDiagnosticPause(v, channel, now);
    if (!routeState.current?.backgroundHeld && !routeState.current?.foregroundRecoveryAt && transportTimedOut(routeState.current, v, now, routeSince, Date.now(), bufferTracker.active(v, channel))) endRoute('Backup media timed out; returning to native', false);
    if (returningChannel && Date.now() - routeSince > 20000) {
      routePhase = 'Return not verified; reload channel if needed';
      returningChannel = '';
    }
    const context = playbackContext(v);
    protect(v, channel, now, context);
    const quality = readVideoQuality(v),
      frames = quality?.totalVideoFrames ?? null,
      displayed = Number.isFinite(frames) ? frames - (quality.droppedVideoFrames || 0) : null,
      mediaTime = v?.currentTime || 0;
    const sameVideo = v === previous;
    if (v !== previous) {
      if (start) total += now - start;
      previous = v;
      lastTime = mediaTime;
      lastFrames = frames;
      sameSince = now;
      start = 0;
      stallSampleCount = 0;
    }
    const noTime = Math.abs(mediaTime - lastTime) < 0.02;
    const noFrames = frames !== null && lastFrames !== null && frames === lastFrames;
    const trackingBuffer = bufferTracker.active(v, channel);
    const progressed = !noTime && (!context.visual || !noFrames);
    const underflow = bufferTracker.sample(v, channel, now, trackingBuffer && bufferingEligible(v, channel), progressed, trackingBuffer ? bufferedAhead(v) : 0);
    const active = v && (!v.paused || underflow) && !v.ended && !v.seeking;
    if (active && noTime) {
      stallSampleCount++;
      if (stallSampleCount >= 3 && now - sameSince > 2500 && !start) {
        start = sameSince;
        stalls++;
      }
    } else {
      if (start) total += now - start;
      start = 0;
      sameSince = now;
      stallSampleCount = 0;
    }
    lastTime = mediaTime;
    lastFrames = frames;
    const renderRoute = routeState.current;
    const renderStarved = renderStarvation(v, channel, now, !!(active && context.visual && !v.paused && !underflow && !shielded && v.readyState >= 3 && renderRoute?.playing), v?.currentTime, displayed, Number(renderRoute?.catalogSize > 1 ? (renderRoute.activeRenditionHeight === v?.videoHeight ? renderRoute.activeRenditionFps : undefined) : renderRoute?.nativePinned ? renderRoute.nativeFps : renderRoute?.candidateFps));
    maybeRecover(v, channel, now, quality, noTime, context, displayed);
    const watched = routeState.current;
    try {
      if (typeof renditionPlaybackTracker !== 'undefined') renditionPlaybackTracker.sample(v, watched, now, context, displayed, !!shielded);
    } catch {}
    routeRenderWatchdog.sample(v, channel, watched, now, {
      ...context,
      shield: !!shielded,
      frames: displayed,
      underflow,
      safe: !returningChannel && !watched?.recovering && !watched?.backgroundPass && !watched?.foregroundRecoveryAt && (!watched?.stagnant || watched?.qualitySwitch || watched?.qualityRestoring) && !watched?.staleSwitch
    });
    try {
      if (typeof backgroundGate !== 'undefined') backgroundGate.sample(v, channel, routeState.current, now, context, displayed);
    } catch {}
    const state = playbackState.get(channel),
      routed = routeState.current,
      wall = Date.now(),
      idleOwner = routed ? routedIdleOwner : idleSearchOwner;
    const wantsPlayback = routeRenderWatchdog.wantsPlayback(channel);
    const startupIdle = !!(AUTO_RECOVERY && ALLOW_INDEPENDENT_BACKUP && !returningChannel && !routed?.backgroundHeld && !routed?.backgroundPass && v && !v.seeking && !v.ended && v.readyState < 2 && wantsPlayback && !(typeof backgroundGate !== 'undefined' && !routed && backgroundGate.blocked(channel)));
    const keep = startupIdle && (routed ? !!(routed.playing && !routed.recovering && !routed.stagnant && routedIdleOwner?.id === routed.id) : !!(shielded && state?.kind === 'native-continuity'));
    const lastIdleActivity = routed ? routedIdleOwner?.at : state?.at;
    idleSearchCoordinator.sample({
      channel,
      owner: idleOwner?.channel === channel ? idleOwner.origin : null,
      routeId: routed?.id ?? null,
      now: wall,
      keep,
      eligible: keep && noTime && wall - lastIdleActivity >= 8000 && !cooldownQueue.pending(),
      context
    });
    playbackNudgeTracker.sweep(context);
    const intended = !!(v && !v.ended && !v.seeking && (wantsPlayback || !v.paused) && (!v.paused || underflow || !!shielded || !!routed && !routeRenderWatchdog.hasConfirmed(routed)));
    playbackHealth.sample(now, context.context, v, channel, {
      expected: intended,
      shield: !!shielded,
      frames: displayed,
      routeId: routed?.id ?? null,
      verified: !!(state?.kind === 'clean' || state?.kind === 'backup') && (!routed || routed.playing && routeRenderWatchdog.hasConfirmed(routed))
    });
    try {
      if (typeof qualityCapabilityProbe !== 'undefined' && !shielded && !returningChannel && progressed) qualityCapabilityProbe.sample(v, channel, context, routeState.current);
    } catch {}
    const route = routeState.current;
    const stableRoute = !route || route.channel === channel && route.nativePinned && route.playing && !route.recovering && !route.stagnant && !route.qualitySwitch && !route.staleSwitch;
    const healthyBase = !!(sameVideo && active && !v.paused && !underflow && !renderStarved && channel && v.readyState >= 3 && progressed && !start && !shielded && !audioSnapshot && !returningChannel && stableRoute && playbackState.get(channel)?.kind === 'clean');
    const diagnosticsSafe = !route || route.playbackConfirmed && !route.backgroundHeld && !route.backgroundPass && !route.foregroundRecoveryAt;
    try {
      observePlayback(v, channel, now, quality, underflow, context, displayed, !!(cadence === 500 && healthyBase && !logNoProgress && diagnosticsSafe));
    } catch {}
    const delay = stableMonitorDelay(healthyBase && !logNoProgress, channel, v, now);
    if (typeof publishDiagnosticPolicy === 'function') {
      const routeId = routeState.current?.id ?? null;
      publishDiagnosticPolicy(delay === 500 && !!diagnosticsSafe, channel, routeId, !!(typeof diagnosticPauseGate !== 'undefined' && diagnosticPauseGate.paused && diagnosticSampleRouteId === routeId));
    }
    measurePageCategory('monitorWorkUs', started);
    monitorMeasured = true;
    if (panel && !document.hidden) maybeRenderOverlay(v, channel, now, context, !!(shielded || returningChannel || underflow || renderStarved || start || v?.seeking || v && !v.paused && v.readyState < 3 || route && (route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || !route.playing)));
    return delay;
  } finally {
    if (!monitorMeasured) measurePageCategory('monitorWorkUs', started);
    recordPageWork(started);
    sampleUsage();
  }
}
const monitorScheduler = createMonitorScheduler(monitorTick);
monitorScheduler.start();
for (const event of['popstate', 'hashchange']) window.addEventListener(event, () => {
  videoCacheUntil = -Infinity;
  wakeMonitor();
});

function displaySearchPriority(channel) {
  if (!channel || priorityChannel !== channel) return{selected: '—', order: 'Waiting for search', kind: '', names: []};
  return{
    selected: preferredSource,
    order: adaptiveOrder,
    kind: priorityKind,
    names: adaptiveOrder.split(' > ').filter(Boolean)
  };
}

function priorityEntries(map, names) {
  const rank = new Map(names.map((type, i) => [type, i]));
  return[...map].sort(([a], [b]) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
}

function overlayText(node, text) {
  if (node && node.textContent !== text) {
    node.textContent = text;
    performanceTotals.overlayWrites++;
  }
}

function createOverlayRefreshPolicy() {
  let at = -Infinity, lastKey = null;
  function allow(visible, now, critical, key, force = false) {
    if (!visible) {
      at = -Infinity;
      lastKey = null;
      return false;
    }
    if (!force && key === lastKey && now >= at && now - at < (critical ? 250 : 1000)) return false;
    at = now;
    lastKey = key;
    return true;
  }
  allow.reset = () => {
    at = -Infinity;
    lastKey = null;
  };
  return allow;
}
const overlayRefreshPolicy = createOverlayRefreshPolicy();

function maybeRenderOverlay(v, channel, now, context = playbackContext(v), critical = false, force = false) {
  if (!panel || document.hidden) {
    overlayRefreshPolicy.reset();
    return;
  }
  const route = routeState.current, key = [
    channel,
    context.context,
    route?.id ?? null,
    playbackState.get(channel)?.kind,
    status,
    routePhase,
    v?.videoHeight,
    v?.paused,
    v?.muted,
    !!shielded,
    critical,
    logNotice,
    loggingMode,
    typeof diagnosticPauseGate !== 'undefined' && diagnosticPauseGate.paused
  ].join('|');
  if (!overlayRefreshPolicy(true, now, critical, key, force)) {
    performanceTotals.overlayRefreshesSkipped = (performanceTotals.overlayRefreshesSkipped || 0) + 1;
    return;
  }
  renderOverlay(v, channel, now, context);
}

function refreshOverlayNow() {
  if (!panel || document.hidden) return;
  const channel = currentChannel(), v = mainVideo(false, channel);
  maybeRenderOverlay(v, channel, performance.now(), playbackContext(v), false, true);
}

function renderOverlay(v, channel, now, context = playbackContext(v)) {
  if (!panel) return;
  const started = performance.now();
  try {
    performanceTotals.overlayRenders++;
    overlayText(panelText, `Twitch Continuity v1.1.0\nLog: ${debugLog.size()} events · ~${(debugLog.retainedBytes()/1000).toFixed(1)} KB${typeof diagnosticPauseGate!=='undefined'&&diagnosticPauseGate.paused?' · Paused with stream':''}${logNotice?' · '+logNotice:''}`);
    if (overlayPreference.minimized) return;
    const state = playbackState.get(channel)?.kind, backgroundSummary = typeof backgroundGate !== 'undefined' ? backgroundGate.snapshot() : null;
    const compactStatus = shielded ? (context.pip ? 'Muted only (PiP)' : 'Hidden / muted') : routeState.current?.backgroundPass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(routeState.current) ? 'Clean tail playing' : typeof bufferTracker !== 'undefined' && bufferTracker.active(v, channel) ? 'Buffering' : routeState.current?.channel === channel && routeState.current.stagnant ? 'Playlist stagnant' : state === 'backup' ? (routeRenderWatchdog.hasConfirmed(routeState.current) ? 'Clean backup' : 'Backup verified') : state === 'clean' ? 'Native live' : state === 'native-continuity' ? 'Checking backups' : 'Waiting for stream';
    const resolution = v?.videoHeight ? v.videoHeight + 'p' : '—';
    const q = quietStats(now), detected = continuityTracker.count(), priority = displaySearchPriority(channel);
    function section(id, suffix, content, signature = null) {
      const entry = overlaySections.get(id);
      if (!entry) return;
      overlayText(entry.suffix, suffix ? ' · ' + suffix : '');
      if (entry.details.open) {
        if (id === 'performance' && now - (entry.lastRenderedAt ?? -Infinity) < 1000) return;
        if (signature !== null && entry.signature === signature) {
          performanceTotals.overlayBodiesAvoided++;
          return;
        }
        entry.signature = signature;
        entry.lastRenderedAt = now;
        overlayText(entry.body, content());
      } else entry.lastRenderedAt = -Infinity;
    }
    const stallSeconds = ((total + (start ? now - start : 0)) / 1000).toFixed(1);
    const tailViewing = !shielded && routeState.current?.channel === channel && routeState.current?.backgroundPass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(routeState.current);
    const shieldStale = !!shielded && state === 'native-continuity' && Date.now() - playbackState.get(channel).at >= 30000;
    section('playing', compactStatus + ' · ' + resolution, () => `${status}\nIndependent backup: ${routePhase}\nResolution: ${v?.videoWidth||0} × ${v?.videoHeight||0}\nAudio: ${v?.muted?'Muted':'Unmuted'}\nPlaylist-routed backup switches: ${delaySwitches}\nRendered routes: ${performanceTotals.routesRendered} | background clock confirmations: ${performanceTotals.routeBackgroundClockConfirmed}\nPlayback evidence: ${routeRenderWatchdog.status()}\nPlayback context: ${context.context}\nVerified live returns: ${liveReturns}\nSecondary backups: ${standbySwitches} recovered | ${standbyChecks} checked\nQuality recovery: ${qualitySuccesses}/${qualityAttempts} verified upgrades | ${qualityRollbacks} rollbacks | ${qualityChecks} checks\nQuality status: ${lastQuality}\nBackground recovery: ${backgroundSummary?.waitingForPlayback?'Waiting for playback / foreground':backgroundSummary?.allowanceUsed?'Restart allowance used':'Ready'}\nVerified catalog: ${routeState.current?.catalogHeights?.join(', ')||'Native / awaiting master'}\nRequested rendition: ${routeState.current?.activeRenditionHeight?routeState.current.activeRenditionHeight+'p':'—'}\nPlayback-confirmed rendition: ${routeState.current?.renderedRenditionHeight?routeState.current.renderedRenditionHeight+'p':'—'}\nStalls: ${stalls} | ${stallSeconds}s\nRecovery attempts: ${recoveryAttempts} (${lastRecoveryStatus})`, [
      status,
      routePhase,
      v?.videoWidth,
      v?.videoHeight,
      v?.muted,
      delaySwitches,
      liveReturns,
      standbySwitches,
      standbyChecks,
      qualitySuccesses,
      qualityAttempts,
      qualityRollbacks,
      qualityChecks,
      lastQuality,
      backgroundSummary ? JSON.stringify(backgroundSummary) : '',
      routeState.current?.catalogHeights?.join(','),
      routeState.current?.activeRenditionHeight,
      routeState.current?.renderedRenditionHeight,
      stalls,
      stallSeconds,
      recoveryAttempts,
      lastRecoveryStatus,
      performanceTotals.routesRendered,
      performanceTotals.routeBackgroundClockConfirmed,
      routeRenderWatchdog.status(),
      context.context
    ].join('\u0000'));
    section('continuity', detected + ' events · ' + q.quietTotalSeconds.toFixed(1) + 's audio suppressed', () => `Detected Continuity events: ${detected} (estimated)\nContinuity events intercepted (est.): ${interceptedEvents}\nEndpoint protection: ${BLOCK_CONTINUITY_ENDPOINT?'Active':'Disabled'}\nEndpoint requests intercepted: ${continuityEndpointRequests}\nMarked segments (est.): ${markedSegmentsCount}\nStrict segment mode: ${STRICT_CONTINUITY_SEGMENTS?'ON ('+strictDenied+' requests denied)':'Off'}\nQuiet fallback: ${shielded?((context.pip?'ACTIVE (muted only; PiP stays visible)':'ACTIVE (inline playback hidden / muted)')+(shieldStale?' — waiting for verified clean source':'')):tailViewing?'Viewing restored (verified clean tail; playlist markers remain)':QUIET_CONTINUITY_EVENTS?'Ready':'Disabled'}\nQuiet fallback episodes (est.): ${quietCount}\nQuiet time (audio suppression): ${q.quietCurrentSeconds.toFixed(1)}s active | ${q.quietTotalSeconds.toFixed(1)}s total | ${q.quietLastSeconds.toFixed(1)}s last\nEarly Continuity preparations: ${earlyPreparations} | ${lastPreparation}\nPlaylist replacements: ${replaced} (legacy)\nPlaylist events: ${intercepted}\nMarked segment fetches: ${markedDeliveryCount}`, [
      detected,
      interceptedEvents,
      continuityEndpointRequests,
      markedSegmentsCount,
      strictDenied,
      !!shielded,
      context.pip,
      shieldStale,
      tailViewing,
      quietCount,
      q.quietCurrentSeconds.toFixed(1),
      q.quietTotalSeconds.toFixed(1),
      q.quietLastSeconds.toFixed(1),
      earlyPreparations,
      lastPreparation,
      replaced,
      intercepted,
      markedDeliveryCount
    ].join('\u0000'));
    section('codecs', catalogs.size + ' sources', () => `Source codec: ${sourceCodecLabel}\nToken metadata: ${tokenLogCount}`, sourceCodecLabel + '|' + tokenLogCount);
    if (catalogDetails) {
      overlayText(catalogSummary, 'Backup codec catalog (' + catalogs.size + ' ' + (catalogs.size === 1 ? 'source' : 'sources') + ')');
      if (catalogDetails.open && overlaySections.get('codecs')?.details.open) {
        const catalogKey = catalogRevision + '|' + priority.names.join(' > ');
        if (catalogText.__tcRenderKey !== catalogKey) {
          catalogText.__tcRenderKey = catalogKey;
          const content = priorityEntries(catalogs, priority.names).map(([type, items]) => type + ':\n  ' + (items.length ? items.map(item => item + (probeResults.get(type)?.has(item) ? ' → ' + probeResults.get(type).get(item) : ' → Not tested')).join('\n  ') : 'No variants')).join('\n\n') || 'Waiting for backup masters';
          overlayText(catalogText, content);
          performanceTotals.catalogBuilds++;
        } else performanceTotals.catalogBuildsAvoided++;
      }
    }
    section('priority', priority.selected === '—' ? '' : priority.selected, () => `Preferred/rotating source: ${priority.selected}\nSearch order: ${priority.order}\nLatest search: ${priority.kind==='preferred'?'Rotating quick check':priority.kind==='full'?'Full sweep':'Waiting'}\nSearch rounds: ${sweeps} | Last: ${lastSweep}\nBackup losses: ${backupLosses} | Retry searches: ${retrySearches}\nBackups recovered: ${reacquiredBackups} | Media probes: ${probeCount}\nBackup checks (ranked):\n${priorityEntries(diagnostic,priority.names).map(([type,reason])=>type+': '+reason).join('\n')||'Waiting for backup discovery'}`, [
      priority.selected,
      priority.order,
      priority.kind,
      sweeps,
      lastSweep,
      backupLosses,
      retrySearches,
      reacquiredBackups,
      probeCount,
      diagnosticRevision
    ].join('\u0000'));
    const perfEntry = overlaySections.get('performance');
    const mb = value => Number.isFinite(value) ? (value / 1000000).toFixed(2) + ' MB' : '—';
    const pct = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
    if (perfEntry) {
      if (!perfEntry.snapshot || now - (perfEntry.snapshotAt ?? -Infinity) >= 1000) {
        perfEntry.snapshot = performanceSnapshot(now);
        perfEntry.snapshotAt = now;
      }
      const p = perfEntry.snapshot;
      const cpu = Number.isFinite(p.cpuEstimatedRecentPercent) ? '~' + pct(p.cpuEstimatedRecentPercent) : '—';
      section('performance', cpu + ' / ' + mb(p.observedTotalBytes) + ' | ' + mb(p.trackedAdditionalBytes), () => {
        const total = p.playlistParses + p.playlistReuse;
        const rate = value => Number.isFinite(value) ? value.toFixed(2) + ' Mbps' : '—';
        return`Estimated script CPU (1-core equivalent)\nRecent (~${p.recentWindowSeconds??0}s): ${pct(p.cpuEstimatedRecentPercent)} | session avg: ${pct(p.cpuEstimatedAveragePercent)}\nMeasured synchronous work: ${p.sampledWorkSeconds??0}s\n\nNetwork (observed payloads, since page load)\nStream observed: ${mb(p.playbackBytes)}\nAdditional Continuity (observed): ${mb(p.trackedAdditionalBytes)}\n  Received: ${mb(p.continuityReceivedBytes)} | submitted: ${mb(p.continuitySentBytes)}\nTotal observed: ${mb(p.observedTotalBytes)}\nRecent stream / extra: ${rate(p.playbackObservedMbps)} / ${rate(p.continuityObservedMbps)}\nPlayback responses: ${p.playbackRequests??0} | size unknown: ${p.playbackUnknown??0}\nPlayback size available: ${pct(p.networkCoverage?.playback?.sizeAvailablePercent)} (${p.networkCoverage?.playback?.sizedCount??0} responses)\nContinuity responses: ${p.continuityResponses??0} | size unknown: ${p.continuityUnknown??0}\nContinuity size available: ${pct(p.networkCoverage?.continuity?.sizeAvailablePercent)} (${p.networkCoverage?.continuity?.sizedCount??0} responses)\nDecoded-text estimates: stream ${pct(p.networkCoverage?.playback?.estimatedPercent)} of responses (${mb(p.playbackEstimatedBytes)}) | extra ${pct(p.networkCoverage?.continuity?.estimatedPercent)} (${mb(p.continuityEstimatedBytes)})\nCoverage by response count, not byte volume. Unknown sizes excluded; observed totals are not actual bandwidth overhead.\n\nPlaylist parses: ${p.playlistParses}\nParsed results reused: ${p.playlistReuse} (${total?Math.round(p.playlistReuse/total*100):0}% of uses)\nMaster normalizations: ${p.masterNormalizations} | reused: ${p.masterReuse}\nCombined master parses: ${p.masterCombinedParses??0}\nOrdinary fetch fast paths: ${p.ordinaryFetchFastPaths??0} | GraphQL: ${p.graphqlFetchFastPaths??0}\nCodec cache hits: ${p.codecCacheHits}\nBrowser codec checks: ${p.codecChecks} | shared: ${p.codecShared}\nEngine network requests: ${p.networkRequests}\nConcurrent search requests shared: ${p.networkShared}\nObsolete media requests cancelled: ${p.obsoleteRequestsCancelled??0}\nStatic diagnostics reused: ${p.staticMetricReuse??0} | marker cleanups: ${p.markerCleanupRuns??0}\nWorker messages: ${p.workerMessages??0} | batches: ${p.workerBatches??0}\nEvents batched: ${p.workerEventsBatched??0} | messages saved: ${(p.workerEventsBatched??0)-(p.workerBatches??0)}\nWork breakdown (ms, overlapping subsets)\nPlaylist: ${((p.playlistWorkUs??0)/1000).toFixed(1)} | Logging: ${((p.loggingWorkUs??0)/1000).toFixed(1)}\nVideo monitor: ${((p.monitorWorkUs??0)/1000).toFixed(1)} | Overlay: ${((p.overlayWorkUs??0)/1000).toFixed(1)}\nRedundant visual writes avoided: ${p.styleWritesAvoided??0}\nRoutine log records skipped: ${p.logSuppressed??0}\nEngine diagnostics skipped: ${p.engineLogSkipped??0}\nDuplicate display diagnostics skipped: ${p.redundantDiagnosticsSkipped??0}\nStagnant playlists: ${p.playlistStagnations??0} | advancing again: ${p.playlistStagnationsRecovered??0}\nLoss-priority full searches: ${p.lossPrioritySweeps??0}\nRoute render: ${p.routesRendered??0} confirmed | background clock: ${p.routeBackgroundClockConfirmed??0} | ${p.routeRenderPending??0} delayed | ${p.routeRenderFallbacks??0} fallbacks\nStartup nudges: ${p.startupNudges??0} | idle searches: ${p.idleSearches??0} | candidates: ${p.idleSearchCandidates??0}\nOptional background resets deferred: ${p.optionalResetsDeferred??0} (native returns ${p.nativeReturnsDeferred??0})\nBuffered stalls: ${p.bufferedStalls??0} | resume requests: ${p.playbackNudges??0} | rejected: ${p.playbackNudgeRejected??0}\nCooldown candidates: ${p.cooldownCandidatesQueued??0} queued | ${p.cooldownCandidatesUpdated??0} updated | ${p.cooldownCandidatesCancelled??0} cancelled\nCooldown rechecks: ${p.cooldownRechecks??0} | verified: ${p.cooldownVerified??0} | rejected: ${p.cooldownRejected??0} | routed: ${p.cooldownRouted??0}/${p.cooldownSwitches??0}\nFresh lower rendition searches: ${p.stagnationSearches??0} | verified: ${p.stagnationAlternativesVerified??0} | routed: ${p.stagnationSwitchesSucceeded??0}/${p.stagnationSwitches??0} | rendered: ${p.stagnationSwitchesRendered??0}\nMaster indexes: ${p.masterIndexes??0} | manifests built: ${p.masterOutputs??0} | reused: ${p.masterOutputReuse??0}\nObsolete recovery requests cancelled: ${p.obsoleteRecoveryCancelled??0}\nChannel / rendition / playlist header cache hits: ${p.channelCacheHits??0} / ${p.renditionCacheHits??0} / ${p.headerCacheHits??0}\nVideo snapshots built: ${p.videoSnapshotsBuilt??0} | skipped ticks: ${p.videoSnapshotsAvoided??0}\nOverlay body builds skipped: ${p.overlayBodiesAvoided??0}\nCatalog builds: ${p.catalogBuilds??0} | skipped: ${p.catalogBuildsAvoided??0}\nWorker bootstrap reused: ${p.workerBootstrapReuse??0}\nExisting warm-ups reused: ${p.warmReuse}\nRequest rejections: ${p.requestRateLimited??0} rate-limited / ${p.requestUnauthorized??0} unauthorized / ${p.requestForbidden??0} forbidden\nRequest cooldowns applied: ${p.requestCooldownsApplied??0} | probes deferred: ${p.requestProtectionDeferred??0} | repeated rejection logs skipped: ${p.requestRejectionLogsSkipped??0}\nOptional upgrade checks deferred: ${p.optionalUpgradeChecksSkipped??0} | masters reused: ${p.optionalUpgradeMasterReuses??0} | refreshed: ${p.optionalUpgradeMasterRefreshes??0}\nRoute confirmations published: ${p.routeConfirmationPublishes??0}\nRouted heartbeat opportunities: ${p.routeHeartbeatChecks??0} | eligible: ${p.routeHeartbeatEligible??0} | compact: ${p.compactRouteHeartbeats??0} | eligible full: ${Math.max(0,(p.routeHeartbeatEligible??0)-(p.compactRouteHeartbeats??0))}\n  Ineligible: ${p.routeHeartbeatUnconfirmed??0} unconfirmed / ${p.routeHeartbeatPolicyNotReady??0} policy / ${p.routeHeartbeatTransition??0} transition / ${p.routeHeartbeatDetailRequired??0} detail\nUpgrade calls: ${p.optionalUpgradeCalls??0} | no root: ${p.optionalUpgradeNoRoot??0} | initial cadence held: ${p.optionalUpgradeCadenceHeld??0}\nUpgrade opportunities: ${p.optionalUpgradeChecksConsidered??0} | healthy: ${p.optionalUpgradeHealthyChecks??0} | urgent: ${p.optionalUpgradeUrgentChecks??0} | unconfirmed: ${p.optionalUpgradeUnconfirmedChecks??0} | other nonsteady: ${p.optionalUpgradeUnhealthyChecks??0}\n  Edge not eligible: ${p.optionalUpgradeEdgeNotEligible??0} | verification rounds: ${p.optionalUpgradeVerificationRounds??0}\n  Catalog reuse rounds: ${p.optionalUpgradeMasterReuseEligible??0} | unavailable catalogs: ${p.optionalUpgradeMasterCatalogUnavailable??0} | token ineligible: ${p.optionalUpgradeMasterTokenUnavailable??0} | state changed: ${p.optionalUpgradeMasterStateChanged??0}\nIndependent alignment checks: ${p.independentAlignmentChecks??0} | rejected: ${p.independentAlignmentRejected??0} | no trim needed: ${p.independentAlignmentNoTrimNeeded??0} | unused playlist builds avoided: ${p.unusedPlaylistBuildsAvoided??0}\nCatalog fallback: ${p.catalogFallbackVerified??0} verified / ${p.catalogFallbackRejected??0} rejected / ${p.catalogFallbackNotChecked??0} not checked / ${p.catalogFallbackDeadline??0} deadline / ${p.catalogFallbackDeferred??0} deferred / ${p.catalogFallbackObsolete??0} obsolete\nWorker performance reports: ${p.workerEventCategories?.performance?.batchedEvents??0} batched / ${p.workerEventCategories?.performance?.immediateEvents??0} immediate\nPeak parse/codec cache (per engine): ${p.peakParseCache}/${p.peakCodecCache}\nPeak stream caches (per engine): ${p.peakRoots} roots / ${p.peakVariants} variants / ${p.peakSessions} sessions\nExpired stream entries: ${p.rootsEvicted} roots / ${p.variantsEvicted} variants / ${p.sessionsEvicted} sessions\nExpired page state: ${p.pageStateEvictions}\nMonitor ticks: ${p.monitorTicks} (fast: ${p.monitorFastTicks??0} | steady: ${p.monitorSteadyTicks??0} | event-driven: ${p.monitorEventTicks??0})\nVideo scans: ${p.videoScans} | cached: ${p.videoCacheHits}\nPlayback quality reads: ${p.qualityReads}\nOverlay renders: ${p.overlayRenders} | text writes: ${p.overlayWrites}\nLog retained: ${debugLog.size()} entries · ~${(debugLog.retainedBytes()/1000).toFixed(1)} KB\nCounters since page load; steady worker totals may lag by about 8s (longer if browser timers are throttled).`;
      });
    }
    section('options', '', () => `Active playback settings\nFallback minimum: ${MIN_FALLBACK_HEIGHT?MIN_FALLBACK_HEIGHT+'p':'original quality only'}\nIndependent backup: ${ALLOW_INDEPENDENT_BACKUP?'On':'Off'}\nSwitch mode: Verified rendition catalog; player-managed quality\nQuality catalog probe: Read-only; results in debug log\nQuiet fallback (hide inline / mute playback): ${QUIET_CONTINUITY_EVENTS?'On':'Off'}\nBlock Continuity endpoint: ${BLOCK_CONTINUITY_ENDPOINT?'On':'Off'}\nStrict marked segments: ${STRICT_CONTINUITY_SEGMENTS?'On':'Off'}\nAutomatic recovery: ${AUTO_RECOVERY?'On':'Off'}\nAdaptive request protection: ${configurableOptions.active.adaptiveRequestProtection?'On':'Off'}\nRequest rejection diagnostics: Always on\nDebug log: RAM only · ${loggingMode}\nRecording pauses with intentional stream pauses.\nChoose options below. Playback settings apply after reloading Twitch; logging detail applies immediately.\nDrag the header to move; drag either bottom corner to resize.\nHeader Reset: restore default layout.\nAlt+Shift+B: toggle overlay\nAlt+Shift+U: restore audio\nAlt+Shift+L: export log`, loggingMode);
  } finally {
    measurePageCategory('overlayWorkUs', started);
  }
}

function createOverlayPreference(storage) {
  const key = 'twitch-continuity-overlay-v1';
  const pair = (v, a, b, min) => v && Number.isFinite(v[a]) && Number.isFinite(v[b]) && v[a] >= min && v[b] >= min && v[a] <= 100000 && v[b] <= 100000 ? {[a]: Math.round(v[a]), [b]: Math.round(v[b])} : null;
  const layout = v => ({
    position: pair(v?.position, 'x', 'y', 0),
    size: pair(v?.size, 'width', 'height', 1),
    minimized: v?.minimized === true
  });
  let value = {visible: true, hint: true, ...layout(null)};
  try {
    const saved = JSON.parse(storage?.getItem(key) || 'null');
    if (saved && typeof saved.visible === 'boolean' && typeof saved.hint === 'boolean') value = {visible: saved.visible, hint: saved.hint, ...layout(saved)};
  } catch {}
  function save() {
    try {
      storage?.setItem(key, JSON.stringify(value));
    } catch {}
  }
  return{
    get visible() {
      return value.visible;
    },
    get hint() {
      return value.hint;
    },
    get minimized() {
      return value.minimized;
    },
    get layout() {
      return layout(value);
    },
    setVisible(visible) {
      value = {...value, visible: !!visible, hint: value.hint && !!visible};
      save();
    },
    setLayout(next) {
      value = {...value, ...layout({...value, ...next})};
      save();
    },
    resetLayout() {
      value = {...value, ...layout(null)};
      save();
    }
  };
}
let overlayStorage = null;
try {
  overlayStorage = window.localStorage;
} catch {}
const overlayPreference = createOverlayPreference(overlayStorage);

function createOverlayLayout(node, body, grip, footer, minButton, resetButton, leftGrip, rightGrip, preference, expanded, refresh) {
  const margin = 8, clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const view = () => ({
    width: Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1280),
    height: Math.max(1, window.innerHeight || document.documentElement.clientHeight || 720)
  });
  function limits(v) {
    const maxW = Math.max(1, v.width - 2 * margin), maxH = Math.max(1, v.height - 2 * margin);
    return{maxW, maxH, minW: Math.min(240, maxW), minH: Math.min(144, maxH)};
  }
  function sizeFor(layout, v) {
    const lim = limits(v), open = !layout.minimized && expanded(), automatic = open ? 540 : 440;
    const width = layout.size && !layout.minimized ? clamp(layout.size.width, lim.minW, lim.maxW) : Math.min(automatic, v.width * (open ? .86 : .82), lim.maxW);
    const height = layout.size && !layout.minimized ? clamp(layout.size.height, lim.minH, lim.maxH) : null;
    return{
      width: Math.max(1, Math.round(width)),
      height,
      cap: Math.max(1, Math.min(lim.maxH, height ?? Math.floor(v.height * .80)))
    };
  }
  function bounds(fallback) {
    const r = node.getBoundingClientRect?.();
    return r && r.width > 0 && r.height > 0 ? {x: r.left, y: r.top, width: r.width, height: r.height} : fallback;
  }
  function position(x, y, w, h, v) {
    return{
      x: Math.round(clamp(x, Math.min(margin, v.width - 1), Math.max(Math.min(margin, v.width - 1), v.width - w - margin))),
      y: Math.round(clamp(y, Math.min(margin, v.height - 1), Math.max(Math.min(margin, v.height - 1), v.height - h - margin)))
    };
  }
  let gesture = null, placed = null;
  function place(x, y) {
    node.style.left = x + 'px';
    node.style.top = y + 'px';
    node.style.right = 'auto';
  }
  function apply() {
    const layout = preference.layout, v = view(), size = sizeFor(layout, v);
    body.style.display = layout.minimized ? 'none' : 'block';
    footer.style.display = layout.minimized ? 'none' : 'flex';
    minButton.textContent = layout.minimized ? '+' : '−';
    minButton.title = layout.minimized ? 'Restore overlay' : 'Minimize overlay';
    minButton.setAttribute('aria-label', minButton.title);
    minButton.setAttribute('aria-expanded', String(!layout.minimized));
    node.style.width = size.width + 'px';
    node.style.height = size.height === null ? 'auto' : size.height + 'px';
    node.style.maxHeight = size.cap + 'px';
    node.style.maxWidth = Math.max(1, v.width - 2 * margin) + 'px';
    const rect = bounds({x: 0, y: 0, width: size.width, height: size.height ?? Math.min(220, size.cap)});
    const desired = layout.position || {x: v.width - 16 - rect.width, y: 80};
    const fitted = position(desired.x, desired.y, rect.width, rect.height, v);
    place(fitted.x, fitted.y);
    node.style.maxHeight = Math.max(1, Math.min(size.cap, v.height - fitted.y - margin)) + 'px';
    placed = {...fitted, width: rect.width, height: rect.height};
    return placed;
  }
  function preview(kind, rect, dx, dy, v) {
    if (kind === 'move') {
      const p = position(rect.x + dx, rect.y + dy, rect.width, rect.height, v);
      place(p.x, p.y);
      return{position: p};
    }
    const l = limits(v),
      width = Math.round(clamp(rect.width + (kind === 'left' ? -dx : dx), l.minW, l.maxW)),
      height = Math.round(clamp(rect.height + dy, l.minH, l.maxH));
    const p = position(kind === 'left' ? rect.x + rect.width - width : rect.x, rect.y, width, height, v);
    node.style.width = width + 'px';
    node.style.height = height + 'px';
    node.style.maxHeight = l.maxH + 'px';
    place(p.x, p.y);
    return{position: p, size: {width, height}};
  }
  function currentRect() {
    return bounds(placed || apply());
  }
  function bind(handle, kind) {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.isPrimary === false || gesture || kind !== 'move' && preference.minimized) return;
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture?.(e.pointerId);
      gesture = {
        id: e.pointerId,
        kind,
        rect: currentRect(),
        x: e.clientX,
        y: e.clientY,
        next: null
      };
      handle.style.cursor = kind === 'move' ? 'grabbing' : kind === 'left' ? 'nesw-resize' : 'nwse-resize';
    });
    handle.addEventListener('pointermove', e => {
      const g = gesture;
      if (!g || g.id !== e.pointerId || g.kind !== kind) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.next && !dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      g.next = preview(kind, g.rect, dx, dy, view());
    });
    const finish = (e, commit) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId || g.kind !== kind) return;
      gesture = null;
      handle.style.cursor = kind === 'move' ? 'grab' : kind === 'left' ? 'nesw-resize' : 'nwse-resize';
      if (commit && g.next) preference.setLayout(g.next);
      apply();
    };
    handle.addEventListener('pointerup', e => finish(e, true));
    handle.addEventListener('pointercancel', e => finish(e, false));
    handle.addEventListener('lostpointercapture', e => finish(e, false));
    handle.addEventListener('keydown', e => {
      const d = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[e.key];
      if (!d || e.altKey || e.ctrlKey || e.metaKey || kind !== 'move' && preference.minimized) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 40 : 12, rect = currentRect();
      preference.setLayout(preview(kind, rect, d[0] * step, d[1] * step, view()));
      apply();
    });
  }
  bind(grip, 'move');
  bind(leftGrip, 'left');
  bind(rightGrip, 'right');
  minButton.addEventListener('click', () => {
    gesture = null;
    preference.setLayout({minimized: !preference.minimized});
    apply();
    refresh();
  });
  resetButton.addEventListener('click', () => {
    gesture = null;
    preference.resetLayout();
    apply();
    refresh();
  });
  return{apply};
}

function overlayWidth() {
  panelLayout?.apply();
}

function togglePanel() {
  if (panel) {
    overlayPreference.setVisible(false);
    for (const[id, entry]of overlaySections) overlayOpen.set(id, entry.details.open);
    if (catalogDetails) catalogOpen = catalogDetails.open;
    panel.remove();
    overlaySections.clear();
    panel = panelText = panelLayout = catalogDetails = catalogSummary = catalogText = null;
    overlayRefreshPolicy.reset();
    return;
  }
  if (!document.documentElement) return;
  overlayPreference.setVisible(true);
  panel = document.createElement('aside');
  Object.assign(panel.style, {
    position: 'fixed',
    top: '80px',
    right: '16px',
    zIndex: '2147483647',
    background: 'rgba(24,24,27,0.76)',
    color: '#efeff1',
    padding: '11px 10px',
    border: '1px solid #9147ff',
    borderRadius: '8px',
    font: '12px monospace',
    width: 'min(440px,82vw)',
    boxSizing: 'border-box',
    maxWidth: '86vw',
    maxHeight: '80vh',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    display: 'flex',
    flexDirection: 'column',
    gap: '0',
    pointerEvents: 'auto',
    boxShadow: '0 3px 12px rgba(0,0,0,0.18)'
  });
  panel.setAttribute('aria-label', 'Twitch Continuity diagnostics');
  function makeText(margin) {
    const pre = document.createElement('pre');
    Object.assign(pre.style, {
      margin,
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      font: 'inherit',
      lineHeight: '1.35'
    });
    return pre;
  }
  const header = document.createElement('div'), body = document.createElement('div');
  body.id = 'twitch-continuity-overlay-body';
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '5px',
    flex: '0 0 auto',
    minWidth: '0'
  });
  Object.assign(body.style, {overflow: 'auto', minHeight: '0', flex: '1 1 auto', overscrollBehavior: 'contain'});
  panelText = makeText('0');
  panelText.tabIndex = 0;
  panelText.title = 'Drag to move overlay, or use arrow keys';
  panelText.setAttribute('aria-label', 'Twitch Continuity diagnostics; drag to move or use arrow keys');
  Object.assign(panelText.style, {
    flex: '1 1 auto',
    minWidth: '0',
    cursor: 'grab',
    touchAction: 'none',
    userSelect: 'none'
  });
  header.append(panelText);
  panel.append(header, body);
  if (overlayPreference.hint) {
    const hint = makeText('6px 0 0');
    hint.textContent = 'ALT + SHIFT + B — hide overlay';
    hint.style.color = '#d0cbd6';
    body.append(hint);
  }
  const actions = document.createElement('div');
  Object.assign(actions.style, {display: 'flex', gap: '5px', marginTop: '6px', flexWrap: 'wrap'});
  function logButton(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    Object.assign(b.style, {
      border: '1px solid rgba(239,239,241,.35)',
      borderRadius: '5px',
      background: '#25232c',
      color: '#efeff1',
      padding: '3px 6px',
      font: 'inherit',
      cursor: 'pointer'
    });
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  const resetButton = logButton('Reset'), minButton = logButton('−');
  resetButton.title = 'Restore default overlay size and position';
  resetButton.setAttribute('aria-label', resetButton.title);
  minButton.setAttribute('aria-controls', body.id);
  for (const b of[resetButton, minButton]) Object.assign(b.style, {flex: '0 0 auto', padding: '3px 5px', minWidth: '23px', lineHeight: '1.15'});
  header.append(resetButton, minButton);
  actions.append(logButton('Export', exportDebugLog), logButton('Mark issue', () => {
    debug('user-marked-issue', videoSnapshot(mainVideo(), currentChannel()));
    logNotice = 'Issue marked';
    refreshOverlayNow();
  }));
  body.append(actions);
  function makeSection(id, title) {
    const details = document.createElement('details');
    details.open = overlayOpen.get(id) === true;
    Object.assign(details.style, {marginTop: '7px', borderTop: '1px solid rgba(239,239,241,0.24)', paddingTop: '6px'});
    const summary = document.createElement('summary'),
      label = document.createElement('span'),
      suffix = document.createElement('span');
    label.textContent = title;
    Object.assign(summary.style, {cursor: 'pointer', userSelect: 'none', fontWeight: 'bold', lineHeight: '1.4'});
    Object.assign(suffix.style, {fontWeight: 'normal', color: '#d0cbd6', fontSize: '11px'});
    summary.append(label, suffix);
    const sectionBody = makeText('6px 0 0');
    details.append(summary, sectionBody);
    overlaySections.set(id, {details, body: sectionBody, suffix});
    details.addEventListener('toggle', () => {
      if (overlaySections.get(id)?.details !== details) return;
      overlayOpen.set(id, details.open);
      const entry = overlaySections.get(id);
      if (entry) {
        entry.lastRenderedAt = -Infinity;
        entry.signature = null;
      }
      overlayWidth();
      refreshOverlayNow();
    });
    body.append(details);
    return details;
  }
  makeSection('playing', 'Currently playing');
  makeSection('continuity', 'Continuity information');
  const codecSection = makeSection('codecs', 'Codec information');
  catalogDetails = document.createElement('details');
  catalogDetails.open = catalogOpen;
  const createdCatalogDetails = catalogDetails;
  catalogDetails.addEventListener('toggle', () => {
    if (catalogDetails === createdCatalogDetails) refreshOverlayNow();
  });
  Object.assign(catalogDetails.style, {marginTop: '7px', paddingTop: '2px', paddingLeft: '8px'});
  catalogSummary = document.createElement('summary');
  catalogSummary.textContent = 'Backup codec catalog';
  Object.assign(catalogSummary.style, {cursor: 'pointer', fontWeight: 'bold', userSelect: 'none'});
  catalogText = makeText('6px 0 0');
  catalogText.textContent = 'Waiting for backup masters';
  catalogDetails.append(catalogSummary, catalogText);
  codecSection.append(catalogDetails);
  makeSection('priority', 'Search priority');
  makeSection('performance', 'Performance counters');
  const options = makeSection('options', 'Configurable options');
  const configSelects = new Map();
  const configNotice = makeText('6px 0 0');
  configNotice.setAttribute('role', 'status');
  const reloadButton = logButton('Apply & reload', () => {
    if (configurableOptions.pending) window.location.reload();
  });
  const resetOptions = logButton('Reset options to defaults', () => {
    if (!configurableOptions.reset()) {
      syncOptions('Could not save defaults. Check site storage permissions.');
      return;
    }
    changeLogging(configurableOptions.saved.loggingMode);
    syncOptions('Defaults restored.');
  });
  function changeLogging(value) {
    if (loggingMode === value) return;
    loggingMode = value;
    engineLogState.mode = value;
    logSamples.clear();
    if (typeof publishLoggingMode === 'function') publishLoggingMode();
    debug('logging-mode', {kind: loggingMode});
    refreshOverlayNow();
  }
  function syncOptions(message = '') {
    const saved = configurableOptions.saved;
    for (const[name, select]of configSelects) select.value = String(name === 'loggingMode' ? loggingMode : saved[name]);
    reloadButton.disabled = !configurableOptions.pending;
    reloadButton.style.opacity = reloadButton.disabled ? '.55' : '1';
    configNotice.textContent = [message, configurableOptions.pending ? 'Playback changes saved. Reload Twitch to apply.' : 'No playback changes pending.'].filter(Boolean).join(' ');
  }
  function optionDropdown(name, labelText, entries) {
    const label = document.createElement('label');
    label.textContent = labelText + ': ';
    Object.assign(label.style, {
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: '4px',
      marginTop: '6px'
    });
    const select = document.createElement('select');
    Object.assign(select.style, {
      background: '#25232c',
      color: '#efeff1',
      font: 'inherit',
      border: '1px solid #777',
      borderRadius: '4px',
      maxWidth: '100%',
      padding: '3px'
    });
    for (const[value, text]of entries) {
      const opt = document.createElement('option');
      opt.value = String(value);
      opt.textContent = text;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      const item = entries.find(([value]) => String(value) === select.value);
      if (!item) {
        syncOptions();
        return;
      }
      const saved = configurableOptions.set(name, item[0]);
      if (name === 'loggingMode') changeLogging(item[0]);
      syncOptions(saved ? '' : name === 'loggingMode' ? 'Logging changed for this page only; storage unavailable.' : 'Could not save setting. Check site storage permissions.');
    });
    configSelects.set(name, select);
    label.append(select);
    options.append(label);
  }
  const toggleEntries = name => [[true, configurableOptions.defaults[name] ? 'On (default)' : 'On'], [false, configurableOptions.defaults[name] ? 'Off' : 'Off (default)']];
  optionDropdown('minFallbackHeight', 'Minimum fallback resolution', [[0, 'Original quality only'], [144, '144p (default)'], [160, '160p'], [360, '360p'], [480, '480p'], [720, '720p']]);
  optionDropdown('independentBackup', 'Independent backup', toggleEntries('independentBackup'));
  optionDropdown('quietFallback', 'Quiet fallback', toggleEntries('quietFallback'));
  optionDropdown('blockEndpoint', 'Endpoint protection', toggleEntries('blockEndpoint'));
  optionDropdown('strictSegments', 'Strict marked segments', toggleEntries('strictSegments'));
  optionDropdown('autoRecovery', 'Automatic recovery', toggleEntries('autoRecovery'));
  optionDropdown('adaptiveRequestProtection', 'Adaptive request protection', toggleEntries('adaptiveRequestProtection'));
  const optionActions = document.createElement('div');
  Object.assign(optionActions.style, {display: 'flex', gap: '5px', marginTop: '6px', flexWrap: 'wrap'});
  optionDropdown('loggingMode', 'Logging detail', [['minimal', 'Minimal'], ['adaptive', 'Adaptive (default)'], ['verbose', 'Verbose']]);
  optionActions.append(reloadButton, resetOptions);
  options.append(optionActions, configNotice);
  syncOptions();
  const clear = logButton('Clear event log', () => {
    debugLog.clear();
    logNotice = 'Event log cleared (summaries retained)';
    refreshOverlayNow();
  });
  clear.style.marginTop = '6px';
  options.append(clear);
  const footer = document.createElement('div');
  Object.assign(footer.style, {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flex: '0 0 auto',
    marginTop: '3px'
  });
  function resizeGrip(label, title, cursor) {
    const b = logButton(label);
    b.title = title;
    b.setAttribute('aria-label', title + '; use arrow keys');
    Object.assign(b.style, {
      background: 'transparent',
      border: '0',
      padding: '0 2px',
      color: '#c6aedf',
      cursor,
      touchAction: 'none',
      userSelect: 'none',
      lineHeight: '1',
      minWidth: '20px',
      height: '15px'
    });
    return b;
  }
  const leftGrip = resizeGrip('◣', 'Resize overlay from bottom left', 'nesw-resize'), rightGrip = resizeGrip('◢', 'Resize overlay from bottom right', 'nwse-resize');
  footer.append(leftGrip, rightGrip);
  const projectLink = document.createElement('a');
  projectLink.href = 'https://github.com/reikatze/twitch-continuity';
  projectLink.textContent = projectLink.href;
  projectLink.target = '_blank';
  projectLink.rel = 'noopener noreferrer';
  Object.assign(projectLink.style, {
    display: 'block',
    flex: '0 0 auto',
    marginTop: '4px',
    color: '#d9c2ff',
    font: '11px/1.3 system-ui, sans-serif',
    textAlign: 'center',
    textDecoration: 'underline',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere'
  });
  panel.append(footer, projectLink);
  document.documentElement.append(panel);
  panelLayout = createOverlayLayout(panel, body, panelText, footer, minButton, resetButton, leftGrip, rightGrip, overlayPreference, () => [...overlaySections.values()].some(e => e.details.open), refreshOverlayNow);
  overlayWidth();
  refreshOverlayNow();
  overlayWidth();
}
window.addEventListener('resize', () => panelLayout?.apply());
window.addEventListener('keydown', e => {
  if (e.altKey && e.shiftKey && e.code === 'KeyL') {
    e.preventDefault();
    exportDebugLog();
    return;
  }
  if (e.altKey && e.shiftKey && e.code === 'KeyU') {
    e.preventDefault();
    if (e.isTrusted !== true) return;
    manualRestore(true);
    refreshOverlayNow();
    return;
  }
  if (e.altKey && e.shiftKey && e.code === 'KeyB') {
    e.preventDefault();
    if (!e.repeat) togglePanel();
  }
});

function showInitialOverlay() {
  if (overlayPreference.visible && !panel) togglePanel();
}
if (document.documentElement) showInitialOverlay(); else document.addEventListener('DOMContentLoaded', showInitialOverlay, {once: true}); })();
