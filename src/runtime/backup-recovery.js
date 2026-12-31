  async function recoverCatalogRendition(route, binding, rejected, reason, info = {}, optional = false, baseline = NaN, pass = null) {
    if (!binding || binding.id !== route.id || !optional && binding.entries.size <= 1) return false;
    if (binding.recovering) return!optional;
    if (!optional) binding.recovering = true;
    const now = Date.now(), hasStandby = !route.nativePinned && (route.standbys || []).some(d => d.variant !== (rejected?.url || route.variant) && now - d.verifiedAt <= standbyTtl && now >= d.verifiedAt);
    if (hasStandby && !optional) {
      if (!await recoverStandby({...route, variant: rejected?.url || route.variant}, info, optional, baseline) && !optional && activeRoute()?.id === route.id) routeEvent(route, 'failed', {reason: 'No verified standby after catalog failure', roll: info.roll});
      return true;
    }
    if (!optional) routeEvent(route, 'catalog-fallback-checking', {reason, count: binding.entries.size - 1, roll: info.roll});
    const controller = new AbortController(), parent = routeSignal(route), cancel = () => controller.abort(), good = [];
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const base = rejected || routeDescriptor(route), pool = new Map(binding.entries);
    if (optional && base) for (const d of route.renditionChoices || route.nativeQualityVariants || []) {
      if (d.url !== base.url && catalogParts(d) && catalogCompatible(base, d)) pool.set(d.url, d);
    }
    const ordered = [...pool.values()].filter(d => d.url !== (rejected?.url || route.variant)).sort((a, b) => Number(b.url === route.variant) - Number(a.url === route.variant) || height(b) - height(a));
    const limit = pass?.reduced ? 2 : 3;
    const offset = optional && ordered.length > limit ? (binding.passProbeCursor || 0) % ordered.length : 0;
    const choices = [...ordered.slice(offset), ...ordered.slice(0, offset)].slice(0, limit);
    if (optional && ordered.length > limit) binding.passProbeCursor = (offset + choices.length) % ordered.length;
    if (pass?.reduced) bump('passProbesAvoided', Math.max(0, Math.min(3, ordered.length) - choices.length));
    let closed = false;
    const checks = new Map(choices.map(d => [d, {outcome: 'not-completed', result: 'Verification deadline expired'}]));
    const stillCurrent = () => activeRoute()?.id === route.id && binding === catalogBinding;
    function failure(d, result, outcome = 'rejected', extra = {}) {
      if (!closed) checks.set(d, {outcome, result, ...extra});
    }
    try {
      await raceBudget(Promise.allSettled(choices.map(async d => {
        try {
          if (optional) {
            await ensureBrowserSupport(d);
            if (closed) return;
            if (controller.signal.aborted) {
              failure(d, 'Route work cancelled', 'obsolete');
              return;
            }
            if (browserSupport(d) !== true) {
              failure(d, 'Browser codec support not confirmed');
              return;
            }
          }
          const text = await timed(d.url, {}, {
            type: 'routed-catalog-fallback',
            channel: route.channel,
            tokenRef: d.tokenRef,
            signal: controller.signal,
            recovery: true
          }),
            info = inspect(text, d.url),
            e = edge(text, d.url, info);
          if (closed) return;
          if (controller.signal.aborted || !stillCurrent()) {
            failure(d, 'Route or catalog changed', 'obsolete');
            return;
          }
          if (!cleanIndependent(text, d.url, info)) {
            failure(d, independentRejection(text, info));
            return;
          }
          if (Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 3) {
            failure(d, 'Continuity marker imminent', 'rejected', {upcomingSeconds: info.upcomingSeconds});
            return;
          }
          if (!Number.isFinite(e)) {
            failure(d, 'Missing live edge timestamp');
            return;
          }
          const alignmentReason = catalogAlignmentRejection(d, text, d, text, info, info);
          if (alignmentReason) {
            failure(d, alignmentReason);
            return;
          }
          const previous = binding.last, priorEdge = previous ? edge(previous.text, previous.d.url, previous.info) : NaN;
          if (Number.isFinite(priorEdge) && e < priorEdge - 2000) {
            failure(d, 'Behind previously verified live edge', 'rejected', {edgeLagSeconds: (priorEdge - e) / 1000});
            return;
          }
          if (optional && Number.isFinite(baseline) && e < baseline - 2000) {
            failure(d, 'Behind optional recovery baseline', 'rejected', {edgeLagSeconds: (baseline - e) / 1000});
            return;
          }
          good.push({d, e});
          checks.set(d, {outcome: 'verified', result: 'Clean rendition freshly verified'});
        } catch (error) {
          if (closed) return;
          const message = error?.message || '';
          if (deferredRequest(error)) failure(d, message, 'deferred'); else if (controller.signal.aborted || !stillCurrent() || /^Obsolete (?:search|recovery)$/.test(message)) failure(d, 'Route work cancelled', 'obsolete'); else failure(d, /^(?:HTTP \d{3}|Timeout|Network\/CORS error)$/.test(message) ? message : 'Media verification error');
        }
      })), 1000);
    } finally {
      closed = true;
      controller.abort();
      parent.removeEventListener('abort', cancel);
      const current = stillCurrent();
      if (pass && current && optionalPassRecoveryAllowed(route)) {
        const outcomes = [...checks.values()];
        const marked = outcomes.filter(o => o.result === 'Continuity markers present').length;
        const clean = outcomes.some(o => o.outcome === 'verified');
        pass.checked += outcomes.length;
        pass.marked += marked;
        if (!route.nativePinned && (clean || marked > 0 && marked === outcomes.length)) noteRetry(roots.get(route.channel), route.type, clean, 'pass-catalog', outcomes.length);
      }
      for (const d of ordered) {
        let outcome = checks.get(d) || {outcome: 'not-checked', result: 'Not checked: bounded probe limit'};
        if (!current && outcome.outcome === 'not-completed') outcome = {outcome: 'obsolete', result: 'Route or catalog changed'};
        bump(outcome.outcome === 'verified' ? 'catalogFallbackVerified' : outcome.outcome === 'not-checked' ? 'catalogFallbackNotChecked' : outcome.outcome === 'not-completed' ? 'catalogFallbackDeadline' : outcome.outcome === 'deferred' ? 'catalogFallbackDeferred' : outcome.outcome === 'obsolete' ? 'catalogFallbackObsolete' : 'catalogFallbackRejected');
        report({
          catalogFallbackCheck: true,
          kind: optional ? 'optional' : 'recovery',
          channel: route.channel,
          id: route.id,
          type: route.type,
          qualityHeight: height(d),
          label: variantLabel(d),
          tokenRef: d.tokenRef,
          ...endpointInfo(d.url),
          ...outcome
        });
      }
    }
    if (activeRoute()?.id !== route.id || binding !== catalogBinding) return true;
    const best = good.sort((a, b) => b.e - a.e || height(b.d) - height(a.d))[0];
    if (!best) {
      if (!optional && activeRoute()?.id === route.id) {
        if (info.hasContinuityMarkers && await recoverDirectBackup(route, binding, base, info)) return true;
        if (activeRoute()?.id === route.id && binding === catalogBinding) routeEvent(route, 'failed', {
          reason: 'No verified single rendition after catalog failure',
          roll: info.roll,
          \u0070\u0072\u0065Roll: info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined
        });
      }
      return!optional;
    }
    const d = best.d, meta = {
      variant: d.url,
      master: d.singleMaster,
      label: variantLabel(d),
      type: route.type,
      tokenRef: d.tokenRef,
      renditionChoices: [d],
      forceSingle: true,
      checkedEdge: best.e,
      candidateHeight: height(d),
      candidateFps: Number(d.fps) || 0
    };
    if (route.nativePinned) Object.assign(meta, {
      nativeHeight: height(d),
      nativeFps: d.fps,
      nativeResolution: d.resolution,
      nativeCodecs: d.codecs,
      nativeBandwidth: d.bandwidth
    });
    if (!optional || !binding.recovering && optionalPassRecoveryAllowed(route)) routeEvent(route, optional ? 'pass-recovery-ready' : 'catalog-fallback-ready', {reason, qualityHeight: height(d), candidate: meta, verifiedAt: Date.now()});
    return true;
  }
  const directBackupBudget = 1250, passIndependentInterval = 12000;
  let directBackupJob = null;

  function directBackupEligible(route, binding, optional = false) {
    const current = routeState?.current, p = freshPlaybackPolicy(route.channel, route.id);
    if (optional) return!!(route.playing && current?.id === route.id && current.playing && !current.backgroundHeld && !current.recovering && !current.qualitySwitch && !current.qualityRestoring && binding && binding === catalogBinding && !binding.recovering && p && !p.held && optionalPassRecoveryAllowed(route));
    return!!(route.nativePinned && route.playing && !current?.backgroundHeld && !current?.backgroundPass && !current?.qualitySwitch && !current?.qualityRestoring && current?.id === route.id && current.recovering && current.catalogSize > 1 && binding && binding === catalogBinding && binding.recovering && p && !p.hidden && !p.pip && !p.held && !p.pass && !p.intentionalPause);
  }

  async function recoverDirectBackup(route, binding, base, info, optional = false, baseline = NaN, offer = null, pass = null) {
    const root = roots.get(route.channel), now = Date.now();
    const unavailable = !root || !base ? 'Missing channel or rendition reference' : !directBackupEligible(route, binding, optional) ? 'Playback context or catalog ineligible' : !optional && binding.directAttempted ? 'Recovery already attempted' : optional && Number.isFinite(binding.passIndependentAt) && now - binding.passIndependentAt < passIndependentInterval ? 'Independent acquisition cadence held' : directBackupJob && (optional || !directBackupJob.optional) ? 'Independent recovery already running' : '';
    if (unavailable) {
      if (optional && binding?.passIndependentReason !== unavailable) {
        if (binding) binding.passIndependentReason = unavailable;
        routeEvent(route, 'pass-independent-deferred', {kind: 'optional', reason: unavailable});
      }
      return false;
    }
    if (binding) binding.passIndependentReason = '';
    if (directBackupJob) {
      if (optional || !directBackupJob.optional) return false;
      directBackupJob.controller.abort();
    }
    const last = binding.last, priorEdge = last ? edge(last.text, last.d.url, last.info) : NaN;
    const tail = info.segments?.at(-1), markedEdge = Number.isFinite(tail?.start) ? tail.start + tail.duration * 1000 : NaN;
    if (!Number.isFinite(markedEdge)) {
      if (optional) routeEvent(route, 'pass-independent-deferred', {kind: 'optional', reason: 'Missing marked live edge timestamp'});
      return false;
    }
    if (optional) binding.passIndependentAt = now; else binding.directAttempted = true;
    const parent = routeSignal(route),
      controller = new AbortController(),
      signal = controller.signal,
      cancel = () => controller.abort();
    const current = () => !signal.aborted && directBackupEligible(route, binding, optional);
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    const job = {id: route.id, controller, optional};
    directBackupJob = job;
    bump('directBackupChecks');
    const kind = optional ? 'optional' : 'recovery';
    routeEvent(route, 'direct-backup-checking', {
      kind,
      reason: optional ? 'Optional pass recovery: checking fresh independent sources' : 'Catalog exhausted; checking a fresh independent backup',
      roll: info.roll,
      intervalMs: directBackupBudget
    });
    const good = [];
    let checked = 0;
    try {
      const ordered = retryOrder(root, types);
      // Reacquire independent sessions, not the already exhausted standby URLs.
      // The initial backup-loss round covers all primary sources; later rounds rotate.
      const full = optional && !route.nativePinned && (!Number.isFinite(binding.passIndependentFullAt) || now - binding.passIndependentFullAt >= 24000 || pass?.changed);
      const offset = optional && !full ? (binding.passIndependentCursor || 0) % ordered.length : 0;
      const sources = [...ordered.slice(offset), ...ordered.slice(0, offset)].slice(0, full ? ordered.length : 2);
      if (full) binding.passIndependentFullAt = now;
      if (optional) binding.passIndependentCursor = (offset + sources.length) % ordered.length;
      const evidence = new Map();
      publishRetryPriority(root, root.priorityNames || types, 'ranking-update');
      const result = await raceBudget(Promise.allSettled(sources.map(async type => {
        let list, reusedReserve = false;
        const warmed = !optional && Date.now() - root.warmed >= 0 && Date.now() - root.warmed <= 20000 && root.candidates?.find(x => x.type === type && !masterDue(x, Date.now()));
        try {
          const retained = reservePool(route.channel, type);
          const independent = retained?.list.some(d => d.tokenRef !== route.tokenRef && !binding.entries.has(d.url) && (compatible(base, d) || lowerCompatible(base, d)));
          if (independent) {
            list = retained.list;
            reusedReserve = true;
            bump('reserveRecoveryReuses');
          } else list = await(warmed ? warmed.p : getMaster(root, type, signal));
        } catch {
          return;
        }
        if (!current()) return;
        const evidenceForType = {total: 0, marked: 0, clean: false};
        evidence.set(type, evidenceForType);
        const verify = async (catalog, anonymous) => {
          const eligible = catalog.filter(d => d.tokenRef !== route.tokenRef && !binding.entries.has(d.url) && catalogEndpoint(d) && masterAvailable(d) && browserSupport(d) === true && (compatible(base, d) || lowerCompatible(base, d))).sort((a, b) => Number(compatible(base, b)) - Number(compatible(base, a)) || height(b) - height(a) || Number(b.fps) - Number(a.fps));
          const choices = eligible.slice(0, 2);
          evidenceForType.total += choices.length;
          await Promise.allSettled(choices.map(async b => {
            if (!current()) return;
            checked++;
            const text = await timed(b.url, {}, {type, channel: route.channel, tokenRef: b.tokenRef, signal, recovery: true, anonymous});
            if (!current()) return;
            const i = inspect(text, b.url), e = edge(text, b.url, i), now = Date.now();
            if (i.hasContinuityMarkers) evidenceForType.marked++;
            if (!cleanIndependent(text, b.url, i) || Number.isFinite(i.upcomingSeconds) && i.upcomingSeconds <= 3 || !Number.isFinite(e) || e < markedEdge - 6000 || Number.isFinite(priorEdge) && e < priorEdge - 2000 || optional && Number.isFinite(baseline) && e < baseline - 2000 || now - e > 12000 || e - now > 12000) return;
            evidenceForType.clean = true;
            good.push({v: {...b, type}, edge: e, at: now});
          }));
        };
        await verify(list, reusedReserve);
        // The same bounded recovery round can still acquire a fresh source
        // if a retained reserve fails verification; it is never a requirement.
        if (reusedReserve && !evidenceForType.clean && current() && Date.now() - now < directBackupBudget - 300) {
          bump('reserveRecoveryRefreshes');
          await verify(await getMaster(root, type, signal), false);
        }
      })), directBackupBudget);
      if (current()) for (const [type, e] of evidence) {
        if (e.clean || e.total > 0 && e.marked === e.total) noteRetry(root, type, e.clean, optional ? 'pass-independent' : 'direct', e.total, false);
      }
      if (current() && evidence.size) publishRetryPriority(root);
      const newestEdge = Math.max(...good.map(x => x.edge));
      const best = good.filter(x => newestEdge - x.edge <= 2000).sort((a, b) => height(b.v) - height(a.v) || (Number(b.v.fps) || 0) - (Number(a.v.fps) || 0) || retryScore(root, b.v.type) - retryScore(root, a.v.type) || b.edge - a.edge)[0];
      if (!current() || !best) {
        if (activeRoute()?.id !== route.id || binding !== catalogBinding) return false;
        bump('directBackupExhausted');
        routeEvent(route, 'direct-backup-exhausted', {
          kind,
          checked,
          outcome: !current() ? 'obsolete' : result?.timedOut ? 'not-completed' : 'rejected',
          reason: !current() ? 'Playback context changed' : result?.timedOut ? 'Independent verification deadline expired' : 'No freshly verified independent backup',
          roll: info.roll
        });
        return false;
      }
      const b = best.v, v = base;
      bump('directBackupVerified');
      const publish = offer || ((what, data) => {routeEvent(route, what, data); return true;});
      const promoted = publish('direct-backup-ready', {
        kind,
        checked,
        reason: 'Independent backup freshly verified',
        roll: info.roll,
        \u0070\u0072\u0065Roll: info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c',
        verifiedAt: best.at,
        qualityHeight: height(b),
        candidate: {
          variant: b.url,
          master: materializeMaster(b),
          label: variantLabel(b),
          type: b.type,
          tokenRef: b.tokenRef,
          checkedEdge: best.edge,
          candidateHeight: height(b),
          candidateFps: Number(b.fps) || 0,
          nativeHeight: route.nativePinned ? height(v) : route.nativeHeight || height(v),
          nativeUrl: route.nativePinned ? v.url : route.nativeUrl || v.url,
          nativeOriginal: route.nativePinned ? nativeDescriptor(v) : route.nativeOriginal,
          nativeOriginalVariants: route.nativePinned ? nativeGroup(v, route.renditionChoices || []) : route.nativeOriginalVariants,
          renditionChoices: sourceGroup(b),
          standbys: standbyList(good, best)
        }
      });
      if (!promoted && activeRoute()?.id === route.id) routeEvent(route, 'direct-backup-exhausted', {kind, checked, outcome: 'obsolete', reason: 'Another recovery selected or context changed', roll: info.roll});
      return promoted;
    } finally {
      controller.abort();
      parent.removeEventListener('abort', cancel);
      if (directBackupJob === job) directBackupJob = null;
    }
  }

