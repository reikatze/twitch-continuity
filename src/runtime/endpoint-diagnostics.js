  const endpointAliases = new Map(), hostAliases = new Map();
  let endpointCounter = 0, hostCounter = 0, tokenCounter = 0;

  function endpointInfo(url) {
    try {
      const u = new URL(url), host = u.hostname.toLowerCase();
      if (!/(^|\.)(ttvnw\.net|twitch\.tv)$/.test(host)) return{cdnGroup: 'other'};
      const k = u.origin + u.pathname;
      if (!endpointAliases.has(k)) {
        endpointAliases.set(k, 'stream-' + (++endpointCounter));
        if (endpointAliases.size > 512) endpointAliases.delete(endpointAliases.keys().next().value);
      }
      if (!hostAliases.has(host)) {
        hostAliases.set(host, 'host-' + (++hostCounter));
        if (hostAliases.size > 128) hostAliases.delete(hostAliases.keys().next().value);
      }
      const group = host === 'gql.twitch.tv' ? 'gql' : host.startsWith('usher.') ? 'usher' : host.startsWith('video-weaver') ? 'video-weaver' : host.startsWith('video') ? 'video' : (host === 'ttvnw.net' || host.endsWith('.ttvnw.net')) ? 'ttvnw' : 'twitch';
      return{endpoint: endpointAliases.get(k), cdnHost: hostAliases.get(host), cdnGroup: group};
    } catch {
      return{};
    }
  }
  let tokenSalt = null;
  try {
    tokenSalt = Array.from(scope.crypto.getRandomValues(new Uint8Array(16))).map(x => x.toString(16).padStart(2, '0')).join('');
  } catch {}
  const safeType = x => [
    'site',
    'popout',
    'embed',
    'autoplay',
    'picture-by-picture',
    'native',
    'native-variants',
    'frontpage',
    'mobile',
    'mobile_web',
    'ps4',
    'ps5',
    'peer-player',
    'theatre',
    'unknown'
  ].includes(x) ? x : 'unknown';
  const safePlatform = x => ['web', 'android', 'ios', 'tv', 'desktop', 'mobile', 'ps4', 'ps5'].includes(x) ? x : 'unknown';

  function tokenMetadata(token, type, platform, kind, channel, method = 'master-query') {
    const work = beginWork();
    try {
      const tokenRef = 'token-' + (++tokenCounter);
      const value = typeof token?.value === 'string' ? token.value : '';
      const signed = typeof token?.signature === 'string' && token.signature.length > 0;
      const data = {
        tokenMetadata: true,
        tokenRef,
        type: safeType(type),
        platform: safePlatform(platform),
        kind,
        method,
        channel,
        tokenPresent: !!value,
        signed,
        tokenFormat: value ? 'opaque' : 'missing'
      };
      if (logState?.mode === 'minimal') {
        bump('engineLogSkipped');
        report(data);
        return tokenRef;
      }
      if (value && value.length <= 32768) {
        try {
          const claims = JSON.parse(value);
          if (claims && typeof claims === 'object' && !Array.isArray(claims)) {
            data.tokenFormat = 'json';
            const expiration = claims.expires ?? claims.exp ?? claims.expiration;
            if (typeof expiration === 'number' && Number.isFinite(expiration) && expiration > 0) {
              const expiresMs = expiration > 1e12 ? expiration : expiration * 1000;
              data.ttlSeconds = Math.round((expiresMs - Date.now()) / 1000);
            }
            const flags = [];
            for (const name of[
              '\x61\x64\x62\x6c\x6f\x63\x6b',
              '\x61\x64\x5f\x62\x6c\x6f\x63\x6b',
              '\x73\x68\x6f\x77\x5f\x61\x64\x73',
              '\x68\x69\x64\x65\x5f\x61\x64\x73',
              '\x61\x64\x5f\x66\x72\x65\x65',
              '\x69\x73\x5f\x61\x64\x5f\x66\x72\x65\x65',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x64\x65\x74\x65\x63\x74\x69\x6f\x6e',
              '\x64\x69\x73\x61\x62\x6c\x65\x5f\x61\x64\x73',
              '\x61\x64\x73\x5f\x65\x6e\x61\x62\x6c\x65\x64',
              '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x78\x65\x6d\x70\x74'
            ]) {
              if (typeof claims[name] === 'boolean') flags.push(name + '=' + claims[name]);
            }
            for (const name of['\x61\x64', '\x61\x64\x73', '\x61\x64\x76\x65\x72\x74\x69\x73\x69\x6e\x67']) {
              const part = claims[name];
              if (part && typeof part === 'object') for (const k of[
                'enabled',
                'disabled',
                '\x73\x68\x6f\x77\x5f\x61\x64\x73',
                '\x68\x69\x64\x65\x5f\x61\x64\x73',
                '\x61\x64\x5f\x66\x72\x65\x65',
                '\x61\x64\x62\x6c\x6f\x63\x6b',
                '\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64'
              ]) if (typeof part[k] === 'boolean') flags.push(name + '.' + k + '=' + part[k]);
            }
            data.continuityFlags = flags.join(',') || 'none observed';
            if (typeof claims.player_type === 'string') data.claimPlayer = safeType(claims.player_type);
            if (typeof claims.platform === 'string') data.claimPlatform = safePlatform(claims.platform);
          }
        } catch {}
      }
      report(data);
      if (tokenSalt && value && value.length <= 32768 && (!signed || token.signature.length <= 4096) && scope.crypto?.subtle) {
        try {
          const bytes = new TextEncoder().encode(tokenSalt + '|' + value + '|' + (signed ? token.signature : ''));
          void scope.crypto.subtle.digest('SHA-256', bytes).then(hash => {
            const fingerprint = Array.from(new Uint8Array(hash).slice(0, 12)).map(x => x.toString(16).padStart(2, '0')).join('');
            report({
              tokenFingerprint: true,
              tokenRef,
              fingerprint: 'fp-' + fingerprint,
              type: safeType(type),
              kind,
              channel
            });
          }).catch (() => {});
        } catch {}
      }
      return tokenRef;
    } finally {
      endWork(work);
    }
  }
