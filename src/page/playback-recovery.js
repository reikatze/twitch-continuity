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

function nudgePlayback(v, kind, channel, id, hidden = actualDocumentHidden(), pip = playbackContext(v).pip) {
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
    status = current.reserveActive ? 'Verified reserve playlist' : current.nativePinned ? 'Verified native playback' : 'Verified clean backup playback';
    routePhase = current.reserveActive ? 'Verified reserve playlist; monitoring playback' : (current.nativePinned ? 'Verified native live: ' : 'Independent backup: ') + current.label;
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

