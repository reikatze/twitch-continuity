  // Each fresh backup master gets its own session identifier when the native request uses one.
  // Never mutate the native URL or include this identifier in diagnostics.
  function separatePlaybackSession(url) {
    if (!url.searchParams.has('play_session_id')) return;
    const bytes = new Uint8Array(16);
    try {
      scope.crypto.getRandomValues(bytes);
    } catch {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    url.searchParams.set('play_session_id', Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''));
  }

  async function getMaster(root, type, signal = null) {
    const recovery = !!signal;
    const query = 'query PlaybackAccessToken($login:String!,$playerType:String!,$platform:String!){streamPlaybackAccessToken(channelName:$login,params:{platform:$platform,playerBackend:"mediaplayer",playerType:$playerType}){value signature}}';
    const consoleContext = type === 'ps4' || type === 'ps5';
    const platform = consoleContext ? type : type === 'autoplay' ? 'android' : 'web';
    const playerType = consoleContext ? 'site' : type;
    const headers = {'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json'};
    let payload, token, method = 'direct';
    try {
      payload = JSON.parse(await timed('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers,
        body: JSON.stringify({query, variables: {login: root.channel, playerType, platform}})
      }, {type, channel: root.channel, signal, recovery, anonymous: root.reserve === true}));
      token = payload.data?.streamPlaybackAccessToken;
      if (!token?.value || !token?.signature) {
        const denied = explicitGraphQLRejection(payload);
        if (denied) {
          recordRequestRejection('https://gql.twitch.tv/gql', 'token', {type, channel: root.channel}, denied, null, 'GraphQL');
          if (adaptiveRequestProtection) {
            tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
            diagnose(type, 'Token request: GraphQL ' + denied);
            return[];
          }
        }
        tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
        method = 'persisted';
        const persisted = {
          operationName: 'PlaybackAccessToken',
          variables: {
            isLive: true,
            login: root.channel,
            isVod: false,
            vodID: '',
            playerType,
            platform
          },
          extensions: {
            persistedQuery: {version: 1, sha256Hash: 'ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9'}
          }
        };
        payload = JSON.parse(await timed('https://gql.twitch.tv/gql', {method: 'POST', headers, body: JSON.stringify(persisted)}, {type, channel: root.channel, signal, recovery, anonymous: root.reserve === true}));
        token = payload.data?.streamPlaybackAccessToken;
        if (!token?.value || !token?.signature) {
          const denied = explicitGraphQLRejection(payload);
          if (denied) recordRequestRejection('https://gql.twitch.tv/gql', 'token', {type, channel: root.channel}, denied, null, 'GraphQL');
        }
      }
    } catch (e) {
      if (signal?.aborted) return[];
      tokenMetadata(null, type, platform, 'backup-access', root.channel, method);
      diagnose(type, 'Token request: ' + (/^(HTTP \d+|Timeout|Network\/CORS error)$/.test(e.message) || deferredRequest(e) ? e.message : 'Invalid JSON'));
      return[];
    }
    if (signal?.aborted) return[];
    const tokenRef = tokenMetadata(token, type, platform, 'backup-access', root.channel, method);
    if (!token?.value || !token?.signature) {
      diagnose(type, payload?.errors ? 'Token API rejected query' : 'No playback token');
      return[];
    }
    const u = new URL(root.url);
    u.searchParams.set('token', token.value);
    u.searchParams.set('sig', token.signature);
    u.searchParams.set('player_type', playerType);
    if (consoleContext) u.searchParams.set('platform', platform);
    u.searchParams.delete('parent_domains');
    separatePlaybackSession(u);
    u.searchParams.set('p', String(Math.floor(Math.random() * 1e6)));
    try {
      const raw = await timed(u.href, {}, {
        type,
        channel: root.channel,
        tokenRef,
        signal,
        recovery,
        anonymous: root.reserve === true
      });
      if (signal?.aborted) return[];
      const{list, plan} = readMaster(raw, u.href, !!routeState);
      if (plan && list.length > 1) bump('masterReuse', list.length - 1);
      for (const item of list) {
        item.tokenRef = tokenRef;
        if (plan) item.masterPlan = plan;
      }
      if (plan) masterGroups.set(plan, list);
      await Promise.all(list.map(ensureBrowserSupport));
      if (signal?.aborted) return[];
      diagnose(type, list.length ? 'Master OK (' + list.length + ' variants)' : 'Master has no variants');
      stateDiagnostic({catalog: true, type, variants: list.slice(0, 12).map(variantLabel)}, root.channel);
      masterDiagnostics(type, root.channel, tokenRef, list);
      let expiry = 0;
      try {
        if (typeof token.value === 'string' && token.value.length <= 32768) {
          const c = JSON.parse(token.value), n = c?.expires ?? c?.exp ?? c?.expiration;
          if (typeof n === 'number' && Number.isFinite(n) && n > 0) expiry = n > 1e12 ? n : n * 1000;
        }
      } catch {}
      optionalMasterExpiry.set(list, expiry);
      return list;
    } catch (e) {
      if (signal?.aborted) return[];
      diagnose(type, 'Master request: ' + e.message);
      return[];
    }
  }
