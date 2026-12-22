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
