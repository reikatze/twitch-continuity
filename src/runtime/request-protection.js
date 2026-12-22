  const requestCooldowns = new Map(), rejectionSamples = new Map();
  const rejectionCodes = new Set([401, 403, 429]);

  function rejectionStatusMessage(status) {
    return'Request deferred: HTTP ' + status;
  }

  function deferredRequest(error) {
    return/^Request deferred: HTTP (?:401|403|429)$/.test(error?.message || '');
  }

  function explicitRequestDenial(error) {
    return/^HTTP (?:401|403|429)$/.test(error?.message || '');
  }

  function protectionScope(url, kind, context, code) {
    try {
      const u = new URL(url);
      if (!isTwitchHost(u) || u.protocol !== 'https:') return null;
      if (code === 429) return{key: 'rate|' + u.origin, scope: 'origin'};
      if (kind === 'token' || kind === 'master') return{key: 'access|' + u.origin + '|' + kind + '|' + (context.channel || ''), scope: 'channel and endpoint'};
      u.hash = '';
      return{key: 'access|' + u.href, scope: 'exact media request'};
    } catch {
      return null;
    }
  }

  function retryAfterDelay(value, now = Date.now()) {
    if (typeof value !== 'string' || !value.trim() || value.length > 128) return null;
    const raw = value.trim();
    let ms;
    if (/^\d+$/.test(raw)) {
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds > Math.floor((Number.MAX_SAFE_INTEGER - now) / 1000)) return Number.MAX_SAFE_INTEGER - now;
      ms = seconds * 1000;
    } else {
      if (!/[A-Za-z]{3}/.test(raw) || !/:\d{2}:\d{2}/.test(raw)) return null;
      const at = Date.parse(raw);
      if (!Number.isFinite(at)) return null;
      ms = at - now;
    }
    return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER - now, Math.round(ms)));
  }

  function rememberBounded(map, key, value, now) {
    if (map.has(key)) map.delete(key); else if (map.size >= 256) {
      const expired = [...map].find(([, v]) => (v.until ?? v.at + 15000) <= now);
      map.delete(expired?.[0] ?? map.keys().next().value);
    }
    map.set(key, value);
  }

  function rejectionSample(key, now) {
    const prior = rejectionSamples.get(key);
    if (prior && now >= prior.at && now - prior.at < 15000) {
      bump('requestRejectionLogsSkipped');
      return false;
    }
    rememberBounded(rejectionSamples, key, {at: now}, now);
    return true;
  }

  function recordRequestRejection(url, kind, context, code, retryAfter = null, source = 'HTTP', began = Date.now()) {
    if (!rejectionCodes.has(code)) return;
    const now = Date.now(), scope = protectionScope(url, kind, context, code);
    const delay = retryAfterDelay(retryAfter, now);
    bump(code === 429 ? 'requestRateLimited' : code === 401 ? 'requestUnauthorized' : 'requestForbidden');
    let intervalMs = 0;
    if (adaptiveRequestProtection && scope) {
      const previous = requestCooldowns.get(scope.key), active = previous && now < previous.until;
      const rounds = active ? previous.rounds : previous && now >= previous.at && now - previous.at < 600000 ? Math.min(5, previous.rounds + 1) : 1;
      const fallback = code === 429 ? Math.min(300000, 30000 * Math.pow(2, rounds - 1)) : 60000;
      const requested = code === 429 ? Math.max(1000, delay ?? fallback) : Math.max(60000, delay ?? 0);
      let until = Math.min(Number.MAX_SAFE_INTEGER, now + requested);
      if (active) until = Math.max(until, previous.until);
      if (until > now && (!active || until > previous.until)) bump('requestCooldownsApplied');
      rememberBounded(requestCooldowns, scope.key, {
        code,
        scope: scope.scope,
        until,
        rounds,
        at: active ? previous.at : now
      }, now);
      intervalMs = Math.max(0, until - now);
    }
    const sampleKey = 'reject|' + source + '|' + code + '|' + (scope?.key || kind);
    if (!rejectionSample(sampleKey, now)) return;
    report({
      requestMetric: true,
      requestRejection: true,
      engineSampled: !!logState,
      kind,
      code,
      result: source + ' ' + code,
      reason: code === 429 ? 'Rate limited' : code === 401 ? 'Authorization required' : 'Access denied',
      ms: Math.max(0, now - began),
      intervalMs,
      ...(delay !== null ? {retryAfterMs: delay} : {}),
      backoffScope: scope?.scope || 'none',
      protectionEnabled: !!adaptiveRequestProtection,
      type: context.type,
      channel: context.channel,
      tokenRef: context.tokenRef,
      ...endpointInfo(url)
    });
  }

  function enforceRequestProtection(url, kind, context, now = Date.now()) {
    if (!adaptiveRequestProtection || !requestCooldowns.size) return;
    const rate = protectionScope(url, kind, context, 429), access = protectionScope(url, kind, context, 403);
    const r = rate && requestCooldowns.get(rate.key), a = access && requestCooldowns.get(access.key);
    const chosen = r && r.until > now && (!a || r.until >= a.until) ? rate : a && a.until > now ? access : null;
    if (!chosen) return;
    const state = requestCooldowns.get(chosen.key);
    bump('requestProtectionDeferred');
    if (rejectionSample('defer|' + chosen.key + '|' + state.code, now)) report({
      requestProtectionDeferred: true,
      kind,
      code: state.code,
      result: rejectionStatusMessage(state.code),
      intervalMs: Math.max(0, state.until - now),
      backoffScope: state.scope,
      protectionEnabled: true,
      type: context.type,
      channel: context.channel,
      ...endpointInfo(url)
    });
    throw Error(rejectionStatusMessage(state.code));
  }

  function explicitGraphQLRejection(payload) {
    if (!Array.isArray(payload?.errors)) return null;
    const codes = {
      UNAUTHENTICATED: 401,
      UNAUTHORIZED: 401,
      FORBIDDEN: 403,
      ACCESS_DENIED: 403,
      TOO_MANY_REQUESTS: 429,
      RATE_LIMITED: 429
    };
    const found = [];
    for (const error of payload.errors.slice(0, 20)) {
      const ext = error?.extensions;
      const status = ext?.http?.status ?? ext?.status ?? ext?.statusCode;
      if (rejectionCodes.has(status)) found.push(status); else if (typeof ext?.code === 'string' && Object.hasOwn(codes, ext.code)) found.push(codes[ext.code]);
    }
    return[429, 403, 401].find(code => found.includes(code)) ?? null;
  }
