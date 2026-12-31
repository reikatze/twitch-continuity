  const historyWindow = 8;

  function sourceHistory(root, type) {
    if (!root.sourceHistory) root.sourceHistory = new Map();
    if (!root.sourceHistory.has(type)) root.sourceHistory.set(type, []);
    return root.sourceHistory.get(type);
  }

  function sourceScore(root, type) {
    const history = sourceHistory(root, type);
    const clean = history.filter(Boolean).length;
    const priorClean = type === 'embed' ? 2 : 1, priorTotal = type === 'embed' ? 3 : 2;
    return(priorClean + clean) / (priorTotal + history.length);
  }

  function sourceOrder(root, names) {
    return[...names].sort((a, b) => sourceScore(root, b) - sourceScore(root, a) || Number(b === 'embed') - Number(a === 'embed'));
  }

  function retryState(root) {
    const now = Date.now();
    if (!root.retry || now - root.retry.at > 120000) root.retry = {
      at: now,
      streak: new Map(),
      last: new Map(),
      quick: new Map(),
      turn: 0
    };
    root.retry.at = now;
    return root.retry;
  }

  function clearRetry(root) {
    if (root?.retry) {
      root.retry = null;
      if (root.priorityNames) publishRetryPriority(root);
    }
  }

  function penalty(root, type) {
    return Math.min(0.48, Math.max(0, (root.retry?.streak.get(type) || 0) - 1) * 0.16);
  }

  function retryScore(root, type) {
    return Math.max(0.02, sourceScore(root, type) - penalty(root, type));
  }

  function retryOrder(root, names) {
    retryState(root);
    return[...names].sort((a, b) => retryScore(root, b) - retryScore(root, a) || sourceScore(root, b) - sourceScore(root, a) || Number(b === 'embed') - Number(a === 'embed'));
  }

  function publishRetryPriority(root, names = root.priorityNames || types, kind = 'ranking-update', selected = null, force = false) {
    root.priorityNames = [...names];
    const order = root.retry ? retryOrder(root, names) : sourceOrder(root, names), joined = order.join(' > ');
    if (!force && joined === root.priorityOrder) return;
    root.priorityOrder = joined;
    report({
      sourcePriority: true,
      channel: root.channel,
      kind,
      type: selected || order[0],
      order: joined,
      variants: order.map(type => type + ': ' + Math.round(retryScore(root, type) * 100) + '% effective; ' + Math.round(sourceScore(root, type) * 100) + '% long-term; penalty ' + Math.round(penalty(root, type) * 100))
    });
  }

  function chooseQuick(root, ordered) {
    if (!ordered.length) return undefined;
    const state = retryState(root);
    const eligible = ordered.filter(type => types.includes(type));
    const candidates = (eligible.length ? eligible : ordered).slice();
    candidates.sort((a, b) => (state.quick.get(a) || 0) - (state.quick.get(b) || 0) || ordered.indexOf(a) - ordered.indexOf(b));
    const selected = candidates[0];
    state.quick.set(selected, ++state.turn);
    return selected;
  }

  function noteRetry(root, type, clean, kind, checked, publish = true, routeId = null) {
    if (!root || ![...types, ...secondaryTypes, 'native-variants'].includes(type)) return;
    const state = retryState(root), old = state.streak.get(type) || 0;
    const prev = state.last.get(type), now = Date.now();
    const overlap = prev && now - prev.at < 1000 && kind !== 'route-loss';
    const streak = clean ? 0 : overlap ? old : Math.min(5, old + 1);
    state.streak.set(type, streak);
    if (!overlap || clean) state.last.set(type, {at: now, clean});
    report({
      sourceRetry: true,
      channel: root.channel,
      type,
      kind,
      checked,
      routeId,
      clean: !!clean,
      failureStreak: streak,
      baseScore: Math.round(sourceScore(root, type) * 100),
      penaltyPoints: Math.round(penalty(root, type) * 100),
      effectiveScore: Math.round(retryScore(root, type) * 100),
      result: clean ? 'Clean source verified' : 'No verified clean candidate'
    });
    if (publish) publishRetryPriority(root);
  }

  function learnSource(root, type, success, force = false) {
    const history = sourceHistory(root, type);
    if (!root.lastLearnAt) root.lastLearnAt = new Map();
    const now = Date.now(), previous = root.lastLearnAt.get(type);
    if (!force && previous !== undefined && now - previous < 1500 && history.length) {
      if (!success || history.at(-1)) return;
      history[history.length - 1] = true;
    } else {
      history.push(!!success);
      if (history.length > historyWindow) history.shift();
      root.lastLearnAt.set(type, now);
    }
    report({
      sourceLearning: true,
      channel: root.channel,
      type,
      result: success ? 'Verified clean candidate' : 'No verified candidate',
      cleanRounds: history.filter(Boolean).length,
      totalRounds: history.length,
      score: Math.round(sourceScore(root, type) * 100)
    });
  }

  // Limit additional requests across every session sharing the same channel root.
  function nextSecondarySource(root, now) {
    if (now - (root.secondaryProbeAt ?? -Infinity) < 12000) return null;
    root.secondaryProbeAt = now;
    const index = root.secondaryCursor ?? 0;
    root.secondaryCursor = (index + 1) % secondaryTypes.length;
    return secondaryTypes[index];
  }

  function masterDue(pool, now, age = masterRefreshInterval) {
    const expiry = pool?.list && optionalMasterExpiry.get(pool.list) || 0;
    return !pool || now - (pool.at || 0) >= (pool.reserve ? 1800000 : age) || !!expiry && expiry <= now + 5000;
  }

  function needsMasterRefresh(root) {
    const now = Date.now();
    return !root.candidates || root.candidates.some(pool => masterDue(pool, now));
  }

  function warm(root, force = false, selective = false) {
    if (!routeState) {
      bump('disabledBackupWarmupsSkipped');
      return;
    }
    if (root.pending || (!force && Date.now() - root.warmed < 20000)) {
      bump('warmReuse');
      return;
    }
    const now = Date.now();
    const order = sourceOrder(root, types);
    const prior = new Map((root.candidates || []).map(pool => [pool.type, pool]));
    const stale = order.filter(type => masterDue(prior.get(type), now));
    const urgent = stale.filter(type => masterDue(prior.get(type), now, 24000));
    // Keep an upper age bound and refresh near-expiry catalogs immediately.
    // Otherwise stagger at most one overdue source during sustained searches.
    const selected = selective && prior.size === order.length ? new Set([...urgent, ...stale.filter(t => !urgent.includes(t)).sort((a, b) => prior.get(a).at - prior.get(b).at).slice(0, urgent.length ? 0 : 1)]) : new Set(order);
    if (!selected.size) {
      bump('warmReuse');
      return;
    }
    const current = order.map(type => {
      const retained = reservePool(root.channel, type);
      if (retained) {
        bump('reserveMasterReuses');
        return retained;
      }
      if ((!selected.has(type) || prior.get(type)?.preparing) && prior.has(type)) {
        bump('selectiveMasterReuses');
        return prior.get(type);
      }
      if (selective) bump('selectiveMasterRefreshes');
      const pool = {type, at: now, list: null, p: null};
      pool.p = getMaster(root, type).then(list => {
        pool.list = list;
        return list;
      });
      return pool;
    });
    root.candidates = root.pending = current;
    for (const pool of current) delete pool.preparing;
    root.warmed = Math.min(...current.map(pool => pool.at));
    Promise.allSettled(current.map(x => x.p)).then(() => {
      if (root.pending === current) root.pending = null;
    });
  }

  function prepareUpcoming(v, info) {
    if (!routeState || info.hasContinuityMarkers || !Number.isFinite(info.upcomingStart)) return;
    const root = v.root, now = Date.now();
    if (!root) return;
    if (root.upcomingStart === info.upcomingStart || now - (root.upcomingAt ?? -Infinity) < 12000) return;
    root.upcomingStart = info.upcomingStart;
    root.upcomingAt = now;
    const reuse = !!root.pending || now - root.warmed < 3000;
    if (!reuse) warm(root, true);
    primeMedia(v, info);
    report({
      continuityPreparation: true,
      channel: root.channel,
      roll: info.roll,
      upcomingSeconds: Math.round(info.upcomingSeconds * 100) / 100,
      result: reuse ? 'Using recently warmed masters' : 'Refreshing backup masters',
      tokenRef: v.tokenRef,
      kind: v.kind || 'native'
    });
  }

  function register(channel, url, list, raw = null, requestUrl = null, masterPlan = null) {
    const work = beginWork();
    try {
      const existing = roots.get(channel);
      const root = existing || {
        channel,
        url,
        warmed: 0,
        pending: null,
        candidates: null
      };
      root.url = url;
      takePreparation(root);
      root.lastSeen = Date.now();
      newestRoot = root;
      roots.set(channel, root);
      if (raw && routeState) {
        const u = new URL(url),
          requestedRoot = requestUrl ? new URL(requestUrl) : u,
          req = /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(requestedRoot.hostname) && /\/channel\/hls\//i.test(requestedRoot.pathname) ? requestedRoot : u,
          tokenRef = tokenMetadata({
          value: req.searchParams.get('token') || u.searchParams.get('token'),
          signature: req.searchParams.get('sig') || u.searchParams.get('sig')
        }, req.searchParams.get('player_type') || u.searchParams.get('player_type') || 'native', req.searchParams.get('platform') || u.searchParams.get('platform') || 'web', 'native-master', channel);
        const plan = masterPlan || (list.length ? indexMaster(normalizedMaster(raw, url)) : null);
        if (plan && list.length > 1) bump('masterReuse', list.length - 1);
        for (const item of list) {
          item.tokenRef = tokenRef;
          item.masterPlan = plan;
        }
        if (plan) masterGroups.set(plan, list);
        root.nativeCandidates = list;
        masterDiagnostics('native-variants', channel, tokenRef, list);
      }
      root.currentVariantKeys = new Set(list.map(v => key(v.url)));
      for (const v of list) variants.set(key(v.url), {...v, root, lastSeen: Date.now()});
      cachePeaks();
      pruneCaches();
      return root;
    } finally {
      endWork(work);
    }
  }

