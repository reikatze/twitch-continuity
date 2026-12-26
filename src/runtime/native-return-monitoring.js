  const playlistResponse = (s, r) => new Response(s, {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
  let routeBound = null,
    lastRoutedRequestAt = 0,
    routeNative = null,
    nativeMonitors = [],
    routePollAt = 0,
    monitorBusy = false,
    upgradeAt = 0;
  const nativeReturnMaintenanceMs = 30000;
  let nativeReturnThrottle = null, monitorGeneration = 0, monitorController = null, nativeMonitorOptionalId = null;

  function healthyBackgroundReturn(route) {
    if (!route || routeBound !== route.id || route.nativePinned || !route.playing || route.backgroundHeld || route.backgroundPass || backgroundPassId === route.id || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || catalogBinding?.recovering || routedProgress?.id === route.id && routedProgress.stagnant) return false;
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(p?.hidden && p.preserve && p.moving && !p.pass && !p.spent && !p.held && !p.intentionalPause);
  }

  function cancelNativeMonitorRound() {
    monitorGeneration++;
    monitorController?.abort();
    monitorController = null;
    nativeMonitorOptionalId = null;
    monitorBusy = false;
  }

  function resetNativeReturnMonitoring() {
    nativeReturnThrottle = null;
    cancelNativeMonitorRound();
    routePollAt = 0;
  }

  function resumeNativeReturnMonitoring(route, reason) {
    const previous = nativeReturnThrottle;
    if (!previous) return;
    resetNativeReturnMonitoring();
    if (previous.monitors === nativeMonitors) for (const m of nativeMonitors) {
      m.clean = 0;
      m.lastEdge = NaN;
      m.lastSeq = null;
      m.lastPoll = 0;
    }
    if (route?.id === previous.id && route.channel === previous.channel) {
      bump('nativeReturnMonitorResumes');
      routeEvent(route, 'native-monitor-resumed', {reason});
    }
  }

  function syncNativeReturnThrottle(route, urgent = false, optional = false) {
    const st = nativeReturnThrottle;
    if (!st) return;
    if (st.id !== route?.id || st.channel !== route.channel || st.monitors !== nativeMonitors) {
      resetNativeReturnMonitoring();
      return;
    }
    if (!urgent && !optional && healthyBackgroundReturn(route)) return;
    const p = freshPlaybackPolicy(route.channel, route.id);
    resumeNativeReturnMonitoring(route, urgent ? 'Routed playlist no longer advancing' : optional ? 'Foreground pass recovery' : !p ? 'Playback evidence expired' : !p.hidden ? 'Foreground restored' : 'Healthy background playback evidence lost');
  }

  function nativeDescriptor(v) {
    return v?.url && masterAvailable(v) ? {
      url: v.url,
      singleMaster: materializeMaster(v),
      resolution: v.resolution,
      codecs: v.codecs,
      fps: v.fps,
      bandwidth: v.bandwidth,
      tokenRef: v.tokenRef
    } : null;
  }

  function nativeGroup(base, list = []) {
    if (!base?.url || !masterAvailable(base)) return[];
    const group = [base, ...list.filter(b => b?.tokenRef === base.tokenRef && b.url !== base.url)].filter(b => b?.url && masterAvailable(b));
    const byHeight = new Map();
    for (const b of group.sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0) || b.bandwidth - a.bandwidth)) {
      if (!byHeight.has(height(b))) byHeight.set(height(b), b);
    }
    byHeight.set(height(base), base);
    return[...byHeight.values()].slice(0, 8).map(nativeDescriptor);
  }

  function higherVariants(base, group) {
    return group.filter(b => height(b) > height(base) && browserSupport(b) !== false).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0));
  }

  function prepareNativeMonitors(route, selected, root) {
    const groups = route.nativePinned ? [
      [
        'quality',
        {
          url: route.variant,
          singleMaster: route.master,
          resolution: route.nativeResolution,
          codecs: route.nativeCodecs,
          fps: route.nativeFps,
          bandwidth: route.nativeBandwidth,
          tokenRef: route.tokenRef
        },
        route.nativeQualityVariants || []
      ]
    ] : [['original', route.nativeOriginal, route.nativeOriginalVariants || []], ['reset', nativeDescriptor(selected), sourceGroup(selected)]];
    const seen = new Set(), out = [];
    for (const[role, base, list]of groups) {
      if (!base?.url || !masterAvailable(base)) continue;
      const group = nativeGroup(base, list);
      const alternatives = higherVariants(base, group).slice(0, route.nativePinned ? 3 : 2);
      for (const b of route.nativePinned ? alternatives : [base, ...alternatives]) {
        if (seen.has(b.url)) continue;
        seen.add(b.url);
        const variant = {...b, root};
        void ensureBrowserSupport(variant);
        out.push({
          role,
          variant,
          group,
          higher: height(b) > height(base),
          clean: 0,
          lastEdge: NaN,
          lastSeq: null,
          lastPoll: 0
        });
      }
    }
    return out;
  }

  function nativeChoice(m, e) {
    const b = m.variant;
    return{
      variant: b.url,
      master: materializeMaster(b),
      label: variantLabel(b),
      type: 'verified-native',
      tokenRef: b.tokenRef,
      nativeHeight: height(b),
      nativeResolution: b.resolution,
      nativeCodecs: b.codecs,
      nativeFps: b.fps,
      nativeBandwidth: b.bandwidth,
      nativeQualityVariants: m.group,
      renditionChoices: m.group,
      checkedEdge: Number.isFinite(e) ? e : undefined
    };
  }
