function handleRouteEvent(event) {
  const route = routeState.current;
  if (!route || route.id !== event.id || route.channel !== event.channel || currentChannel() !== route.channel) return;
  function noteLoss() {
    if (route.nativePinned || route.lossRecordedId === route.id) return;
    route.lossRecordedId = route.id;
    trackContinuity('backup-loss', {id: route.id, type: route.type, startup: !route.playbackConfirmed}, route.channel);
  }
  if (event.routeEvent === 'background-pass') {
    const first = !route.backgroundPass;
    route.backgroundPass = true;
    route.recovering = false;
    route.stagnant = false;
    routeSince = Date.now();
    if (first) {
      if (typeof backgroundGate !== 'undefined') backgroundGate.pass(true, route.id);
      trackContinuity('continuity-event', event, route.channel);
      noteLoss();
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
    route.lossRecordedId = null;
    trackContinuity('source-restored', {id: route.id}, route.channel);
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
        noteLoss();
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
    if (!optional && (!route.nativePinned || !route.recovering) || optional && (!canCommitPassRecovery(route, event) || !route.playing)) return;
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
      routedAt: 0,
      nativePinned: false,
      directBackup: true,
      verifiedAt: event.verifiedAt,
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
      routedAt: 0,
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
      routedAt: 0,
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
      noteLoss();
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
      routedAt: 0,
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
      verifiedAt: event.verifiedAt,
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
      route.routedAt = Date.now();
      if (route.cooldownReverified) {
        performanceTotals.cooldownRouted++;
        route.cooldownReverified = false;
        debug('route-cooldown-routed', {id: route.id, channel: debugLog.alias(route.channel), type: route.type, label: route.label});
      }
      if (!route.nativePinned) {
        trackContinuity('backup-playing', {id: route.id, standby: !!route.standbySwitch, type: route.type}, route.channel);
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
      route.passNativeRecovery = false;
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
      routedAt: 0,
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
      routedAt: 0,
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
      directBackup: false,
      passNativeRecovery: event.routeEvent === 'pass-native-ready',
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
      routedAt: 0,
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
      if (/gained Continuity markers/i.test(event.reason || '')) noteLoss();
    }
    endRoute(event.reason + '; returning to native', false, event.\u0070\u0072\u0065Roll);
  }
}
install(window, report, MIN_FALLBACK_HEIGHT, null, STRICT_CONTINUITY_SEGMENTS, BLOCK_CONTINUITY_ENDPOINT, ALLOW_INDEPENDENT_BACKUP ? routeState : null, true, engineLogState, ADAPTIVE_REQUEST_PROTECTION);

