  const standbyTtl = 90000, standbyLimit = 6;
  let standbyBusy = null, standbyOptional = false;

  function standbyDescriptor(item) {
    const b = item.v;
    return{
      variant: b.url,
      master: materializeMaster(b),
      label: variantLabel(b),
      type: b.type,
      tokenRef: b.tokenRef,
      resolution: b.resolution,
      codecs: b.codecs,
      fps: b.fps,
      bandwidth: b.bandwidth,
      verifiedAt: item.at,
      renditionChoices: sourceGroup(b)
    };
  }

  function standbyList(items, selected) {
    const sorted = items.filter(x => x.v.url !== selected.v.url).sort((a, b) => height(b.v) - height(a.v) || b.at - a.at);
    const out = [], urls = new Set(), typesSeen = new Set([selected.v.type]);
    function add(x) {
      if (out.length < standbyLimit && !urls.has(x.v.url)) {
        out.push(standbyDescriptor(x));
        urls.add(x.v.url);
        typesSeen.add(x.v.type);
      }
    }
    for (const x of sorted) if (!typesSeen.has(x.v.type)) add(x);
    for (const x of sorted) add(x);
    return out;
  }

  async function recoverStandby(route, info, optional = false, baseline = NaN, pass = null) {
    if (route.nativePinned || route.qualitySwitch || route.standbyHops >= 2 || standbyBusy === route.id) return false;
    const now = Date.now(), \u0070\u0072\u0065Roll = info.roll ? info.roll === '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : undefined;
    // A routed backup that became unusable almost immediately warrants one
    // additional fresh verification before another player reset.
    const started = Math.max(route.verifiedAt || 0, route.routedAt || 0);
    const rapid = !optional && started > 0 && now >= started && now - started < 5000;
    let shortlist = (route.standbys || []).filter(b => b.variant !== route.variant && now - b.verifiedAt <= standbyTtl && now >= b.verifiedAt).slice(0, standbyLimit);
    if (pass?.reduced && shortlist.length > 2) {
      const offset = pass.cursor % shortlist.length;
      pass.cursor = offset + 2;
      bump('passProbesAvoided', shortlist.length - 2);
      shortlist = [...shortlist.slice(offset), ...shortlist.slice(0, offset)].slice(0, 2);
    }
    if (!shortlist.length) return false;
    standbyBusy = route.id;
    standbyOptional = optional;
    const signal = routeSignal(route);
    if (!optional) routeEvent(route, 'standby-checking', {count: shortlist.length, \u0070\u0072\u0065Roll, roll: info.roll});
    try {
      const verified = [], evidence = new Map();
      let closed = false, launched = 0;
      async function probe(b, wave, priorEdge = null) {
        launched++;
        const e = evidence.get(b.type) || {total: 0, finished: 0, marked: 0, clean: false};
        evidence.set(b.type, e);
        e.total++;
        let result = 'Request failed';
        try {
          await ensureBrowserSupport(b);
          if (closed || activeRoute()?.id !== route.id) {
            result = 'Deadline or route changed';
            return;
          }
          if (browserSupport(b) !== true) {
            result = 'Codec not confirmed';
            return;
          }
          const x = await timed(b.variant, {}, {
            type: b.type,
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal,
            recovery: true
          });
          if (closed || activeRoute()?.id !== route.id) {
            result = 'Deadline or route changed';
            return;
          }
          const p = inspect(x, b.variant);
          if (!cleanIndependent(x, b.variant, p)) {
            if (p.hasContinuityMarkers) e.marked++;
            result = p.hasContinuityMarkers ? 'Continuity markers present' : 'Invalid playlist';
            return;
          }
          if (Number.isFinite(p.upcomingSeconds) && p.upcomingSeconds <= 2) {
            result = 'Continuity marker imminent';
            return;
          }
          const currentEdge = edge(x, b.variant, p);
          if (wave === 3 && (!Number.isFinite(priorEdge) || !Number.isFinite(currentEdge) || currentEdge < priorEdge) || optional && (!Number.isFinite(currentEdge) || Number.isFinite(baseline) && currentEdge < baseline - 2000)) {
            result = 'Missing or stale timeline';
            return;
          }
          result = 'Clean reverified';
          e.clean = true;
          verified.push({...b, verifiedAt: Date.now(), edge: currentEdge, rapidReverified: wave === 3});
        } catch (error) {
          if (deferredRequest(error)) result = error.message;
        } finally {
          if (!closed && !result.startsWith('Request deferred:')) e.finished++;
          report({
            standbyCheck: true,
            channel: route.channel,
            id: route.id,
            type: b.type,
            label: b.label,
            tokenRef: b.tokenRef,
            result,
            wave,
            late: closed,
            ...endpointInfo(b.variant)
          });
        }
      }
      const first = Promise.all(shortlist.slice(0, 4).map(b => probe(b, 1)));
      const plan = (async() => {
        await raceBudget(first, 450);
        if (!closed && activeRoute()?.id === route.id && !verified.length && shortlist.length > 4) {
          if (!optional) routeEvent(route, 'standby-wave', {count: shortlist.length - 4, wave: 2, reason: 'Checking remaining alternatives'});
          await Promise.all([first, Promise.all(shortlist.slice(4).map(b => probe(b, 2)))]);
        } else await first;
        if (rapid && !closed && activeRoute()?.id === route.id && verified.length) {
          const candidates = verified.slice().sort((a, b) => (b.edge ?? -Infinity) - (a.edge ?? -Infinity) || height(b) - height(a)).slice(0, 2);
          verified.length = 0;
          bump('rapidStandbyRechecks', candidates.length);
          await Promise.all(candidates.map(b => probe(b, 3, b.edge)));
        }
      })();
      const result = await raceBudget(plan, 1250);
      closed = true;
      if (activeRoute()?.id !== route.id) return true;
      const root = roots.get(route.channel);
      if (!optional || optionalPassRecoveryAllowed(route)) for (const[type, e]of evidence) {
        if (pass) {pass.checked += e.total; pass.marked += e.marked;}
        if (e.clean || (!optional ? e.finished === e.total : e.marked === e.total && e.finished === e.total)) noteRetry(root, type, e.clean, optional ? 'pass-standby' : 'standby', e.finished, false);
      }
      if (root && evidence.size && (!optional || optionalPassRecoveryAllowed(route))) publishRetryPriority(root);
      const good = verified.filter(b => !rapid || b.rapidReverified === true);
      const best = good.sort((a, b) => (Number.isFinite(b.edge) ? b.edge : -Infinity) - (Number.isFinite(a.edge) ? a.edge : -Infinity) || height(b) - height(a))[0];
      if (!best) {
        if (!optional) routeEvent(route, 'standby-exhausted', {
          reason: result?.timedOut ? 'Deadline expired' : 'No clean secondary backup',
          \u0070\u0072\u0065Roll,
          count: launched
        });
        return false;
      }
      if (!optional || optionalPassRecoveryAllowed(route)) routeEvent(route, optional ? 'pass-standby-ready' : 'standby-ready', {
        verifiedAt: best.verifiedAt,
        \u0070\u0072\u0065Roll,
        roll: info.roll,
        candidate: {
          variant: best.variant,
          master: best.master,
          label: best.label,
          type: best.type,
          tokenRef: best.tokenRef,
          renditionChoices: best.renditionChoices,
          candidateHeight: height(best),
          candidateFps: Number(best.fps) || 0
        },
        standbys: good.filter(b => b.variant !== best.variant).map(({edge, ...b}) => b),
        count: good.length
      });
      return true;
    } finally {
      if (standbyBusy === route.id) {
        standbyBusy = null;
        standbyOptional = false;
      }
    }
  }
