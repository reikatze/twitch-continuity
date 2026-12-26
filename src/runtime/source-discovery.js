  function raceBudget(p, ms) {
    let timer;
    return Promise.race([p, new Promise(resolve => {
      timer = setTimeout(() => resolve({timedOut: true}), ms);
    })]).finally(() => clearTimeout(timer));
  }

  function valid(s, original, last) {
    return!rejection(s, original, last);
  }
  const variantId = (b, type = b.type) => [type, b.resolution, b.codecs, b.fps].join('|');
  let lossSearchBurst = null, sweepSerial = 0;

  function useLossSearchBurst(channel, now) {
    const recovery = routeState?.recoverySearch;
    if (!recovery || recovery.channel !== channel || now >= recovery.until || now < recovery.at) return false;
    if (lossSearchBurst?.id !== recovery.id) lossSearchBurst = {id: recovery.id, count: 0};
    if (lossSearchBurst.count >= 3) return false;
    lossSearchBurst.count++;
    bump('lossPrioritySweeps');
    return true;
  }

  async function discover(v, s, st, idleJob = null) {
    const epoch = st.epoch;
    if (routeState?.recoverySearch?.channel === v.root.channel && Date.now() < (routeState.recoverySearch.queuedUntil || 0)) return null;
    if (st.backup) {
      const candidate = st.backup;
      try {
        const x = await timed(candidate.url);
        if (st.epoch !== epoch) return null;
        const reason = rejection(x, s, st.last);
        if (!reason) return{x, v: candidate};
        st.failure = reason;
        diagnose(candidate.type || 'cached', reason);
      } catch (e) {
        if (st.epoch !== epoch) return null;
        st.failure = 'Media request: ' + e.message;
        diagnose(candidate.type || 'cached', st.failure);
      }
      if (st.epoch !== epoch) return null;
      st.backup = null;
      if (st.using) return null;
    }
    if (Date.now() < st.next) return null;
    const adaptive = freshOnly && !!routeState;
    const round = st.attempts++, began = Date.now();
    const lossPriority = adaptive && useLossSearchBurst(v.root.channel, began);
    const originalInfo = inspect(s, v.url);
    const markerShape = [originalInfo.roll, originalInfo.marked.length === originalInfo.segments.length ? 'all' : originalInfo.marked.length ? 'mixed' : 'unresolved'].join('|');
    const changed = st.markerShape != null && st.markerShape !== markerShape;
    st.markerShape = markerShape;
    if (changed) st.markedFullStreak = 0;
    const sustained = adaptive && !idleJob && round > 0 && (st.markedFullStreak || 0) >= 3;
    const reduced = sustained && !lossPriority && !changed && began - (st.lastFullAt ?? -Infinity) < 12000;
    const quick = adaptive && !idleJob && !lossPriority && !changed && round > 0 && (reduced || !sustained && !st.forceFull && began - (st.lastFullAt ?? -Infinity) < 6000);
    if (!quick) st.lastFullAt = began;
    st.forceFull = false;
    const immediate = adaptive && !quick && (round === 0 || lossPriority || changed);
    if (reduced) bump('reducedSearchRounds');
    if (immediate) bump('parallelSearchRounds');
    const interval = adaptive ? 2000 : sweepInterval;
    st.next = began + interval;
    const sweepId = ++sweepSerial;
    let sweepCompleted = false;
    try {
      report({
        sweepStarted: 1,
        sweepId,
        channel: v.root.channel,
        kind: quick ? 'preferred' : 'full',
        intervalMs: interval,
        lossPriority,
        reduced,
        immediate
      });
      warm(v.root, round > 0 && needsMasterRefresh(v.root), sustained && !lossPriority && !changed);
      let pools = [...(v.root.candidates || [])];
      if (freshOnly && routeState && v.root.nativeCandidates) {
        const other = v.root.nativeCandidates.filter(b => key(b.url) !== key(v.url) && masterAvailable(b));
        if (other.length) {
          pools.push({
            type: 'native-variants',
            p: Promise.all(other.map(async b => {
              await ensureBrowserSupport(b);
              return b;
            }))
          });
          stateDiagnostic({catalog: true, type: 'native-variants', variants: other.map(variantLabel)}, v.root.channel);
        }
      }
      if (adaptive) {
        const order = retryOrder(v.root, pools.map(pool => pool.type));
        pools.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
        const selected = quick && !reduced ? chooseQuick(v.root, order) : order[0];
        publishRetryPriority(v.root, order, quick ? 'preferred' : 'full', selected, true);
        if (quick && !reduced) pools = pools.filter(p => p.type === selected);
      }
      const eligible = (b, type) => Date.now() >= (st.avoid.get(variantId(b, type)) || 0);
      let best = null, delayed = null, stop = false, giveFirst;
      const searchController = new AbortController();
      st.searchController = searchController;
      let checked = 0, total = 0, continuityFound = 0, failures = 0;
      const first = new Promise(resolve => {
        giveFirst = resolve;
      });
      const roundEvidence = new Map(), cleanAlternatives = [];
      const compactSearch = adaptive && (logState?.mode === 'adaptive' || logState?.mode === 'minimal');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      function outcome(type, b, message) {
        if (st.epoch !== epoch) return;
        report({
          probeResult: true,
          type,
          label: variantLabel(b),
          outcome: message,
          tokenRef: b.tokenRef,
          ...endpointInfo(b.url)
        });
        if (!compactSearch || /^Selected /.test(message)) diagnose(type, b.resolution + ': ' + message);
      }
      function rank(a, b) {
        return Number(a.v.lower) - Number(b.v.lower) || height(b.v) - height(a.v) || Number(b.v.fps || 0) - Number(a.v.fps || 0) || (adaptive ? sourceScore(v.root, b.v.type) - sourceScore(v.root, a.v.type) : 0) || b.v.bandwidth - a.v.bandwidth;
      }
      async function probe(type, b, lower) {
        if (stop || st.epoch !== epoch) return;
        if (!compactSearch) {
          outcome(type, b, 'Checking media');
          report({probeStarted: 1});
        }
        const evidence = roundEvidence.get(type);
        let x;
        try {
          x = await timed(b.url, {}, {
            type,
            channel: v.root.channel,
            tokenRef: b.tokenRef,
            coalesce: true,
            signal: searchController.signal
          });
        } catch (e) {
          if (stop || st.epoch !== epoch || searchController.signal.aborted) return;
          if (deferredRequest(e)) {
            outcome(type, b, e.message);
            return;
          }
          checked++;
          if (evidence) evidence.finished++;
          failures++;
          outcome(type, b, 'Media request: ' + e.message);
          return;
        }
        if (stop || st.epoch !== epoch || searchController.signal.aborted) return;
        checked++;
        if (evidence) evidence.finished++;
        const candidateInfo = inspect(x, b.url);
        if (routeState) samplePlaylist('candidate', x, b.url, candidateInfo, {channel: v.root.channel, type, label: variantLabel(b), tokenRef: b.tokenRef}, s, originalInfo);
        const aligned = alignment(x, s, st.last, candidateInfo, originalInfo, freshOnly);
        if (aligned.reason || freshOnly) {
          if (aligned.reason?.startsWith('Continuity markers also present')) continuityFound++;
          if (routeState && masterAvailable(b) && browserSupport(b) === true && cleanIndependent(x, b.url, candidateInfo) && (!idleJob || !(Number.isFinite(candidateInfo.upcomingSeconds) && candidateInfo.upcomingSeconds <= 2))) {
            if (evidence) evidence.clean = true;
            const header = playlistHeader(x, candidateInfo);
            const item = {
              x,
              v: {...b, type, lower},
              at: Date.now(),
              mode: 'independent',
              freshness: edge(x, b.url, candidateInfo),
              sequence: header.hasSeq ? header.seq : null
            };
            if (!stop) cleanAlternatives.push(item);
            const freshness = o => Number.isFinite(o.freshness) ? o.freshness : -Infinity;
            if (!delayed || freshness(item) > freshness(delayed) || freshness(item) === freshness(delayed) && rank(item, delayed) < 0) delayed = item;
            outcome(type, b, 'Clean independent source; ' + (aligned.reason || 'aligned, fresh player required'));
            giveFirst(item);
          } else {
            if (!aligned.reason?.startsWith('Continuity markers also present')) failures++;
            outcome(type, b, aligned.reason || 'Fresh player source unavailable or not verified');
          }
          return;
        }
        outcome(type, b, aligned.mode === 'overlap' ? 'Verified overlapping window (' + aligned.count + ' segments)' : 'Verified clean and aligned');
        if (stop) return;
        const result = {x, v: {...b, type, lower}, at: Date.now(), mode: aligned.mode};
        if (!best || rank(result, best) < 0) best = result;
        giveFirst(result);
      }
      async function runPool({type, p}, index, secondary = false) {
        const list = adaptive && !immediate && !reduced && index > 0 ? (await Promise.all([p, wait(Math.min(180, 90 + 30 * (index - 1)))]))[0] : await p;
        if (!list.length || stop || st.epoch !== epoch) return;
        const expiry = optionalMasterExpiry.get(list) || 0;
        if (expiry && expiry <= Date.now() + 2000) return;
        const exactCodec = x => canonicalCodecs(x.codecs) === canonicalCodecs(v.codecs) ? 0 : 1;
        const exact = list.filter(x => eligible(x, type) && compatible(v, x)).sort((a, b) => exactCodec(a) - exactCodec(b) || Math.abs(a.bandwidth - v.bandwidth) - Math.abs(b.bandwidth - v.bandwidth));
        const lower = list.filter(x => eligible(x, type) && lowerCompatible(v, x)).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0) || b.bandwidth - a.bandwidth);
        const ordered = new Map();
        const add = (b, isLower) => {
          if (b && !ordered.has(b.url)) ordered.set(b.url, {b, lower: isLower});
        };
        add(exact[0], false);
        add(lower.at(-1), true);
        for (const b of exact) add(b, false);
        for (const b of lower) add(b, true);
        const all = [...ordered.values()];
        const queue = quick || secondary ? all.slice(0, 2) : all;
        if (reduced && all.length > 2) bump('reducedProbesAvoided', all.length - queue.length);
        total += queue.length;
        if (adaptive) roundEvidence.set(type, {total: queue.length, finished: 0, clean: false});
        if (routeState) for (const b of list) if (!ordered.has(b.url)) report({
          probeResult: true,
          type,
          label: variantLabel(b),
          tokenRef: b.tokenRef,
          ...endpointInfo(b.url),
          outcome: !eligible(b, type) ? 'Temporary cooldown' : browserSupport(b) === false ? 'MSE unsupported' : height(b) < minFallbackHeight ? 'Below quality minimum' : height(b) > height(v) ? 'Above current resolution' : !codecCompatible(v, b) ? 'Different codec configuration' : 'Not eligible for current quality/frame rate'
        });
        if (!queue.length) diagnose(type, 'No eligible codec-compatible variant; available: ' + [...new Set(list.map(x => (height(x) || '?') + 'p'))].join(', '));
        for (let i = 0; i < queue.length; i += parallelPerSource) {
          if (stop || st.epoch !== epoch) return;
          const wave = queue.slice(i, i + parallelPerSource);
          if (compactSearch) report({probeStarted: wave.length, aggregate: true});
          await Promise.allSettled(wave.map(({b, lower}) => probe(type, b, lower)));
        }
      }
      const done = Promise.allSettled(pools.map((pool, index) => runPool(pool, index)));
      await Promise.race([first, done]);
      if (best?.v.lower || !best && delayed) {
        await Promise.race([done, wait(300)]);
      }
      // Only extend an exhausted foreground full sweep. Keep the existing selection,
      // verification, cancellation and request-protection paths for secondary sources.
      if (adaptive && st.epoch === epoch && (best || delayed)) st.secondaryFailures = 0;
      if (adaptive && !quick && !idleJob && !best && !delayed && st.epoch === epoch && !searchController.signal.aborted) {
        if (checked > 0 && !backgroundSuppressNative(v.root.channel)) {
          st.secondaryFailures = Math.min(2, (st.secondaryFailures || 0) + 1);
          const policy = freshPlaybackPolicy(v.root.channel, null);
          if (st.secondaryFailures >= 2 && policy && !policy.hidden && !policy.pip) {
            const type = nextSecondarySource(v.root, Date.now());
            if (type) {
              await raceBudget(Promise.allSettled([runPool({type, p: getMaster(v.root, type, searchController.signal)}, 0, true)]), startupBudget);
              if (best || delayed) st.secondaryFailures = 0;
            }
          }
        }
      }
      stop = true;
      searchController.abort();
      if (st.searchController === searchController) st.searchController = null;
      if (st.epoch === epoch && adaptive) {
        for (const[type, e]of roundEvidence) {
          if (compactSearch) diagnose(type, e.finished + '/' + e.total + ' checked; ' + (e.clean ? 'Verified clean candidate' : 'No verified clean candidate'));
          if (e.clean || !quick && e.total > 0 && e.finished >= e.total) learnSource(v.root, type, e.clean);
          if (e.clean || e.total > 0 && e.finished >= e.total) noteRetry(v.root, type, e.clean, quick ? 'preferred' : 'full', e.finished, false);
        }
        if (roundEvidence.size) publishRetryPriority(v.root);
      }
      if (st.epoch === epoch) {
        const allMarked = total > 0 && checked === total && continuityFound === checked && failures === 0;
        if (!quick && allMarked) st.markedFullStreak = Math.min(3, (st.markedFullStreak || 0) + 1);
        else if (!allMarked) {
          st.markedFullStreak = 0;
          if (reduced && !best && !delayed) st.forceFull = true;
        }
        st.next = Math.max(st.next, Date.now() + interval);
        sweepCompleted = true;
        report({
          sweepFinished: true,
          sweepId,
          channel: v.root.channel,
          kind: quick ? 'preferred' : 'full',
          intervalMs: interval,
          lossPriority,
          reduced,
          immediate,
          checked,
          total,
          continuityFound,
          failures,
          selected: best ? 'Aligned' : delayed ? 'Independent' : 'None'
        });
      }
      if (best && st.epoch === epoch) {
        diagnose(best.v.type, 'Selected ' + variantLabel(best.v));
        outcome(best.v.type, best.v, best.mode === 'overlap' ? 'Selected overlapping window' : 'Selected clean and aligned');
        return best;
      }
      if (delayed && st.epoch === epoch && !backgroundSuppressNative(v.root.channel)) {
        const standbys = standbyList(cleanAlternatives, delayed);
        report({
          routeCandidate: true,
          ...(idleJob ? {idleSearchId: idleJob.id} : {}),
          channel: v.root.channel,
          variant: delayed.v.url,
          master: materializeMaster(delayed.v),
          renditionChoices: sourceGroup(delayed.v),
          verifiedAt: delayed.at,
          verifiedEdge: Number.isFinite(delayed.freshness) ? delayed.freshness : null,
          verifiedSeq: delayed.sequence,
          candidateHeight: height(delayed.v),
          candidateFps: Number(delayed.v.fps) || 0,
          nativeHeight: height(v),
          nativeUrl: v.url,
          nativeOriginal: nativeDescriptor(v),
          nativeOriginalVariants: sourceGroup(v),
          standbys,
          count: standbys.length,
          label: variantLabel(delayed.v),
          type: delayed.v.type,
          tokenRef: delayed.v.tokenRef,
          ...endpointInfo(delayed.v.url),
          \u0070\u0072\u0065Roll: originalInfo.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c'
        });
        return{routeCandidateFound: true};
      }
      return null;
    } finally {
      if (!sweepCompleted) report({sweepCancelled: true, sweepId, channel: v.root.channel});
    }
  }
