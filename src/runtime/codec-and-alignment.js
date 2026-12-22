  const heightCache = new Map();

  function height(v) {
    const key = v.resolution || '';
    if (heightCache.has(key)) {
      bump('renditionCacheHits');
      return heightCache.get(key);
    }
    const value = Number(key.match(/x(\d+)$/i)?.[1]) || 0;
    if (heightCache.size >= 128) heightCache.delete(heightCache.keys().next().value);
    heightCache.set(key, value);
    return value;
  }
  const codecLists = new Map(), canonicalCodecCache = new Map(), capabilities = new Map(), pendingCodecChecks = new Map();
  const cacheCodec = (map, k, value) => {
    if (!map.has(k) && map.size >= 128) map.delete(map.keys().next().value);
    map.set(k, value);
  };

  function codecList(x) {
    const key = x || '';
    if (codecLists.has(key)) {
      bump('codecCacheHits');
      return codecLists.get(key);
    }
    const list = key.toLowerCase().split(',').map(c => c.trim()).filter(Boolean).sort();
    cacheCodec(codecLists, key, list);
    peak('peakCodecCache', codecLists.size);
    return list;
  }

  function canonicalCodecs(value) {
    const key = value || '';
    if (canonicalCodecCache.has(key)) {
      bump('renditionCacheHits');
      return canonicalCodecCache.get(key);
    }
    const result = codecList(key).join(',');
    cacheCodec(canonicalCodecCache, key, result);
    return result;
  }

  function browserSupport(v) {
    const work = beginWork();
    try {
      const codecs = canonicalCodecs(v.codecs);
      if (!codecs) return null;
      if (capabilities.has(codecs)) {
        bump('codecCacheHits');
        return capabilities.get(codecs);
      }
      let answer = null;
      try {
        if (typeof scope.MediaSource?.isTypeSupported === 'function') {
          bump('codecChecks');
          answer = scope.MediaSource.isTypeSupported('video/mp4; codecs="' + codecs + '"');
        }
      } catch {}
      cacheCodec(capabilities, codecs, answer);
      return answer;
    } finally {
      endWork(work);
    }
  }

  async function ensureBrowserSupport(v) {
    if (browserSupport(v) !== null || !askMain) return;
    const codecs = canonicalCodecs(v.codecs);
    if (!codecs) return;
    if (pendingCodecChecks.has(codecs)) {
      bump('codecShared');
      return pendingCodecChecks.get(codecs);
    }
    const job = Promise.resolve().then(() => {
      bump('codecChecks');
      return askMain(codecs);
    }).then(answer => {
      if (typeof answer === 'boolean') cacheCodec(capabilities, codecs, answer);
    }).catch (() => {}).finally(() => {
      pendingCodecChecks.delete(codecs);
    });
    pendingCodecChecks.set(codecs, job);
    return job;
  }

  function supportLabel(v) {
    const checked = browserSupport(v);
    return checked === true ? 'MSE yes' : checked === false ? 'MSE no' : 'MSE unknown';
  }

  function variantLabel(v) {
    return(v.resolution || '?') + ' ' + (v.fps ? v.fps + 'fps ' : '') + (v.codecs || 'codecs missing') + ' [' + supportLabel(v) + ']';
  }
  const avc = c => /^(avc[13])\.(42|4d|64)[0-9a-f]{4}$/.exec(c);

  function codecCompatible(a, b) {
    const left = codecList(a.codecs), right = codecList(b.codecs), support = browserSupport(b);
    if (!left.length || !right.length || support === false) return false;
    if (left.join(',') === right.join(',')) return true;
    const oldAvc = left.filter(c => avc(c)), newAvc = right.filter(c => avc(c));
    if (oldAvc.length !== 1 || newAvc.length !== 1 || avc(oldAvc[0])[1] !== avc(newAvc[0])[1]) return false;
    if (left.filter(c => !avc(c)).join(',') !== right.filter(c => !avc(c)).join(',')) return false;
    if (support === true) return true;
    return oldAvc[0].slice(0, -2) === newAvc[0].slice(0, -2);
  }

  function compatible(a, b) {
    const fpsA = Number(a.fps), fpsB = Number(b.fps);
    return!!a.resolution && a.resolution.toLowerCase() === b.resolution.toLowerCase() && codecCompatible(a, b) && (a.fps === b.fps || (fpsA > 0 && fpsB > 0 && Math.abs(fpsA - fpsB) <= 0.15));
  }

  function lowerCompatible(a, b) {
    if (!minFallbackHeight || !height(a) || height(b) < minFallbackHeight || height(b) > height(a) || compatible(a, b) || !codecCompatible(a, b)) return false;
    if (!codecList(a.codecs).some(c => avc(c)) || !codecList(b.codecs).some(c => avc(c))) return false;
    const fpsA = Number(a.fps), fpsB = Number(b.fps);
    if (fpsA > 0 && fpsB > fpsA + 0.15) return false;
    return height(b) < height(a) || (fpsA > 0 && fpsB > 0 && fpsA - fpsB > 0.15);
  }
  const headerCache = new WeakMap();

  function playlistHeader(s, info) {
    if (info && headerCache.has(info)) {
      bump('headerCacheHits');
      return headerCache.get(info);
    }
    const match = s.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
    const result = {
      seq: Number(match?.[1] || 0),
      hasSeq: !!match,
      firstDate: Date.parse((s.match(/#EXT-X-PROGRAM-DATE-TIME:([^\r\n]+)/) || [])[1] || ''),
      disc: Number((s.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0)
    };
    if (info) headerCache.set(info, result);
    return result;
  }

  function seq(s, info = null) {
    return info ? playlistHeader(s, info).seq : Number((s.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/) || [])[1] || 0);
  }

  function disc(s, info = null) {
    return info ? playlistHeader(s, info).disc : Number((s.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/) || [])[1] || 0);
  }

  function alignment(s, original, last, candidateInfo = null, nativeInfo = null, metadataOnly = false) {
    const work = beginWork();
    try {
      if (metadataOnly) bump('independentAlignmentChecks');
      const fail = reason => {
        if (metadataOnly) bump('independentAlignmentRejected');
        return{reason};
      };
      if (!s.startsWith('#EXTM3U') || !/#EXTINF:/.test(s)) return fail('Invalid media playlist');
      const candidate = candidateInfo || inspect(s);
      if (candidateInfo) bump('playlistReuse');
      if (candidate.hasContinuityMarkers) {
        const count = candidate.marked.length;
        return fail('Continuity markers also present' + (count ? ' (' + count + '/' + candidate.segments.length + ' marked segments)' : ' (unresolved marker)'));
      }
      const ch = playlistHeader(s, candidate),
        nh = playlistHeader(original, nativeInfo),
        a = ch.firstDate,
        b = nh.firstDate,
        sn = ch.seq,
        on = nh.seq;
      if (!Number.isFinite(a) || !Number.isFinite(b)) return fail('Missing timeline timestamps');
      if (ch.disc !== nh.disc) return fail('Discontinuity sequence mismatch');
      if (Math.abs(a - b) <= 750 && sn === on && sn >= last) {
        if (metadataOnly) bump('independentAlignmentNoTrimNeeded');
        return{text: s, mode: 'exact'};
      }
      const native = nativeInfo || inspect(original);
      if (nativeInfo) bump('playlistReuse');
      const offset = (a - b) / 1000, signed = (offset >= 0 ? '+' : '') + offset.toFixed(2) + 's';
      const windowText = ' (start ' + signed + '; ' + candidate.segments.length + '/' + native.segments.length + ' segments)';
      if (!ch.hasSeq || !nh.hasSeq) return fail('Missing media sequence' + windowText);
      const start = Math.max(sn, on, last), i = start - sn, j = start - on;
      const left = candidate.segments, right = native.segments;
      if (i + 1 >= left.length || j + 1 >= right.length) return fail('No two-segment overlap' + windowText);
      const count = Math.min(left.length - i, right.length - j);
      const matches = (x, y) => Number.isFinite(x.start) && Number.isFinite(y.start) && x.duration > 0 && y.duration > 0 && Math.abs(x.start - y.start) <= 750 && Math.abs(x.duration - y.duration) <= 0.25;
      for (let k = 0; k < count; k++) if (!matches(left[i + k], right[j + k])) return fail('Overlap timing/sequence mismatch' + windowText);
      const unsafe = /#EXT-X-(?:KEY|BYTERANGE|PART|SKIP|PRELOAD-HINT|GAP)(?=:|\r?$)|#EXT-X-DISCONTINUITY(?:\r?$)/m;
      if (unsafe.test(s) || unsafe.test(original)) return fail('Overlap found; stateful HLS tags prevent safe switch' + windowText);
      if (i === 0) {
        if (metadataOnly) bump('independentAlignmentNoTrimNeeded');
        return{text: s, mode: 'overlap', offset, count};
      }
      const lines = candidate.lines, first = left[0].index, target = left[i].index;
      const discarded = lines.slice(first, target);
      if (discarded.some(l => l.startsWith('#') && !/^#(?:EXTINF:|EXT-X-PROGRAM-DATE-TIME:|EXT-X-BITRATE:)/.test(l))) return fail('Overlap found; unsafe trim tags' + windowText);
      if (metadataOnly) {
        bump('unusedPlaylistBuildsAvoided');
        return{mode: 'overlap', offset, count};
      }
      const header = lines.slice(0, first).filter(l => !/^#EXT-X-PROGRAM-DATE-TIME:|^#EXT-X-BITRATE:/.test(l)).map(l => l.replace(/^#EXT-X-MEDIA-SEQUENCE:\d+/, '#EXT-X-MEDIA-SEQUENCE:' + start));
      const text = [...header, '#EXT-X-PROGRAM-DATE-TIME:' + new Date(left[i].start).toISOString(), ...lines.slice(target)].join('\n');
      return{text, mode: 'overlap', offset, count};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function rejection(s, original, last) {
    return alignment(s, original, last).reason || '';
  }

  function diagnose(type, reason) {
    stateDiagnostic({diagnostic: true, type, reason});
  }
