  const masterGroups = new WeakMap(), optionalMasterExpiry = new WeakMap();

  function sourceGroup(base) {
    return nativeGroup(base, masterGroups.get(base?.masterPlan) || []);
  }

  function routeDescriptor(route) {
    const match = (route.renditionChoices || []).find(d => d.url === route.variant && d.tokenRef === route.tokenRef);
    if (match) return{...match, singleMaster: route.master};
    const item = parse(route.master, route.variant).find(d => d.url === route.variant);
    return item ? {...item, singleMaster: route.master, tokenRef: route.tokenRef} : null;
  }

  function catalogEndpoint(d) {
    try {
      const u = new URL(d.url);
      return u.protocol === 'https:' && isTwitchHost(u) && /\.m3u8$/i.test(u.pathname);
    } catch {
      return false;
    }
  }

  function catalogParts(d) {
    if (!catalogEndpoint(d) || !d.singleMaster || d.singleMaster.length > 100000) return null;
    const lines = d.singleMaster.split(/\r?\n/), common = [], video = [], streams = [];
    if (lines[0] !== '#EXTM3U') return null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const url = lines[++i];
        if (url !== d.url) return null;
        streams.push({header: l, url});
      } else if (l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'VIDEO') {
        if (attr(l, 'URI')) return null;
        video.push(l);
      } else if (l.startsWith('#EXT-X-SESSION-KEY:') || l.startsWith('#EXT-X-I-FRAME-STREAM-INF:') || l.startsWith('#EXT-X-DEFINE:') || l.startsWith('#EXT-X-MEDIA:') && attr(l, 'URI') || l && !l.startsWith('#')) return null; else if (l) common.push(l);
    }
    if (streams.length !== 1) return null;
    const h = streams[0].header, group = attr(h, 'VIDEO');
    if (attr(h, 'RESOLUTION') !== d.resolution || attr(h, 'CODECS') !== d.codecs || Number(attr(h, 'BANDWIDTH')) !== d.bandwidth || Number(attr(h, 'FRAME-RATE')) !== Number(d.fps)) return null;
    if (video.some(l => attr(l, 'GROUP-ID') !== group)) return null;
    return{common, video, stream: streams[0]};
  }

  function catalogCompatible(a, b) {
    if (!a.tokenRef || b.tokenRef !== a.tokenRef || !height(a) || !height(b) || height(b) < minFallbackHeight || !minFallbackHeight || !Number.isFinite(a.bandwidth) || a.bandwidth <= 0 || !Number.isFinite(b.bandwidth) || b.bandwidth <= 0 || !(Number(a.fps) > 0 && Number(b.fps) > 0)) return false;
    return(height(a) === height(b) ? compatible(a, b) : height(a) > height(b) ? lowerCompatible(a, b) : lowerCompatible(b, a)) && codecCompatible(a, b) && codecCompatible(b, a);
  }

  function independentRejection(s, info) {
    if (!s.startsWith('#EXTM3U') || master(s)) return'Invalid media playlist';
    if (/#EXT-X-ENDLIST/.test(s)) return'Playlist has ended';
    if (/#EXT-X-GAP/.test(s)) return'Playlist contains a media gap';
    if (/#EXT-X-SKIP:/.test(s)) return'Delta playlist not independently verified';
    if (info.hasContinuityMarkers) return'Continuity markers present';
    if (info.segments.length < 2) return'Fewer than two media segments';
    if (info.segments.some(z => !z.url || !(z.duration > 0))) return'Invalid segment URL or duration';
    return'Media playlist not independently verified';
  }

  function catalogAlignmentRejection(a, at, b, bt, ai = null, bi = null) {
    const same = a.url === b.url && at === bt;
    ai ||= inspect(at, a.url);
    bi ||= same ? ai : inspect(bt, b.url);
    const unsafe = /#EXT-X-(?:KEY|BYTERANGE|PART|SKIP|PRELOAD-HINT|GAP)(?=:|\r?$)|#EXT-X-DISCONTINUITY(?:\r?$)/m;
    if (!cleanIndependent(at, a.url, ai)) return independentRejection(at, ai);
    if (!same && !cleanIndependent(bt, b.url, bi)) return independentRejection(bt, bi);
    if (unsafe.test(at) || unsafe.test(bt)) return'Stateful HLS tags prevent safe catalog alignment';
    if ([ai, bi].some(i => Number.isFinite(i.upcomingSeconds) && i.upcomingSeconds <= 3)) return'Continuity marker imminent';
    const ah = playlistHeader(at, ai), bh = playlistHeader(bt, bi), ae = edge(at, a.url, ai), be = edge(bt, b.url, bi);
    if (!ah.hasSeq || !bh.hasSeq) return'Missing media sequence';
    if (ah.disc !== bh.disc) return'Discontinuity sequence mismatch';
    if (!Number.isFinite(ae) || !Number.isFinite(be)) return'Missing live edge timestamp';
    if (Math.abs(ae - be) > 2000) return'Live edges differ by more than two seconds';
    const start = Math.max(ah.seq, bh.seq),
      i = start - ah.seq,
      j = start - bh.seq,
      n = Math.min(ai.segments.length - i, bi.segments.length - j);
    if (n < 2) return'Fewer than two overlapping segments';
    for (let k = 0; k < n; k++) {
      const x = ai.segments[i + k], y = bi.segments[j + k];
      if (!Number.isFinite(x.start) || !Number.isFinite(y.start)) return'Missing overlapping segment timestamp';
      if (Math.abs(x.start - y.start) > 250) return'Overlapping segment timestamp mismatch';
      if (Math.abs(x.duration - y.duration) > 0.15) return'Overlapping segment duration mismatch';
    }
    return'';
  }

  function catalogAligned(a, at, b, bt, ai = null, bi = null) {
    return!catalogAlignmentRejection(a, at, b, bt, ai, bi);
  }

  function catalogTransitionAligned(prior, d, text, info, now) {
    if (!prior || prior.d.url === d.url || now - prior.at > 6000 || now < prior.at) return true;
    const old = playlistHeader(prior.text, prior.info),
      next = playlistHeader(text, info),
      a = edge(prior.text, prior.d.url, prior.info),
      b = edge(text, d.url, info);
    if (!old.hasSeq || !next.hasSeq || old.disc !== next.disc || !Number.isFinite(a) || !Number.isFinite(b) || b < a - 2000) return false;
    const i = Math.max(old.seq, next.seq) - old.seq,
      j = Math.max(old.seq, next.seq) - next.seq,
      n = Math.min(prior.info.segments.length - i, info.segments.length - j);
    for (let k = 0; k < n; k++) {
      const x = prior.info.segments[i + k], y = info.segments[j + k];
      if (!Number.isFinite(x.start) || !Number.isFinite(y.start) || Math.abs(x.start - y.start) > 250 || Math.abs(x.duration - y.duration) > 0.15) return false;
    }
    return n >= 2 || b > a;
  }

  async function verifiedCatalog(route, anchorText) {
    const anchor = routeDescriptor(route), fallback = reason => ({master: route.master, list: anchor ? [anchor] : [], reason: 'Single verified rendition: ' + reason});
    if (!anchor) return fallback('Missing anchor descriptor');
    if (route.forceSingle || route.staleSwitch || route.qualitySwitch || route.qualityRestoring) return fallback('Intentional recovery restriction');
    if (!route.tokenRef) return fallback('Missing session identity');
    const parts = catalogParts(anchor);
    if (!parts) return fallback('Anchor master structure unsupported');
    if (browserSupport(anchor) !== true) return fallback('Anchor codec support unconfirmed');
    const anchorInfo = inspect(anchorText, anchor.url);
    if (!catalogAligned(anchor, anchorText, anchor, anchorText, anchorInfo, anchorInfo)) return fallback('Anchor timeline unverified');
    const local = route.nativePinned ? variants.get(key(anchor.url)) : null;
    const localGroup = local?.url === anchor.url && local.tokenRef === anchor.tokenRef ? sourceGroup(local) : [];
    const available = route.nativePinned ? nativeGroup(anchor, [...(route.renditionChoices || []), ...(route.nativeQualityVariants || []), ...localGroup]) : route.renditionChoices || [];
    const seen = new Set([key(anchor.url)]),
      heights = new Set([height(anchor)]),
      groupIds = new Set(parts.video.map(l => attr(l, 'GROUP-ID')));
    const candidates = [];
    for (const b of available.slice(0, 12).sort((a, b) => height(b) - height(a))) {
      if (candidates.length >= 5 || !catalogEndpoint(b) || seen.has(key(b.url)) || heights.has(height(b))) continue;
      const p = catalogParts(b);
      if (!p || !catalogCompatible(anchor, b) || p.common.join('\n') !== parts.common.join('\n') || p.video.some(l => groupIds.has(attr(l, 'GROUP-ID')))) continue;
      seen.add(key(b.url));
      heights.add(height(b));
      p.video.forEach(l => groupIds.add(attr(l, 'GROUP-ID')));
      candidates.push({b, p});
    }
    if (!candidates.length) return fallback(available.length <= 1 ? 'No retained same-session alternatives' : 'No structurally compatible alternatives');
    const controller = new AbortController(), parent = routeSignal(route), cancel = () => controller.abort(), verified = [];
    parent.addEventListener('abort', cancel, {once: true});
    if (parent.aborted) cancel();
    let closed = false;
    try {
      const jobs = candidates.map(async({b, p}) => {
        try {
          await ensureBrowserSupport(b);
          if (closed || controller.signal.aborted || browserSupport(b) !== true) return;
          const text = await timed(b.url, {}, {
            type: 'routed-catalog',
            channel: route.channel,
            tokenRef: b.tokenRef,
            signal: controller.signal,
            recovery: true
          });
          if (!closed && !controller.signal.aborted && activeRoute()?.id === route.id && catalogAligned(anchor, anchorText, b, text, anchorInfo)) verified.push({b, p});
        } catch {}
      });
      await raceBudget(Promise.allSettled(jobs), 850);
    } finally {
      closed = true;
      controller.abort();
      parent.removeEventListener('abort', cancel);
    }
    if (activeRoute()?.id !== route.id || !verified.length) return fallback(activeRoute()?.id !== route.id ? 'Route changed during catalog verification' : 'No alternative passed fresh codec and timeline verification');
    const entries = [{b: anchor, p: parts}, ...verified].sort((a, b) => height(b.b) - height(a.b));
    const masterText = [...parts.common, ...entries.flatMap(({p}) => p.video), ...entries.flatMap(({p}) => [p.stream.header, p.stream.url])].join('\n') + '\n';
    return{master: masterText, list: entries.map(e => e.b), reason: 'Same-source clean aligned renditions'};
  }
  let catalogBinding = null, mediaSerial = 0;

  function bindCatalog(route, catalog) {
    catalogBinding = {
      id: route.id,
      entries: new Map(catalog.list.map(d => [new URL(d.url).href, d])),
      paths: new Set(catalog.list.map(d => key(d.url))),
      active: null,
      serial: 0,
      last: null
    };
    newQuietTimeline(route);
    routeEvent(route, 'catalog-ready', {
      count: Math.max(1, catalog.list.length),
      variants: catalog.list.map(d => height(d) + 'p'),
      reason: catalog.reason
    });
  }

  function mediaEntry(route, url) {
    if (!route || catalogBinding?.id !== route.id) return null;
    const d = catalogBinding.entries.get(url);
    if (d) return d;
    return catalogBinding.entries.size <= 1 && key(url) === key(route.variant) ? catalogBinding.entries.values().next().value || null : null;
  }

  function renditionView(route, d = catalogBinding?.id === route.id ? catalogBinding.active : null) {
    if (!d || catalogBinding?.id !== route.id || catalogBinding.entries.size <= 1) return route;
    return{
      ...route,
      variant: d.url,
      master: d.singleMaster,
      label: variantLabel(d),
      candidateHeight: height(d),
      candidateFps: Number(d.fps) || 0,
      ...(route.nativePinned ? {
        nativeHeight: height(d),
        nativeResolution: d.resolution,
        nativeFps: d.fps,
        nativeCodecs: d.codecs,
        nativeBandwidth: d.bandwidth
      } : {})
    };
  }

