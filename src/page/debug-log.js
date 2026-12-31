function createDebugLog(clock = () => Date.now(), limit = 4000, priorityLimit = 1000) {
  const fields = new Set('kind result ms status playback \u0070\u0072\u0065Roll type reason label outcome checked total continuityFound failures selected id seq segments marked hasContinuityMarkers roll discontinuity count from to event video present time frames dropped width height ready network paused seeking ended muted volume buffered ahead errorCode hidden shield route session channel code repeat elapsed stall age endpoint cdnHost cdnGroup tokenRef fingerprint platform method tokenPresent signed tokenFormat ttlSeconds continuityFlags claimPlayer claimPlatform liveSequence nativeLiveSequence liveSequenceDelta firstPdt lastPdt windowSeconds markedSeconds edgeLagSeconds playlistAgeSeconds rangeCount explicitMarked cueMarked datedMarked ambiguousMarker unknownTimeline openCue segmentHosts targetDuration hasMap hasKey hasParts hasGap discontinuities markerKeys continuityMarkerTags cueTags score cleanRounds totalRounds order monitorRole upcomingSeconds quietCurrentSeconds quietTotalSeconds quietLastSeconds qualityHeight currentHeight intervalMs wave late clean failureStreak baseScore penaltyPoints effectiveScore observedFps expectedFps lossPriority pip context idleSearchId attemptId requestContext outcomeContext requestHidden requestPip routeId binding targetInPlayerCatalog shieldMode visualShieldApplied backgroundPass bound markedEnd tailEnd cleanDeliveredCount retryAfterMs backoffScope protectionEnabled reduced immediate nativeHeight renderedHeight verifiedProgress'.split(' '));
  const credentialNames = '(?:proxy[-_ ]*authorization|authorization|set[-_ ]*cookie|cookie|(?:access|refresh|id|auth|oauth|playback|csrf|xsrf)[-_ ]*token|token|client[-_ ]*(?:secret|id|integrity)|(?:x[-_ ]*)?device[-_ ]*id|(?:play[-_ ]*)?session[-_ ]*(?:id|token)|(?:x[-_ ]*)?api[-_ ]*key|signature|sig|password|passwd|secret|private[-_ ]*key|credentials?)';
  const credentialLabel = new RegExp('(?:^|[^a-z0-9_])' + credentialNames + '\\s*(?:["\\x27]\\s*)?[:=]', 'i');
  const credentialKey = new RegExp('^' + credentialNames + '$', 'i');
  const credentialScheme = /\b(?:OAuth|Bearer|Basic)(?:\s+|\+)[A-Za-z0-9._~+/%=-]{4,}/i;
  const credentialFormats = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-(?:proj-|live-|test-)?|(?:sk|rk)_(?:live|test)_)[A-Za-z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{35}\b/;
  const urlPattern = /(?:https?:\/\/|blob:|data:|wss?:\/\/)[^\s]+/gi;
  function cleanText(value, maxLength = 260) {
    let text = String(value);
    if (text.length > 16384) return'[redacted]';
    text = text.replace(urlPattern, '[redacted-url]');
    let probe = text;
    for (let pass = 0; pass < 2 && /%[0-9a-f]{2}|\\(?:u[0-9a-f]{4}|x[0-9a-f]{2}|["'])/i.test(probe); pass++) {
      const decoded = probe.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\(["'])/g, '$1');
      if (decoded === probe) break;
      probe = decoded;
    }
    if (credentialLabel.test(probe) || credentialScheme.test(probe) || credentialFormats.test(probe)) return'[redacted]';
    if (probe !== text && (/(?:https?:\/\/|blob:|data:|wss?:\/\/)/i.test(probe) || /[A-Za-z0-9_+/%=.-]{40,}/.test(probe))) return'[redacted]';
    return text.replace(/[A-Za-z0-9_+/%=.-]{40,}/g, '[redacted]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength);
  }
  function exportReplacer(key, value) {
    if (credentialKey.test(key)) return'[redacted]';
    return typeof value === 'string' ? cleanText(value, Infinity) : value;
  }
  const scalar = value => typeof value === 'string' ? cleanText(value) : typeof value === 'boolean' ? value : typeof value === 'number' && Number.isFinite(value) ? value : null;
  function project(data) {
    const safe = {};
    if (!data || typeof data !== 'object') return safe;
    for (const key of fields) if (Object.hasOwn(data, key)) {
      if (key === 'channel' && !/^channel-\d+$/.test(data[key])) continue;
      const value = scalar(data[key]);
      if (value !== null) safe[key] = value;
    }
    if (Array.isArray(data.variants)) safe.variants = data.variants.slice(0, 24).filter(x => typeof x === 'string').map(value => cleanText(value));
    return safe;
  }
  function ring(capacity) {
    const items = new Array(Math.max(0, capacity));
    let head = 0, length = 0;
    return{
      get length() {
        return length;
      },
      at(i) {
        return i >= 0 && i < length ? items[(head + i) % items.length] : undefined;
      },
      push(value) {
        if (!items.length) return value;
        if (length < items.length) {
          items[(head + length++) % items.length] = value;
          return null;
        }
        const removed = items[head];
        items[head] = value;
        head = (head + 1) % items.length;
        return removed;
      },
      values() {
        return Array.from({length}, (_, i) => items[(head + i) % items.length]);
      },
      clear() {
        items.fill(undefined);
        head = length = 0;
      }
    };
  }
  const entries = ring(limit), priorityEntries = ring(priorityLimit);
  let recentDiscarded = 0, priorityDiscarded = 0, ordinal = 0;
  let retainedBytes = 0, entryWeights = new WeakMap();
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  function eventBytes(entry) {
    const text = JSON.stringify(entry, null, 2);
    let lines = 1, bytes = encoder ? encoder.encode(text).length : text.length;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 10) lines++;
      if (!encoder && c > 127) {
        if (c >= 0xd800 && c <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
          bytes += 2;
          i++;
        } else bytes += c <= 0x7ff ? 1 : 2;
      }
    }
    return bytes + lines * 4 + 2;
  }
  function pushRetained(ring, entry) {
    let weight = entryWeights.get(entry);
    if (!weight) {
      weight = {refs: 0, bytes: eventBytes(entry)};
      entryWeights.set(entry, weight);
      retainedBytes += weight.bytes;
    }
    weight.refs++;
    const removed = ring.push(entry);
    if (!removed) return false;
    const old = entryWeights.get(removed);
    if (old && !--old.refs) {
      retainedBytes -= old.bytes;
      entryWeights.delete(removed);
    }
    return true;
  }
  const important = name => /^(?:session-start|worker-created|audio-restore-|route-(?!playing$)|background-recovery-|diagnostic-recording-|player-reset-|quiet-fallback-|quiet-tail-|shield-release-check|quality-capability-probe|quality-playlist-routed|quality-recovered|quality-rollback|native-quality-rendered|search-finished|continuity-preparation|standby-check|catalog-fallback-check|request-rejection|user-marked-issue|no-playback-progress|playback-progress-resumed|playback-observation-ended|media-error|buffer-underflow-|buffered-stall-|recovery-|render-starvation-|stagnation-switch-|visibility|picture-in-picture-change|idle-search-|monitor-observation-gap|page-frozen|page-resumed|pagehide|log-export-request)/.test(name);
  const page = 1;
  const recent = new Map(), aliases = new Map();
  function alias(channel) {
    if (!channel) return undefined;
    if (!aliases.has(channel)) aliases.set(channel, 'channel-' + (aliases.size + 1));
    return aliases.get(channel);
  }
  let eventAt = null;
  function add(event, data = {}, source = 'page', dedupMs = 0) {
    const at = eventAt ?? clock(), safe = project(data), name = cleanText(event), origin = cleanText(source);
    if (dedupMs) {
      const key = origin + '|' + name + '|' + JSON.stringify(safe), prior = recent.get(key);
      if (prior !== undefined && at - prior < dedupMs) return;
      recent.set(key, at);
      if (recent.size > 512) recent.delete(recent.keys().next().value);
    }
    const priority = important(name), entry = {
      at,
      page,
      ordinal: ++ordinal,
      source: origin,
      event: name,
      data: safe,
      ...(priority ? {priority: true} : {})
    };
    if (pushRetained(entries, entry)) recentDiscarded++;
    if (priority && pushRetained(priorityEntries, entry)) priorityDiscarded++;
  }
  const projectedFields = 'endpoint cdnHost cdnGroup tokenRef fingerprint platform method tokenPresent signed tokenFormat ttlSeconds continuityFlags claimPlayer claimPlatform liveSequence nativeLiveSequence liveSequenceDelta firstPdt lastPdt windowSeconds markedSeconds edgeLagSeconds playlistAgeSeconds rangeCount explicitMarked cueMarked datedMarked ambiguousMarker unknownTimeline openCue segmentHosts targetDuration hasMap hasKey hasParts hasGap discontinuities markerKeys continuityMarkerTags cueTags score cleanRounds totalRounds order count monitorRole upcomingSeconds qualityHeight currentHeight intervalMs wave late clean failureStreak baseScore penaltyPoints effectiveScore lossPriority idleSearchId code retryAfterMs backoffScope protectionEnabled reduced immediate nativeHeight'.split(' ');
  function record(e, source, at) {
    eventAt = Number.isFinite(at) ? at : null;
    try {
      recordEvent(e, source);
    } finally {
      eventAt = null;
    }
  }
  function recordEvent(e, source) {
    if (typeof e === 'string') {
      add('engine-status', {status: e}, source, 3000);
      return;
    }
    if (!e || typeof e !== 'object') return;
    const channel = alias(typeof e.channel === 'string' ? e.channel : '');
    const data = {
      channel,
      kind: e.kind,
      result: e.result,
      ms: e.ms,
      status: e.status,
      playback: e.playback,
      \u0070\u0072\u0065Roll: e.\u0070\u0072\u0065Roll,
      type: e.type,
      reason: e.reason,
      label: e.label,
      outcome: e.outcome,
      checked: e.checked,
      total: e.total,
      continuityFound: e.continuityFound,
      failures: e.failures,
      selected: e.selected,
      id: e.id,
      seq: e.seq,
      segments: e.segments,
      marked: e.marked,
      hasContinuityMarkers: e.hasContinuityMarkers,
      roll: e.roll,
      discontinuity: e.discontinuity
    };
    for (const k of projectedFields) if (e[k] !== undefined) data[k] = e[k];
    if (e.sourceRetry) add('source-retry', data, source); else if (e.standbyCheck) add('standby-check', data, source); else if (e.catalogFallbackCheck) add('catalog-fallback-check', data, source); else if (e.continuityPreparation) add('continuity-preparation', data, source); else if (e.nativeMonitor) add(e.qualityCheck ? 'quality-check' : 'native-monitor-check', data, source); else if (e.sourcePriority) add('source-priority', {...data, variants: e.variants}, source); else if (e.sourceLearning) add('source-learning', data, source); else if (e.tokenMetadata) add('token-metadata', data, source); else if (e.tokenFingerprint) add('token-fingerprint', data, source); else if (e.masterMap) add('master-map', {...data, variants: e.variants}, source); else if (e.segmentDelivery) add('segment-delivery', data, source); else if (e.routeCandidate) add('route-candidate', data, source); else if (e.routeEvent) add('route-' + e.routeEvent, {
      ...data,
      ...(e.routeEvent === 'catalog-ready' ? {variants: e.variants} : {}),
      label: e.candidate?.label || e.label,
      type: e.candidate?.type || e.type,
      tokenRef: e.candidate?.tokenRef || e.tokenRef
    }, source, e.routeEvent === 'playing' ? 3000 : e.routeEvent === 'background-pass' ? 5000 : 0); else if (e.requestRejection) add('request-rejection', data, source); else if (e.requestProtectionDeferred) add('request-protection-deferred', data, source); else if (e.requestMetric) add('request', data, source); else if (e.playlistSample) add('playlist', data, source, 1000); else if (e.engineError) add('engine-error', data, source); else if (e.sweepStarted) add('search-start', data, source); else if (e.sweepFinished) add('search-finished', data, source); else if (e.probeResult) add('probe-result', data, source); else if (e.catalog) add('codec-catalog', {...data, variants: e.variants}, source); else if (e.diagnostic) add('backup-diagnostic', data, source, 3000); else if (e.sourceCodec) add('source-codec', data, source, 3000); else if (e.status) add(e.replaced ? 'playlist-replacement' : 'playback-status', data, source, e.replaced ? 0 : 3000); else for (const name of[
      'backupLoss',
      'retrySearch',
      'backupReacquired',
      'continuityEndpointBlocked',
      'segmentCount',
      'strictDenied',
      'overlapReplacement',
      'probeStarted'
    ]) if (typeof e[name] === 'number') add(name, {count: e[name]}, source);
  }
  function clear() {
    entries.clear();
    priorityEntries.clear();
    recentDiscarded = 0;
    priorityDiscarded = 0;
    ordinal = 0;
    retainedBytes = 0;
    entryWeights = new WeakMap();
    recent.clear();
  }
  function size() {
    const first = entries.at(0)?.ordinal ?? Infinity;
    let lo = 0, hi = priorityEntries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (priorityEntries.at(mid).ordinal < first) lo = mid + 1; else hi = mid;
    }
    return entries.length + lo;
  }
  function snapshot() {
    const merged = [...new Set([...priorityEntries.values(), ...entries.values()])].sort((a, b) => a.ordinal - b.ordinal);
    return{
      schema: 3,
      page,
      discarded: ordinal - merged.length,
      retained: merged.length,
      recentRetained: entries.length,
      recentDiscarded,
      priorityRetained: priorityEntries.length,
      priorityDiscarded,
      storage: 'ram-only',
      sessionStorage: false,
      entries: merged
    };
  }
  return{
    add,
    record,
    alias,
    clear,
    snapshot,
    size,
    retainedBytes: () => retainedBytes,
    exportReplacer
  };
}
const debugLog = createDebugLog();

