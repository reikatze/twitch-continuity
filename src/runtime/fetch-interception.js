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
    const path = requested.pathname;
    const earlyChannel = requested.hostname === 'usher.ttvnw.net' && path.match(/^\/api\/(?:v2\/)?channel\/hls\/([a-z0-9_]{1,25})\.m3u8$/i)?.[1]?.toLowerCase();
    let reserveOpening = null;
    if (earlyChannel && (!routeState?.expectedChannel || routeState.expectedChannel === earlyChannel) && String(init?.method || input?.method || 'GET').toUpperCase() === 'GET') {
      reserveTrack = null;
      reservePollSerial++;
      if (reserveConfig()) reserveOpening = startReserves(earlyChannel, requested.href);
      else prepareChannel(earlyChannel, requested.href);
    }
    const reserveSerial = /\.m3u8$/i.test(path) && (requestedRendition || variants.has(key(requested.href))) ? ++reservePollSerial : reservePollSerial;
    const isPlaylist = /\.m3u8$/i.test(path), mediaRequest = /\.(?:ts|m4s|mp4|aac|m4a|cmfv|cmfa)$/i.test(path);
    const markTime = markedSegments.get(requested.href);
    const markedRequest = !!markTime && Date.now() - markTime < 180000;
    const requestStarted = Date.now();
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    const quietMediaRequest = graphqlResponse ? null : quietRequest(requested?.href, markedRequest, mediaRequest, method);
    let r,
      playbackTracked = isPlaylist || mediaRequest || markedRequest || playbackPath(path),
      playbackSize = null,
      playbackEstimated = false;
    try {
      r = graphqlResponse ?? await native(input, init);
    } catch (e) {
      quietDelivery(quietMediaRequest, false);
      if (playbackTracked) traffic('playback', null);
      if (isPlaylist) {
        requestDiagnostic('player-playlist', e?.name === 'AbortError' ? 'Aborted' : 'Network error', requestStarted, requested?.href);
        const current = routeState?.current;
        if (e?.name !== 'AbortError' && method === 'GET' && current && current.nativePinned && requestedRendition?.url === requested.href && requestedBinding === catalogBinding && requestedBinding?.id === current.id && requestedBinding.active?.url === requested.href && requestOrder >= requestedBinding.serial) {
          routeEvent(current, 'transport-failed', {requestStarted, failedAt: Date.now(), reason: 'Active media playlist request failed', elapsed: Date.now() - requestStarted});
        }
      }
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
      const media = mediaRequest || markedRequest || /^(?:audio|video)\//.test(mime);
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
      const responseTwitch = redirected ? isTwitchHost(u) : true;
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
      let s = await r.clone().text();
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
              const freshInfo = inspect(x, route.variant);
              const freshEdge = route.qualitySwitch || route.qualityRestoring || route.staleSwitch || route.catalogFallback || route.directBackup || route.passNativeRecovery ? edge(x, route.variant, freshInfo) : NaN;
              const imminent = route.staleSwitch || route.qualitySwitch || route.qualityRestoring || route.catalogFallback || route.directBackup || route.passNativeRecovery ? freshInfo.upcomingSeconds : undefined;
              const staleVerified = !route.staleSwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge && freshEdge >= route.staleBaselineEdge + 2000 && !(Number.isFinite(imminent) && imminent <= 2);
              const queuedVerified = !(route.cooldownReverified || route.idleSearchId) || !!cooldownWindow(route, x).candidate;
              const catalogFallbackVerified = !(route.catalogFallback || route.directBackup || route.passNativeRecovery) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000 && !(Number.isFinite(imminent) && imminent <= 3) && (!(route.directBackup || route.passNativeRecovery) || Math.abs(Date.now() - freshEdge) <= 12000);
              if (activeRoute()?.id === route.id && cleanIndependent(x, route.variant, freshInfo) && staleVerified && queuedVerified && catalogFallbackVerified && (!route.qualitySwitch || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000) && (!(route.qualitySwitch || route.qualityRestoring) || !(Number.isFinite(imminent) && imminent <= 2)) && (!route.qualityRestoring || !Number.isFinite(route.checkedEdge) || Number.isFinite(freshEdge) && freshEdge >= route.checkedEdge - 2000)) {
                const catalog = await verifiedCatalog(route, x);
                if (activeRoute()?.id !== route.id || routeBound !== route.id) return r;
                bindCatalog(route, catalog);
                routeEvent(route, 'master-routed');
                return playlistResponse(catalog.master, r);
              }
            } catch {}
            routeEvent(route, 'failed', {reason: 'Backup no longer verified at reset'});
          }
          if (routeState) {
            for (const v of list) ensureBrowserSupport(v);
            if (reserveOpening) {
              await raceBudget(reserveOpening, 800);
              report('Master detected; reserve preparation started');
            } else {
              warm(root);
              report('Master detected; warming backups');
            }
          } else bump('disabledBackupWarmupsSkipped');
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
        const route = renditionView(anchorRoute, member);
        let info = inspect(s, u.href), reserveResult = null, reserveFailure = false;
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
        const binding = catalogBinding, root = roots.get(route.channel);
        const descriptor = member || routeDescriptor(route);
        const reserveV = descriptor && root && descriptor.url === u.href ? {...descriptor, root} : null;
        if (reserveConfig() && reserveV && binding?.id === route.id && !binding.recovering && !route.recovering && !route.backgroundHeld) {
          // The existing catalog owns the player-visible URI and request order.
          // Only the current exact rendition may receive rewritten media windows.
          const currentTrack = reserveTrack;
          if (requestOrder && requestOrder < binding.serial) {
            if (currentTrack?.active && currentTrack.routeId === route.id) return new Response(null, {status: 409, statusText: 'Obsolete rendition request'});
            return r;
          }
          if (currentTrack?.active && currentTrack.routeId === route.id && currentTrack.binding === binding && currentTrack.variant !== reserveV.url) {
            reserveNotice(route.channel, route.id, 'route', 'Rendition changed during continuous timeline');
            const p = freshPlaybackPolicy(route.channel, route.id);
            if (p && !p.hidden && !p.pip && !p.intentionalPause && p.moving) await recoverCatalogRendition(anchorRoute, binding, member, 'Continuous timeline requires rendition revalidation');
            return new Response(null, {status: 409, statusText: 'Rendition requires timeline revalidation'});
          }
          if (binding.active?.url === reserveV.url && reserveSerial === reservePollSerial) {
            reserveResult = await tryReserveRoute(reserveV, s, info, init?.signal || input?.signal, reserveSerial, route, binding);
            if (catalogBinding !== binding || routeState.current?.id !== route.id || binding.recovering || routeState.current.recovering || reserveSerial !== reservePollSerial || (init?.signal || input?.signal)?.aborted) return new Response(null, {status: 409, statusText: 'Obsolete rendition request'});
            reserveFailure = !reserveResult && !!(reserveTrackMatches(reserveTrack, reserveV, route, binding) && reserveTrack.active);
            if (reserveResult) {
              s = reserveResult.text;
              info = inspect(s, u.href);
              // The effective playlist, not the upstream marked playlist, owns
              // all media history, catalog alignment and playback progression.
              if (binding.reserveSource !== (reserveResult.native ? null : reserveResult.source)) {
                binding.reserveSource = reserveResult.native ? null : reserveResult.source;
                if (!reserveResult.native) cancelNativeMonitorRound();
                if (!reserveResult.native || currentTrack?.currentSource !== 'native') routeEvent(route, 'reserve-window', {kind: reserveResult.native ? 'original' : 'reserve', source: reserveResult.source, reason: reserveResult.native ? 'Original rendition restored' : 'Verified reserve playlist routed'});
              }
              r = playlistResponse(s, r);
            }
          }
          if (info.hasContinuityMarkers && (!binding.active || binding.active.url === reserveV.url)) maintainReserves(reserveV);
        }
        if (!reserveResult && reserveTrack?.active && reserveTrack.routeId === route.id && reserveTrack.binding === binding) {
          if (!reserveV || reserveTrack.variant !== reserveV.url) return new Response(null, {status: 409, statusText: 'Rendition requires timeline revalidation'});
          reserveFailure = true;
        }
        if (!reserveFailure && canPreserveMarked(anchorRoute, s, info)) {
          if (beginBackgroundPass(route, member, requestOrder, info)) {
            if (reserveTrack?.routeId === route.id) reserveTrack = null;
            observeQuietPlaylist(route, s, info, u.href);
            probeAfterPiP(anchorRoute, member, info, edge(s, u.href, info), s);
          }
          return r;
        }
        if (catalogBinding?.id === route.id && catalogBinding.recovering) return new Response(null, {status: 409, statusText: 'Rendition recovery in progress'});
        if (standbyBusy === route.id && !standbyOptional || route.recovering) return reserveFailure ? new Response(null, {status: 409, statusText: 'Awaiting verified continuation'}) : r;
        if (!reserveFailure && cleanIndependent(s, u.href, info) && !(catalogBinding?.entries.size > 1 && Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 && !passEvidence(anchorRoute) && !route.backgroundHeld)) {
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
          if (reserveV && reserveConfig() && binding?.id === route.id && binding.active?.url === reserveV.url) {
            if (!reserveResult && reserveSerial === reservePollSerial) observeReserveNative(reserveV, s, info, route, binding);
            maintainReserves(reserveV);
          }
          observeQuietPlaylist(route, s, info, u.href);
          if (route.nativePinned) clearRetry(roots.get(route.channel));
          prepareUpcoming({
            root: roots.get(route.channel),
            tokenRef: route.tokenRef,
            kind: route.nativePinned ? 'verified-native' : 'independent'
          }, info);
          const progress = observeRoutedProgress(route, s, info);
          if (reserveResult && !reserveResult.native) {
            // Do not launch native-return/quality resets while a verified
            // reserve is supplying this exact player-visible rendition.
            routeEvent(route, 'playing');
          } else if (progress.stagnant) {
            if (route.nativePinned && !route.backgroundHeld) void recoverStagnantNative(route, progress).catch (() => {}); else void checkNative(route, s, false, true);
          } else {
            routeEvent(route, 'playing');
            void checkNative(route, s);
          }
        } else {
          if (reserveFailure) {
            const p = freshPlaybackPolicy(route.channel, route.id);
            if (!p || p.intentionalPause || route.backgroundHeld || (p.hidden || p.pip) && p.moving) return new Response(null, {status: 409, statusText: 'Awaiting verified continuation'});
            if (p.hidden || p.pip) {
              if (reserveTrack && !reserveTrack.restartReported) {
                reserveTrack.restartReported = true;
                routeEvent(route, 'reserve-window', {kind: 'failed', reason: 'Verified reserve timeline unavailable'});
                routeEvent(route, 'failed', {reason: 'Continuous timeline unavailable; playback no longer advancing'});
              }
              return new Response(null, {status: 409, statusText: 'Awaiting verified continuation'});
            }
            if (binding?.reserveSource) {
              binding.reserveSource = null;
              routeEvent(route, 'reserve-window', {kind: 'failed', reason: 'Verified reserve timeline unavailable'});
            }
          }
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
            if (await recoverStandby(route, info)) return reserveFailure ? new Response(null, {status: 409, statusText: 'Awaiting verified continuation'}) : r;
          }
          routeEvent(route, 'failed', {
            reason: info.hasContinuityMarkers ? (route.nativePinned ? 'Verified native gained Continuity markers' : 'Backup gained Continuity markers') : Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2 ? 'Routed rendition marker imminent' : 'Routed playlist became invalid',
            \u0070\u0072\u0065Roll: info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined,
            roll: info.roll
          });
          if (reserveFailure) return new Response(null, {status: 409, statusText: 'Unverified continuous timeline'});
        }
        return r;
      }
      const k = u.origin + u.pathname, v = variants.get(k);
      if (!v) {
        const info = inspect(s, u.href);
        samplePlaylist('unmapped', s, u.href, info);
        if (info.hasContinuityMarkers) report('Continuity event detected; variant unknown');
        return r;
      }
      cancelIdleSearch();
      v.lastSeen = v.root.lastSeen = Date.now();
      newestRoot = v.root;
      newestVariant = k;
      let st = sessions.get(k);
      if (!st) {
        st = {
          last: 0,
          next: 0,
          busy: null,
          attempts: 0,
          seen: false,
          epoch: 0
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
      if (reserveConfig()) {
        const routed = await tryReserveRoute(v, s, inspection, init?.signal || input?.signal, reserveSerial);
        if (routed) {
          // A retained continuous timeline supersedes earlier independent searches.
          st.epoch++;
          st.searchController?.abort();
          st.searchController = null;
          st.busy = null;
          clearRetry(v.root);
          if (routed.native) nativePlaybackReport({status: 'Native playlist through continuous timeline', playback: 'clean', channel: v.root.channel, nativeHeight: height(v)}, v.url);
          else report({status: routed.held ? 'Retaining verified reserve window' : 'Verified reserve playlist routed', playback: 'backup', reserve: true, channel: v.root.channel, nativeHeight: height(v), type: routed.source});
          maintainReserves(v);
          return playlistResponse(routed.text, r);
        }
        if (!inspection.hasContinuityMarkers && reserveSerial === reservePollSerial) observeReserveNative(v, s, inspection);
        maintainReserves(v);
      }
      if (!inspection.hasContinuityMarkers) {
        publishPeerMedia(v, s, inspection);
        if (nativePassChannel === v.root.channel) nativePassChannel = null;
        if (routeState?.recoverySearch?.channel === v.root.channel) {
          lossSearchBurst = {id: routeState.recoverySearch.id, count: 3};
        }
        if (!activeRoute()) clearRetry(v.root);
        st.epoch++;
        st.searchController?.abort();
        st.searchController = null;
        st.last = seq(s, inspection);
        st.next = 0;
        st.attempts = 0;
        st.secondaryFailures = 0;
        st.markedFullStreak = 0;
        st.forceFull = false;
        st.markerShape = null;
        st.lastFullAt = -Infinity;
        st.busy = null;
        nativePlaybackReport({status: 'Native playback', channel: v.root.channel, playback: 'clean', nativeHeight: height(v)}, v.url);
        return r;
      }
      function nativeContinuity(message, backgroundPass = nativePassChannel === v.root.channel) {
        st.last = Math.max(st.last, seq(s, inspection));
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
      if (!routeState) {
        bump('disabledBackupSearchesSkipped');
        return nativeContinuity('Independent backup disabled; native Continuity fallback');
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
        return nativeContinuity('Retaining current native player', carry);
      }
      if (nativePassChannel === v.root.channel) {
        const p = freshPlaybackPolicy(v.root.channel, null);
        if (!p || !p.moving && !p.intentionalPause) nativePassChannel = null; else if (p.intentionalPause) return nativeContinuity('Viewer paused; retaining current native player', true);
      }
      if (!retainedLossSearchAllowed(v.root.channel)) return nativeContinuity('Verified candidate retained; awaiting fresh verification');
      stateDiagnostic({sourceCodec: true, channel: v.root.channel, label: variantLabel(v)}, v.root.channel);
      const searchStatus = (inspection.roll || (first ? '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : 'Continuity event')) + ' detected; checking backups';
      nativePlaybackReport({
        status: searchStatus,
        channel: v.root.channel,
        playback: 'native-continuity',
        \u0070\u0072\u0065Roll: inspection.roll ? inspection.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : first
      });
      if (!st.busy) {
        const epoch = st.epoch;
        const task = discover(v, s, st).then(result => st.epoch === epoch ? result : null).catch(() => null);
        st.busy = task;
        task.finally(() => {
          if (st.busy === task) st.busy = null;
        });
      }
      const requestEpoch = st.epoch;
      const result = await raceBudget(st.busy, first ? startupBudget : normalBudget);
      if (st.epoch !== requestEpoch) return r;
      return nativeContinuity(result?.routeCandidateFound ? 'Verified backup candidate found; evaluating switch' : result?.timedOut ? 'Backup search still in progress; quiet fallback' : 'No verified backup; native Continuity fallback');
    } catch {
      report({engineError: true, kind: 'playlist-processing'});
      return r;
    } finally {
      if (playbackTracked) traffic('playback', playbackSize, playbackEstimated);
    }
  }
