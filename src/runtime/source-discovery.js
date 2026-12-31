  function raceBudget(p, ms) {
    let timer;
    return Promise.race([p, new Promise(resolve => {
      timer = setTimeout(() => resolve({timedOut: true}), ms);
    })]).finally(() => clearTimeout(timer));
  }

  let lossSearchBurst = null, sweepSerial = 0;
  const discoveryOwners = new Map();

  function retainedLossSearchAllowed(channel, now = Date.now()) {
    const loss = routeState?.recoverySearch;
    if (!loss || loss.channel !== channel || now >= (loss.queuedUntil || 0)) return true;
    const policy = freshPlaybackPolicy(channel, null);
    return !!(loss.alternativeQueued === false && Number.isFinite(loss.resetReturnedAt) && now >= loss.at && now < loss.until &&
      (lossSearchBurst?.id !== loss.id || lossSearchBurst.count < 3) && policy && !policy.hidden && !policy.pip && !policy.intentionalPause);
  }

  function distinctLossSource(loss, type, tokenRef) {
    return !!(loss && type !== loss.type && tokenRef && tokenRef !== loss.tokenRef);
  }

  function useLossSearchBurst(channel, now) {
    const recovery = routeState?.recoverySearch;
    if (!recovery || recovery.channel !== channel || now >= recovery.until || now < recovery.at) return false;
    if (lossSearchBurst?.id !== recovery.id) lossSearchBurst = {id: recovery.id, count: 0};
    if (lossSearchBurst.count >= 3) return false;
    lossSearchBurst.count++;
    lossSearchBurst.nextAt = now + 2000;
    bump('lossPrioritySweeps');
    return true;
  }

  async function discover(v, s, st, idleJob = null) {
    if (!routeState) return null;
    const epoch = st.epoch;
    if (!retainedLossSearchAllowed(v.root.channel) || activeRoute()) return null;
    if (discoveryOwners.has(v.root.channel)) {
      bump('concurrentDiscoverySkipped');
      return null;
    }
    const recovery = routeState.recoverySearch;
    if (Date.now() < st.next || recovery?.channel === v.root.channel && lossSearchBurst?.id === recovery.id && Date.now() < (lossSearchBurst.nextAt || 0)) return null;
    const round = st.attempts++, began = Date.now();
    const lossPriority = useLossSearchBurst(v.root.channel, began);
    const loss = lossPriority ? routeState.recoverySearch : null;
    const originalInfo = inspect(s, v.url);
    const markerShape = [originalInfo.roll, originalInfo.marked.length === originalInfo.segments.length ? 'all' : originalInfo.marked.length ? 'mixed' : 'unresolved'].join('|');
    const changed = st.markerShape != null && st.markerShape !== markerShape;
    st.markerShape = markerShape;
    if (changed) st.markedFullStreak = 0;
    const sustained = !idleJob && round > 0 && (st.markedFullStreak || 0) >= 3;
    const reduced = sustained && !lossPriority && !changed && began - (st.lastFullAt ?? -Infinity) < 12000;
    const quick = !idleJob && !lossPriority && !changed && round > 0 && (reduced || !sustained && !st.forceFull && began - (st.lastFullAt ?? -Infinity) < 6000);
    if (!quick) st.lastFullAt = began;
    st.forceFull = false;
    const immediate = !quick && (round === 0 || lossPriority || changed);
    if (reduced) bump('reducedSearchRounds');
    if (immediate) bump('parallelSearchRounds');
    const interval = 2000;
    st.next = began + interval;
    const sweepId = ++sweepSerial;
    let sweepCompleted = false;
    discoveryOwners.set(v.root.channel, sweepId);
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
      if (v.root.nativeCandidates) {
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
      {
        const order = retryOrder(v.root, pools.map(pool => pool.type)).sort((a, b) => Number(a === loss?.type) - Number(b === loss?.type));
        pools.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
        const selected = quick && !reduced ? chooseQuick(v.root, order) : order[0];
        publishRetryPriority(v.root, order, quick ? 'preferred' : 'full', selected, true);
        if (quick && !reduced) pools = pools.filter(p => p.type === selected);
      }
      let delayed = null, stop = false, giveFirst;
      const searchController = new AbortController();
      st.searchController = searchController;
      let checked = 0, total = 0, continuityFound = 0, failures = 0;
      const first = new Promise(resolve => {
        giveFirst = resolve;
      });
      const roundEvidence = new Map(), cleanAlternatives = [];
      const compactSearch = logState?.mode === 'adaptive' || logState?.mode === 'minimal';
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
        return Number(a.v.lower) - Number(b.v.lower) || height(b.v) - height(a.v) || Number(b.v.fps || 0) - Number(a.v.fps || 0) || (sourceScore(v.root, b.v.type) - sourceScore(v.root, a.v.type)) || (a.broadcastDistance != null && b.broadcastDistance != null ? a.broadcastDistance - b.broadcastDistance : 0) || b.v.bandwidth - a.v.bandwidth;
      }
      async function probe(type, b, lower) {
        if (stop || st.epoch !== epoch) return;
        if (!compactSearch) {
          outcome(type, b, 'Checking media');
          report({probeStarted: 1});
        }
        const evidence = roundEvidence.get(type);
        let x, cached;
        try {
          cached = !b.peerText && reusePreparedMedia(v.root.channel, b, searchController.signal);
          x = b.peerText || cached?.text || await timed(b.url, {}, {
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
        samplePlaylist('candidate', x, b.url, candidateInfo, {channel: v.root.channel, type, label: variantLabel(b), tokenRef: b.tokenRef}, s, originalInfo);
        const aligned = alignment(x, s, st.last, candidateInfo, originalInfo);
        {
          if (aligned.reason?.startsWith('Continuity markers also present')) continuityFound++;
          if (masterAvailable(b) && browserSupport(b) === true && cleanIndependent(x, b.url, candidateInfo) && (!idleJob || !(Number.isFinite(candidateInfo.upcomingSeconds) && candidateInfo.upcomingSeconds <= 2))) {
            if (evidence) evidence.clean = true;
            if (!cached) retainMedia(v.root.channel, b, x, candidateInfo);
            const header = playlistHeader(x, candidateInfo);
            const {peerText, peerAt, ...candidateVariant} = b;
            const item = {
              v: {...candidateVariant, type, lower},
              at: b.peerAt || cached?.at || Date.now(),
              freshness: edge(x, b.url, candidateInfo),
              sequence: header.hasSeq ? header.seq : null,
              broadcastDistance: Number.isSafeInteger(candidateInfo.liveSequence) && Number.isSafeInteger(originalInfo.liveSequence) ? Math.abs(candidateInfo.liveSequence - originalInfo.liveSequence) : null
            };
            if (!stop) cleanAlternatives.push(item);
            const freshness = o => Number.isFinite(o.freshness) ? o.freshness : -Infinity;
            const previousEdge = delayed && freshness(delayed), nextEdge = freshness(item);
            const comparable = delayed && (nextEdge === previousEdge || Math.abs(nextEdge - previousEdge) <= 2000);
            const distinct = distinctLossSource(loss, item.v.type, item.v.tokenRef);
            const previousDistinct = delayed && distinctLossSource(loss, delayed.v.type, delayed.v.tokenRef);
            if (!delayed || (comparable && distinct !== previousDistinct ? distinct : nextEdge > previousEdge || nextEdge === previousEdge && rank(item, delayed) < 0)) delayed = item;
            outcome(type, b, 'Clean independent source; ' + (aligned.reason || 'aligned, fresh player required'));
            giveFirst(item);
          } else {
            if (!aligned.reason?.startsWith('Continuity markers also present')) failures++;
            outcome(type, b, aligned.reason || 'Fresh player source unavailable or not verified');
          }
          return;
        }

      }
      async function runPool({type, p}, index, secondary = false) {
        const list = !immediate && !reduced && index > 0 ? (await Promise.all([p, wait(Math.min(180, 90 + 30 * (index - 1)))]))[0] : await p;
        if (!list.length || stop || st.epoch !== epoch) return;
        const expiry = optionalMasterExpiry.get(list) || 0;
        if (expiry && expiry <= Date.now() + 2000) return;
        const exactCodec = x => canonicalCodecs(x.codecs) === canonicalCodecs(v.codecs) ? 0 : 1;
        const exact = list.filter(x => compatible(v, x)).sort((a, b) => exactCodec(a) - exactCodec(b) || Math.abs(a.bandwidth - v.bandwidth) - Math.abs(b.bandwidth - v.bandwidth));
        const lower = list.filter(x => lowerCompatible(v, x)).sort((a, b) => height(b) - height(a) || Number(b.fps || 0) - Number(a.fps || 0) || b.bandwidth - a.bandwidth);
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
        roundEvidence.set(type, {total: queue.length, finished: 0, clean: false});
        for (const b of list) if (!ordered.has(b.url)) report({
          probeResult: true,
          type,
          label: variantLabel(b),
          tokenRef: b.tokenRef,
          ...endpointInfo(b.url),
          outcome: browserSupport(b) === false ? 'MSE unsupported' : height(b) < minFallbackHeight ? 'Below quality minimum' : height(b) > height(v) ? 'Above current resolution' : !codecCompatible(v, b) ? 'Different codec configuration' : 'Not eligible for current quality/frame rate'
        });
        if (!queue.length) diagnose(type, 'No eligible codec-compatible variant; available: ' + [...new Set(list.map(x => (height(x) || '?') + 'p'))].join(', '));
        for (let i = 0; i < queue.length; i += parallelPerSource) {
          if (stop || st.epoch !== epoch) return;
          const wave = queue.slice(i, i + parallelPerSource);
          if (compactSearch) report({probeStarted: wave.length, aggregate: true});
          await Promise.allSettled(wave.map(({b, lower}) => probe(type, b, lower)));
        }
      }
      const peer = !idleJob && peerCandidate(v, originalInfo);
      if (peer && !searchController.signal.aborted && st.epoch === epoch) {
        const b = {...peer.variant, peerText: peer.text, peerAt: peer.at};
        total++;
        roundEvidence.set('peer-player', {total: 1, finished: 0, clean: false});
        await probe('peer-player', b, false);
      }
      const done = delayed ? Promise.resolve([]) : Promise.allSettled(pools.map((pool, index) => runPool(pool, index)));
      await Promise.race([first, done]);
      if (delayed) {
        await Promise.race([done, wait(300)]);
      }
      // Only extend an exhausted foreground full sweep. Keep the existing selection,
      // verification, cancellation and request-protection paths for secondary sources.
      if (st.epoch === epoch && delayed) st.secondaryFailures = 0;
      if (!quick && !idleJob && !delayed && st.epoch === epoch && !searchController.signal.aborted) {
        if (checked > 0 && !backgroundSuppressNative(v.root.channel)) {
          st.secondaryFailures = Math.min(2, (st.secondaryFailures || 0) + 1);
          const policy = freshPlaybackPolicy(v.root.channel, null);
          if (st.secondaryFailures >= 2 && policy && !policy.hidden && !policy.pip) {
            const type = nextSecondarySource(v.root, Date.now());
            if (type) {
              await raceBudget(Promise.allSettled([runPool({type, p: getMaster(v.root, type, searchController.signal)}, 0, true)]), startupBudget);
              if (delayed) st.secondaryFailures = 0;
            }
          }
        }
      }
      stop = true;
      searchController.abort();
      if (st.searchController === searchController) st.searchController = null;
      if (st.epoch === epoch) {
        for (const[type, e]of roundEvidence) {
          if (compactSearch) diagnose(type, e.finished + '/' + e.total + ' checked; ' + (e.clean ? 'Verified clean candidate' : 'No verified clean candidate'));
          if (type !== 'peer-player' && (e.clean || !quick && e.total > 0 && e.finished >= e.total)) learnSource(v.root, type, e.clean);
          if (e.clean || e.total > 0 && e.finished >= e.total) noteRetry(v.root, type, e.clean, quick ? 'preferred' : 'full', e.finished, false);
        }
        if (roundEvidence.size) publishRetryPriority(v.root);
      }
      if (st.epoch === epoch) {
        const allMarked = total > 0 && checked === total && continuityFound === checked && failures === 0;
        if (!quick && allMarked) st.markedFullStreak = Math.min(3, (st.markedFullStreak || 0) + 1);
        else if (!allMarked) {
          st.markedFullStreak = 0;
          if (reduced && !delayed) st.forceFull = true;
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
          selected: delayed ? 'Independent' : 'None'
        });
      }
      if (delayed && st.epoch === epoch && !activeRoute() && !backgroundSuppressNative(v.root.channel) && (!loss || routeState.recoverySearch?.id === loss.id)) {
        if (distinctLossSource(loss, delayed.v.type, delayed.v.tokenRef)) bump('lossAlternativeCandidates');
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
      if (discoveryOwners.get(v.root.channel) === sweepId) discoveryOwners.delete(v.root.channel);
      if (!sweepCompleted) report({sweepCancelled: true, sweepId, channel: v.root.channel});
    }
  }
