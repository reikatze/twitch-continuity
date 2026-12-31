  const inflightSearch = new Map();

  function subscribeSearch(entry, signal) {
    return new Promise((resolve, reject) => {
      let finished = false;
      entry.users++;
      function release(cancelled) {
        if (finished) return false;
        finished = true;
        entry.users--;
        signal?.removeEventListener('abort', abort);
        if (cancelled && !entry.settled && entry.users === 0 && !entry.controller.signal.aborted) {
          entry.obsolete = true;
          bump(entry.recovery ? 'obsoleteRecoveryCancelled' : 'obsoleteRequestsCancelled');
          entry.controller.abort();
        }
        return true;
      }
      function abort() {
        if (release(true)) reject(Error(entry.recovery ? 'Obsolete recovery' : 'Obsolete search'));
      }
      entry.promise.then(value => {
        if (release(false)) resolve(value);
      }, error => {
        if (release(false)) reject(error);
      });
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, {once: true});
    });
  }

  function timed(url, opts = {}, context = {}) {
    if (context.signal?.aborted) return Promise.reject(Error(context.recovery ? 'Obsolete recovery' : 'Obsolete search'));
    if (!context.coalesce || Object.keys(opts).length) {
      if (!context.recovery || !context.signal) return timedRequest(url, opts, context);
      const entry = {
        controller: new AbortController(),
        users: 0,
        settled: false,
        obsolete: false,
        recovery: true
      };
      entry.promise = timedRequest(url, opts, context, entry).finally(() => {
        entry.settled = true;
      });
      return subscribeSearch(entry, context.signal);
    }
    const id = JSON.stringify([url, context.channel, context.type, context.tokenRef, !!context.anonymous, activeRoute()?.id ?? null]);
    const existing = inflightSearch.get(id), now = Date.now();
    if (existing && !existing.controller.signal.aborted && now - existing.at >= 0 && now - existing.at <= 100) {
      bump('networkShared');
      return subscribeSearch(existing, context.signal);
    }
    const entry = {
      at: now,
      promise: null,
      controller: new AbortController(),
      users: 0,
      settled: false,
      obsolete: false
    };
    entry.promise = timedRequest(url, opts, context, entry).finally(() => {
      entry.settled = true;
      if (inflightSearch.get(id) === entry) inflightSearch.delete(id);
    });
    inflightSearch.set(id, entry);
    return subscribeSearch(entry, context.signal);
  }

  async function timedRequest(url, opts = {}, context = {}, entry = null) {
    const began = Date.now(), kind = opts.method === 'POST' ? 'token' : /\/channel\/hls\//i.test(url) ? 'master' : 'media';
    enforceRequestProtection(url, kind, context, began);
    bump('networkRequests');
    const c = entry?.controller || new AbortController(), t = setTimeout(() => c.abort(), 2000);
    let result = 'OK', size = null, estimated = false, rejected = false;
    if (typeof opts.body === 'string') bump('continuitySentBytes', utf8Bytes(opts.body));
    try {
      const r = await native(url, {...opts, ...(context.anonymous ? {credentials: 'omit'} : {}), cache: 'no-store', signal: c.signal});
      size = declaredBodySize(r, String(opts.method || 'GET').toUpperCase());
      if (!r.ok) {
        if (rejectionCodes.has(r.status)) {
          let retryAfter = null;
          try {
            retryAfter = r.headers?.get('retry-after') ?? null;
          } catch {}
          recordRequestRejection(url, kind, context, r.status, retryAfter, 'HTTP', began);
          rejected = true;
        }
        throw Error('HTTP ' + r.status);
      }
      const text = await r.text();
      if (size === null) {
        size = utf8Bytes(text);
        estimated = true;
      }
      return text;
    } catch (e) {
      result = entry?.obsolete ? (entry.recovery ? 'Obsolete recovery' : 'Obsolete search') : e.name === 'AbortError' ? 'Timeout' : /^HTTP \d+$/.test(e.message) ? e.message : 'Network/CORS error';
      throw Error(result);
    } finally {
      clearTimeout(t);
      traffic('continuity', size, estimated);
      if (!rejected) requestDiagnostic(kind, result, began, url, context);
    }
  }

  function cooldownWindow(candidate, text, now = Date.now()) {
    const info = inspect(text, candidate.variant);
    if (!cleanIndependent(text, candidate.variant, info)) return{reason: info.hasContinuityMarkers ? 'Continuity markers returned' : 'Invalid media playlist'};
    if (Number.isFinite(info.upcomingSeconds) && info.upcomingSeconds <= 2) return{reason: 'Continuity marker imminent'};
    const e = edge(text, candidate.variant, info),
      header = playlistHeader(text, info),
      sn = header.hasSeq ? header.seq : null,
      age = now - candidate.verifiedAt;
    const dates = Number.isFinite(candidate.verifiedEdge) && Number.isFinite(e), sequences = Number.isFinite(candidate.verifiedSeq) && Number.isFinite(sn);
    if (!Number.isFinite(age) || age < 0 || age > 20000) return{reason: 'Candidate descriptor expired'};
    if ((Number.isFinite(candidate.verifiedEdge) || Number.isFinite(candidate.verifiedSeq)) && !dates && !sequences) return{reason: 'Fresh playlist timeline no longer comparable'};
    if (dates && e < candidate.verifiedEdge || sequences && sn < candidate.verifiedSeq) return{reason: 'Media edge or sequence regressed'};
    const advanceAfter = Math.max(3000, Math.min(10000, (info.segments.at(-1)?.duration || 2) * 2000));
    if (age >= advanceAfter && !(dates && e > candidate.verifiedEdge || sequences && sn > candidate.verifiedSeq)) return{reason: 'Retained media window did not advance'};
    return{
      candidate: {
        ...candidate,
        verifiedAt: now,
        verifiedEdge: Number.isFinite(e) ? e : null,
        verifiedSeq: sn,
        cooldownReverified: true
      }
    };
  }

  async function reverifyCooldownCandidate(candidate, signal) {
    if (!candidate?.variant || typeof candidate.master !== 'string' || candidate.master.length > 65536 || signal?.aborted || activeRoute()) return{reason: 'Candidate no longer eligible'};
    try {
      const u = new URL(candidate.variant);
      if (u.protocol !== 'https:' || !isTwitchHost(u) || !/\.m3u8$/i.test(u.pathname)) return{reason: 'Candidate endpoint is not eligible'};
      const{list, plan} = readMaster(candidate.master, u.href, true);
      if (!list.length || !plan?.safe || list.some(b => b.url !== u.href || browserSupport(b) !== true) || !masterAvailable({url: u.href, masterPlan: plan})) return{reason: 'Candidate master or codec is not verified'};
      const text = await timed(u.href, {}, {
        type: candidate.type,
        channel: candidate.channel,
        tokenRef: candidate.tokenRef,
        signal,
        recovery: true
      });
      if (signal?.aborted || activeRoute()) return{reason: 'Candidate verification obsolete'};
      return cooldownWindow(candidate, text);
    } catch {
      return{reason: 'Fresh media request failed or expired'};
    }
  }
  if (routeState) routeState.reverifyCooldownCandidate = reverifyCooldownCandidate;

