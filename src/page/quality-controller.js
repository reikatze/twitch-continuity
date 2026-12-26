let resetControllerCache = null;
function findReset() {
  const v = mainVideo(), host = document.querySelector('#root'), channel = currentChannel(), now = performance.now();
  const cached = resetControllerCache;
  const bound = state => {
    try { return !!v?.isConnected && typeof state?.getHTMLVideoElement === 'function' && state.getHTMLVideoElement() === v; } catch { return false; }
  };
  const usable = state => typeof state?.setSrc === 'function' && typeof state?.setInitialPlaybackSettings === 'function';
  const reset = state => () => state.setSrc({isNewMediaPlayerInstance: true, refreshAccessToken: true});
  if (cached && now >= cached.at && now - cached.at <= 5000 && cached.channel === channel && cached.host.deref() === host && cached.video.deref() === v) {
    const state = cached.state.deref();
    if (usable(state) && bound(state) && state.setSrc === cached.method.deref()) {
      performanceTotals.resetControllerCacheHits = (performanceTotals.resetControllerCacheHits || 0) + 1;
      return reset(state);
    }
  }
  resetControllerCache = null;
  performanceTotals.resetControllerScans = (performanceTotals.resetControllerScans || 0) + 1;
  const roots = [];
  if (host) for (const k of Object.keys(host)) {
    if (k.startsWith('__reactContainer$')) roots.push(host[k]?.stateNode?.current || host[k]);
    if (k === '_reactRootContainer') roots.push(host[k]?._internalRoot?.current || host[k]?.current);
  }
  for (let el = v, n = 0; el && n < 12; el = el.parentElement, n++) for (const k of Object.keys(el)) if (k.startsWith('__reactFiber$')) {
    let node = el[k];
    while (node?.return) node = node.return;
    roots.push(node);
  }
  const seen = new Set(), stack = roots.filter(Boolean);
  while (stack.length && seen.size < 40000) {
    const node = stack.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const state = node.stateNode;
    if (usable(state)) {
      if (host && typeof WeakRef === 'function' && bound(state)) resetControllerCache = {channel, at: now, host: new WeakRef(host), video: new WeakRef(v), state: new WeakRef(state), method: new WeakRef(state.setSrc)};
      return reset(state);
    }
    if (node.sibling) stack.push(node.sibling);
    if (node.child) stack.push(node.child);
  }
  return null;
}

function qualityProbeData(obj, key) {
  try {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
    for (let node = obj, depth = 0; node && depth < 6; node = Object.getPrototypeOf(node), depth++) {
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    }
  } catch {}
  return undefined;
}

function qualityProbeMethod(obj, key) {
  const value = qualityProbeData(obj, key);
  return typeof value === 'function' ? value : null;
}

function safeQualityDescriptor(value) {
  const bounded = (x, max) => Number.isFinite(x) && x >= 0 && x <= max ? Math.round(x) : null;
  const rawName = typeof value === 'string' ? value : qualityProbeData(value, 'name');
  const name = typeof rawName === 'string' && /^(?:auto|source|chunked|audio_only|\d{2,4}p(?:\d{1,3})?)$/i.test(rawName) ? rawName.toLowerCase() : null;
  const namedHeight = name && /^(\d{2,4})p/.exec(name);
  const height = bounded(qualityProbeData(value, 'height'), 8192) ?? (namedHeight ? Number(namedHeight[1]) : null);
  const width = bounded(qualityProbeData(value, 'width'), 16384);
  const bitrate = bounded(qualityProbeData(value, 'bitrate'), 100000000);
  if (!name && height === null && width === null && bitrate === null) return null;
  return{
    shape: typeof value === 'string' ? 'string' : 'object',
    name,
    height,
    width,
    bitrate
  };
}

function inspectQualityController(obj, video, requireVerified = false) {
  const set = qualityProbeMethod(obj, 'setQuality'),
    get = qualityProbeMethod(obj, 'getQuality'),
    list = qualityProbeMethod(obj, 'getQualities');
  if (!set || !get || !list) return null;
  let binding = 'unconfirmed';
  const getVideo = qualityProbeMethod(obj, 'getHTMLVideoElement');
  if (getVideo) {
    try {
      const bound = getVideo.call(obj);
      binding = bound === video ? 'verified' : bound ? 'different-video' : 'unconfirmed';
    } catch {}
  }
  if (binding === 'unconfirmed') {
    if (['videoElement', 'video', 'htmlVideoElement'].some(key => qualityProbeData(obj, key) === video)) binding = 'field-match';
  }
  const auto = qualityProbeMethod(obj, 'isAutoQualityMode');
  const autoSet = qualityProbeMethod(obj, 'setAutoQualityMode');
  const autoMax = qualityProbeMethod(obj, 'setAutoMaxQuality');
  const capabilities = {
    binding,
    hasSetQuality: true,
    hasGetQualities: true,
    hasGetQuality: true,
    hasGetHTMLVideoElement: !!getVideo,
    hasAutoQualityGetter: !!auto,
    hasAutoQualitySetter: !!autoSet,
    hasAutoMaxQualitySetter: !!autoMax,
    declaredSetQualityArity: Number.isInteger(set.length) && set.length <= 8 ? set.length : null
  };
  if (binding !== 'verified' && (requireVerified || binding !== 'field-match')) return capabilities;
  let catalog = null, catalogCount = null, current = null, autoMode = null, version = null;
  try {
    const result = list.call(obj);
    if (Array.isArray(result)) {
      catalogCount = Math.min(1000, result.length);
      catalog = result.slice(0, 24).map(safeQualityDescriptor).filter(Boolean);
    }
  } catch {}
  try {
    current = safeQualityDescriptor(get.call(obj));
  } catch {}
  try {
    const value = auto?.call(obj);
    if (typeof value === 'boolean') autoMode = value;
  } catch {}
  try {
    const value = qualityProbeMethod(obj, 'getVersion')?.call(obj);
    if (typeof value === 'string' && /^\d{1,4}(?:\.\d{1,4}){1,3}$/.test(value)) version = value;
  } catch {}
  return{
    ...capabilities,
    catalog,
    catalogCount,
    current,
    autoMode,
    version
  };
}

function locateQualityController(video, doc = document, onVerified = null) {
  if (!video) return{result: 'No video', searchedFibers: 0, searchedObjects: 0};
  const fields = [
    'mediaPlayerInstance',
    'mediaPlayer',
    'player',
    'videoPlayer',
    'playerInstance',
    'mediaPlayerRef',
    'playerRef',
    'current',
    'core',
    'instance',
    'props',
    'state'
  ];
  const examined = new Set(), fibers = new Set(), roots = [];
  let examinedObjects = 0, examinedFibers = 0, unbound = null, fieldMatched = null;
  function discover(seed, depth = 0) {
    if (!seed || (typeof seed !== 'object' && typeof seed !== 'function') || examined.has(seed) || examinedObjects >= 320 || depth > 3) return null;
    examined.add(seed);
    examinedObjects++;
    const inspected = inspectQualityController(seed, video);
    if (inspected?.binding === 'verified') {
      onVerified?.(seed);
      return inspected;
    }
    if (inspected?.binding === 'field-match') fieldMatched ??= inspected;
    if (inspected?.binding === 'unconfirmed') unbound ??= inspected;
    if (inspected?.binding === 'different-video') return null;
    for (const key of fields) {
      const hit = discover(qualityProbeData(seed, key), depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  function scan(node, ancestor) {
    if (!node || fibers.has(node)) return null;
    fibers.add(node);
    examinedFibers++;
    const state = qualityProbeData(node, 'stateNode'), props = qualityProbeData(node, 'memoizedProps');
    const likely = ancestor || qualityProbeMethod(state, 'setSrc') && qualityProbeMethod(state, 'setInitialPlaybackSettings') || qualityProbeMethod(state, 'getQualities') || fields.slice(0, 8).some(key => qualityProbeData(props, key));
    if (!likely) return null;
    const hit = discover(state) || discover(props);
    if (hit) return hit;
    if (ancestor) {
      for (let hook = qualityProbeData(node, 'memoizedState'), i = 0; hook && i < 16; hook = qualityProbeData(hook, 'next'), i++) {
        const found = discover(qualityProbeData(hook, 'memoizedState'));
        if (found) return found;
      }
    }
    return null;
  }
  function finish(result, controller = null) {
    return{result, searchedFibers: examinedFibers, searchedObjects: examinedObjects, controller};
  }
  try {
    for (let el = video, n = 0; el && n < 12; el = el.parentElement, n++) {
      for (const key of Object.keys(el)) {
        if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactInternalInstance$')) continue;
        let last = null;
        for (let node = qualityProbeData(el, key), i = 0; node && i < 100; node = qualityProbeData(node, 'return'), i++) {
          last = node;
          const hit = scan(node, true);
          if (hit) return finish('Bound controller found on active video ancestry', hit);
        }
        if (last) roots.push(last);
      }
    }
    const host = doc.querySelector?.('#root');
    if (host) for (const key of Object.keys(host)) {
      if (key.startsWith('__reactContainer$')) {
        const node = qualityProbeData(host, key);
        roots.push(qualityProbeData(qualityProbeData(node, 'stateNode'), 'current') || node);
      }
      if (key === '_reactRootContainer') {
        const root = qualityProbeData(host, key);
        roots.push(qualityProbeData(qualityProbeData(root, '_internalRoot'), 'current') || qualityProbeData(root, 'current'));
      }
    }
    const walked = new Set(), stack = roots.filter(Boolean);
    while (stack.length && walked.size < 4000 && examinedObjects < 320) {
      const node = stack.pop();
      if (!node || walked.has(node)) continue;
      walked.add(node);
      const hit = scan(node, false);
      if (hit) return finish('Bound controller found in bounded player tree', hit);
      const child = qualityProbeData(node, 'child'), sibling = qualityProbeData(node, 'sibling');
      if (sibling) stack.push(sibling);
      if (child) stack.push(child);
    }
  } catch {}
  if (fieldMatched) return finish('Controller field matches video; explicit binding unavailable', fieldMatched);
  if (unbound) return finish('Quality methods found; video binding unconfirmed', unbound);
  return finish('No matching controller found within bounded scan');
}

function createCachedQualityLocator(locate, inspect, emit = () => {}, clock = () => performance.now(), WeakRefImpl = typeof WeakRef === 'function' ? WeakRef : null) {
  let entry = null;
  function invalidate() {
    if (entry) {
      entry = null;
      emit('invalidated');
    }
  }
  function lookup(video, scope) {
    const now = clock(), cached = entry?.controller.deref();
    if (entry && cached && entry.video.deref() === video && entry.scope === scope && now >= entry.at && now - entry.at < 120000) {
      let value;
      try {
        value = inspect(cached, video, true);
      } catch {}
      if (value?.binding === 'verified' && value.catalogCount !== null && value.catalogCount !== undefined && value.current) {
        emit('hit');
        return{result: 'Revalidated cached bound controller', searchedFibers: 0, searchedObjects: 0, controller: value};
      }
    }
    invalidate();
    let verified = null;
    const answer = locate(video, controller => {
      verified = controller;
    });
    emit('scan', answer);
    if (WeakRefImpl && verified && answer?.controller?.binding === 'verified') {
      try {
        entry = {video: new WeakRefImpl(video), controller: new WeakRefImpl(verified), scope, at: now};
      } catch {}
    }
    return answer;
  }
  lookup.invalidate = invalidate;
  return lookup;
}

function createQualityCapabilityProbe(locate, emit, clock = () => performance.now()) {
  const samples = [];
  let previousKey = '', lastAt = -Infinity, lastTarget = null, lastVideo = null, pendingTarget = null;
  function heightFromDescriptor(d) {
    const m = typeof d?.resolution === 'string' && /^\d{1,5}x(\d{1,5})$/i.exec(d.resolution);
    return m ? Number(m[1]) : null;
  }
  function sample(video, channel, context, route, reason = 'periodic', targetHeight = null) {
    if (!video || !channel || video.readyState < 2 || video.paused || video.seeking || video.ended) return null;
    const now = clock(),
      mode = context.context,
      routeKind = route ? route.nativePinned ? 'verified-native' : 'independent-backup' : 'native-unrouted';
    const key = [channel, mode, route?.id ?? 0, routeKind, video.videoHeight].join('|');
    if (Number.isFinite(targetHeight)) pendingTarget = {channel, id: route?.id ?? null, height: targetHeight, at: now}; else if (pendingTarget?.channel === channel && pendingTarget.id === (route?.id ?? null) && now - pendingTarget.at <= 20000) {
      targetHeight = pendingTarget.height;
      reason = 'deferred quality follow-up';
    }
    const newTarget = Number.isFinite(targetHeight) && (targetHeight !== lastTarget || key !== previousKey);
    if (video === lastVideo && now - lastAt < 3000) return null;
    if (video === lastVideo && key === previousKey && !newTarget && now - lastAt < 45000) return null;
    previousKey = key;
    lastAt = now;
    lastVideo = video;
    if (Number.isFinite(targetHeight)) {
      lastTarget = targetHeight;
      pendingTarget = null;
    }
    let answer;
    try {
      answer = locate(video, [channel, route?.id ?? 0, routeKind].join('|'));
    } catch {
      answer = {result: 'Controller probe unavailable', searchedFibers: 0, searchedObjects: 0};
    }
    const known = route?.nativeQualityVariants || route?.nativeOriginalVariants;
    const expectedNativeHeights = [...new Set((Array.isArray(known) ? known : []).map(heightFromDescriptor).filter(Number.isFinite))].sort((a, b) => a - b).slice(0, 16);
    const \u0061\u0064vertisedMasterVariants = Number.isFinite(route?.catalogSize) && route.catalogSize > 0 ? route.catalogSize : typeof route?.master === 'string' ? (route.master.match(/^#EXT-X-STREAM-INF:/gm) || []).length : null;
    const controller = answer.controller || null, catalog = controller?.catalog || null;
    const result = {
      at: Date.now(),
      reason,
      routeKind,
      routeId: route?.id ?? null,
      context: mode,
      renderedHeight: video.videoHeight || 0,
      renderedWidth: video.videoWidth || 0,
      ready: video.readyState,
      \u0061\u0064vertisedMasterVariants,
      knownNativeHeights: expectedNativeHeights,
      targetHeight: Number.isFinite(targetHeight) ? targetHeight : null,
      targetInPlayerCatalog: Number.isFinite(targetHeight) && catalog ? (catalog.some(q => q.height === targetHeight) ? true : controller.catalogCount === catalog.length && catalog.every(q => Number.isFinite(q.height)) ? false : null) : null,
      result: answer.result,
      searchedFibers: answer.searchedFibers,
      searchedObjects: answer.searchedObjects,
      controller
    };
    if (samples.length >= 48) samples.shift();
    samples.push(result);
    emit(result);
    return result;
  }
  return{
    sample,
    snapshot: () => ({
      mode: 'read-only',
      note: 'Identifies the active player and available quality catalog. No setter is invoked; method presence does not prove adaptive behavior.',
      samples: samples.slice()
    })
  };
}
const qualityCapabilityProbe = createQualityCapabilityProbe((v, scope) => cachedQualityLocator(v, scope), sample => {
  debug('quality-capability-probe', {
    kind: sample.routeKind,
    id: sample.routeId,
    context: sample.context,
    reason: sample.reason,
    result: sample.result,
    height: sample.renderedHeight,
    qualityHeight: sample.targetHeight,
    count: sample.controller?.catalogCount,
    checked: sample.\u0061\u0064vertisedMasterVariants,
    binding: sample.controller?.binding,
    targetInPlayerCatalog: sample.targetInPlayerCatalog
  });
});
const cachedQualityLocator = createCachedQualityLocator((video, onVerified) => locateQualityController(video, document, onVerified), inspectQualityController, (kind, answer) => {
  if (kind === 'hit') performanceTotals.qualityControllerCacheHits++; else if (kind === 'invalidated') performanceTotals.qualityControllerCacheInvalidations++; else if (kind === 'scan') {
    performanceTotals.qualityControllerScans++;
    performanceTotals.qualityControllerFibersScanned += answer?.searchedFibers || 0;
    performanceTotals.qualityControllerObjectsScanned += answer?.searchedObjects || 0;
  }
});

