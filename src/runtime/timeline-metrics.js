  const staticMetricCache = new WeakMap();

  function timelineMetrics(info, s, url, original = null, originalInfo = null) {
    const work = beginWork();
    try {
      const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : undefined;
      const nativeEnd = original ? edge(original, url, originalInfo) : NaN;
      let cached = staticMetricCache.get(info);
      if (cached) bump('staticMetricReuse'); else {
        const first = info.segments[0], last = info.segments.at(-1);
        const start = first?.start, end = last?.start + last?.duration * 1000;
        const markers = info.lines.filter(continuityTag);
        const keys = [
          'ID',
          'CLASS',
          'START-DATE',
          'END-DATE',
          'DURATION',
          'PLANNED-DURATION',
          'X-TV-TWITCH-\x41\x44-ROLL-TYPE',
          'X-TV-TWITCH-\x41\x44-COUNT',
          'X-TV-TWITCH-\x41\x44-POD-LENGTH',
          'X-TV-TWITCH-\x41\x44-POD-POSITION'
        ];
        const markerKeys = keys.filter(k => markers.some(l => attr(l, k) !== '')).join(',');
        const hosts = new Set();
        for (const seg of info.segments) {
          try {
            if (seg.url) hosts.add(new URL(seg.url).hostname);
          } catch {}
        }
        const metrics = {
          liveSequence: info.liveSequence,
          firstPdt: round(start),
          lastPdt: round(end),
          windowSeconds: round(info.segments.reduce((n, x) => n + x.duration, 0)),
          markedSeconds: round(info.marked.reduce((n, x) => n + x.duration, 0)),
          upcomingSeconds: round(info.upcomingSeconds),
          markerKeys,
          continuityMarkerTags: markers.length,
          cueTags: info.lines.filter(l => /^#EXT-X-CUE-(?:OUT|IN)(?::|$)/i.test(l)).length,
          rangeCount: info.rangeCount,
          explicitMarked: info.marked.filter(x => x.explicit).length,
          cueMarked: info.marked.filter(x => x.cued).length,
          datedMarked: info.marked.filter(x => x.dated).length,
          ambiguousMarker: info.ambiguous,
          unknownTimeline: info.unknownTimeline,
          openCue: info.openCue,
          segmentHosts: hosts.size,
          targetDuration: Number((s.match(/#EXT-X-TARGETDURATION:([0-9.]+)/) || [])[1]) || undefined,
          hasMap: /#EXT-X-MAP:/.test(s),
          hasKey: /#EXT-X-KEY:/.test(s),
          hasParts: /#EXT-X-PART:/.test(s),
          hasGap: /#EXT-X-GAP/.test(s),
          discontinuities: info.lines.filter(l => l.trim() === '#EXT-X-DISCONTINUITY').length
        };
        cached = {end, metrics};
        staticMetricCache.set(info, cached);
      }
      return{
        ...endpointInfo(url),
        ...cached.metrics,
        nativeLiveSequence: originalInfo?.liveSequence,
        liveSequenceDelta: Number.isSafeInteger(info.liveSequence) && Number.isSafeInteger(originalInfo?.liveSequence) ? info.liveSequence - originalInfo.liveSequence : undefined,
        edgeLagSeconds: round((nativeEnd - cached.end) / 1000),
        playlistAgeSeconds: round((Date.now() - cached.end) / 1000)
      };
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function samplePlaylist(kind, s, url, info, details = {}, original = null, originalInfo = null) {
    if (!diagnosticAllowed('playlist', {...details, kind}, info.hasContinuityMarkers || Number.isFinite(info.upcomingStart))) return;
    report({
      playlistSample: true,
      engineSampled: !!logState,
      kind,
      seq: seq(s, info),
      segments: info.segments.length,
      marked: info.marked.length,
      hasContinuityMarkers: info.hasContinuityMarkers,
      roll: info.roll,
      discontinuity: disc(s, info),
      ...timelineMetrics(info, s, url, original, originalInfo),
      ...details
    });
  }

  function masterDiagnostics(type, channel, tokenRef, list) {
    if (logState?.mode === 'minimal') {
      bump('engineLogSkipped');
      return;
    }
    report({
      masterMap: true,
      type,
      channel,
      tokenRef,
      count: list.length,
      variants: list.slice(0, 24).map(v => {
        const e = endpointInfo(v.url);
        return[variantLabel(v), e.endpoint, e.cdnGroup, e.cdnHost, 'bw=' + v.bandwidth, 'fresh-master=' + masterAvailable(v)].join(' | ');
      })
    });
  }

  function parse(s, base, sharedLines = null) {
    const work = beginWork();
    try {
      const lines = sharedLines || s.split(/\r?\n/), out = [];
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
        const h = lines[i];
        let j = i + 1;
        while (j < lines.length && (!lines[j].trim() || lines[j].startsWith('#'))) j++;
        if (j < lines.length) out.push({
          url: absolute(lines[j].trim(), base),
          resolution: attr(h, 'RESOLUTION'),
          codecs: attr(h, 'CODECS'),
          fps: attr(h, 'FRAME-RATE'),
          bandwidth: Number(attr(h, 'BANDWIDTH')) || 0
        });
      }
      return out;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }
