  const startupBudget = 2600, normalBudget = 900;
  const retryCooldown = 4000, failedVariantCooldown = 12000, maxLosses = 3;
  const sweepInterval = 4000, masterRefreshInterval = 12000, parallelPerSource = 2;
  const types = ['embed', 'popout', 'autoplay', 'picture-by-picture'];
  // Secondary contexts are never included in routine warming or preferred sweeps.
  const secondaryTypes = ['mobile_web', 'frontpage', 'site'];

  function readLiveSequence(lines) {
    let value;
    for (const raw of lines) {
      const line = raw.trim();
      if (!/^#EXT-X-TWITCH-LIVE-SEQUENCE(?::|$)/.test(line)) continue;
      if (value !== undefined) return undefined;
      const match = /^#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)$/.exec(line);
      if (!match || !Number.isSafeInteger(Number(match[1]))) return undefined;
      value = Number(match[1]);
    }
    return value;
  }
  const continuityTag = line => /^#EXT-X-DATERANGE:/i.test(line) && /\x73\x74\x69\x74\x63\x68\x65\x64|X-TV-TWITCH-\x41\x44-/i.test(line);
  const continuityTitle = line => /^#EXTINF:[^,]*,\s*(?:(?:Amazon|Twitch)\s+\x41\x64\b|\x61\x64(?:\x76\x65\x72\x74\x69\x73\x65\x6d\x65\x6e\x74)?\s*$|\x73\x74\x69\x74\x63\x68\x65\x64[- ]\x61\x64)/i.test(line);
  const markedSegments = new Map(), deniedSegments = new Map();
  let lastMarkerCleanup = -Infinity;

  function inspect(s, base = 'https://www.twitch.tv/') {
    const work = beginWork();
    try {
      const cacheable = s.length <= inspectMaxChars;
      if (cacheable) {
        const index = inspectCache.findIndex(x => x.base === base && x.text === s);
        if (index >= 0) {
          const entry = inspectCache[index];
          if (index !== inspectCache.length - 1) {
            inspectCache.splice(index, 1);
            inspectCache.push(entry);
          }
          bump('playlistReuse');
          return entry.info;
        }
      }
      bump('playlistParses');
      const info = parseMedia(s, base);
      if (cacheable) {
        if (inspectCache.length >= inspectLimit) inspectCache.shift();
        inspectCache.push({base, text: s, info});
        peak('peakParseCache', inspectCache.length);
      }
      return info;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function parseMedia(s, base) {
    const lines = s.split(/\r?\n/), ranges = [], segments = [];
    let ambiguous = false, cue = false, time = NaN, pending = null, byterange = false, roll = '';
    for (const line of lines) {
      if (!continuityTag(line)) continue;
      const t = Date.parse(attr(line, 'START-DATE'));
      const end = Date.parse(attr(line, 'END-DATE')), duration = Number(attr(line, 'DURATION'));
      if (Number.isFinite(t) && (Number.isFinite(end) && end > t || duration > 0)) ranges.push({start: t, end: Number.isFinite(end) && end > t ? end : t + duration * 1000}); else ambiguous = true;
      const type = attr(line, 'X-TV-TWITCH-\x41\x44-ROLL-TYPE').toLowerCase();
      if (type.includes('pre')) roll = '\x70\x72\x65\x2d\x72\x6f\x6c\x6c'; else if (type.includes('mid')) roll = '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c';
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^#EXT-X-CUE-OUT(?::|$)/i.test(line)) {
        cue = true;
        continue;
      }
      if (/^#EXT-X-CUE-IN(?::|$)/i.test(line)) {
        cue = false;
        continue;
      }
      if (/^#EXT-X-PROGRAM-DATE-TIME:/i.test(line)) {
        time = Date.parse(line.slice(line.indexOf(':') + 1));
        continue;
      }
      if (/^#EXT-X-BYTERANGE:/i.test(line)) {
        byterange = true;
        continue;
      }
      if (/^#EXTINF:/i.test(line)) {
        const duration = Number(line.slice(8).split(',')[0]);
        pending = {duration: Number.isFinite(duration) ? duration : 0, explicit: continuityTitle(line), index: i, start: time};
        continue;
      }
      if (!line || line.startsWith('#') || !pending) continue;
      const overlap = Number.isFinite(pending.start) && ranges.some(r => pending.start < r.end && pending.start + pending.duration * 1000 > r.start);
      let url = null;
      try {
        const u = new URL(line, base);
        if (u.protocol === 'https:' && /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(u.hostname)) url = u.href;
      } catch {}
      segments.push({
        url,
        index: pending.index,
        start: pending.start,
        duration: pending.duration,
        marked: pending.explicit || cue || overlap,
        explicit: pending.explicit,
        cued: cue,
        dated: overlap,
        range: byterange
      });
      if (Number.isFinite(time)) time += pending.duration * 1000;
      pending = null;
      byterange = false;
    }
    const marked = segments.filter(x => x.marked);
    const unknownTimeline = ranges.length > 0 && !segments.some(x => x.marked) && !Number.isFinite(time);
    const upcoming = Number.isFinite(time) ? ranges.filter(r => r.start >= time && r.start - time <= 12000).sort((a, b) => a.start - b.start)[0] : null;
    return{
      hasContinuityMarkers: ambiguous || marked.length > 0 || unknownTimeline || cue,
      roll,
      marked,
      segments,
      lines,
      ambiguous,
      unknownTimeline,
      rangeCount: ranges.length,
      liveSequence: readLiveSequence(lines),
      openCue: cue,
      upcomingStart: upcoming?.start,
      upcomingSeconds: upcoming ? (upcoming.start - time) / 1000 : undefined
    };
  }

  function tally(info) {
    const work = beginWork();
    try {
      let newCount = 0;
      const now = Date.now();
      if (now - lastMarkerCleanup >= 10000 || now < lastMarkerCleanup) {
        lastMarkerCleanup = now;
        bump('markerCleanupRuns');
        for (const[u, t]of markedSegments) if (now - t > 180000) markedSegments.delete(u);
      }
      for (const x of info.marked) {
        if (!x.url) continue;
        const prior = markedSegments.get(x.url);
        if (prior === undefined || now - prior > 180000) newCount++;
        markedSegments.delete(x.url);
        markedSegments.set(x.url, now);
      }
      while (markedSegments.size > 600) markedSegments.delete(markedSegments.keys().next().value);
      if (newCount) report({segmentCount: newCount});
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function gapPlaylist(info, base) {
    const work = beginWork();
    try {
      if (info.segments.some(x => x.range)) return null;
      const ordinary = new Set(info.segments.filter(x => !x.marked).map(x => x.url));
      const safe = info.marked.filter(x => x.url && !ordinary.has(x.url));
      if (!safe.length) return null;
      const indices = new Set(safe.map(x => x.index));
      const lines = info.lines.flatMap((l, i) => indices.has(i) ? ['#EXT-X-GAP', l] : [l]);
      const now = Date.now();
      for (const x of safe) deniedSegments.set(x.url, now);
      while (deniedSegments.size > 600) deniedSegments.delete(deniedSegments.keys().next().value);
      return normalize(lines.join('\n'), base);
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }
  const master = s => /#EXT-X-STREAM-INF:/.test(s);
  const attrPatterns = new Map();

  function attr(s, name) {
    let pattern = attrPatterns.get(name);
    if (!pattern) {
      pattern = new RegExp('(?:^|[:,])' + name + '=(?:"([^"]*)"|([^,\\s]*))');
      if (attrPatterns.size >= 64) attrPatterns.delete(attrPatterns.keys().next().value);
      attrPatterns.set(name, pattern);
    }
    const match = pattern.exec(s);
    return match ? (match[1] ?? match[2] ?? '') : '';
  }
  const absolute = (u, base) => new URL(u, base).href;
  const key = u => {
    const x = new URL(u);
    return x.origin + x.pathname;
  };
