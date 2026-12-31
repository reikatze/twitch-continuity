  // Persistent playlist-only reserves. The actual player remains the sole media consumer.
  // All URLs and descriptors stay in the engine; operational reports contain only aliases.
  let reserveOwner = null, reserveTrack = null, reservePollSerial = 0;
  const reserveTypes = ['embed', 'popout'];

  function reserveConfig() {
    const c = routeState?.reserveConfig;
    return c?.enabled === true && !strict ? {count: c.count === 1 ? 1 : 2, interval: c.interval === 60 ? 60000 : 30000} : null;
  }

  function cancelReserves(channel = null) {
    if (reserveOwner && reserveOwner.channel !== channel) {
      reserveOwner.controller.abort();
      reserveOwner = null;
      bump('reserveSessionsCancelled');
    }
    if (reserveTrack && reserveTrack.channel !== channel) reserveTrack = null;
  }

  function reserveMasterAddress(address, channel) {
    try {
      const source = new URL(address);
      if (source.protocol !== 'https:' || source.hostname !== 'usher.ttvnw.net' || !new RegExp('^/api/(?:v2/)?channel/hls/' + channel + '\\.m3u8$', 'i').test(source.pathname)) return null;
      const url = new URL(source.origin + source.pathname);
      for (const name of ['allow_source', 'allow_audio_only', 'allow_spectre', 'fast_bread', 'supported_codecs']) {
        if (source.searchParams.has(name)) url.searchParams.set(name, source.searchParams.get(name));
      }
      url.searchParams.set('play_session_id', 'reserve');
      return url.href;
    } catch { return null; }
  }

  function reserveAllowed(channel, opening = false) {
    if (!reserveConfig() || routeState?.current || typeof routeState.expectedChannel === 'string' && routeState.expectedChannel && routeState.expectedChannel !== channel) return false;
    const p = freshPlaybackPolicy(channel, null);
    // No speculative maintenance during a viewer pause or unobserved background session.
    return opening ? !p?.hidden && !p?.pip && !p?.intentionalPause : !!(p && !p.intentionalPause && (!p.hidden || p.moving || p.pip));
  }

  function reservePool(channel, type) {
    const owner = reserveOwner, slot = owner?.channel === channel && owner.slots.find(x => x.type === type);
    if (!slot || !slot.list?.length || owner.controller.signal.aborted || Date.now() - slot.openedAt > 1800000 || (optionalMasterExpiry.get(slot.list) || Infinity) <= Date.now() + 5000) return null;
    return {type, at: slot.openedAt, list: slot.list, p: Promise.resolve(slot.list), reserve: true};
  }

  function reserveVariant(list, wanted = null) {
    const candidates = list.filter(b => browserSupport(b) === true && masterAvailable(b) && height(b) > 0);
    if (wanted) return candidates.find(b => compatible(wanted, b) && Number(wanted.fps) > 0 && Number(wanted.fps) === Number(b.fps) && !!canonicalCodecs(wanted.codecs) && canonicalCodecs(wanted.codecs) === canonicalCodecs(b.codecs));
    return candidates.sort((a, b) => Math.abs(height(a) - 360) - Math.abs(height(b) - 360))[0];
  }

  function reserveRefresh(owner, slot, wanted = null) {
    const now = Date.now();
    if (owner !== reserveOwner || owner.controller.signal.aborted || slot.busy || now < slot.next || now - (slot.lastRouteCheck ?? -Infinity) < 2000 || !reserveAllowed(owner.channel, !wanted)) return slot.busy || Promise.resolve(null);
    slot.next = now + owner.interval;
    const signal = owner.controller.signal;
    const task = (async () => {
      if (!reservePool(owner.channel, slot.type)) {
        slot.list = await getMaster(owner.root, slot.type, signal);
        if (owner !== reserveOwner || signal.aborted) return null;
        slot.openedAt = Date.now();
        if (!slot.list.length) return null;
        bump('reserveSessionsOpened');
      }
      const variant = reserveVariant(slot.list, wanted) || reserveVariant(slot.list);
      if (!variant) return null;
      try {
        bump('reservePlaylistChecks');
        const text = await timed(variant.url, {}, {type: slot.type, channel: owner.channel, tokenRef: variant.tokenRef, signal, coalesce: true, anonymous: true});
        if (owner !== reserveOwner || signal.aborted || routeState.current) return null;
        const info = inspect(text, variant.url);
        slot.lastRead = Date.now();
        // Keep the same session even when its current window is unsuitable.
        // Only a freshly checked, clean, compatible rendition is a routing candidate.
        if (cleanIndependent(text, variant.url, info)) {
          retainMedia(owner.channel, variant, text, info);
          return {variant, text, info, at: slot.lastRead};
        }
      } catch (e) {
        if (!signal.aborted && /^HTTP (?:401|403|404|410)$/.test(e.message)) slot.list = null;
      }
      return null;
    })().catch(() => null);
    slot.busy = task;
    task.finally(() => { if (slot.busy === task) slot.busy = null; });
    return task;
  }

  function startReserves(channel, address) {
    const config = reserveConfig();
    if (!config || !reserveAllowed(channel, true)) return null;
    if (reserveOwner?.channel === channel && !reserveOwner.controller.signal.aborted) return reserveOwner.ready;
    const url = reserveMasterAddress(address, channel);
    if (!url) return null;
    cancelReserves(channel);
    const owner = {channel, root: {channel, url, reserve: true}, controller: new AbortController(), interval: config.interval,
      slots: reserveTypes.slice(0, config.count).map(type => ({type, list: null, openedAt: 0, next: -Infinity, busy: null, lastRead: 0}))};
    reserveOwner = owner;
    owner.ready = Promise.allSettled(owner.slots.map(slot => reserveRefresh(owner, slot)));
    return owner.ready;
  }

  function maintainReserves(v) {
    if (!reserveAllowed(v.root.channel)) return;
    if (reserveOwner?.channel !== v.root.channel) {
      void startReserves(v.root.channel, v.root.url);
      return;
    }
    for (const slot of reserveOwner.slots) void reserveRefresh(reserveOwner, slot, v);
  }

  // A deliberately narrow HLS subset. No sequence guesses, unsupported stateful
  // tags, inferred initialization data, or rewriting of already served identities.
  function reserveWindow(text, info) {
    if (!info || info.hasContinuityMarkers || info.ambiguous || info.unknownTimeline || info.openCue || info.rangeCount ||
      !Number.isSafeInteger(info.liveSequence) || info.segments.length < 2 || info.segments.length > 60 ||
      !text.startsWith('#EXTM3U') || text.length > 65536) return null;
    const allowed = /^#(?:EXTM3U$|EXT-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|TWITCH-LIVE-SEQUENCE|PROGRAM-DATE-TIME|TWITCH-ELAPSED-SECS):|EXTINF:)/;
    if (info.lines.some(raw => {const line = raw.trim(); return line.startsWith('#') && !allowed.test(line);})) return null;
    const readOne = name => {
      const lines = info.lines.filter(x => x.trim().startsWith(name + ':'));
      if (lines.length !== 1) return null;
      const value = lines[0].trim().slice(name.length + 1);
      return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    };
    const seq = readOne('#EXT-X-MEDIA-SEQUENCE'), target = readOne('#EXT-X-TARGETDURATION');
    const version = info.lines.some(x => x.trim().startsWith('#EXT-X-VERSION:')) ? readOne('#EXT-X-VERSION') : 3;
    const uris = info.lines.filter(x => x.trim() && !x.trim().startsWith('#'));
    const durations = info.lines.filter(x => x.trim().startsWith('#EXTINF:'));
    if (uris.length !== info.segments.length || durations.length !== info.segments.length || new Set(info.segments.map(x => x.url)).size !== info.segments.length) return null;
    const discLines = info.lines.filter(x => x.trim().startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:'));
    const disc = discLines.length ? readOne('#EXT-X-DISCONTINUITY-SEQUENCE') : 0;
    if (seq === null || target === null || target < 1 || target > 12 || disc === null || version === null || version < 3 || version > 7) return null;
    const elapsedLines = info.lines.filter(x => x.trim().startsWith('#EXT-X-TWITCH-ELAPSED-SECS:'));
    const elapsed = elapsedLines.length === 1 ? Number(elapsedLines[0].trim().split(':')[1]) : null;
    if (elapsedLines.length > 1 || elapsed !== null && (!Number.isFinite(elapsed) || elapsed < 0)) return null;
    const segments = info.segments.map((z, i) => ({...z, live: info.liveSequence + i}));
    if (segments.some((z, i) => !z.url || z.marked || z.range || !Number.isSafeInteger(z.live) || !Number.isFinite(z.start) ||
        z.duration <= 0 || z.duration > target + 0.49 || i && Math.abs(z.start - segments[i-1].start - segments[i-1].duration * 1000) > 100)) return null;
    return {seq, target, version, disc, elapsed, segments};
  }

  function reserveIdentity(a, b) {
    return a.live === b.live && Math.abs(a.start - b.start) <= 100 && Math.abs(a.duration - b.duration) <= 0.05;
  }

  function createReserveTrack(channel, variant, window, now) {
    const segments = window.segments.map(z => ({...z, source: 'native', before: window.disc, discontinuity: false}));
    return {channel, variant, offset: window.seq - segments[0].live, target: window.target, version: window.version,
      elapsedAnchor: window.elapsed, timeAnchor: segments[0].start, segments, currentSource: 'native', active: false, progressAt: now, text: null};
  }

  // Construct a transaction without modifying the committed track. Every overlapping
  // identity must agree, and existing sequence numbers always retain their exact URI.
  function buildReserveWindow(track, window, source, now) {
    if (!track || !window || window.target > track.target || window.version > track.version) return null;
    const prior = track.segments, first = prior[0], last = prior.at(-1), candidate = window.segments;
    const start = Math.max(first.live, candidate[0].live), end = candidate.at(-1).live;
    if (start > last.live - 1 || end < last.live || end === last.live && source !== track.currentSource) return null;
    const known = new Map(prior.map(z => [z.live, z]));
    const overlap = candidate.filter(z => known.has(z.live));
    if (overlap.length < 2 || overlap.some(z => !reserveIdentity(known.get(z.live), z))) return null;
    if (end === last.live && now - track.progressAt > 4000) return null;
    const output = [];
    let previous = null;
    for (const z of candidate) {
      if (z.live < start) continue;
      let item = known.get(z.live);
      if (!item) {
        if (!previous || z.live !== previous.live + 1 || Math.abs(z.start - previous.start - previous.duration * 1000) > 100) return null;
        item = {...z, source, before: previous.before + Number(previous.discontinuity), discontinuity: previous.source !== source};
      }
      output.push(item);
      previous = item;
    }
    if (output.length < 2 || !Number.isSafeInteger(start + track.offset) || start + track.offset < 0) return null;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:' + track.version, '#EXT-X-TARGETDURATION:' + track.target,
      '#EXT-X-MEDIA-SEQUENCE:' + (start + track.offset), '#EXT-X-DISCONTINUITY-SEQUENCE:' + output[0].before,
      '#EXT-X-TWITCH-LIVE-SEQUENCE:' + start];
    if (track.elapsedAnchor !== null) lines.push('#EXT-X-TWITCH-ELAPSED-SECS:' + (track.elapsedAnchor + (output[0].start - track.timeAnchor) / 1000).toFixed(3));
    for (const item of output) {
      if (item.discontinuity) lines.push('#EXT-X-DISCONTINUITY');
      lines.push('#EXT-X-PROGRAM-DATE-TIME:' + new Date(item.start).toISOString(), '#EXTINF:' + item.duration.toFixed(3) + ',live', item.url);
    }
    return {...track, segments: output, active: true, currentSource: source, progressAt: end > last.live ? now : track.progressAt, text: lines.join('\n') + '\n'};
  }

  function observeReserveNative(v, text, info) {
    if (!reserveConfig() || routeState.current) return;
    const window = reserveWindow(text, info);
    reserveTrack = window ? createReserveTrack(v.root.channel, v.url, window, Date.now()) : null;
  }

  async function tryReserveRoute(v, text, info, signal, serial) {
    if (!reserveConfig() || routeState.current || signal?.aborted) return null;
    const track = reserveTrack, owner = reserveOwner, channel = v.root.channel, now = Date.now();
    if (!track || track.channel !== channel || track.variant !== v.url) return null;
    if (serial !== reservePollSerial) {
      return track.active && track.text ? {text: track.text, native: track.currentSource === 'native', source: track.currentSource, held: true} : null;
    }
    const stillCurrent = () => reserveTrack === track && reservePollSerial === serial && !routeState.current && !signal?.aborted && (!routeState.expectedChannel || routeState.expectedChannel === channel);
    if (!info.hasContinuityMarkers && track.active) {
      const next = buildReserveWindow(track, reserveWindow(text, info), 'native', now);
      if (next && stillCurrent()) {
        reserveTrack = next;
        if (track.currentSource !== 'native') bump('reserveNativeReturns');
        return {text: next.text, native: true};
      }
    }
    if (!info.hasContinuityMarkers && !track.active) return null;
    const header = playlistHeader(text, info);
    const sharesNativeTimeline = header.hasSeq && Number.isSafeInteger(info.liveSequence) &&
      header.seq - info.liveSequence === track.offset &&
      info.segments.filter((z, i) => track.segments.some(old => reserveIdentity(old, {...z, live: info.liveSequence + i}))).length >= 2;
    if (info.hasContinuityMarkers && sharesNativeTimeline && now - track.progressAt <= 15000 && owner?.channel === channel && reserveAllowed(channel)) {
      const ordered = [...owner.slots].sort((a, b) => Number(b.type === track.currentSource) - Number(a.type === track.currentSource));
      const proposals = new Map(), probe = new AbortController();
      const abort = () => probe.abort();
      owner.controller.signal.addEventListener('abort', abort, {once: true});
      signal?.addEventListener('abort', abort, {once: true});
      const results = ordered.map(async slot => {
        // Use a new exact rendition check, not the periodic keepalive response.
        const list = reservePool(channel, slot.type)?.list;
        const candidate = list && reserveVariant(list, v);
        if (!candidate || now - (slot.lastRouteCheck ?? -Infinity) < 750) return null;
        slot.lastRouteCheck = now;
        try {
          bump('reserveRouteChecks');
          const body = await timed(candidate.url, {}, {type: slot.type, channel, tokenRef: candidate.tokenRef, signal: probe.signal, coalesce: true, anonymous: true});
          const parsed = inspect(body, candidate.url), candidateEdge = edge(body, candidate.url, parsed);
          if (!Number.isFinite(candidateEdge) || Math.abs(Date.now() - candidateEdge) > 15000 || Number.isFinite(parsed.upcomingSeconds) && parsed.upcomingSeconds <= 3) return null;
          const next = buildReserveWindow(track, reserveWindow(body, parsed), slot.type, Date.now());
          if (next && !probe.signal.aborted) proposals.set(slot.type, next);
        } catch { return null; }
      });
      // Prefer retaining the current source. Abort outstanding probes after the shared budget.
      try { await raceBudget(Promise.allSettled(results), 800); }
      finally {
        probe.abort();
        owner.controller.signal.removeEventListener('abort', abort);
        signal?.removeEventListener('abort', abort);
      }
      const next = ordered.map(slot => proposals.get(slot.type)).find(Boolean);
      if (next?.text && stillCurrent() && reserveOwner === owner && reserveAllowed(channel)) {
        reserveTrack = next;
        if (!track.active || track.currentSource !== next.currentSource) bump('reserveResetFreeSwitches');
        return {text: next.text, native: false, source: next.currentSource};
      }
    }
    if (!stillCurrent()) {
      const latest = reserveTrack;
      return latest?.active && latest.channel === channel && latest.variant === v.url && latest.text && !routeState.current && !signal?.aborted ?
        {text: latest.text, native: latest.currentSource === 'native', source: latest.currentSource, held: true} : null;
    }
    if (stillCurrent()) {
      bump('reserveRouteRejected');
      if (track.active && track.text && now - track.progressAt <= 4000) return {text: track.text, native: track.currentSource === 'native', source: track.currentSource, held: true};
      if (track.active) {
        bump('reserveRouteFallbacks');
        reserveTrack = null;
        report({reserveFallback: true, channel, reason: 'Reserve timeline cannot be safely continued'});
      }
    }
    return null;
  }
