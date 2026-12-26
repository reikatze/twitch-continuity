  scope.fetch = function(input, init) {
    let requested = null;
    try {
      requested = new URL(typeof input === 'string' ? input : input.url || String(input), scope.location.href);
    } catch {}
    // Only the initial HTTP(S) request destination determines eligibility.
    // Pass other requests straight to native fetch, including its original promise.
    if (!isTwitchHost(requested) || !/^(?:https?):$/.test(requested.protocol)) return native(input, init);
    return scopedFetch(input, init, requested);
  };
  async function scopedFetch(input, init, requested) {
    const requestTimeline = quietTimeline;
    let graphqlResponse = null;
    if (requested?.origin === 'https://gql.twitch.tv' && requested.pathname === '/gql' && !markedSegments.has(requested.href) && !deniedSegments.has(requested.href) && !requestTimeline?.entries.has(requested.href)) {
      const began = Date.now();
      try {
        graphqlResponse = await native(input, init);
      } catch (error) {
        auxiliaryFetchFailure('player-graphql', error, began, requested);
        throw error;
      }
      if (!graphqlResponse.redirected && (!graphqlResponse.url || graphqlResponse.url === requested.href) && !playbackMime(graphqlResponse)) {
        bump('graphqlFetchFastPaths');
        return graphqlResponse;
      }
    }
    let requestedBinding = null, requestedRendition = null, requestOrder = 0, mismatchedCatalogRequest = false;
    if (requested) {
      const current = routeState?.current;
      if (current && routeBound === current.id && /\.m3u8$/i.test(requested.pathname)) {
        requestedRendition = mediaEntry(current, requested.href);
        if (requestedRendition) {
          requestedBinding = catalogBinding;
          requestOrder = ++mediaSerial;
        } else if (catalogBinding?.id === current.id && catalogBinding.entries.size > 1 && catalogBinding.paths.has(key(requested.href))) {
          requestedBinding = catalogBinding;
          mismatchedCatalogRequest = true;
        }
      }
      if (current && routeBound === current.id && (requestedRendition || (!catalogBinding || catalogBinding.entries.size <= 1) && key(requested.href) === key(current.variant))) {
        lastRoutedRequestAt = Date.now();
        if (idleSearch?.job.routeId === current.id) cancelIdleSearch();
      }
      if (idleSearch && variants.get(key(requested.href))?.root.channel === idleSearch.job.channel) cancelIdleSearch();
    }
    if (blockContinuityEndpoint) {
      if (requested && /^(?:https?):$/.test(requested.protocol) && requested.hostname.toLowerCase() === '\x65\x64\x67\x65\x2e\x61\x64\x73\x2e\x74\x77\x69\x74\x63\x68\x2e\x74\x76') {
        report({continuityEndpointBlocked: 1});
        return new Response(null, {status: 200, statusText: 'OK'});
      }
    }
    if (strict) {
      try {
        const address = requested?.href;
        const stamp = deniedSegments.get(address);
        if (stamp && Date.now() - stamp < 90000) {
          report({strictDenied: 1});
          return new Response(null, {status: 410, statusText: 'Marked segment blocked'});
        }
        if (stamp) deniedSegments.delete(address);
      } catch {}
    }
    const twitch = isTwitchHost(requested);
    const path = twitch ? requested.pathname : '';
    const isPlaylist = twitch && /\.m3u8$/i.test(path), mediaRequest = twitch && /\.(?:ts|m4s|mp4|aac|m4a|cmfv|cmfa)$/i.test(path);
    const markTime = twitch ? markedSegments.get(requested.href) : null;
    const markedRequest = !!markTime && Date.now() - markTime < 180000;
    const requestStarted = Date.now();
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    const quietMediaRequest = graphqlResponse ? null : quietRequest(requested?.href, markedRequest, mediaRequest, method);
    let r,
      playbackTracked = isPlaylist || mediaRequest || markedRequest || twitch && playbackPath(path),
      playbackSize = null,
      playbackEstimated = false;
    try {
      r = graphqlResponse ?? await native(input, init);
    } catch (e) {
      quietDelivery(quietMediaRequest, false);
      if (playbackTracked) traffic('playback', null);
      if (isPlaylist) requestDiagnostic('player-playlist', e?.name === 'AbortError' ? 'Aborted' : 'Network error', requestStarted, requested?.href);
      else if (!markedRequest && !mediaRequest) auxiliaryFetchFailure(playbackTracked ? 'player-media-other' : 'player-auxiliary', e, requestStarted, requested);
      if (markedRequest || mediaRequest) report({
        segmentDelivery: true,
        kind: markedRequest ? 'marked-continuity' : 'media-failure',
        result: e?.name === 'AbortError' ? 'Aborted' : 'Network error',
        ms: Date.now() - requestStarted,
        ...endpointInfo(requested.href)
      });
      throw e;
    }
    if (r.ok && method !== 'HEAD' && method !== 'OPTIONS' && quietTimeline && !quietTimeline.invalid && quietTimeline.id === routeState?.current?.id) {
      const mime = (r.headers?.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const media = mediaRequest || markedRequest || ((twitch || (() => {
        try {
          return isTwitchHost(new URL(r.url));
        } catch {
          return false;
        }
      })()) && /^(?:audio|video)\//.test(mime));
      if (media && requestTimeline !== quietTimeline) invalidateQuietTimeline(quietTimeline, 'Unmapped media request: in-flight prior playback generation'); else if (media && !quietMediaRequest) invalidateQuietTimeline(quietTimeline, quietTimeline.entries.has(requested?.href) ? 'Unmapped media request: requested before timeline mapping' : unmappedMediaReason(quietTimeline, requested?.href));
    }
    quietDelivery(quietMediaRequest, r.ok);
    if (markedRequest || mediaRequest && !r.ok) report({
      segmentDelivery: true,
      kind: markedRequest ? 'marked-continuity' : 'media-failure',
      result: 'HTTP ' + r.status,
      ms: Date.now() - requestStarted,
      ...endpointInfo(requested.href)
    });
    if (isPlaylist) requestDiagnostic('player-playlist', 'HTTP ' + r.status, requestStarted, requested.href);
    try {
      const responseUrl = r.url, redirected = !!responseUrl && responseUrl !== requested?.href;
      const u = redirected ? new URL(responseUrl, scope.location.href) : requested;
      const responseTwitch = redirected ? isTwitchHost(u) : twitch;
      const responsePlaylist = redirected ? responseTwitch && /\.m3u8$/i.test(u.pathname) : isPlaylist;
      if (!playbackTracked && !responseTwitch) {
        bump('ordinaryFetchFastPaths');
        return r;
      }
      playbackTracked = playbackTracked || responseTwitch && (redirected && playbackPath(u.pathname) || playbackMime(r));
      if (playbackTracked) {
        playbackSize = declaredBodySize(r, method);
      }
      if (!r.ok || !responsePlaylist) return r;
      const s = await r.clone().text();
      if (playbackTracked && playbackSize === null) {
        playbackSize = utf8Bytes(s);
        playbackEstimated = true;
      }
      if (!s.startsWith('#EXTM3U')) return r;
      if (master(s)) {
        const channel = (u.pathname.match(/\/channel\/hls\/([^/]+)\.m3u8/i) || [])[1];
        if (channel) {
          cancelIdleSearch();
          const{list, plan} = readMaster(s, u.href, !!routeState), root = register(channel, u.href, list, s, requested?.href, plan);
          const route = activeRoute();
          if (route && route.channel === channel.toLowerCase()) {
            if (catalogBinding?.id === route.id && catalogBinding.recovering && !route.backgroundHeld) return new Response(null, {status: 409, statusText: 'Rendition recovery in progress'});
            const preferred = Math.max(route.nativeHeight || 0, root.highestObservedHeight || 0);
            const targetList = list.filter(masterAvailable);
            const selected = (targetList.length ? targetList : list).slice().sort((a, b) => Math.abs(height(a) - preferred) - Math.abs(height(b) - preferred))[0];
            if (selected) void ensureBrowserSupport(selected);
            routeNative = selected ? {...selected, root} : {url: route.nativeUrl};
            resetNativeReturnMonitoring();
            routeBound = route.id;
            backgroundPassId = null;
            nativePassChannel = null;
            catalogBinding = null;
            routedProgress?.probeController?.abort();
            routedProgress = null;
            lastRoutedRequestAt = 0;
            nativeMonitors = prepareNativeMonitors(route, selected, root);
            upgradeAt = Date.now();
            try {
              const x = await timed(route.variant, {}, {type: route.type, channel: route.channel, tokenRef: route.tokenRef});
              const freshEdge = route.qualitySwitch || route.qualityRestoring || route.staleSwitch || route.catalogFallback || route.directBackup || route.passNativeRecovery ? edge(x, route.variant) : NaN;
              const imminent = route.staleSwitch || route.qualitySwitch || route.qualityRestoring || route.catalogFallback || route.directBackup || route.passNativeRecovery ? inspect(x, route.variant).upcomingSeconds : undefined;
              const staleVerified = !route.staleSwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge && freshEdge >= route.staleBaselineEdge + 2000 && !(Number.isFinite(imminent) && imminent <= 2);
              const queuedVerified = !(route.cooldownReverified || route.idleSearchId) || !!cooldownWindow(route, x).candidate;
              const catalogFallbackVerified = !(route.catalogFallback || route.directBackup || route.passNativeRecovery) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000 && !(Number.isFinite(imminent) && imminent <= 3) && (!(route.directBackup || route.passNativeRecovery) || Math.abs(Date.now() - freshEdge) <= 12000);
              if (activeRoute()?.id === route.id && cleanIndependent(x, route.variant) && staleVerified && queuedVerified && catalogFallbackVerified && (!route.qualitySwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000) && (!(route.qualitySwitch || route.qualityRestoring) || !(Number.isFinite(imminent) && imminent <= 2)) && (!route.qualityRestoring || !Number.isFinite(route.checkedEdge) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000)) {
                const catalog = await verifiedCatalog(route, x);
                if (activeRoute()?.id !== route.id || routeBound !== route.id) return r;
                bindCatalog(route, catalog);
                routeEvent(route, 'master-routed');
                return playlistResponse(catalog.master, r);
              }
            } catch {}
            routeEvent(route, 'failed', {reason: 'Backup no longer verified at reset'});
          }
          for (const v of list) ensureBrowserSupport(v);
          warm(root);
          report('Master detected; warming backups');
        }
        return r;
      }
      const anchorRoute = activeRoute();
      if (requestedBinding && (requestedBinding !== catalogBinding || anchorRoute?.id !== requestedBinding.id)) return r;
      const member = requestedBinding ? requestedRendition : anchorRoute && routeBound === anchorRoute.id ? mediaEntry(anchorRoute, u.href) : null;
      if (mismatchedCatalogRequest && anchorRoute && requestedBinding === catalogBinding) {
        resumeNativeReturnMonitoring(anchorRoute, 'Rendition session mismatch');
        invalidateQuietTimeline(quietTimeline, 'Rendition session mismatch');
        const bad = [...catalogBinding.entries.values()].find(d => key(d.url) === key(requested.href));
        if (!anchorRoute.backgroundHeld) await recoverCatalogRendition(anchorRoute, catalogBinding, bad, 'Routed rendition request no longer matches verified session');
        return new Response(null, {status: 409, statusText: 'Unverified rendition session'});
      }
      if (anchorRoute && routeBound === anchorRoute.id && (member || (!catalogBinding || catalogBinding.entries.size <= 1) && key(u.href) === key(anchorRoute.variant))) {
        const route = renditionView(anchorRoute, member), info = inspect(s, u.href);
        tally(info);
        samplePlaylist(route.nativePinned ? 'verified-native' : 'independent', s, u.href, info, {
          channel: route.channel,
          id: route.id,
          label: route.label,
          type: route.type,
          tokenRef: route.tokenRef
        });
        const bg = backgroundEvidence(route.channel, route.id);
        if (route.backgroundHeld && catalogBinding?.id === route.id) catalogBinding.recovering = false;
        if (canPreserveMarked(anchorRoute, s, info)) {
          if (beginBackgroundPass(route, member, requestOrder, info)) {
            observeQuietPlaylist(route, s, info, u.href);
            probeAfterPiP(anchorRoute, member, info, edge(s, u.href, info), s);
          }
          return r;
        }
        if (catalogBinding?.id === route.id && catalogBinding.recovering) return new Response(null, {status: 409, statusText: 'Rendition recovery in progress'});
        if (standbyBusy === route.id && !standbyOptional || route.recovering) return r;
        if (cleanIndependent(s, u.href, info) && !(catalogBinding?.entries.size > 1 && Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 && !passEvidence(anchorRoute) && !route.backgroundHeld)) {
          if (!member || !requestOrder || catalogBinding?.serial <= requestOrder) endBackgroundPass(route);
          if (member && catalogBinding?.id === route.id) {
            const order = requestOrder || ++mediaSerial;
            if (order < catalogBinding.serial) return r;
            if (catalogBinding.entries.size > 1 && !catalogTransitionAligned(catalogBinding.last, member, s, info, Date.now())) {
              resumeNativeReturnMonitoring(route, 'Rendition alignment uncertain');
              invalidateQuietTimeline(quietTimeline, 'Rendition alignment uncertain');
              if (!anchorRoute.backgroundHeld) await recoverCatalogRendition(anchorRoute, catalogBinding, member, 'Routed rendition timeline no longer aligned');
              return new Response(null, {status: 409, statusText: 'Unverified rendition timeline'});
            }
            catalogBinding.serial = order;
            catalogBinding.last = {d: member, text: s, info, at: Date.now()};
            if (catalogBinding.active?.url !== member.url) {
              const previous = catalogBinding.active;
              catalogBinding.active = member;
              if (previous) {
                resumeNativeReturnMonitoring(route, 'Player requested a different rendition');
                routedProgress?.probeController?.abort();
                routedProgress = null;
                routeEvent(route, 'rendition-requested', {
                  qualityHeight: height(member),
                  currentHeight: height(previous),
                  fps: Number(member.fps) || 0,
                  reason: 'Player requested a different verified rendition'
                });
              } else routeEvent(route, 'rendition-requested', {qualityHeight: height(member), fps: Number(member.fps) || 0, reason: 'First requested verified rendition'});
            }
          }
          observeQuietPlaylist(route, s, info, u.href);
          if (route.nativePinned) clearRetry(roots.get(route.channel));
          prepareUpcoming({
            root: roots.get(route.channel),
            tokenRef: route.tokenRef,
            kind: route.nativePinned ? 'verified-native' : 'independent'
          }, info);
          const progress = observeRoutedProgress(route, s, info);
          if (progress.stagnant) {
            if (route.nativePinned && !route.backgroundHeld) void recoverStagnantNative(route, progress).catch (() => {}); else void checkNative(route, s, false, true);
          } else {
            routeEvent(route, 'playing');
            void checkNative(route, s);
          }
        } else {
          resumeNativeReturnMonitoring(route, 'Routed media no longer verified');
          if (quietTimeline?.id === route.id) invalidateQuietTimeline(quietTimeline, 'Routed media no longer verified');
          recordRoutedLoss(route, info);
          if (route.backgroundHeld && bg) {
            return new Response(null, {status: 409, statusText: 'Awaiting verified rendition'});
          }
          if (catalogBinding?.id === route.id && catalogBinding.entries.size > 1) {
            await recoverCatalogRendition(anchorRoute, catalogBinding, member, info.hasContinuityMarkers ? 'Exposed rendition gained Continuity markers' : 'Exposed rendition no longer verified', info);
            return new Response(null, {status: 409, statusText: 'Unverified rendition'});
          }
          if (routedProgress?.id === route.id) {
            routedProgress.probeController?.abort();
            routedProgress = null;
          }
          if (!route.nativePinned && info.hasContinuityMarkers) {
            if (await recoverStandby(route, info)) return r;
          }
          routeEvent(route, 'failed', {
            reason: info.hasContinuityMarkers ? (route.nativePinned ? 'Verified native gained Continuity markers' : 'Backup gained Continuity markers') : Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 ? 'Routed rendition marker imminent' : 'Routed playlist became invalid',
            \u0070\u0072\u0065Roll: info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined,
            roll: info.roll
          });
        }
        return r;
      }
      const v = variants.get(key(u.href));
      if (!v) {
        const info = inspect(s, u.href);
        samplePlaylist('unmapped', s, u.href, info);
        if (info.hasContinuityMarkers) report('Continuity event detected; variant unknown');
        return r;
      }
      cancelIdleSearch();
      const k = key(u.href);
      v.lastSeen = v.root.lastSeen = Date.now();
      newestRoot = v.root;
      newestVariant = k;
      let st = sessions.get(k);
      if (!st) {
        st = {
          last: 0,
          next: 0,
          backup: null,
          cached: null,
          busy: null,
          attempts: 0,
          seen: false,
          epoch: 0,
          using: false,
          active: null,
          losses: 0,
          coolUntil: 0,
          avoid: new Map(),
          failure: ''
        };
        sessions.set(k, st);
      }
      st.lastNativeAt = Date.now();
      st.idleNative = null;
      cachePeaks();
      pruneCaches();
      const first = !st.seen;
      st.seen = true;
      v.root.highestObservedHeight = Math.max(v.root.highestObservedHeight || 0, height(v));
      const inspection = inspect(s, u.href);
      tally(inspection);
      rememberActualMedia(inspection, null, v.root.channel, u.href);
      samplePlaylist('native', s, u.href, inspection, {channel: v.root.channel, label: variantLabel(v), tokenRef: v.tokenRef});
      prepareUpcoming(v, inspection);
      if (strict) for (const segment of inspection.segments) if (segment.url && !segment.marked) deniedSegments.delete(segment.url);
      if (!inspection.hasContinuityMarkers) {
        if (nativePassChannel === v.root.channel) nativePassChannel = null;
        if (routeState?.recoverySearch?.channel === v.root.channel) {
          lossSearchBurst = {id: routeState.recoverySearch.id, count: 3};
        }
        if (!activeRoute()) clearRetry(v.root);
        st.epoch++;
        st.searchController?.abort();
        st.searchController = null;
        st.backup = null;
        st.cached = null;
        st.last = seq(s, inspection);
        st.next = 0;
        st.attempts = 0;
        st.secondaryFailures = 0;
        st.markedFullStreak = 0;
        st.forceFull = false;
        st.markerShape = null;
        st.lastFullAt = -Infinity;
        st.using = false;
        st.active = null;
        st.losses = 0;
        st.coolUntil = 0;
        st.avoid.clear();
        st.failure = '';
        st.busy = null;
        nativePlaybackReport({status: 'Native playback', channel: v.root.channel, playback: 'clean', nativeHeight: height(v)}, v.url);
        return r;
      }
      function nativeContinuity(message, reason = '', backgroundPass = nativePassChannel === v.root.channel) {
        st.last = Math.max(st.last, seq(s, inspection));
        if (st.using) {
          st.losses++;
          if (st.active) {
            st.avoid.set(variantId(st.active), Date.now() + failedVariantCooldown);
            const lossReason = 'Backup lost: ' + (reason || st.failure || 'No aligned playlist');
            diagnose(st.active.type, lossReason);
            report({probeResult: true, type: st.active.type, label: variantLabel(st.active), outcome: lossReason});
          }
          st.epoch++;
          st.searchController?.abort();
          st.searchController = null;
          st.busy = null;
          st.backup = null;
          st.cached = null;
          st.active = null;
          st.using = false;
          st.coolUntil = Date.now() + retryCooldown;
          st.next = st.coolUntil;
          st.failure = '';
          report({backupLoss: 1});
          message = st.losses >= maxLosses ? 'Quiet fallback: retry limit reached' : 'Backup lost; retry after 4s cooldown';
        }
        const gapped = strict ? gapPlaylist(inspection, u.href) : null;
        nativePlaybackReport({
          status: gapped ? 'Strict mode: marked segments skipped' : message,
          channel: v.root.channel,
          playback: 'native-continuity',
          backgroundPass,
          \u0070\u0072\u0065Roll: inspection.roll ? inspection.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : first
        });
        if (gapped) return new Response(gapped, {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
        return r;
      }
      if (backgroundSuppressNative(v.root.channel)) {
        if (st.busy) {
          st.epoch++;
          st.searchController?.abort();
          st.searchController = null;
          st.busy = null;
        }
        const p = freshPlaybackPolicy(v.root.channel, null), carry = !strict && !!(p && (p.preserve || p.pip && (p.pass || nativePassChannel === v.root.channel) && (p.moving || p.intentionalPause)));
        if (carry) nativePassChannel = v.root.channel;
        return nativeContinuity('Retaining current native player', '', carry);
      }
      if (nativePassChannel === v.root.channel) {
        const p = freshPlaybackPolicy(v.root.channel, null);
        if (!p || !p.moving && !p.intentionalPause) nativePassChannel = null; else if (p.intentionalPause) return nativeContinuity('Viewer paused; retaining current native player', '', true);
      }
      if (routeState?.recoverySearch?.channel === v.root.channel && Date.now() < (routeState.recoverySearch.queuedUntil || 0)) return nativeContinuity('Verified candidate retained; awaiting fresh verification');
      if (st.losses >= maxLosses) return nativeContinuity('Quiet fallback: retry limit reached');
      if (Date.now() < st.coolUntil) return nativeContinuity('Backup retry in ' + Math.ceil((st.coolUntil - Date.now()) / 1000) + 's');
      if (st.coolUntil) {
        st.coolUntil = 0;
        st.next = 0;
        st.failure = '';
        warm(v.root, true);
        report({retrySearch: 1});
      }
      stateDiagnostic({sourceCodec: true, channel: v.root.channel, label: variantLabel(v)}, v.root.channel);
      const searchStatus = (inspection.roll || (first ? '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : 'Continuity event')) + ' detected; checking backups';
      if (!st.using) nativePlaybackReport({
        status: searchStatus,
        channel: v.root.channel,
        playback: 'native-continuity',
        \u0070\u0072\u0065Roll: inspection.roll ? inspection.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : first
      }); else report(searchStatus);
      if (!st.busy) {
        const epoch = st.epoch;
        const task = discover(v, s, st).then(result => {
          if (result && st.epoch === epoch) {
            if (result.x) {
              st.backup = result.v;
              st.cached = {...result, at: Date.now()};
            }
            return result;
          }
          return null;
        }).catch (() => null);
        st.busy = task;
        task.finally(() => {
          if (st.busy === task) st.busy = null;
        });
      }
      const requestEpoch = st.epoch;
      const cached = st.cached;
      const result = cached && !cached.used && Date.now() - cached.at < 2000 && valid(cached.x, s, st.last) ? cached : await raceBudget(st.busy, first ? startupBudget : st.using ? 1950 : normalBudget);
      if (st.epoch !== requestEpoch) return r;
      const aligned = result?.x ? alignment(result.x, s, st.last) : null;
      if (!freshOnly && aligned?.text) {
        const replacement = new Response(normalize(aligned.text, result.v.url), {status: r.status, headers: {'Content-Type': 'application/vnd.apple.mpegurl'}});
        const reacquired = !st.using && st.losses > 0;
        st.last = seq(aligned.text);
        st.using = true;
        st.backup = result.v;
        st.active = result.v;
        if (reacquired) report({backupReacquired: 1});
        if (st.cached?.x === result.x) st.cached.used = true;
        if (aligned.mode === 'overlap') report({overlapReplacement: 1});
        nativePlaybackReport({
          playback: 'backup',
          status: result.v.lower ? 'Quality fallback active: ' + result.v.resolution : 'Compatible backup active',
          channel: v.root.channel,
          replaced: true,
          \u0070\u0072\u0065Roll: first
        });
        return replacement;
      }
      return nativeContinuity(result?.routeCandidateFound ? 'Verified backup candidate found; evaluating switch' : result?.timedOut ? 'Backup search still in progress; quiet fallback' : 'No verified backup; native Continuity fallback', result?.timedOut ? 'Playlist fetch exceeded wait budget' : st.failure || 'Timeline or marker check failed');
    } catch {
      report({engineError: true, kind: 'playlist-processing'});
      return r;
    } finally {
      if (playbackTracked) traffic('playback', playbackSize, playbackEstimated);
    }
  }
