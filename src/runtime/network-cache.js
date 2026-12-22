  const isTwitchHost = url => !!url && /(^|\.)(ttvnw\.net|twitch\.tv)$/.test(url.hostname);
  const playbackPath = path => /\.(?:m3u8|ts|m4s|mp4|aac|m4a|cmfv|cmfa)$/i.test(path);

  function playbackMime(response) {
    try {
      const mime = (response?.headers?.get('content-type') || '').split(';')[0].trim().toLowerCase();
      return/^(?:video|audio)\//.test(mime) || ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'application/mpegurl'].includes(mime);
    } catch {
      return false;
    }
  }
  const inspectCache = [];
  const inspectLimit = 8, inspectMaxChars = 65536;
  let newestRoot = null, newestVariant = '', lastPrune = -Infinity;

  function cachePeaks() {
    peak('peakRoots', roots.size);
    peak('peakVariants', variants.size);
    peak('peakSessions', sessions.size);
  }

  function pruneCaches(now = Date.now()) {
    const work = beginWork();
    try {
      if (now - lastPrune < 30000) return;
      lastPrune = now;
      const route = activeRoute(), routedChannel = String(route?.channel || '').toLowerCase();
      const protectedRoot = root => root === newestRoot || variants.get(newestVariant)?.root === root || !!root.pending || !!routedChannel && String(root.channel).toLowerCase() === routedChannel;
      const protectedRoots = new Set();
      for (const[id, st]of sessions) if (st.busy && variants.has(id)) protectedRoots.add(variants.get(id).root);
      for (const[channel, root]of[...roots].sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0))) {
        if (protectedRoot(root) || protectedRoots.has(root)) continue;
        const age = now - (root.lastSeen ?? now);
        if (age < 900000 && (roots.size <= 16 || age < 120000)) continue;
        roots.delete(channel);
        bump('rootsEvicted');
      }
      for (const[id, v]of[...variants].sort((a, b) => (a[1].lastSeen || 0) - (b[1].lastSeen || 0))) {
        const st = sessions.get(id);
        if (id === newestVariant || st?.busy || protectedRoots.has(v.root) || routedChannel && String(v.root.channel).toLowerCase() === routedChannel) continue;
        const age = now - (v.lastSeen ?? now);
        const inMaster = v.root.currentVariantKeys?.has(id);
        if (roots.get(v.root.channel) === v.root && (v.root === newestRoot && inMaster || age < 900000 && (variants.size <= 256 || age < 120000))) continue;
        variants.delete(id);
        bump('variantsEvicted');
        if (sessions.delete(id)) bump('sessionsEvicted');
      }
      for (const[id, st]of sessions) if (!variants.has(id) && !st.busy) {
        sessions.delete(id);
        bump('sessionsEvicted');
      }
      cachePeaks();
    } finally {
      endWork(work);
    }
  }
