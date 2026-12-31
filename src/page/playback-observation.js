let logVideo = null,
  logVideoCounter = 0,
  logVideoIds = new WeakMap(),
  logSampleAt = -Infinity,
  logProgressAt = 0,
  logTime = null,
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
  logPresented = presented;
  const stalled = !!v && (!v.paused || underflow) && !v.seeking && !v.ended && now - logProgressAt >= 3000;
  if (stalled !== logNoProgress) {
    logNoProgress = stalled;
    sample.stall = stalled;
    debug(stalled ? 'no-playback-progress' : progressed && !v?.paused && !v?.seeking && !v?.ended ? 'playback-progress-resumed' : 'playback-observation-ended', {...withAhead(), elapsed: Math.round(now - logProgressAt)});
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
onActualVisibilityChange(() => {
  videoCacheUntil = -Infinity;
  overlayRefreshPolicy.reset();
  routeRenderWatchdog.rebase();
  playbackHealth.rebase(performance.now(), playbackContext(mainVideo()).context);
  signalMonitor(true);
  debug('visibility', playbackContext(mainVideo()));
  try {
    if (typeof backgroundGate !== 'undefined') backgroundGate.foreground();
  } catch {}
  if (!actualDocumentHidden()) refreshOverlayNow();
});
function suspendPlaybackMonitoring() {
  const now = performance.now();
  if (!monitorScheduler.suspend()) return;
  playbackHealth.rebase(now, playbackContext(mainVideo()).context, true);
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
  debug('page-frozen', {hidden: actualDocumentHidden()});
}
function resumePlaybackMonitoring(reason = 'Page lifecycle resumed') {
  videoCacheUntil = -Infinity;
  monitorScheduler.resume(reason);
  debug('page-resumed', {hidden: actualDocumentHidden()});
}
document.addEventListener('freeze', suspendPlaybackMonitoring);
document.addEventListener('resume', () => resumePlaybackMonitoring());
window.addEventListener('pagehide', e => {
  if (e.persisted) suspendPlaybackMonitoring();
});
window.addEventListener('pageshow', e => {
  if (e.persisted) resumePlaybackMonitoring('Page restored from history');
});
