async function exportDebugLog() {
  try {
    const performanceFlush = await flushPerformanceForExport();
    if (!diagnosticPauseGate.paused) {
      try {
        qualityCapabilityProbe.sample(mainVideo(), currentChannel(), playbackContext(mainVideo()), routeState.current, 'log export');
      } catch {}
      debug('log-export-request', videoSnapshot(mainVideo(), currentChannel()));
    }
    const payload = {
      script: 'Twitch Continuity Original',
      version: '__TC_VERSION__',
      loggingMode,
      configurableOptions: {...configurableOptions.active, loggingMode},
      exportedAt: new Date().toISOString(),
      timeFormat: 'Unix epoch milliseconds',
      performanceFlush,
      diagnosticRecording: diagnosticPauseGate.snapshot(performance.now()),
      quietFallback: {
        ...quietStats(),
        tailRelease: quietTailGate.snapshot(routeState.current),
        shieldMode: shieldMode(),
        visualShieldApplied: !!shielded?.visualApplied,
        basis: 'Script-managed audio suppression time; not proof of hidden video'
      },
      qualityCapabilityProbe: qualityCapabilityProbe.snapshot(),
      renditionCatalog: {
        mode: routeState.current ? 'verified routed catalog' : 'ordinary native master',
        routeId: routeState.current?.id ?? null,
        \u0061\u0064vertisedCount: routeState.current?.catalogSize || null,
        \u0061\u0064vertisedHeights: routeState.current?.catalogHeights || [],
        lastRequestedHeight: routeState.current?.activeRenditionHeight || null,
        playbackConfirmedHeight: routeState.current?.renderedRenditionHeight || null,
        forceSingle: !!routeState.current?.forceSingle
      },
      foregroundEmulation: foregroundVisibility.snapshot(),
      backgroundRecovery: backgroundGate.snapshot(),
      playbackHealth: {
        byContext: playbackHealth.snapshot(),
        note: 'Observed monitor intervals; suppressedPlayingSeconds is advancing playback during quiet fallback, separate from normal playing and waiting. Unobserved or discontinuous intervals counted separately. restartPlayback records sustained player-clock/frame progression even during quiet fallback; verifiedViewingRecovery and the legacy flat restarts fields require verified unsuppressed playback. Each has its own 20-second observation timeout. Outcomes are credited by request context; confirmations also counted by outcome context.'
      },
      playbackRecovery: {
        byVisibility: recoveryVisibilityStats,
        byContext: recoveryContextStats,
        nudgeOutcomes: playbackNudgeTracker.snapshot(),
        optionalResetsDeferred: performanceTotals.optionalResetsDeferred,
        backgroundClockConfirmations: performanceTotals.routeBackgroundClockConfirmed,
        startupNudges: performanceTotals.startupNudges,
        idleSearches: performanceTotals.idleSearches,
        idleSearchCandidates: performanceTotals.idleSearchCandidates,
        idleSearchCancelled: performanceTotals.idleSearchCancelled,
        nativeReturnsDeferred: performanceTotals.nativeReturnsDeferred,
        routesRendered: performanceTotals.routesRendered,
        clockAdvancedWithoutFrameCount: performanceTotals.routeClockAdvanced,
        renderPending: performanceTotals.routeRenderPending,
        renderFallbacks: performanceTotals.routeRenderFallbacks,
        bufferedStalls: performanceTotals.bufferedStalls,
        nudges: performanceTotals.playbackNudges,
        accepted: performanceTotals.playbackNudgeResolved,
        rejected: performanceTotals.playbackNudgeRejected
      },
      bufferingRecovery: {
        ...bufferTracker.snapshot(performance.now()),
        switchAttempts: performanceTotals.stagnationSwitches,
        verifiedRoutedSwitches: performanceTotals.stagnationSwitchesSucceeded,
        renderedSwitches: performanceTotals.stagnationSwitchesRendered
      },
      qualityRecovery: {
        checks: qualityChecks,
        attempts: qualityAttempts,
        successes: qualitySuccesses,
        rollbacks: qualityRollbacks,
        rollbacksConfirmed: performanceTotals.qualityRollbacksRendered,
        pending: !!(routeState.current?.qualitySwitch || routeState.current?.qualityRestoring)
      },
      standbyRecovery: {checks: standbyChecks, switches: standbySwitches},
      continuityEvents: continuityTracker.snapshot(),
      performance: performanceSnapshot(),
      ...debugLog.snapshot()
    };
    const blob = new Blob([JSON.stringify(payload, debugLog.exportReplacer, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url;
    a.download = 'Twitch-Continuity-Debug-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    document.documentElement.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    logNotice = '';
  } catch {
    logNotice = 'Export failed; try again';
  }
  refreshOverlayNow();
}
