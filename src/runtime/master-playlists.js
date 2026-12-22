  const normalizeLine = (l, base) => l && !l.startsWith('#') ? absolute(l.trim(), base) : l.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + absolute(u, base) + '"');

  function normalize(s, base) {
    return s.split(/\r?\n/).map(l => normalizeLine(l, base)).join('\n');
  }

  function normalizedMaster(raw, base, lines = null) {
    const work = beginWork();
    try {
      bump('masterNormalizations');
      return(lines || raw.split(/\r?\n/)).map(l => normalizeLine(l, base));
    } finally {
      endWork(work);
    }
  }

  function indexMaster(lines, renditions = null, rawLines = lines) {
    const work = beginWork();
    try {
      bump('masterIndexes');
      const parts = [], headers = new Map(), outputs = new Map();
      let safe = true;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.startsWith('#EXT-X-STREAM-INF:')) {
          let j = i + 1;
          while (j < lines.length && (!lines[j].trim() || lines[j].startsWith('#'))) j++;
          if (j < lines.length) {
            const url = lines[j];
            parts.push({url, header: l});
            headers.set(url, attr(l, 'VIDEO'));
            if (renditions) {
              const h = rawLines[i];
              renditions.push({
                url,
                resolution: attr(h, 'RESOLUTION'),
                codecs: attr(h, 'CODECS'),
                fps: attr(h, 'FRAME-RATE'),
                bandwidth: Number(attr(h, 'BANDWIDTH')) || 0
              });
            }
          }
          i = j;
          continue;
        }
        if (l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI') || l.startsWith('#EXT-X-SESSION-KEY:')) {
          safe = false;
          continue;
        }
        if (l.startsWith('#EXT-X-I-FRAME-STREAM-INF:')) continue;
        if (!l || l.startsWith('#')) parts.push({line: l, group: l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'VIDEO' ? attr(l, 'GROUP-ID') : null});
      }
      return{safe, parts, headers, outputs};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function readMaster(raw, base, withPlan) {
    if (!withPlan || !master(raw)) return{list: parse(raw, base), plan: null};
    const work = beginWork();
    try {
      const rawLines = raw.split(/\r?\n/);
      let unusual = false, waiting = false;
      for (const line of rawLines) {
        if (line && !line.trim()) unusual = true;
        if (line.startsWith('#EXT-X-STREAM-INF:')) {
          if (waiting) unusual = true;
          waiting = true;
        } else if (line.trim() && !line.startsWith('#')) waiting = false;
      }
      if (unusual) {
        const list = parse(raw, base, rawLines);
        return{list, plan: list.length ? indexMaster(normalizedMaster(raw, base, rawLines)) : null};
      }
      const normalized = normalizedMaster(raw, base, rawLines), list = [];
      const plan = indexMaster(normalized, list, rawLines);
      bump('masterCombinedParses');
      return{list, plan: list.length ? plan : null};
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function masterAvailable(v) {
    return!!v && (typeof v.singleMaster === 'string' && !!v.singleMaster || !!v.masterPlan?.safe && v.masterPlan.headers.has(v.url));
  }

  function materializeMaster(v) {
    if (typeof v?.singleMaster === 'string') return v.singleMaster;
    if (!masterAvailable(v)) return null;
    const plan = v.masterPlan;
    if (plan.outputs.has(v.url)) {
      bump('masterOutputReuse');
      return plan.outputs.get(v.url);
    }
    const work = beginWork();
    try {
      const group = plan.headers.get(v.url), out = [];
      for (const part of plan.parts) {
        if (part.url !== undefined) {
          if (part.url === v.url) out.push(part.header, part.url);
        } else if (part.group === null || part.group === group) out.push(part.line);
      }
      const text = out.join('\n');
      plan.outputs.set(v.url, text);
      if (plan.outputs.size === plan.headers.size) plan.parts.length = 0;
      bump('masterOutputs');
      return text;
    } finally {
      endWork(work, 'playlistWorkUs');
    }
  }

  function singleMaster(raw, base, selected, normalized = null) {
    return materializeMaster({url: selected, masterPlan: indexMaster(normalized || normalizedMaster(raw, base))});
  }

  function cleanIndependent(s, url, info = null) {
    if (!s.startsWith('#EXTM3U') || master(s) || /#EXT-X-ENDLIST|#EXT-X-GAP|#EXT-X-SKIP:/.test(s)) return false;
    const x = info || inspect(s, url);
    if (info) bump('playlistReuse');
    return!x.hasContinuityMarkers && x.segments.length >= 2 && x.segments.every(z => z.url && z.duration > 0);
  }
