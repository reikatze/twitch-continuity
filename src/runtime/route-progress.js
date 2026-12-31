  const routeWork = new Map();

  function cancelObsoleteRouteWork() {
    const id = routeState?.current?.id ?? null;
    if (reserveTrack && reserveTrack.routeId !== id) reserveTrack = null;
    if (id !== lastPlaybackRouteId) {
      lastCleanNative = null;
      lastPlaybackRouteId = id;
    }
    if (idleSearch && (idleSearch.job.routeId ?? null) !== id) cancelIdleSearch();
    for (const[old, controller]of routeWork) if (old !== id) {
      routeWork.delete(old);
      controller.abort();
    }
  }

  function routeSignal(route) {
    cancelObsoleteRouteWork();
    if (routeState?.current?.id !== route.id) {
      const controller = new AbortController();
      controller.abort();
      return controller.signal;
    }
    if (!routeWork.has(route.id)) routeWork.set(route.id, new AbortController());
    return routeWork.get(route.id).signal;
  }
  if (routeState) routeState.cancelObsolete = cancelObsoleteRouteWork;

  function activeRoute() {
    if (routeWork.size) cancelObsoleteRouteWork();
    return routeState?.current || null;
  }
  let fullRouteHeartbeat = null;

  function routeEvent(route, what, extra = {}) {
    const now = Date.now();
    let steady = false;
    if (what === 'playing') {
      bump('routeHeartbeatChecks');
      if (Object.keys(extra).length !== 0 || logState?.mode !== 'adaptive' || logState.paused) bump('routeHeartbeatDetailRequired'); else if (!route.playing || !route.playbackConfirmed) bump('routeHeartbeatUnconfirmed'); else if (route.recovering || route.stagnant || route.backgroundHeld || route.backgroundPass || route.qualitySwitch || route.qualityRestoring || route.staleSwitch || catalogBinding?.recovering) bump('routeHeartbeatTransition'); else if (logState.channel !== route.channel || logState.routeId !== route.id || !(logState.steady || healthyOptionalBackup(route))) bump('routeHeartbeatPolicyNotReady'); else {
        steady = true;
        bump('routeHeartbeatEligible');
      }
    }
    if (steady && fullRouteHeartbeat?.id === route.id && fullRouteHeartbeat.variant === route.variant && fullRouteHeartbeat.label === route.label && fullRouteHeartbeat.tokenRef === route.tokenRef && now >= fullRouteHeartbeat.at && now - fullRouteHeartbeat.at < 15000) {
      if (now >= fullRouteHeartbeat.lastSentAt && now - fullRouteHeartbeat.lastSentAt < 3000) {
        bump('routeHeartbeatsSkipped');
        return;
      }
      fullRouteHeartbeat.lastSentAt = now;
      bump('compactRouteHeartbeats');
      report({
        routeEvent: 'playing',
        channel: route.channel,
        id: route.id,
        label: route.label,
        compactHeartbeat: true
      });
      return;
    }
    fullRouteHeartbeat = steady ? {
      id: route.id,
      variant: route.variant,
      label: route.label,
      tokenRef: route.tokenRef,
      at: now,
      lastSentAt: now
    } : null;
    report({
      routeEvent: what,
      channel: route.channel,
      id: route.id,
      type: route.type,
      label: route.label,
      tokenRef: route.tokenRef,
      ...endpointInfo(extra.candidate?.variant || route.variant),
      ...extra
    });
  }
  const edge = (s, url, info = null) => {
    if (info) bump('playlistReuse');
    const z = (info || inspect(s, url)).segments.at(-1);
    return Number.isFinite(z?.start) ? z.start + z.duration * 1000 : NaN;
  };
  let routedProgress = null;

  function observeRoutedProgress(route, text, info, now = Date.now()) {
    const e = edge(text, route.variant, info), header = playlistHeader(text, info), sn = header.hasSeq ? header.seq : null;
    let st = routedProgress;
    if (!st || st.id !== route.id || now < st.advancedAt) {
      st?.probeController?.abort();
      st = routedProgress = {
        id: route.id,
        edge: e,
        seq: sn,
        advancedAt: now,
        repeats: 0,
        stagnant: false,
        lastNotice: -Infinity,
        lastProbe: -Infinity,
        probeController: null
      };
      return st;
    }
    const dated = Number.isFinite(e) && Number.isFinite(st.edge), sequenced = sn !== null && st.seq !== null;
    const advanced = dated ? e > st.edge : sequenced && sn > st.seq;
    if (advanced) {
      st.probeController?.abort();
      st.probeController = null;
      if (st.stagnant) {
        bump('playlistStagnationsRecovered');
        routeEvent(route, 'playlist-resumed', {seq: sn, elapsed: now - st.advancedAt, reason: 'Media edge advancing again'});
      }
      st.edge = e;
      st.seq = sn;
      st.advancedAt = now;
      st.repeats = 0;
      st.stagnant = false;
      return st;
    }
    if (!dated && !sequenced) {
      if (!st.stagnant) {
        st.edge = e;
        st.seq = sn;
        st.advancedAt = now;
        st.repeats = 0;
      }
      return st;
    }
    st.repeats++;
    const segmentSeconds = info.segments.at(-1)?.duration || 2;
    const threshold = Math.max(6000, Math.min(12000, segmentSeconds * 3000));
    if (st.repeats >= 2 && now - st.advancedAt >= threshold) {
      const first = !st.stagnant;
      st.stagnant = true;
      if (first) bump('playlistStagnations');
      if (first || now - st.lastNotice >= 4000) {
        st.lastNotice = now;
        routeEvent(route, 'playlist-stagnant', {
          seq: sn,
          lastPdt: st.edge,
          elapsed: now - st.advancedAt,
          playlistAgeSeconds: Number.isFinite(e) ? Math.max(0, (now - e) / 1000) : undefined,
          reason: 'Clean playlist edge is not advancing'
        });
      }
    }
    return st;
  }

  async function recoverStagnantNative(route, st) {
    const now = Date.now();
    if (!route.nativePinned || !route.playing || route.recovering || route.qualitySwitch || route.staleSwitch || !st.stagnant || !Number.isFinite(st.edge) || st.probeController || now - st.lastProbe < 12000 || now < (route.staleRecoveryAfter || 0)) return;
    const base = {
      url: route.variant,
      singleMaster: route.master,
      resolution: route.nativeResolution,
      codecs: route.nativeCodecs,
      fps: route.nativeFps,
      bandwidth: route.nativeBandwidth,
      tokenRef: route.tokenRef
    };
    const group = nativeGroup(base, route.nativeQualityVariants || []);
    const choices = group.filter(b => b.url !== route.variant && b.tokenRef === route.tokenRef && height(b) < height(base) && lowerCompatible(base, b)).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0)).slice(0, 3);
    st.lastProbe = now;
    if (!choices.length) return;
    const controller = new AbortController(), parent = routeSignal(route), signal = controller.signal, baseline = st.edge;
    st.probeController = controller;
    const cancel = () => controller.abort();
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const current = () => !signal.aborted && activeRoute()?.id === route.id && routedProgress === st && st.stagnant && st.edge === baseline;
    bump('stagnationSearches');
    routeEvent(route, 'stagnation-checking', {count: choices.length, reason: 'Checking lower same-session renditions'});
    try {
      async function poll(b) {
        const x = await timed(b.url, {}, {
          type: 'native',
          channel: route.channel,
          tokenRef: b.tokenRef,
          signal,
          recovery: true
        });
        const info = inspect(x, b.url), e = edge(x, b.url, info);
        if (!cleanIndependent(x, b.url, info) || !Number.isFinite(e) || Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) return null;
        return e;
      }
      async function probe(b) {
        try {
          await ensureBrowserSupport(b);
          if (!current() || browserSupport(b) !== true) return null;
          const first = await poll(b);
          if (first === null || !current()) return null;
          await new Promise(resolve => {
            let timer;
            const done = () => {
              clearTimeout(timer);
              signal.removeEventListener('abort', done);
              resolve();
            };
            timer = setTimeout(done, 2100);
            signal.addEventListener('abort', done, {once: true});
            if (signal.aborted) done();
          });
          if (!current()) return null;
          const second = await poll(b);
          if (!current() || second === null || second <= first || second < baseline + 2000) return null;
          return nativeChoice({variant: b, group}, second);
        } catch {
          return null;
        }
      }
      const ready = [];
      const result = await raceBudget(Promise.all(choices.map(async b => {
        const candidate = await probe(b);
        if (candidate && current()) ready.push(candidate);
        return candidate;
      })), 4500);
      if (!current()) return;
      const newest = Math.max(...ready.map(b => b.checkedEdge));
      const best = ready.filter(b => b.checkedEdge >= newest - 2000).sort((a, b) => b.nativeHeight - a.nativeHeight || b.checkedEdge - a.checkedEdge)[0];
      if (best) {
        bump('stagnationAlternativesVerified');
        routeEvent(route, 'stagnation-ready', {
          candidate: best,
          qualityHeight: best.nativeHeight,
          currentHeight: route.nativeHeight,
          reason: 'Verified advancing lower rendition',
          lastPdt: baseline
        });
      } else routeEvent(route, 'stagnation-exhausted', {reason: result?.timedOut ? 'Verification deadline expired' : 'No advancing compatible rendition'});
    } finally {
      parent.removeEventListener('abort', cancel);
      controller.abort();
      if (st.probeController === controller) st.probeController = null;
    }
  }

  function healthyOptionalBackup(route) {
    if (!route || routeBound !== route.id || route.nativePinned || !route.playing || !route.playbackConfirmed || route.backgroundHeld || route.backgroundPass || backgroundPassId === route.id || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || catalogBinding?.recovering || routedProgress?.id === route.id && routedProgress.stagnant) return false;
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(p?.moving && !p.pass && !p.spent && !p.held && !p.intentionalPause);
  }

