'use strict';

// Manual, read-only endpoint shape check. No raw response, signed URL or token is logged.
const { randomBytes } = require('node:crypto');
const contexts = ['site', 'embed', 'popout', 'autoplay', 'picture-by-picture', 'mobile_web', 'frontpage'];
const query = 'query PlaybackAccessToken($login:String!,$playerType:String!,$platform:String!){streamPlaybackAccessToken(channelName:$login,params:{platform:$platform,playerBackend:"mediaplayer",playerType:$playerType}){value signature}}';
const maxBytes = 1024 * 1024;

class CheckFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}

function allowedUrl(value, base) {
  try {
    const u = new URL(value, base);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port &&
        /(^|\.)(twitch\.tv|ttvnw\.net)$/.test(u.hostname)) return u;
  } catch {}
  throw new CheckFailure('unsupported-endpoint');
}

async function read(fetchImpl, url, options = {}) {
  const response = await fetchImpl(allowedUrl(url).href, {
    ...options, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new CheckFailure('http-' + response.status);
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new CheckFailure('response-size');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = '', size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) throw new CheckFailure('response-size');
      result += decoder.decode(value, {stream: true});
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function masterVariants(text, base) {
  if (!text.startsWith('#EXTM3U')) throw new CheckFailure('not-master');
  const lines = text.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const meta = lines[i];
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    const uri = lines[j]?.trim();
    if (!uri || uri.startsWith('#')) continue;
    const height = Number(/(?:[:,])RESOLUTION=\d+x(\d+)/.exec(meta)?.[1]);
    if (!Number.isSafeInteger(height) || height <= 0 || height > 8192) continue;
    try {
      variants.push({url: allowedUrl(uri.trim(), base).href, height});
    } catch {}
  }
  if (!variants.length) throw new CheckFailure('no-video-variants');
  return variants;
}

function mediaShape(text) {
  if (!text.startsWith('#EXTM3U') || /#EXT-X-STREAM-INF:/.test(text)) throw new CheckFailure('not-media');
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const sequence = lines.filter(line => /^#EXT-X-TWITCH-LIVE-SEQUENCE(?::|$)/.test(line));
  const match = sequence.length === 1 && /^#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)$/.exec(sequence[0]);
  const liveSequence = !!match && Number.isSafeInteger(Number(match[1])) ? 'valid' : sequence.length ? 'invalid' : 'absent';
  const ranges = lines.filter(line => line.startsWith('#EXT-X-DATERANGE:'));
  const knownRanges = ranges.filter(line => /\x73\x74\x69\x74\x63\x68\x65\x64|X-TV-TWITCH-\x41\x44-/i.test(line)).length;
  let segments = 0, pending = false;
  for (const line of lines) {
    if (/^#EXTINF:\d+(?:\.\d+)?,/.test(line)) pending = true;
    else if (line && !line.startsWith('#') && pending) {
      segments++;
      pending = false;
    }
  }
  if (!segments) throw new CheckFailure('no-segments');
  return {segments, liveSequence, knownRanges, otherRanges: ranges.length - knownRanges};
}

async function checkCompatibility(channel, fetchImpl = fetch) {
  if (typeof channel !== 'string' || !/^[a-z0-9_]{1,25}$/.test(channel)) throw new CheckFailure('invalid-channel');
  const results = [];
  for (const type of contexts) {
    let stage = 'token';
    try {
      const raw = await read(fetchImpl, 'https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'application/json'},
        body: JSON.stringify({query, variables: {login: channel, playerType: type, platform: type === 'autoplay' ? 'android' : 'web'}})
      });
      const token = JSON.parse(raw).data?.streamPlaybackAccessToken;
      if (typeof token?.value !== 'string' || !token.value || typeof token?.signature !== 'string' || !token.signature) throw new CheckFailure('no-token');
      stage = 'master';
      const url = new URL('https://usher.ttvnw.net/api/channel/hls/' + channel + '.m3u8');
      url.search = new URLSearchParams({token: token.value, sig: token.signature, player_type: type,
        allow_source: 'true', allow_audio_only: 'true', play_session_id: randomBytes(16).toString('hex')}).toString();
      const variants = masterVariants(await read(fetchImpl, url), url);
      stage = 'media';
      const selected = variants.slice().sort((a, b) => a.height - b.height)[0];
      const shape = mediaShape(await read(fetchImpl, selected.url));
      results.push({type, status: 'ok', variants: variants.length, sampleHeight: selected.height, ...shape});
    } catch (error) {
      const code = error instanceof CheckFailure ? error.code : 'request-or-format-error';
      results.push({type, status: 'unavailable', stage, code});
      // Respect endpoint rejection without retries or further context requests.
      if (code === 'http-429' || code === 'http-403' || code === 'http-401') return {results, stopped: true};
    }
  }
  return {results, stopped: false};
}

if (require.main === module) {
  checkCompatibility((process.env.TC_CHANNEL || '').trim().toLowerCase()).then(report => {
    console.log(JSON.stringify(report, null, 2));
    if (report.stopped || report.results[0]?.status !== 'ok') {
      console.error('Baseline unavailable or requests restricted; results are inconclusive.');
      process.exitCode = 1;
    }
  }, () => {
    console.error('Supply a valid live channel login.');
    process.exitCode = 1;
  });
}

module.exports = { checkCompatibility, masterVariants, mediaShape };
