const report = (event, origin = 'page', at) => {
  if (event?.sweepStarted || event?.sweepFinished || event?.sweepCancelled || event?.routeEvent === 'direct-backup-checking' || event?.routeEvent === 'direct-backup-ready' || event?.routeEvent === 'direct-backup-exhausted') {
    try {
      if (typeof noteOverlaySearch === 'function') noteOverlaySearch(event, origin);
    } catch {}
    if (event.sweepCancelled) return;
  }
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
    if (event.kind !== 'ranking-update') priorityKind = event.kind || '';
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
    if (event.routeEvent === 'direct-backup-checking') trackContinuity('direct-backup-checking', event, event.channel);
    if (['direct-backup-ready', 'standby-ready', 'pass-standby-ready'].includes(event.routeEvent)) trackContinuity('candidate-found', event, event.channel);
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
    trackContinuity('candidate-found', event, event.channel);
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
    lastSweep = (event.reduced ? 'Reduced: ' : event.kind === 'preferred' ? 'Preferred: ' : 'Full: ') + event.checked + '/' + event.total + ' checked; ' + event.continuityFound + ' with Continuity markers; ' + event.failures + ' other rejections; ' + event.selected;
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
    return;
  }
  if (event?.reserveDiagnostic) {
    if (event.channel === currentChannel()) debug('reserve-diagnostic', {channel: debugLog.alias(event.channel), id: event.id, kind: event.kind, reason: event.reason}, origin, 15000);
    return;
  }
  if (event?.reserveFallback && event.channel === currentChannel()) {
    debug('reserve-timeline-fallback', {channel: debugLog.alias(event.channel), reason: event.reason});
    return;
  }
  if (!event || typeof event.status !== 'string') return;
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
    if (event.reserve && old?.kind !== 'backup') trackContinuity('continuity-event', {hidden: actualDocumentHidden()}, channel);
    if (event.reserve) routePhase = 'Verified reserve playlist; awaiting playback evidence';
    else if (old?.reserve && event.playback === 'clean') routePhase = 'Native live playlist verified';
    playbackState.set(channel, {kind: event.playback, reserve: event.reserve === true, at: Date.now(), \u0070\u0072\u0065Roll, backgroundPass});
    if (!!old?.backgroundPass !== backgroundPass && typeof backgroundGate !== 'undefined') backgroundGate.broadcast(true);
    if (event.playback === 'native-continuity') idleSearchOwner = {channel, origin};
    if (typeof idleSearchCoordinator !== 'undefined') idleSearchCoordinator.stop('Player playlist activity resumed');
    if (event.playback !== 'native-continuity' && typeof cooldownQueue !== 'undefined') cooldownQueue.check();
    if (event.playback === 'clean' && routeState.recoverySearch?.channel === channel) {
      routeState.recoverySearch = null;
      publishRoute();
    }
    if (typeof signalMonitor === 'function') signalMonitor(old?.kind !== event.playback);
    if (event.playback === 'native-continuity') trackContinuity('continuity-event', {\u0070\u0072\u0065Roll, hidden: actualDocumentHidden()}, channel); else if (event.playback === 'clean') trackContinuity('native-clean', {nativeHeight: event.nativeHeight}, channel);
    if (event.playback === 'native-continuity' && channel === currentChannel()) protect(mainVideo(), channel, performance.now());
  }
};
