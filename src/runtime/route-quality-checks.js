  async function checkUpgrade(route, nativeText, backupText, urgent = false) {
    const target = routeNative, root = target?.root, now = Date.now(), elapsed = now - upgradeAt;
    bump('optionalUpgradeCalls');
    if (!root) {
      bump('optionalUpgradeNoRoot');
      return;
    }
    if (elapsed < 15000) {
      bump('optionalUpgradeCadenceHeld');
      return;
    }
    bump('optionalUpgradeChecksConsidered');
    const active = urgent ? null : activeRoute(), healthy = !urgent && healthyOptionalBackup(active);
    if (healthy) bump('optionalUpgradeHealthyChecks'); else if (urgent) bump('optionalUpgradeUrgentChecks'); else if (active && !active.playbackConfirmed) bump('optionalUpgradeUnconfirmedChecks'); else bump('optionalUpgradeUnhealthyChecks');
    if (healthy && elapsed < 30000) {
      bump('optionalUpgradeChecksSkipped');
      return;
    }
    upgradeAt = now;
    const signal = routeSignal(route);
    const current = () => !signal.aborted && activeRoute()?.id === route.id && routeNative === target;
    const liveEdge = edge(nativeText, target.url), backupEdge = edge(backupText, route.variant);
    if (!Number.isFinite(liveEdge) || !Number.isFinite(backupEdge) || liveEdge - backupEdge < 2000) {
      bump('optionalUpgradeEdgeNotEligible');
      return;
    }
    bump('optionalUpgradeVerificationRounds');
    const reuse = healthy && Array.isArray(root.candidates) && root.candidates.length > 0 && now >= root.warmed && now - root.warmed <= 60000;
    if (reuse) bump('optionalUpgradeMasterReuseEligible'); else {
      if (healthy) bump('optionalUpgradeMasterCatalogUnavailable');
      warm(root, true);
    }
    const results = await Promise.allSettled((root.candidates || []).map(async({type, p}) => {
      const eligible = list => list.filter(b => b.url !== route.variant && masterAvailable(b) && browserSupport(b) === true && (compatible(target, b) || lowerCompatible(target, b))).sort((a, b) => height(b) - height(a))[0];
      let list = await p;
      if (!current()) return null;
      const stillHealthy = reuse && healthyOptionalBackup(activeRoute());
      let reused = stillHealthy && (optionalMasterExpiry.get(list) || 0) > Date.now() + 10000;
      if (reused) bump('optionalUpgradeMasterReuses'); else if (reuse) {
        bump(stillHealthy ? 'optionalUpgradeMasterTokenUnavailable' : 'optionalUpgradeMasterStateChanged');
        bump('optionalUpgradeMasterRefreshes');
        list = await getMaster(root, type, signal);
      }
      if (!current()) return null;
      async function verify(b) {
        if (!b) return{refresh: true};
        let x;
        try {
          x = await timed(b.url, {}, {
            type,
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal,
            recovery: true
          });
        } catch (error) {
          return{refresh: !adaptiveRequestProtection || !deferredRequest(error) && !explicitRequestDenial(error)};
        }
        if (!current()) return{};
        const info = inspect(x, b.url), e = edge(x, b.url, info);
        if (!cleanIndependent(x, b.url, info)) return{refresh: !info.hasContinuityMarkers};
        if (!Number.isFinite(e) || alignment(x, nativeText, 0, info, inspect(nativeText, target.url)).reason || e < backupEdge + 2000 || e < liveEdge - 2000) return{};
        return{
          candidate: {
            variant: b.url,
            master: materializeMaster(b),
            label: variantLabel(b),
            type,
            tokenRef: b.tokenRef,
            edge: e,
            candidateHeight: height(b),
            candidateFps: Number(b.fps) || 0,
            renditionChoices: sourceGroup(b)
          }
        };
      }
      let result = await verify(eligible(list));
      if (reused && result.refresh && current()) {
        bump('optionalUpgradeMasterRefreshes');
        list = await getMaster(root, type, signal);
        if (!current()) return null;
        result = await verify(eligible(list));
      }
      return result.candidate || null;
    }));
    if (!current()) return;
    const best = results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value).sort((a, b) => b.edge - a.edge || sourceScore(root, b.type) - sourceScore(root, a.type))[0];
    if (best) routeEvent(route, 'upgrade', {candidate: best});
  }

  async function checkNative(route, backupText, optional = false, urgent = false, offer = null) {
    syncNativeReturnThrottle(route, urgent, optional);
    const now = Date.now(), pinned = !!route.nativePinned;
    if (route.backgroundHeld || optional && !optionalPassRecoveryAllowed(route) || !optional && route.backgroundPass || pinned && catalogBinding?.id === route.id && catalogBinding.entries.size > 1) return;
    if (!nativeMonitors.length || monitorBusy || route.qualitySwitch || route.qualityRestoring || now - routePollAt < (pinned ? 10000 : 2500) || pinned && now < (route.qualityAfter || 0)) return;
    const maintenance = nativeReturnThrottle;
    if (maintenance && now < maintenance.nextAt) {
      if (now - maintenance.lastSkipAt >= 2500) {
        maintenance.lastSkipAt = now;
        bump('nativeReturnChecksSkipped');
      }
      return;
    }
    if (maintenance) bump('nativeReturnMaintenanceChecks');
    routePollAt = now;
    monitorBusy = true;
    nativeMonitorOptionalId = optional ? route.id : null;
    const parent = routeSignal(route),
      controller = new AbortController(),
      signal = controller.signal,
      generation = ++monitorGeneration;
    monitorController = controller;
    const abort = () => controller.abort();
    if (parent.aborted) abort(); else parent.addEventListener('abort', abort, {once: true});
    const monitors = nativeMonitors, backupEdge = edge(backupText, route.variant);
    const current = () => generation === monitorGeneration && monitors === nativeMonitors && !signal.aborted && activeRoute()?.id === route.id && (!optional || optionalPassRecoveryAllowed(route));
    try {
      const due = maintenance ? [maintenance.monitor] : monitors.filter(m => pinned || !m.higher || now - m.lastPoll >= 6000);
      const results = await Promise.all(due.map(async m => {
        const b = m.variant;
        m.lastPoll = now;
        const quality = pinned || m.higher;
        const heightFields = {qualityHeight: height(b), currentHeight: route.nativeHeight || 0};
        function evidence(result, extra = {}) {
          report({
            nativeMonitor: true,
            qualityCheck: quality,
            channel: route.channel,
            id: route.id,
            monitorRole: m.role,
            tokenRef: b.tokenRef,
            label: variantLabel(b),
            cleanRounds: m.clean,
            result,
            ...heightFields,
            ...endpointInfo(b.url),
            ...extra
          });
        }
        try {
          const x = await timed(b.url, {}, {
            type: 'native',
            channel: route.channel,
            tokenRef: b.tokenRef,
            monitorRole: m.role,
            signal,
            recovery: true
          });
          if (!current()) return null;
          const info = inspect(x, b.url), e = edge(x, b.url, info), sn = seq(x, info);
          samplePlaylist('native-monitor', x, b.url, info, {
            channel: route.channel,
            id: route.id,
            label: variantLabel(b),
            tokenRef: b.tokenRef,
            monitorRole: m.role,
            ...heightFields
          });
          if (!cleanIndependent(x, b.url, info) || Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) {
            m.clean = 0;
            m.lastEdge = NaN;
            m.lastSeq = null;
            if (quality) evidence(info.hasContinuityMarkers ? 'Continuity markers present' : Number.isFinite(info.upcomingSeconds) ? 'Continuity marker imminent' : 'Invalid playlist');
            return{m, x, clean: false};
          }
          const forward = Number.isFinite(e) && Number.isFinite(m.lastEdge) ? e > m.lastEdge : m.lastSeq !== null && sn > m.lastSeq;
          const regressed = Number.isFinite(e) && Number.isFinite(m.lastEdge) ? e < m.lastEdge : m.lastSeq !== null && sn < m.lastSeq;
          if (!m.clean || regressed) m.clean = 1; else if (forward) m.clean++;
          m.lastEdge = e;
          m.lastSeq = sn;
          const comparable = Number.isFinite(e) && Number.isFinite(backupEdge);
          const tolerance = optional ? 8000 : 2000;
          const recent = comparable ? e >= backupEdge - tolerance && (!optional || Math.abs(Date.now() - e) <= 12000) : !quality && !optional;
          const supported = browserSupport(b) === true;
          const ready = m.clean >= 2 && forward && recent && supported && (!optional || Number.isFinite(e));
          evidence(ready ? 'Verified advancing native' : !supported ? 'Codec not confirmed' : !recent ? (comparable ? 'Native behind current stream; hold' : 'Missing timeline; quality switch withheld') : !forward && m.clean > 1 ? 'Awaiting native advancement' : 'Checking native continuity', comparable ? {edgeLagSeconds: Math.round((backupEdge - e) / 100) / 10} : {});
          return{
            m,
            x,
            clean: true,
            ready,
            edge: e,
            verifiedAt: Date.now()
          };
        } catch (error) {
          if (!current()) return null;
          m.clean = 0;
          m.lastEdge = NaN;
          m.lastSeq = null;
          if (!deferredRequest(error)) evidence('Native monitor request failed');
          return null;
        }
      }));
      if (!current()) return;
      const ready = results.filter(r => r?.ready);
      const latest = Math.max(...ready.map(r => Number.isFinite(r.edge) ? r.edge : -Infinity));
      const best = ready.filter(r => Number.isFinite(latest) ? Number.isFinite(r.edge) && r.edge >= latest - 2000 : true).sort((a, b) => height(b.m.variant) - height(a.m.variant) || Number(b.m.variant.fps || 0) - Number(a.m.variant.fps || 0) || (Number.isFinite(b.edge) ? b.edge : -Infinity) - (Number.isFinite(a.edge) ? a.edge : -Infinity))[0];
      const healthy = !optional && !urgent && healthyBackgroundReturn(activeRoute()) && Number.isFinite(backupEdge);
      if (maintenance) {
        if (best && healthy && Number.isFinite(best.edge)) {
          maintenance.nextAt = Date.now() + nativeReturnMaintenanceMs;
          return;
        }
        resumeNativeReturnMonitoring(route, 'Maintenance candidate no longer freshly verified');
        return;
      }
      if (best) {
        if (healthy && Number.isFinite(best.edge)) {
          nativeReturnThrottle = {
            id: route.id,
            channel: route.channel,
            monitors,
            monitor: best.m,
            nextAt: Date.now() + nativeReturnMaintenanceMs,
            lastSkipAt: now
          };
          bump('nativeReturnMonitorThrottles');
          routeEvent(route, 'native-monitor-throttled', {
            reason: 'Verified native alternative; healthy background playback',
            intervalMs: nativeReturnMaintenanceMs,
            qualityHeight: height(best.m.variant)
          });
        }
        if (!pinned && !optional && Date.now() < (route.returnAfter || 0)) {
          routeEvent(route, 'live-deferred', {reason: 'Verified native return cooldown; keep clean backup', monitorRole: best.m.role});
          return;
        }
        if (!optional || optionalPassRecoveryAllowed(route)) {
          const publish = offer || ((what, data) => {routeEvent(route, what, data); return true;});
          return publish(optional ? 'pass-native-ready' : pinned ? 'quality-ready' : 'live-ready', {
          monitorRole: best.m.role,
          qualityHeight: height(best.m.variant),
          currentHeight: route.nativeHeight || 0,
          candidate: nativeChoice(best.m, best.edge),
          verifiedAt: best.verifiedAt
          });
        }
      } else if (!pinned && !optional) {
        const reset = results.find(r => r?.m.role === 'reset' && !r.clean && r.m.variant.url === routeNative?.url) || results.find(r => r && !r.clean && r.m.variant.url === routeNative?.url);
        if (reset) void checkUpgrade(route, reset.x, backupText, urgent).catch (() => {});
      }
    } finally {
      parent.removeEventListener('abort', abort);
      if (generation === monitorGeneration && monitors === nativeMonitors) {
        monitorBusy = false;
        monitorController = null;
        nativeMonitorOptionalId = null;
      }
    }
  }
