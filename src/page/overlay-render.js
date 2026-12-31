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

function overlayCount(n, singular, plural = singular + 's') {
  return n + ' ' + (n === 1 ? singular : plural);
}

function overlayText(node, text) {
  if (node && node.textContent !== text) {
    node.textContent = text;
    performanceTotals.overlayWrites++;
  }
}

const overlaySearches = new Map();
let overlaySearchChannel = '';

function pruneOverlaySearches(channel, now) {
  if (overlaySearchChannel !== channel) {
    overlaySearches.clear();
    overlaySearchChannel = channel;
  }
  for (const[key, entry]of overlaySearches) {
    if (now >= entry.until || entry.routeId !== null && routeState.current?.id !== entry.routeId) overlaySearches.delete(key);
  }
}

function refreshWorkingLEDs(channel, now = performance.now()) {
  pruneOverlaySearches(channel, now);
  try {
    panelLayout?.setWorking?.(!actualDocumentHidden() && !!channel && (quietChannel === channel && !!shielded || overlaySearches.size > 0));
  } catch {}
}

function noteOverlaySearch(event, origin) {
  const channel = currentChannel(), now = performance.now();
  pruneOverlaySearches(channel, now);
  if (!channel || typeof event.channel !== 'string' || event.channel.toLowerCase() !== channel) return;
  const sweep = Number.isSafeInteger(event.sweepId), direct = Number.isSafeInteger(event.id) && event.routeEvent?.startsWith('direct-backup-');
  if (!sweep && !direct) return;
  const key = origin + '|' + (sweep ? 'sweep|' + event.sweepId : 'direct|' + event.id + '|' + (event.kind || ''));
  if (event.sweepStarted || event.routeEvent === 'direct-backup-checking' && routeState.current?.id === event.id) {
    // The expiry is a safety net for a terminated worker or lost completion.
    // Direct verification has a separately bounded request budget.
    overlaySearches.set(key, {until: now + (sweep ? 60000 : 3000), routeId: sweep ? null : event.id});
    if (overlaySearches.size > 64) overlaySearches.delete(overlaySearches.keys().next().value);
  } else overlaySearches.delete(key);
  if (panel && !actualDocumentHidden()) refreshWorkingLEDs(channel, now);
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
  if (!panel || actualDocumentHidden()) {
    overlayRefreshPolicy.reset();
    return;
  }
  refreshWorkingLEDs(channel, now);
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
  if (!panel || actualDocumentHidden()) return;
  const channel = currentChannel(), v = mainVideo(false, channel);
  maybeRenderOverlay(v, channel, performance.now(), playbackContext(v), false, true);
}

function renderOverlay(v, channel, now, context = playbackContext(v)) {
  if (!panel) return;
  const started = performance.now();
  try {
    performanceTotals.overlayRenders++;
    overlayText(panelText, `Twitch Continuity v__TC_VERSION__\nLog: ${overlayCount(debugLog.size(),'event')} · ~${(debugLog.retainedBytes()/1000).toFixed(1)} KB${typeof diagnosticPauseGate!=='undefined'&&diagnosticPauseGate.paused?' · Paused with stream':''}${logNotice?' · '+logNotice:''}`);
    if (overlayPreference.minimized) return;
    const state = playbackState.get(channel)?.kind, backgroundSummary = typeof backgroundGate !== 'undefined' ? backgroundGate.snapshot() : null;
    const compactStatus = shielded ? (context.pip ? 'Muted only (PiP)' : 'Hidden / muted') : routeState.current?.backgroundPass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(routeState.current) ? 'Clean tail playing' : typeof bufferTracker !== 'undefined' && bufferTracker.active(v, channel) ? 'Buffering' : routeState.current?.channel === channel && routeState.current.stagnant ? 'Playlist stagnant' : state === 'backup' ? (playbackState.get(channel)?.reserve ? 'Reserve playlist verified' : routeRenderWatchdog.hasConfirmed(routeState.current) ? 'Clean backup' : 'Backup verified') : state === 'clean' ? 'Native live' : state === 'native-continuity' ? 'Checking backups' : 'Waiting for stream';
    const resolution = v?.videoHeight ? v.videoHeight + 'p' : '—';
    const q = quietStats(now), detected = continuityTracker.count(), priority = displaySearchPriority(channel);
    function section(id, suffix, content, signature = null) {
      const entry = overlaySections.get(id);
      if (!entry) return;
      overlayText(entry.suffix, suffix ? ' · ' + suffix : '');
      if (entry.details.open) {
        if (id === 'performance' && now - (entry.lastRenderedAt ?? -Infinity) < 1000) return;
        if (typeof signature === 'function') signature = signature();
        if (signature !== null && entry.signature === signature) {
          performanceTotals.overlayBodiesAvoided++;
          return;
        }
        entry.signature = signature;
        entry.lastRenderedAt = now;
        overlayText(entry.body, content());
      } else {
        entry.lastRenderedAt = -Infinity;
        if (typeof signature === 'function') performanceTotals.overlaySignaturesSkipped = (performanceTotals.overlaySignaturesSkipped || 0) + 1;
      }
    }
    const stallSeconds = ((total + (start ? now - start : 0)) / 1000).toFixed(1);
    const tailViewing = !shielded && routeState.current?.channel === channel && routeState.current?.backgroundPass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(routeState.current);
    const shieldStale = !!shielded && state === 'native-continuity' && Date.now() - playbackState.get(channel).at >= 30000;
    section('playing', compactStatus + ' · ' + resolution, () => {
      const details = [
        status !== compactStatus ? 'Status: ' + status : '',
        routePhase !== status && routePhase !== compactStatus ? 'Route: ' + routePhase : ''
      ].filter(Boolean);
      const requested = routeState.current?.activeRenditionHeight, rendered = routeState.current?.renderedRenditionHeight;
      const rendition = requested && requested === rendered ? requested + 'p (requested & confirmed)' : 'requested ' + (requested ? requested + 'p' : '—') + ' | confirmed ' + (rendered ? rendered + 'p' : '—');
      return [...details, `Resolution: ${v?.videoWidth||0} × ${v?.videoHeight||0} | Audio: ${v?.muted?'Muted':'Unmuted'}\nPlayback evidence: ${routeRenderWatchdog.status()} | Context: ${context.context}\nPlaylist-routed backup switches: ${delaySwitches} | Verified live returns: ${liveReturns}\nSecondary backups: ${standbySwitches} recovered | ${standbyChecks} checked\nQuality recovery: ${qualitySuccesses}/${qualityAttempts} verified upgrades | ${qualityRollbacks} rollbacks | ${qualityChecks} checks\nQuality status: ${lastQuality}\nBackground recovery: ${backgroundSummary?.waitingForPlayback?'Waiting for playback / foreground':backgroundSummary?.allowanceUsed?'Restart allowance used':'Ready'}\nVerified catalog: ${routeState.current?.catalogHeights?.join(', ')||'Native / awaiting master'}\nRendition: ${rendition}\nStalls: ${stalls} | ${stallSeconds}s\nRecovery attempts: ${recoveryAttempts} (${lastRecoveryStatus})`].join('\n');
    }, () => [
      compactStatus,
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
      routeRenderWatchdog.status(),
      context.context
    ].join('\u0000'));
    section('continuity', overlayCount(detected, 'event') + ' · ' + q.quietTotalSeconds.toFixed(1) + 's audio suppressed', () => `Intercepted: ${overlayCount(interceptedEvents,'event')}\nEndpoint protection: ${BLOCK_CONTINUITY_ENDPOINT?'Active':'Disabled'} | ${overlayCount(continuityEndpointRequests,'request')} intercepted\nMarked segments: ${markedSegmentsCount} | ${overlayCount(markedDeliveryCount,'fetch','fetches')}\nStrict segment mode: ${STRICT_CONTINUITY_SEGMENTS?'On ('+overlayCount(strictDenied,'request')+' denied)':'Off'}\nQuiet fallback: ${shielded?((context.pip?'ACTIVE (muted only; PiP stays visible)':'ACTIVE (inline playback hidden / muted)')+(shieldStale?' — waiting for verified clean source':'')):tailViewing?'Viewing restored (verified clean tail; playlist markers remain)':QUIET_CONTINUITY_EVENTS?'Ready':'Disabled'} | ${overlayCount(quietCount,'episode')}\nQuiet time: ${q.quietCurrentSeconds.toFixed(1)}s active | ${q.quietLastSeconds.toFixed(1)}s last\nEarly preparations: ${earlyPreparations} | ${lastPreparation}`, () => [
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
      q.quietLastSeconds.toFixed(1),
      earlyPreparations,
      lastPreparation,
      markedDeliveryCount
    ].join('\u0000'));
    section('codecs', overlayCount(catalogs.size, 'source'), () => `Source codec: ${sourceCodecLabel}\nToken metadata: ${tokenLogCount}`, sourceCodecLabel + '|' + tokenLogCount);
    if (catalogDetails) {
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
    section('priority', priority.selected === '—' ? 'Waiting' : 'Preferred/rotating: ' + priority.selected, () => `Search order: ${priority.order}\nSearch rounds: ${sweeps} | Latest: ${priority.kind==='preferred'?'Rotating quick check':priority.kind==='full'?'Full sweep':'Waiting'} | Last: ${lastSweep}\nMedia probes: ${probeCount}\nBackup checks (ranked):\n${priorityEntries(diagnostic,priority.names).map(([type,reason])=>type+': '+reason).join('\n')||'Waiting for backup discovery'}`, () => [
      priority.order,
      priority.kind,
      sweeps,
      lastSweep,
      probeCount,
      diagnosticRevision
    ].join('\u0000'));
    const perfEntry = overlaySections.get('performance');
    const mb = value => Number.isFinite(value) ? (value / 1000000).toFixed(2) + ' MB' : '—';
    const pct = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
    if (perfEntry) {
      if (!perfEntry.snapshot || perfEntry.snapshotDetailed !== perfEntry.details.open || now - (perfEntry.snapshotAt ?? -Infinity) >= 1000) {
        perfEntry.snapshotDetailed = perfEntry.details.open;
        perfEntry.snapshot = performanceSnapshot(now, !perfEntry.snapshotDetailed);
        perfEntry.snapshotAt = now;
      }
      const p = perfEntry.snapshot;
      const cpu = Number.isFinite(p.cpuEstimatedRecentPercent) ? '~' + pct(p.cpuEstimatedRecentPercent) : '—';
      section('performance', cpu + ' / ' + mb(p.observedTotalBytes) + ' | ' + mb(p.trackedAdditionalBytes), () => {
        const total = p.playlistParses + p.playlistReuse;
        const rate = value => Number.isFinite(value) ? value.toFixed(2) + ' Mbps' : '—';
        return`Estimated script CPU (1-core equivalent)\nRecent (~${p.recentWindowSeconds??0}s): ${pct(p.cpuEstimatedRecentPercent)} | session avg: ${pct(p.cpuEstimatedAveragePercent)}\nMeasured synchronous work: ${p.sampledWorkSeconds??0}s\n\nNetwork (observed payloads, since page load)\nObserved: ${mb(p.observedTotalBytes)} total | ${mb(p.playbackBytes)} stream | ${mb(p.trackedAdditionalBytes)} extra\nContinuity: ${mb(p.continuityReceivedBytes)} received | ${mb(p.continuitySentBytes)} submitted\nRecent stream / extra: ${rate(p.playbackObservedMbps)} / ${rate(p.continuityObservedMbps)}\nPlayback: ${overlayCount(p.playbackRequests??0,'response')} | size available: ${pct(p.networkCoverage?.playback?.sizeAvailablePercent)} (${p.networkCoverage?.playback?.sizedCount??0} sized, ${p.playbackUnknown??0} unknown)\nContinuity: ${overlayCount(p.continuityResponses??0,'response')} | size available: ${pct(p.networkCoverage?.continuity?.sizeAvailablePercent)} (${p.networkCoverage?.continuity?.sizedCount??0} sized, ${p.continuityUnknown??0} unknown)\nDecoded-text estimates: stream ${pct(p.networkCoverage?.playback?.estimatedPercent)} of responses (${mb(p.playbackEstimatedBytes)}) | extra ${pct(p.networkCoverage?.continuity?.estimatedPercent)} (${mb(p.continuityEstimatedBytes)})\nCoverage by response count, not byte volume. Unknown sizes excluded; observed totals are not actual bandwidth overhead.\n\nPlaylist parses: ${p.playlistParses} | reused: ${p.playlistReuse} (${total?Math.round(p.playlistReuse/total*100):0}% of uses)\nMaster normalizations: ${p.masterNormalizations} | reused: ${p.masterReuse} | combined parses: ${p.masterCombinedParses??0}\nOrdinary fetch fast paths: ${p.ordinaryFetchFastPaths??0} | GraphQL: ${p.graphqlFetchFastPaths??0}\nCodec checks: ${p.codecChecks} browser | ${p.codecShared} shared | ${p.codecCacheHits} cache hits\nEngine network requests: ${p.networkRequests} | concurrent search requests shared: ${p.networkShared}\nObsolete media requests cancelled: ${p.obsoleteRequestsCancelled??0}\nStatic diagnostics reused: ${p.staticMetricReuse??0} | marker cleanups: ${p.markerCleanupRuns??0}\nWorker messages: ${p.workerMessages??0} | ${overlayCount(p.workerBatches??0,'batch','batches')} | ${overlayCount(p.workerEventsBatched??0,'event')} batched | ${(p.workerEventsBatched??0)-(p.workerBatches??0)} messages saved\nWork breakdown (ms, overlapping subsets)\nPlaylist: ${((p.playlistWorkUs??0)/1000).toFixed(1)} | Logging: ${((p.loggingWorkUs??0)/1000).toFixed(1)}\nVideo monitor: ${((p.monitorWorkUs??0)/1000).toFixed(1)} | Overlay: ${((p.overlayWorkUs??0)/1000).toFixed(1)}\nRedundant visual writes avoided: ${p.styleWritesAvoided??0}\nRoutine log records skipped: ${p.logSuppressed??0}\nEngine diagnostics skipped: ${p.engineLogSkipped??0}\nDuplicate display diagnostics skipped: ${p.redundantDiagnosticsSkipped??0}\nStagnant playlists: ${p.playlistStagnations??0} | advancing again: ${p.playlistStagnationsRecovered??0}\nLoss-priority full searches: ${p.lossPrioritySweeps??0}\nRoute render: ${p.routesRendered??0} confirmed | background clock: ${p.routeBackgroundClockConfirmed??0} | ${p.routeRenderPending??0} delayed | ${p.routeRenderFallbacks??0} fallbacks\nStartup nudges: ${p.startupNudges??0} | idle searches: ${p.idleSearches??0} | candidates: ${p.idleSearchCandidates??0}\nOptional background resets deferred: ${p.optionalResetsDeferred??0} (native returns ${p.nativeReturnsDeferred??0})\nBuffered stalls: ${p.bufferedStalls??0} | resume requests: ${p.playbackNudges??0} | rejected: ${p.playbackNudgeRejected??0}\nCooldown candidates: ${p.cooldownCandidatesQueued??0} queued | ${p.cooldownCandidatesUpdated??0} updated | ${p.cooldownCandidatesCancelled??0} cancelled\nCooldown rechecks: ${p.cooldownRechecks??0} | verified: ${p.cooldownVerified??0} | rejected: ${p.cooldownRejected??0} | routed: ${p.cooldownRouted??0}/${p.cooldownSwitches??0}\nFresh lower rendition searches: ${p.stagnationSearches??0} | verified: ${p.stagnationAlternativesVerified??0} | routed: ${p.stagnationSwitchesSucceeded??0}/${p.stagnationSwitches??0} | rendered: ${p.stagnationSwitchesRendered??0}\nMaster indexes: ${p.masterIndexes??0} | manifests built: ${p.masterOutputs??0} | reused: ${p.masterOutputReuse??0}\nObsolete recovery requests cancelled: ${p.obsoleteRecoveryCancelled??0}\nChannel / rendition / playlist header cache hits: ${p.channelCacheHits??0} / ${p.renditionCacheHits??0} / ${p.headerCacheHits??0}\nVideo snapshots built: ${p.videoSnapshotsBuilt??0} | skipped ticks: ${p.videoSnapshotsAvoided??0}\nOverlay body builds skipped: ${p.overlayBodiesAvoided??0} | signatures skipped: ${p.overlaySignaturesSkipped??0}\nDisabled backup warmups/searches skipped: ${p.disabledBackupWarmupsSkipped??0}/${p.disabledBackupSearchesSkipped??0}\nUnused timeline/history work skipped: ${p.quietTimelinesSkipped??0}/${p.quietHistorySkipped??0}\nRoutine heartbeats skipped: ${p.routeHeartbeatsSkipped??0} | monitor video reuse: ${p.monitorVideoScansAvoided??0}\nStable backup monitor ticks: ${p.stableBackupMonitorTicks??0} | reset controller scans/cache hits: ${p.resetControllerScans??0}/${p.resetControllerCacheHits??0}\nCatalog builds: ${p.catalogBuilds??0} | skipped: ${p.catalogBuildsAvoided??0}\nWorker bootstrap reused: ${p.workerBootstrapReuse??0}\nExisting warm-ups reused: ${p.warmReuse}\nEarly preparation: ${p.earlyPreparationStarts??0} started / ${p.earlyPreparationReuses??0} reused / ${p.preparationCancelled??0} cancelled\nWarm media: ${p.warmMediaChecks??0} checks / ${p.warmMediaRetained??0} retained / ${p.warmMediaReuses??0} reused\nPeer observations: ${p.peerMediaPublished??0} sent / ${p.peerMediaReceived??0} received / ${p.peerMediaEligible??0} eligible\nNative worker quality commands: ${p.workerQualityCommandsObserved??0} / Auto ceilings: ${p.workerAutoCeilingsObserved??0}\nRequest rejections: ${p.requestRateLimited??0} rate-limited / ${p.requestUnauthorized??0} unauthorized / ${p.requestForbidden??0} forbidden\nRequest cooldowns applied: ${p.requestCooldownsApplied??0} | probes deferred: ${p.requestProtectionDeferred??0} | repeated rejection logs skipped: ${p.requestRejectionLogsSkipped??0}\nOptional upgrade checks deferred: ${p.optionalUpgradeChecksSkipped??0} | masters reused: ${p.optionalUpgradeMasterReuses??0} | refreshed: ${p.optionalUpgradeMasterRefreshes??0}\nRoute confirmations published: ${p.routeConfirmationPublishes??0}\nRouted heartbeat opportunities: ${p.routeHeartbeatChecks??0} | eligible: ${p.routeHeartbeatEligible??0} | compact: ${p.compactRouteHeartbeats??0} | eligible full: ${Math.max(0,(p.routeHeartbeatEligible??0)-(p.compactRouteHeartbeats??0)-(p.routeHeartbeatsSkipped??0))}\n  Ineligible: ${p.routeHeartbeatUnconfirmed??0} unconfirmed / ${p.routeHeartbeatPolicyNotReady??0} policy / ${p.routeHeartbeatTransition??0} transition / ${p.routeHeartbeatDetailRequired??0} detail\nUpgrade calls: ${p.optionalUpgradeCalls??0} | no root: ${p.optionalUpgradeNoRoot??0} | initial cadence held: ${p.optionalUpgradeCadenceHeld??0}\nUpgrade opportunities: ${p.optionalUpgradeChecksConsidered??0} | healthy: ${p.optionalUpgradeHealthyChecks??0} | urgent: ${p.optionalUpgradeUrgentChecks??0} | unconfirmed: ${p.optionalUpgradeUnconfirmedChecks??0} | other nonsteady: ${p.optionalUpgradeUnhealthyChecks??0}\n  Edge not eligible: ${p.optionalUpgradeEdgeNotEligible??0} | verification rounds: ${p.optionalUpgradeVerificationRounds??0}\n  Catalog reuse rounds: ${p.optionalUpgradeMasterReuseEligible??0} | unavailable catalogs: ${p.optionalUpgradeMasterCatalogUnavailable??0} | token ineligible: ${p.optionalUpgradeMasterTokenUnavailable??0} | state changed: ${p.optionalUpgradeMasterStateChanged??0}\nIndependent alignment checks: ${p.independentAlignmentChecks??0} | rejected: ${p.independentAlignmentRejected??0} | no trim needed: ${p.independentAlignmentNoTrimNeeded??0} | unused playlist builds avoided: ${p.unusedPlaylistBuildsAvoided??0}\nCatalog fallback: ${p.catalogFallbackVerified??0} verified / ${p.catalogFallbackRejected??0} rejected / ${p.catalogFallbackNotChecked??0} not checked / ${p.catalogFallbackDeadline??0} deadline / ${p.catalogFallbackDeferred??0} deferred / ${p.catalogFallbackObsolete??0} obsolete\nWorker performance reports: ${p.workerEventCategories?.performance?.batchedEvents??0} batched / ${p.workerEventCategories?.performance?.immediateEvents??0} immediate\nPeak parse/codec cache (per engine): ${p.peakParseCache}/${p.peakCodecCache}\nPeak stream caches (per engine): ${p.peakRoots} roots / ${p.peakVariants} variants / ${p.peakSessions} sessions\nExpired stream entries: ${p.rootsEvicted} roots / ${p.variantsEvicted} variants / ${p.sessionsEvicted} sessions\nExpired page state: ${p.pageStateEvictions}\nMonitor ticks: ${p.monitorTicks} (fast: ${p.monitorFastTicks??0} | steady: ${p.monitorSteadyTicks??0} | event-driven: ${p.monitorEventTicks??0})\nObservation gaps: ${p.monitorObservationGaps??0} | unobserved: ${((p.monitorUnobservedMs??0)/1000).toFixed(1)}s\nVideo scans: ${p.videoScans} | cached: ${p.videoCacheHits}\nPlayback quality reads: ${p.qualityReads}\nOverlay renders: ${p.overlayRenders} | text writes: ${p.overlayWrites}\nCounters since page load; steady worker totals may lag by about 8s (longer if browser timers are throttled).`;
      });
    }
    section('options', '', () => `Playback: Verified rendition catalog; player-managed quality\nCatalog probes are read-only; results in the diagnostic log.\nRequest rejection diagnostics: Always on\nLog: RAM only; recording pauses with intentional stream pauses.\nPlayback settings apply after reloading Twitch; logging and appearance apply immediately.\nDrag the header to move; drag either bottom corner to resize.\nReset Position: restore default layout.\nAlt+Shift+B: toggle overlay | Alt+Shift+U: restore audio | Alt+Shift+L: export log`, 'static');
  } finally {
    measurePageCategory('overlayWorkUs', started);
  }
}

