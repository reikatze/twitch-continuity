  // A single prospective channel, with request cancellation and no persistent credentials.
  let prospective = null;
  const preparedMedia = new Map(), peerMedia = new Map();
  const mediaRetentionMs = 2500, peerRetentionMs = 6000;
  let lastPeerPublication = null, peerRefSerial = 0;

  function cancelPreparation() {
    if (!prospective) return;
    clearTimeout(prospective.timer);
    prospective.controller.abort();
    prospective = null;
    bump('preparationCancelled');
  }

  function prepareChannel(channel, address = null) {
    if (reserveConfig() || !routeState?.preparationEnabled || routeState.current || !/^[a-z0-9_]{1,25}$/.test(channel)) return;
    if (routeState.backgroundPolicy?.hidden || routeState.backgroundPolicy?.pip || routeState.backgroundPolicy?.intentionalPause) return;
    if (prospective?.channel === channel && Date.now() - prospective.at < 12000) return;
    cancelPreparation();
    if (roots.get(channel)?.pending || roots.get(channel)?.candidates?.every(p => !masterDue(p, Date.now()))) return;
    let u;
    try {
      if (address) u = new URL(address);
      else {
        if (!newestRoot || newestRoot.channel === channel) return;
        const previous = new URL(newestRoot.url);
        u = new URL(previous.origin + previous.pathname.replace(/[^/]+\.m3u8$/i, channel + '.m3u8'));
        for (const name of ['allow_source', 'allow_audio_only', 'allow_spectre', 'fast_bread', 'supported_codecs']) {
          if (previous.searchParams.has(name)) u.searchParams.set(name, previous.searchParams.get(name));
        }
      }
      if (u.protocol !== 'https:' || u.hostname !== 'usher.ttvnw.net' || !new RegExp('^/api/(?:v2/)?channel/hls/' + channel + '\\.m3u8$', 'i').test(u.pathname)) return;
    } catch { return; }
    const controller = new AbortController(), now = Date.now();
    const root = {channel, url: u.href, warmed: now};
    const job = {channel, at: now, controller, pools: [], mediaTasks: [], timer: null};
    prospective = job;
    job.timer = setTimeout(() => { if (prospective === job) cancelPreparation(); }, 12000);
    // Prepare only the two preferred sources; normal warming fills the remaining pools.
    for (const type of sourceOrder(roots.get(channel) || root, types).slice(0, 2)) {
      const pool = {type, at: now, list: null, p: null, preparing: true};
      pool.p = getMaster(root, type, controller.signal).then(list => {
        pool.list = list;
        return list;
      }).catch(() => []);
      job.pools.push(pool);
      // One small, supported rendition establishes the session without waiting on the native player.
      const task = pool.p.then(async list => {
        if (controller.signal.aborted || routeState.current || routeState.backgroundPolicy?.hidden || routeState.backgroundPolicy?.pip || routeState.backgroundPolicy?.intentionalPause) return;
        const variant = list.filter(b => masterAvailable(b) && browserSupport(b) === true && height(b) >= Math.max(144, minFallbackHeight || 144)).sort((a, b) => Math.abs(height(a) - 720) - Math.abs(height(b) - 720))[0];
        if (!variant || (optionalMasterExpiry.get(list) || Infinity) <= Date.now() + 2000) return;
        bump('warmMediaChecks');
        const text = await timed(variant.url, {}, {type, channel, tokenRef: variant.tokenRef, coalesce: true, signal: controller.signal});
        if (!controller.signal.aborted) retainMedia(channel, variant, text, inspect(text, variant.url));
      }).catch(() => {});
      job.mediaTasks.push(task);
    }
    bump('earlyPreparationStarts');
  }

  function takePreparation(root) {
    if (!prospective || prospective.channel !== root.channel) return;
    if (Date.now() - prospective.at >= 12000) { cancelPreparation(); return; }
    const job = prospective;
    clearTimeout(job.timer);
    prospective = null;
    root.candidates = job.pools.filter(p => p.list === null || p.list.length > 0);
    root.preparationController = job.controller;
    void Promise.allSettled(job.mediaTasks).then(() => {
      if (root.preparationController === job.controller) root.preparationController = null;
    });
    root.warmed = 0;
    bump('earlyPreparationReuses');
  }

  if (routeState) {
    routeState.prepareChannel = (channel, speculate = true) => {
      routeState.expectedChannel = channel || '';
      cancelReserves(channel || null);
      if (prospective && prospective.channel !== channel) cancelPreparation();
      for (const root of roots.values()) if (root.channel !== channel && root.preparationController) {
        root.preparationController.abort();
        root.preparationController = null;
        bump('preparationCancelled');
      }
      preparedMedia.clear();
      peerMedia.clear();
      lastPeerPublication = null;
      if (channel && speculate) prepareChannel(channel);
    };
    routeState.cancelPreparation = cancelPreparation;
  }

  function retainMedia(channel, variant, text, info, at = Date.now()) {
    if (!routeState?.preparationEnabled || variant.peerText || typeof text !== 'string' || text.length > 65536 || !cleanIndependent(text, variant.url, info) || !Number.isFinite(edge(text, variant.url, info))) return;
    const id = channel + '|' + variant.url;
    preparedMedia.delete(id);
    preparedMedia.set(id, {text, at});
    while (preparedMedia.size > 4) preparedMedia.delete(preparedMedia.keys().next().value);
    bump('warmMediaRetained');
  }

  function reusePreparedMedia(channel, variant, signal) {
    if (signal?.aborted) return null;
    const id = channel + '|' + variant.url, item = preparedMedia.get(id);
    if (!item) return null;
    preparedMedia.delete(id); // Each observed response can satisfy at most one search probe.
    if (Date.now() < item.at || Date.now() - item.at > mediaRetentionMs) return null;
    bump('warmMediaReuses');
    return item;
  }

  // Prime one previously successful or preferred media rendition close to an anticipated event.
  // No timer or traffic during ordinary stable playback; the existing request protection applies.
  function primeMedia(v, info) {
    if (!routeState?.preparationEnabled || routeState.current || !Number.isFinite(info.upcomingSeconds) || info.upcomingSeconds > 12 || info.upcomingSeconds < 0) return;
    const root = v.root, now = Date.now(), policy = freshPlaybackPolicy(root.channel, null);
    if (!policy || policy.hidden || policy.pip || policy.intentionalPause || now - (root.mediaPrimeAt ?? -Infinity) < 30000) return;
    const pool = root.candidates?.find(p => p.type === sourceOrder(root, types)[0]);
    if (!pool) return;
    root.mediaPrimeAt = now;
    const stamp = info.upcomingStart;
    void pool.p.then(async list => {
      const latestPolicy = freshPlaybackPolicy(root.channel, null);
      if (newestRoot !== root || root.upcomingStart !== stamp || routeState.current || !latestPolicy || latestPolicy.hidden || latestPolicy.pip || latestPolicy.intentionalPause) return;
      const variant = list.find(b => compatible(v, b) && masterAvailable(b) && browserSupport(b) === true) || list.find(b => lowerCompatible(v, b) && masterAvailable(b) && browserSupport(b) === true);
      if (!variant || (optionalMasterExpiry.get(list) || Infinity) <= Date.now() + 2000) return;
      bump('warmMediaChecks');
      const text = await timed(variant.url, {}, {type: pool.type, channel: root.channel, tokenRef: variant.tokenRef, coalesce: true});
      if (newestRoot === root) retainMedia(root.channel, variant, text, inspect(text, variant.url));
    }).catch(() => {});
  }

  function acceptPeerMedia(item) {
    if (!routeState?.preparationEnabled || !item || !/^[a-z0-9_]{1,25}$/.test(item.channel) || !Number.isFinite(item.at) || Date.now() < item.at || Date.now() - item.at > peerRetentionMs || typeof item.text !== 'string' || item.text.length > 65536 || typeof item.variant?.singleMaster !== 'string' || item.variant.singleMaster.length > 65536 || !catalogEndpoint(item.variant) || !catalogParts(item.variant)) return;
    const info = inspect(item.text, item.variant.url);
    if (!cleanIndependent(item.text, item.variant.url, info) || Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 3) return;
    const id = item.channel + '|' + item.variant.url;
    item = {...item, variant: {...item.variant, tokenRef: 'peer-' + (++peerRefSerial)}};
    peerMedia.delete(id);
    peerMedia.set(id, item);
    while (peerMedia.size > 4) peerMedia.delete(peerMedia.keys().next().value);
    bump('peerMediaReceived');
  }

  if (routeState) routeState.acceptPeerMedia = acceptPeerMedia;

  function publishPeerMedia(v, text, info) {
    if (!routeState?.preparationEnabled || !routeState.publishPeerMedia || text.length > 65536) return;
    const now = Date.now(), id = v.root.channel + '|' + v.url;
    if (lastPeerPublication?.id === id && now - lastPeerPublication.at < 3000) return;
    if (!cleanIndependent(text, v.url, info) || !masterAvailable(v)) return;
    const descriptor = nativeDescriptor(v);
    if (!descriptor || !catalogParts(descriptor)) return;
    lastPeerPublication = {id, at: now};
    // Only a dedicated in-memory transport receives these values, never diagnostic reporting.
    routeState.publishPeerMedia({channel: v.root.channel, at: now, variant: descriptor, text});
    bump('peerMediaPublished');
  }

  function peerCandidate(v, originalInfo) {
    const now = Date.now();
    let best = null;
    for (const [id, item] of peerMedia) {
      if (now < item.at || now - item.at > mediaRetentionMs) { peerMedia.delete(id); continue; }
      if (item.channel !== v.root.channel || key(item.variant.url) === key(v.url) || !compatible(v, item.variant) || browserSupport(item.variant) !== true) continue;
      const info = inspect(item.text, item.variant.url);
      const a = originalInfo.segments.at(-1), b = info.segments.at(-1);
      if (!a || !b || !Number.isFinite(a.start) || !Number.isFinite(b.start) || Math.abs(a.start + a.duration * 1000 - b.start - b.duration * 1000) > 2000 || !cleanIndependent(item.text, item.variant.url, info)) continue;
      if (Number.isFinite(originalInfo.liveSequence) && Number.isFinite(info.liveSequence) && Math.abs(originalInfo.liveSequence - info.liveSequence) > 2) continue;
      if (!best || item.at > best.at) best = item;
    }
    if (best) bump('peerMediaEligible');
    return best;
  }
