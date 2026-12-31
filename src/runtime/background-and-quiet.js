  function freshPlaybackPolicy(channel, id = null) {
    const p = routeState?.backgroundPolicy, age = Date.now() - (p?.at ?? 0);
    return p && p.channel === channel && (p.routeId ?? null) === id && age >= 0 && age <= 10000 ? p : null;
  }

  function backgroundEvidence(channel, id = null) {
    const p = freshPlaybackPolicy(channel, id);
    return p?.hidden ? p : null;
  }
  let nativePassChannel = null;

  function backgroundSuppressNative(channel) {
    const p = freshPlaybackPolicy(channel, null);
    return!!(p && (p.hidden && (p.preserve || p.spent) || p.pip && (p.pass || nativePassChannel === channel) && (p.preserve || p.moving || p.intentionalPause)));
  }

  function passEvidence(route) {
    const p = freshPlaybackPolicy(route.channel, route.id);
    if (!p) return null;
    const continuing = backgroundPassId === route.id || p.pass;
    return p.hidden && (p.preserve || route.backgroundHeld) || continuing && (p.moving || p.intentionalPause || p.pip && p.preserve) ? p : null;
  }

  function optionalPassRecoveryAllowed(route) {
    const p = freshPlaybackPolicy(route.channel, route.id);
    return!!(backgroundPassId === route.id && routeState?.current?.id === route.id && p && !p.hidden && !p.pip && p.moving && !p.intentionalPause && !p.tailReleased);
  }

  function canPreserveMarked(route, text, info) {
    if (strict || !info.hasContinuityMarkers || !text.startsWith('#EXTM3U') || master(text) || /#EXT-X-ENDLIST|#EXT-X-GAP|#EXT-X-SKIP:/.test(text) || info.segments.length < 2 || !info.segments.every(z => z.url && z.duration > 0)) return false;
    return!!passEvidence(route);
  }
  if (routeState) routeState.updateBackgroundPolicy = policy => {
    const old = routeState.backgroundPolicy;
    routeState.backgroundPolicy = policy;
    syncNativeReturnThrottle(routeState.current);
    if (nativeMonitorOptionalId != null && (routeState.current?.id !== nativeMonitorOptionalId || !optionalPassRecoveryAllowed(routeState.current))) cancelNativeMonitorRound();
    if (directBackupJob && (!routeState.current || !directBackupEligible(routeState.current, catalogBinding, directBackupJob.optional))) directBackupJob.controller.abort();
    if (old?.held && !policy?.held && catalogBinding?.id === policy?.routeId) catalogBinding.recovering = false;
    const suppress = policy && (policy.hidden && (policy.preserve || policy.spent) || policy.pip && policy.pass && (policy.preserve || policy.moving || policy.intentionalPause));
    if (!suppress || old?.channel === policy.channel && (old.hidden && (old.preserve || old.spent) || old.pip && old.pass && (old.preserve || old.moving || old.intentionalPause))) return;
    if (idleSearch?.job.routeId == null) cancelIdleSearch();
    for (const[k, st]of sessions) if (variants.get(k)?.root.channel === policy.channel && st.busy) {
      st.epoch++;
      st.searchController?.abort();
      st.searchController = null;
      st.busy = null;
    }
  };
  let backgroundPassId = null, passProbe = null;
  let quietTimeline = null, quietEpoch = 0;
  const actualMediaHistory = new Map();

  function rememberActualMedia(info, id, channel, base) {
    if (!quietEnabled || strict || !routeState) {
      bump('quietHistorySkipped');
      return;
    }
    for (const z of info.segments) {
      if (!z.url) continue;
      const known = actualMediaHistory.get(z.url);
      if (known?.id === id && known.channel === channel && known.kind === 'segment') continue;
      actualMediaHistory.delete(z.url);
      actualMediaHistory.set(z.url, {id, channel, kind: 'segment'});
    }
    for (const l of info.lines || []) if (l.startsWith('#EXT-X-MAP:')) {
      const uri = attr(l, 'URI');
      if (!uri) continue;
      try {
        const url = absolute(uri, base);
        actualMediaHistory.delete(url);
        actualMediaHistory.set(url, {id, channel, kind: 'initialization'});
      } catch {}
    }
    while (actualMediaHistory.size > 256) actualMediaHistory.delete(actualMediaHistory.keys().next().value);
  }

  function unmappedMediaReason(q, url) {
    const prior = actualMediaHistory.get(url);
    if (prior) {
      if (prior.kind === 'initialization') return'Unmapped media request: known initialization';
      if (prior.id !== q.id || prior.channel !== q.channel) return'Unmapped media request: prior playback generation';
      return'Unmapped media request: outside retained segment window';
    }
    try {
      const u = new URL(url), samePath = [...q.entries.keys()].some(x => key(x) === key(u.href));
      if (samePath) return'Unmapped media request: changed URL parameters';
      const ext = (u.pathname.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
      return'Unmapped media request: ' + (['ts', 'm4s', 'mp4', 'aac', 'm4a', 'cmfv', 'cmfa'].includes(ext) ? ext : 'unknown media') + (q.entries.size ? ' after playlist' : ' before playlist');
    } catch {
      return'Unmapped media request: unknown media';
    }
  }

  function quietSignal(q, kind, extra = {}) {
    report({
      quietTimeline: true,
      kind,
      id: q.id,
      channel: q.channel,
      tokenRef: q.tokenRef,
      epoch: q.epoch,
      serial: ++q.serial,
      at: Date.now(),
      ...extra
    });
  }

  function newQuietTimeline(route) {
    quietTimeline = strict || !quietEnabled ? null : {
      id: route.id,
      channel: route.channel,
      tokenRef: route.tokenRef,
      epoch: ++quietEpoch,
      serial: 0,
      entries: new Map(),
      firstPdt: null,
      deliveredEnd: null,
      markedEnd: null,
      markedDeliveredEnd: null,
      markedInflight: 0,
      cleanEnd: null,
      cleanCount: 0,
      cleanRanges: new Map(),
      invalid: false,
      edge: null,
      lastSignal: -Infinity,
      startupSignals: 0
    };
    if (quietTimeline) quietSignal(quietTimeline, 'reset'); else bump('quietTimelinesSkipped');
  }

  function invalidateQuietTimeline(q, reason) {
    if (!q || q.invalid) return;
    q.invalid = true;
    quietSignal(q, 'invalid', {reason});
  }

  function observeQuietPlaylist(route, s, info, base = route.variant) {
    rememberActualMedia(info, route.id, route.channel, base);
    const q = quietTimeline;
    if (!q || q.invalid || q.id !== route.id || q.tokenRef !== route.tokenRef) return;
    const segs = info.segments;
    if (info.ambiguous || info.unknownTimeline || info.openCue || /#EXT-X-(?:GAP|SKIP|PART|BYTERANGE|KEY|MAP|ENDLIST)(?=:|\r?$)/m.test(s) || segs.length < 2 || segs.some((z, i) => !z.url || !Number.isFinite(z.start) || !Number.isFinite(z.duration) || z.duration <= 0 || z.duration > 12 || i > 0 && Math.abs(z.start - (segs[i - 1].start + segs[i - 1].duration * 1000)) > 250)) {
      invalidateQuietTimeline(q, 'Playlist timeline uncertain');
      return;
    }
    const end = segs.at(-1).start + segs.at(-1).duration * 1000;
    if (Number.isFinite(q.edge) && end < q.edge - 2000) {
      invalidateQuietTimeline(q, 'Playlist timeline regressed');
      return;
    }
    q.edge = Math.max(q.edge ?? -Infinity, end);
    for (const z of segs) {
      const item = {start: z.start, end: z.start + z.duration * 1000, marked: !!z.marked, duration: z.duration};
      const prior = q.entries.get(z.url);
      if (prior && (Math.abs(prior.start - item.start) > 250 || Math.abs(prior.end - item.end) > 250 || prior.marked && !item.marked)) {
        invalidateQuietTimeline(q, 'Segment identity changed');
        return;
      }
      q.entries.delete(z.url);
      q.entries.set(z.url, item);
    }
    while (q.entries.size > 192) q.entries.delete(q.entries.keys().next().value);
    if (info.hasContinuityMarkers) {
      if (!info.marked.length) {
        invalidateQuietTimeline(q, 'Unlocated marker');
        return;
      }
      const markedEnd = Math.max(...info.marked.map(z => z.start + z.duration * 1000));
      const extended = !Number.isFinite(q.markedEnd) || markedEnd > q.markedEnd + 250;
      if (extended) {
        q.markedEnd = markedEnd;
        q.cleanEnd = null;
        q.cleanCount = 0;
        q.cleanRanges.clear();
        q.markedDuration = Math.max(...info.marked.map(z => z.duration));
      } else q.markedDuration = Math.max(q.markedDuration || 0, ...info.marked.map(z => z.duration));
      const tail = segs.filter(z => z.start >= q.markedEnd - 10 && !z.marked);
      const safe = tail.length >= 2 && tail[0].start >= q.markedEnd - 10 && tail[0].start <= q.markedEnd + 250 && !(Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 12);
      quietSignal(q, 'tail', {
        markedEnd: q.markedEnd,
        markedDuration: q.markedDuration,
        tailEnd: safe ? end : null,
        tailCount: safe ? tail.length : 0,
        extended,
        markedInflight: q.markedInflight,
        markedDeliveredEnd: q.markedDeliveredEnd,
        cleanDeliveredEnd: q.cleanEnd,
        cleanDeliveredCount: q.cleanCount,
        deliveredEnd: q.deliveredEnd
      });
    } else if (q.markedEnd !== null) {
      quietSignal(q, 'complete');
      q.markedEnd = null;
      q.cleanEnd = null;
      q.cleanCount = 0;
      q.cleanRanges.clear();
      q.markedDeliveredEnd = null;
      q.markedDuration = 0;
    }
  }

  function quietRequest(url, markedRequest, mediaRequest, method = 'GET') {
    const q = quietTimeline, route = routeState?.current;
    if (!q || q.invalid || q.id !== route?.id || !url || method === 'HEAD' || method === 'OPTIONS') return null;
    const z = q.entries.get(url);
    if (!z) {
      if (markedRequest || mediaRequest) {
        q.markedInflight++;
        q.cleanEnd = null;
        q.cleanCount = 0;
        q.cleanRanges.clear();
        quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
        const startup = !markedRequest && !actualMediaHistory.has(url) && q.firstPdt === null && q.deliveredEnd === null && q.markedEnd === null && ![...q.entries.keys()].some(x => key(x) === key(url));
        return {q, unmapped: true, url, startup, reason: unmappedMediaReason(q, url)};
      }
      return null;
    }
    if (q.firstPdt === null || z.start < q.firstPdt - 250) {
      if (q.firstPdt !== null && q.deliveredEnd !== null) {
        invalidateQuietTimeline(q, 'Earlier media request after startup');
        return null;
      }
      q.firstPdt = z.start;
      quietSignal(q, 'anchor', {firstPdt: q.firstPdt});
    }
    if (z.marked) {
      q.markedInflight++;
      q.cleanEnd = null;
      q.cleanCount = 0;
      q.cleanRanges.clear();
      quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
    }
    return{q, z};
  }

  function quietDelivery(request, ok) {
    if (!request) return;
    const{q, z} = request;
    if (request.unmapped) {
      q.markedInflight = Math.max(0, q.markedInflight - 1);
      if (q !== quietTimeline || q.invalid || routeState?.current?.id !== q.id) return;
      if (ok) {
        const exact = q.entries.get(request.url);
        if (request.startup && exact && !exact.marked && q.firstPdt === null && q.deliveredEnd === null && q.markedEnd === null && q.markedInflight === 0) {
          bump('startupMediaMappingsRecovered');
          quietDelivery(quietRequest(request.url, false, true), true);
        } else invalidateQuietTimeline(q, request.reason);
      } else {
        bump('unmappedMediaFailuresIgnored');
        quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
      }
      return;
    }
    if (z.marked) q.markedInflight = Math.max(0, q.markedInflight - 1);
    if (q !== quietTimeline || q.invalid || routeState?.current?.id !== q.id) return;
    if (!ok) {
      if (z.marked) quietSignal(q, 'marked-request', {markedInflight: q.markedInflight, markedEnd: q.markedEnd});
      return;
    }
    q.deliveredEnd = Math.max(q.deliveredEnd ?? -Infinity, z.end);
    if (z.marked) q.markedDeliveredEnd = Math.max(q.markedDeliveredEnd ?? -Infinity, z.end); else if (q.markedEnd !== null && z.start >= q.markedEnd - 10) {
      q.cleanRanges.set(z.start, z.end);
      while (q.cleanRanges.size > 32) q.cleanRanges.delete(q.cleanRanges.keys().next().value);
      let end = q.cleanEnd ?? q.markedEnd;
      for (const[a, b]of[...q.cleanRanges].sort((x, y) => x[0] - y[0])) {
        if (Math.abs(a - end) <= 250 && b > end + 250) {
          end = b;
          q.cleanCount++;
        }
      }
      if (end > q.markedEnd) q.cleanEnd = end;
    }
    const now = Date.now();
    if (q.markedEnd !== null || q.startupSignals < 6 || now - q.lastSignal >= 10000) {
      q.lastSignal = now;
      q.startupSignals++;
      quietSignal(q, 'delivery', {
        firstPdt: q.firstPdt,
        deliveredEnd: q.deliveredEnd,
        markedInflight: q.markedInflight,
        markedDeliveredEnd: q.markedDeliveredEnd,
        cleanDeliveredEnd: q.cleanEnd,
        cleanDeliveredCount: q.cleanCount
      });
    }
  }

  function probeAfterPiP(route, member, info, baseline, text) {
    if (!optionalPassRecoveryAllowed(route)) return;
    const now = Date.now();
    const prior = passProbe?.id === route.id ? passProbe : null;
    if (prior && (prior.busy || now - prior.at < 4000)) return;
    const shape = [info.roll, info.marked.length === info.segments.length ? 'all' : info.marked.length ? 'mixed' : 'unresolved'].join('|');
    const changed = !!prior && prior.shape !== shape;
    const streak = changed ? 0 : prior?.streak || 0;
    const reduced = streak >= 3 && now - (prior?.lastFullAt ?? -Infinity) < 12000;
    const probe = {id: route.id, at: now, busy: true, shape, changed, streak, reduced, lastFullAt: reduced ? prior.lastFullAt : now, cursor: prior?.cursor || 0, checked: 0, marked: 0, selected: false};
    passProbe = probe;
    if (reduced) bump('reducedPassRounds');
    routeEvent(route, 'pass-recovery-checking', {
      reason: 'Checking fresh clean alternatives without interrupting current playback',
      reduced,
      hidden: false,
      pip: false,
      context: 'foreground-no-pip'
    });
    const eligible = () => passProbe === probe && optionalPassRecoveryAllowed(route);
    // Existing alternatives retain priority. Independent and native verification
    // then race, but only the first eligible result may request a route change.
    const offer = (what, data) => {
      if (!eligible() || probe.selected) return false;
      probe.selected = true;
      routeEvent(route, what, data);
      return true;
    };
    const job = (async() => {
      const bound = catalogBinding?.id === route.id ? catalogBinding : null;
      if (bound) {
        const found = await recoverCatalogRendition(route, bound, member, 'Clean alternative verified during foreground recovery', info, true, baseline, probe);
        if (found || !eligible()) return;
      }
      const found = await recoverStandby({...route, variant: member?.url || route.variant}, info, true, baseline, probe);
      if (found || !eligible()) return;
      const native = !route.nativePinned ? checkNative({...route, variant: member?.url || route.variant}, text, true, false, offer) : Promise.resolve(false);
      const independent = bound ? recoverDirectBackup(route, bound, member || routeDescriptor(route), info, true, baseline, offer, probe) : Promise.resolve(false);
      if (!bound) routeEvent(route, 'pass-independent-deferred', {kind: 'optional', reason: 'Missing routed catalog binding'});
      await Promise.allSettled([native, independent]);
      if (eligible() && !probe.selected) routeEvent(route, 'pass-recovery-unavailable', {
        reason: 'No freshly verified clean alternative; keeping current playback',
        hidden: false,
        pip: false,
        context: 'foreground-no-pip'
      });
    })();
    void job.catch (() => {}).finally(() => {
      if (eligible() && !probe.selected) {
        const allMarked = probe.checked > 0 && probe.marked === probe.checked;
        if (!allMarked) probe.streak = 0;
        else if (!reduced) probe.streak = Math.min(3, probe.streak + 1);
      } else probe.streak = 0;
      probe.busy = false;
    });
  }

  let recordedLossId = null;
  function recordRoutedLoss(route, info) {
    if (route.nativePinned || !info.hasContinuityMarkers || recordedLossId === route.id) return;
    recordedLossId = route.id;
    const root = roots.get(route.channel);
    if (root) {
      learnSource(root, route.type, false, true);
      noteRetry(root, route.type, false, 'route-loss', 1, true, route.id);
    }
  }

  function beginBackgroundPass(route, member, order, info) {
    if (member && catalogBinding?.id === route.id) {
      if (order && order < catalogBinding.serial) return false;
      catalogBinding.serial = order || ++mediaSerial;
      catalogBinding.last = null;
      catalogBinding.active = member;
    }
    const first = backgroundPassId !== route.id;
    backgroundPassId = route.id;
    if (first) {
      resumeNativeReturnMonitoring(route, 'Current source entered marked pass-through');
      recordRoutedLoss(route, info);
    }
    if (first) {
      routedProgress?.probeController?.abort();
      routedProgress = null;
    }
    const p = freshPlaybackPolicy(route.channel, route.id);
    routeEvent(route, 'background-pass', {
      kind: first ? 'started' : 'continuing',
      reason: 'Keeping existing player; native media passes through',
      roll: info.roll,
      \u0070\u0072\u0065Roll: info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c',
      hidden: p?.hidden,
      pip: p?.pip,
      context: p ? (p.hidden ? 'background' : 'foreground') + (p.pip ? '-pip' : '-no-pip') : undefined
    });
    return true;
  }

  function endBackgroundPass(route) {
    if (backgroundPassId !== route.id) return;
    backgroundPassId = null;
    if (recordedLossId === route.id) recordedLossId = null;
    if (passProbe?.id === route.id) passProbe = null;
    if (nativeMonitorOptionalId === route.id) cancelNativeMonitorRound();
    if (directBackupJob?.optional && directBackupJob.id === route.id) directBackupJob.controller.abort();
    if (catalogBinding?.id === route.id) catalogBinding.last = null;
    routedProgress?.probeController?.abort();
    routedProgress = null;
    routeEvent(route, 'background-pass-ended', {reason: 'Current source clean again; no player reset'});
  }
