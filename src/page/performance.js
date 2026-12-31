const performanceTotals = {
  workerQualityCommandsObserved: 0,
  workerAutoCeilingsObserved: 0,
  earlyPreparationStarts: 0,
  reserveSessionsOpened: 0,
  reserveSessionsCancelled: 0,
  reservePlaylistChecks: 0,
  reserveMasterReuses: 0,
  reserveRouteChecks: 0,
  reserveResetFreeSwitches: 0,
  reserveNativeReturns: 0,
  reserveRouteRejected: 0,
  reserveRouteFallbacks: 0,
  reserveRoutedMaintenanceTicks: 0,
  reserveRoutedSwitches: 0,
  reserveBackgroundSwitches: 0,
  reserveRecoveryReuses: 0,
  reserveRecoveryRefreshes: 0,
  reserveBaselinesAccepted: 0,
  reserveBaselineRejected: 0,
  reserveNoBaseline: 0,
  earlyPreparationReuses: 0,
  preparationCancelled: 0,
  warmMediaChecks: 0,
  warmMediaRetained: 0,
  warmMediaReuses: 0,
  peerMediaPublished: 0,
  peerMediaReceived: 0,
  peerMediaEligible: 0,
  disabledBackupWarmupsSkipped: 0,
  disabledBackupSearchesSkipped: 0,
  quietHistorySkipped: 0,
  quietTimelinesSkipped: 0,
  monitorVideoScansAvoided: 0,
  stableBackupMonitorTicks: 0,
  routeHeartbeatsSkipped: 0,
  resetControllerCacheHits: 0,
  resetControllerScans: 0,
  overlaySignaturesSkipped: 0,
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
  monitorObservationGaps: 0,
  monitorUnobservedMs: 0,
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
  lossAlternativeCandidates: 0,
  concurrentDiscoverySkipped: 0,
  unmappedMediaFailuresIgnored: 0,
  startupMediaMappingsRecovered: 0,
  transportFailureRecoveries: 0,
  reducedSearchRounds: 0,
  reducedPassRounds: 0,
  passProbesAvoided: 0,
  reducedProbesAvoided: 0,
  parallelSearchRounds: 0,
  selectiveMasterReuses: 0,
  selectiveMasterRefreshes: 0,
  rapidStandbyRechecks: 0,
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
        'monitorVideoScansAvoided',
        'stableBackupMonitorTicks',
        'resetControllerCacheHits',
        'resetControllerScans',
        'overlaySignaturesSkipped',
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
        'monitorObservationGaps',
        'monitorUnobservedMs',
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
        'transportFailureRecoveries',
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

function performanceSnapshot(now = performance.now(), summaryOnly = false) {
  const current = usageSample(now), old = usageHistory[0];
  const ms = Math.max(0, current.at - old.at), totalMs = Math.max(0, current.at - performanceStartedAt);
  const percent = (work, elapsed) => elapsed > 0 ? Math.round(Math.max(0, work) / (elapsed * 1000) * 10000) / 100 : null;
  const rate = (bytes, elapsed) => elapsed > 0 ? Math.round(Math.max(0, bytes) * 8 / (elapsed * 1000) * 100) / 100 : null;
  if (summaryOnly) return {cpuEstimatedRecentPercent: percent(current.work - old.work, ms), observedTotalBytes: current.playback + current.extra, trackedAdditionalBytes: current.extra};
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

