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

function createMonitorScheduler(tick, clock = () => performance.now(), schedule = setTimeout, cancel = clearTimeout, enqueue = fn => Promise.resolve().then(fn), wallClock = Date.now) {
  let timer = null,
    due = Infinity,
    delay = 250,
    running = false,
    woken = false,
    lastRun = -Infinity,
    queued = false,
    criticalQueued = false,
    suspended = false,
    lastWall = null,
    armedAt = null,
    armedWall = null,
    resumeReason = null;
  function arm(ms) {
    if (timer !== null) cancel(timer);
    delay = ms;
    armedAt = clock();
    armedWall = wallClock();
    due = armedAt + ms;
    const handle = schedule(() => { if (timer === handle) run('timer'); }, ms);
    timer = handle;
  }
  function observation(now, wall) {
    const observedAt = Number.isFinite(lastRun) ? lastRun : armedAt ?? now;
    const elapsed = Math.max(0, now - observedAt, wall - (lastWall ?? armedWall ?? wall));
    return {observedAt, elapsed};
  }
  function run(source) {
    if (suspended) return;
    const now = clock(), wall = wallClock(), {observedAt, elapsed} = observation(now, wall);
    const discontinuity = (resumeReason || elapsed > 3000) ? {
      reason: resumeReason || 'Delayed monitor callback',
      elapsed,
      observedAt
    } : null;
    resumeReason = null;
    if (timer !== null) cancel(timer);
    timer = null;
    due = Infinity;
    running = true;
    woken = false;
    lastRun = now;
    lastWall = wall;
    let next = 250;
    try {
      next = tick(delay, source, discontinuity) === 500 ? 500 : 250;
    } finally {
      running = false;
      if (!suspended) arm(woken || discontinuity ? 250 : next);
    }
  }
  function wake() {
    if (suspended) return;
    if (running) {
      woken = true;
      return;
    }
    if (timer === null || due - clock() > 250) arm(250);
  }
  function signal(critical = false) {
    if (suspended) return;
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
      if (suspended) return;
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
    if (timer === null && !running && !suspended) arm(250);
  }, wake, signal,
    requiresRebase() {
      return suspended || !!resumeReason || observation(clock(), wallClock()).elapsed > 3000;
    },
    suspend() {
      if (suspended) return false;
      suspended = true;
      if (timer !== null) cancel(timer);
      timer = null;
      due = Infinity;
      return true;
    },
    resume(reason = 'Page lifecycle resumed') {
      suspended = false;
      resumeReason = reason;
      // Media events and lifecycle transitions share the single scheduler.
      signal(true);
      if (timer === null && !running) arm(250);
    }
  };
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
  const check = (route, v, now, lastTransport, wall, underflow, earlyEligible = false) => {
    const early = !!((wall - lastTransport <= 15000 || state?.early && state.id === route?.id && state.transport === lastTransport) && earlyEligible && underflow && route?.nativePinned && route.playing && Number.isFinite(route.transportFailureAt) && route.transportFailureAt >= lastTransport && wall >= route.transportFailureAt && wall - route.transportFailureAt <= 10000);
    if (!route || !early && wall - lastTransport <= 15000 || route.playing && v?.paused && !underflow || v?.seeking || v?.ended) {
      state = null;
      return false;
    }
    const time = v?.currentTime;
    if (!state || state.id !== route.id || state.video !== v || state.transport !== lastTransport || state.early !== early || Number.isFinite(time) && Number.isFinite(state.time) && Math.abs(time - state.time) >= 0.04) {
      state = {
        id: route.id,
        video: v,
        time,
        transport: lastTransport,
        early,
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
  check.accelerated = () => !!state?.early;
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

function rebaseMonitorObservations(now, v, channel, context, gap) {
  const observedAt = Math.min(now, Number.isFinite(gap.observedAt) ? gap.observedAt : now);
  playbackHealth.rebase(now, context.context, true);
  routeRenderWatchdog.rebase();
  transportTimedOut.rebase();
  bufferedStallTracker.rebase(observedAt);
  bufferTracker.finish(observedAt, 'Playback observation gap');
  renderStarvation(v, channel, now, false);
  backgroundGate.rebase(now);
  idleSearchCoordinator.stop('Playback observation gap');
  cooldownQueue.cancel('Playback observation gap');
  diagnosticPauseGate.rebase();
  if (start) total += Math.max(0, observedAt - start);
  start = 0;
  sameSince = now;
  stallSampleCount = 0;
  logProgressAt = now;
  logNoProgress = false;
  logTime = null;
  logPresented = null;
  releaseAt = 0;
  releaseCheck = null;
  if (returningChannel) routeSince = Date.now();
  if (routeState.current?.foregroundRecoveryAt) routeState.current.foregroundRecoveryAt = now + 3500;
  stableMonitorDelay(false, '', null, now);
  performanceTotals.monitorObservationGaps++;
  performanceTotals.monitorUnobservedMs += Math.round(Math.max(0, gap.elapsed || 0));
  debug('monitor-observation-gap', {reason: gap.reason, elapsed: Math.round(gap.elapsed || 0), ...context});
}

function monitorTick(cadence, source = 'timer', gap = null) {
  const started = performance.now();
  let monitorMeasured = false;
  if (typeof beginMonitorVideoSample === 'function') beginMonitorVideoSample();
  try {
    performanceTotals.monitorTicks++;
    if (source === 'event') performanceTotals.monitorEventTicks++;
    if (cadence === 500) performanceTotals.monitorSteadyTicks++; else performanceTotals.monitorFastTicks++;
    const channel = currentChannel(), now = performance.now(), v = mainVideo(false, channel);
    prunePageState(channel, Date.now());
    if (quietChannel && quietChannel !== channel) trackContinuity('channel-change', {}, channel);
    if (!gap && typeof cooldownQueue !== 'undefined' && cooldownQueue.pending()) cooldownQueue.check();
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
    const context = playbackContext(v);
    if (gap) rebaseMonitorObservations(now, v, channel, context, gap);
    const diagnosticSampleRouteId = routeState.current?.id ?? null;
    if (typeof sampleDiagnosticPause === 'function') sampleDiagnosticPause(v, channel, now);
    if (!gap && !routeState.current?.backgroundHeld && !routeState.current?.foregroundRecoveryAt) {
      const transportRoute = routeState.current, wall = Date.now(), underflow = bufferTracker.active(v, channel);
      const early = !!(AUTO_RECOVERY && transportRoute?.nativePinned && !transportRoute.backgroundPass && !transportRoute.recovering && !context.hidden && !context.pip && !shielded && underflow && bufferTracker.canSwitch(v, channel, now, bufferedAhead(v)));
      if (transportTimedOut(transportRoute, v, now, routeSince, wall, underflow, early)) {
        const accelerated = transportTimedOut.accelerated();
        if (accelerated) performanceTotals.transportFailureRecoveries++;
        endRoute(accelerated ? 'Confirmed transport failure; returning to native' : 'Backup media timed out; returning to native', false);
      }
    }
    if (!gap && returningChannel && Date.now() - routeSince > 20000) {
      routePhase = 'Return not verified; reload channel if needed';
      returningChannel = '';
    }
    protect(v, channel, now, context);
    const quality = readVideoQuality(v),
      frames = quality?.totalVideoFrames ?? null,
      displayed = Number.isFinite(frames) ? frames - (quality.droppedVideoFrames || 0) : null,
      mediaTime = v?.currentTime || 0;
    const sameVideo = v === previous;
    if (v !== previous || gap) {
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
    const progressed = !gap && !noTime && (!context.visual || !noFrames);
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
      eligible: !gap && keep && noTime && wall - lastIdleActivity >= 8000 && !cooldownQueue.pending(),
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
    const stableRoute = !route || route.channel === channel && route.playing && !route.recovering && !route.stagnant && !route.qualitySwitch && !route.qualityRestoring && !route.staleSwitch && !route.backgroundHeld && !route.backgroundPass && !route.foregroundRecoveryAt;
    const healthyPlayback = !!(!gap && sameVideo && active && !v.paused && !underflow && !renderStarved && channel && v.readyState >= 3 && progressed && !start && !shielded && !audioSnapshot && !returningChannel && stableRoute);
    const healthyBase = healthyPlayback && (!route || route.nativePinned) && playbackState.get(channel)?.kind === 'clean';
    const healthyBackup = healthyPlayback && !!route && (!route.nativePinned || route.reserveActive) && route.playbackConfirmed && playbackState.get(channel)?.kind === 'backup';
    const diagnosticsSafe = !route || route.playbackConfirmed && !route.backgroundHeld && !route.backgroundPass && !route.foregroundRecoveryAt;
    try {
      observePlayback(v, channel, now, quality, underflow, context, displayed, !!(cadence === 500 && healthyBase && !logNoProgress && diagnosticsSafe));
    } catch {}
    const delay = stableMonitorDelay((healthyBase || healthyBackup) && !logNoProgress, channel, v, now);
    if (delay === 500 && healthyBackup) performanceTotals.stableBackupMonitorTicks = (performanceTotals.stableBackupMonitorTicks || 0) + 1;
    if (typeof publishDiagnosticPolicy === 'function') {
      const routeId = routeState.current?.id ?? null;
      publishDiagnosticPolicy(delay === 500 && healthyBase && !!diagnosticsSafe, channel, routeId, !!(typeof diagnosticPauseGate !== 'undefined' && diagnosticPauseGate.paused && diagnosticSampleRouteId === routeId));
    }
    measurePageCategory('monitorWorkUs', started);
    monitorMeasured = true;
    if (panel && !context.hidden) maybeRenderOverlay(v, channel, now, context, !!(shielded || returningChannel || underflow || renderStarved || start || v?.seeking || v && !v.paused && v.readyState < 3 || route && (route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || !route.playing)));
    return delay;
  } finally {
    if (typeof endMonitorVideoSample === 'function') endMonitorVideoSample();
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

