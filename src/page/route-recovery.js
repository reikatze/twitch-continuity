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
  const early = Date.now() < routeCooldown && event.acceleratedRecovery === true && event.cooldownReverified === true && Date.now() - event.verifiedAt >= 0 && Date.now() - event.verifiedAt <= 2000 && earlyRecoveryEligible({...event, channel}) && Date.now() >= routeState.recoverySearch.at + 3000;
  if (Date.now() < routeCooldown && !early) {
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
  const route = createRouteTransition(null, event, {channel, returnAfter: nativeReturnHold.get(channel) || 0});
  if (early) {
    acceleratedRecoveryChannel = channel;
    acceleratedRecoveryAt = Date.now();
    debug('route-cooldown-accelerated', {id: route.id, type: route.type, elapsed: acceleratedRecoveryAt - routeState.recoverySearch.at});
  }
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
  prepareRoutePlayback(channel, event.\u0070\u0072\u0065Roll);
  setTimeout(() => {
    if (routeState.current?.id !== route.id || currentChannel() !== channel) return;
    if (early) {
      const v = mainVideo(), c = playbackContext(v);
      if (!shielded || c.hidden || c.pip || !v || v.paused || v.seeking || v.ended || v.readyState < 2) {
        routeState.current = null;
        playbackState.set(channel, last);
        publishRoute();
        return;
      }
    }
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

function createRouteTransition(base, next, overrides = {}) {
  return {
    ...base, ...next,
    id: ++routeId,
    routedAt: 0,
    backgroundHeld: false,
    backgroundPass: false,
    reserveActive: false,
    foregroundRecoveryAt: 0,
    transportReady: false,
    transportFailureAt: null,
    playbackConfirmed: false,
    catalogFallback: false,
    renderedRenditionHeight: null,
    catalogSize: 0,
    catalogHeights: [],
    activeRenditionHeight: null,
    playing: false,
    ...overrides
  };
}

function prepareRoutePlayback(channel, startup, video) {
  shieldChannel(channel, startup);
  protect(video === undefined ? mainVideo() : video, channel, performance.now());
  publishRoute();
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
      routeState.current = createRouteTransition(route, old, {
        qualitySwitch: false,
        qualityRollback: null,
        qualityRestoring: true,
        qualityAfter: Date.now() + 60000,
        checkedEdge: old.checkedEdge,
        \u0070\u0072\u0065Roll: false
      });
      status = 'Restoring previous verified quality';
      routePhase = status;
      routeSince = Date.now();
      prepareRoutePlayback(route.channel, false);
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
  routeState.recoverySearch = !goLive && !route.nativePinned ? {id: route.id, channel: route.channel, type: route.type, tokenRef: route.tokenRef, at: lostAt, until: lostAt + 12000} : null;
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
      if (routeState.recoverySearch?.id === route.id) routeState.recoverySearch.resetReturnedAt = Date.now();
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

