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
    rebase() {
      playing = candidate = interaction = null;
    },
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
  if (e?.probeStarted && e.aggregate === true) return false;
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
    if (event === 'visibility' && !data.hidden) trackContinuity('foreground-restored'); else if (event === 'quiet-fallback-start') continuityTracker.observe('quiet-start', data.channel, data); else if (event === 'quiet-fallback-released') continuityTracker.observe('quiet-release', debugLog.alias(quietChannel || currentChannel()), {...data, id: routeState.current?.id}); else if (event === 'route-render-confirmed' && routeState.current?.id === data.id && !routeState.current.nativePinned && !routeState.current.backgroundPass) trackContinuity('backup-rendered', {...data, viewing: !shielded}, routeState.current.channel); else if (event === 'quality-recovered' || event === 'native-quality-rendered') trackContinuity(event, data); else if ((event === 'quiet-tail-released' || event === 'quiet-tail-reengaged') && routeState.current?.id === data.id && routeState.current.channel === currentChannel() && routeState.current.backgroundPass) {
      trackContinuity(event, data, routeState.current.channel);
      status = event === 'quiet-tail-released' ? 'Viewing restored through verified clean tail' : 'Quiet fallback re-engaged; awaiting verified clean media';
      routePhase = status;
    }
  } catch {}
}
debug('session-start', {kind: '__TC_VERSION__', result: 'Edge ' + (navigator.userAgent.match(/Edg\/([\d.]+)/)?.[1] || 'not detected')});
{
  const state = foregroundVisibility.snapshot();
  debug('visibility-emulation', {kind: state.reason, result: state.active ? 'Active' : 'Inactive', hidden: state.hidden});
}
