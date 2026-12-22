  let idleSearch = null;

  function cancelIdleSearch(id = null) {
    if (!idleSearch || id !== null && idleSearch.job.id !== id) return;
    const old = idleSearch;
    idleSearch = null;
    old.controller.abort();
    if (old.st) {
      old.st.epoch++;
      old.st.searchController?.abort();
      old.st.searchController = null;
      if (old.st.busy === old.task) old.st.busy = null;
    }
  }

  async function runIdleSearch(job) {
    const v = variants.get(newestVariant), st = sessions.get(newestVariant), now = Date.now();
    const finish = (result) => report({idleSearchResult: true, id: job?.id, channel: job?.channel, result});
    if (job?.routeId != null) {
      const originalRoute = activeRoute(), route = originalRoute && renditionView(originalRoute);
      if (!freshOnly || !routeState || !Number.isInteger(job.id) || !route || route.id !== job.routeId || route.channel !== job.channel || routeBound !== route.id || !route.playing || route.recovering || route.backgroundHeld || route.backgroundPass || route.stagnant || idleSearch || monitorBusy || standbyBusy === route.id || now - lastRoutedRequestAt < 7000 || now - lastRoutedRequestAt > 120000) {
        finish('Not eligible; routed player requests take priority');
        return;
      }
      const controller = new AbortController(), entry = {job, controller, st: null};
      idleSearch = entry;
      const current = () => idleSearch === entry && !controller.signal.aborted && routeState.current?.id === route.id;
      let result = 'Fresh routed request failed';
      try {
        const x = await timed(route.variant, {}, {
          channel: job.channel,
          type: 'routed-idle',
          tokenRef: route.tokenRef,
          signal: controller.signal,
          recovery: true
        });
        if (!current()) return;
        const info = inspect(x, route.variant);
        samplePlaylist('routed-idle', x, route.variant, info, {channel: job.channel, id: route.id, tokenRef: route.tokenRef, ...endpointInfo(route.variant)});
        if (cleanIndependent(x, route.variant, info) && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2)) {
          result = 'Routed source still verified; player startup stalled';
        } else if (info.hasContinuityMarkers) {
          result = 'Routed source gained Continuity markers';
        } else result = 'Routed source invalid or marker imminent; await player evidence';
      } catch {} finally {
        if (current()) {
          idleSearch = null;
          finish(result);
        }
      }
      return;
    }
    if (!freshOnly || !routeState || !job || !Number.isInteger(job.id) || backgroundSuppressNative(job.channel) || activeRoute() || idleSearch || !v || !st || v.root.channel !== job.channel || roots.get(job.channel) !== v.root || now - (st.lastNativeAt ?? 0) < 7000 || now - (st.lastNativeAt ?? 0) > 120000 || st.busy || st.using || st.losses >= maxLosses || now < st.coolUntil || now < st.next) {
      finish('Not eligible; normal requests or search take priority');
      return;
    }
    const controller = new AbortController(), epoch = st.epoch, entry = {job, st, controller, task: null};
    idleSearch = entry;
    const current = () => idleSearch === entry && !controller.signal.aborted && st.epoch === epoch && !activeRoute() && variants.get(newestVariant) === v && roots.get(job.channel) === v.root;
    entry.task = (async() => {
      let result = 'No verified replacement';
      try {
        const x = await timed(v.url, {}, {
          channel: job.channel,
          type: 'native-idle',
          tokenRef: v.tokenRef,
          signal: controller.signal,
          recovery: true
        });
        if (!current()) return;
        const info = inspect(x, v.url);
        samplePlaylist('native-idle', x, v.url, info, {channel: job.channel, tokenRef: v.tokenRef, ...endpointInfo(v.url)});
        if (cleanIndependent(x, v.url, info) && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2)) {
          const e = edge(x, v.url, info), h = playlistHeader(x, info), sn = h.hasSeq ? h.seq : null, old = st.idleNative;
          const forward = old?.url === v.url && Date.now() - old.at <= 20000 && (Number.isFinite(e) && Number.isFinite(old.e) ? e > old.e : Number.isFinite(sn) && Number.isFinite(old.sn) && sn > old.sn);
          st.idleNative = {url: v.url, e, sn, at: Date.now()};
          if (forward && masterAvailable(v)) await ensureBrowserSupport(v);
          if (forward && masterAvailable(v) && browserSupport(v) === true && current()) {
            const candidate = nativeChoice({variant: v, group: nativeGroup(v, v.root.nativeCandidates || [])}, e);
            report({
              routeCandidate: true,
              idleSearchId: job.id,
              channel: job.channel,
              ...candidate,
              nativePinned: true,
              nativeUrl: v.url,
              candidateHeight: height(v),
              candidateFps: Number(v.fps) || 0,
              verifiedAt: Date.now(),
              verifiedEdge: Number.isFinite(e) ? e : null,
              verifiedSeq: sn,
              \u0070\u0072\u0065Roll: false,
              standbys: []
            });
            result = 'Verified advancing native candidate';
          } else result = 'Clean native observed; awaiting advancing verification';
        } else if (info.hasContinuityMarkers) {
          st.idleNative = null;
          if (await discover(v, x, st, job)) result = 'Verified backup candidate';
        } else {
          st.idleNative = null;
          result = 'Native playlist invalid or marker imminent';
        }
      } catch {
        result = 'Fresh native request failed';
      } finally {
        if (current()) {
          idleSearch = null;
          if (st.busy === entry.task) st.busy = null;
          finish(result);
        }
      }
    })();
    st.busy = entry.task;
    return entry.task;
  }
  if (routeState) {
    routeState.runIdleSearch = runIdleSearch;
    routeState.cancelIdleSearch = cancelIdleSearch;
  }
