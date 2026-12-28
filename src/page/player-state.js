let panel = null,
  panelText = null,
  panelLayout = null,
  catalogDetails = null,
  catalogSummary = null,
  catalogText = null,
  catalogOpen = false;
const overlaySections = new Map(), overlayOpen = new Map();
let catalogRevision = 0, diagnosticRevision = 0;
let previous = null, lastTime = 0, lastFrames = null, sameSince = 0;
let shielded = null, shieldStarted = 0, quietCount = 0, quietChannel = '', releaseAt = 0;
let quietTotalMs = 0, quietLastMs = 0;
let audioSnapshot = null, manualBypass = false, restoring = false, releaseCheck = null;
let channelCacheKey = '', channelCacheValue = '';

function currentChannel() {
  const player = location.hostname === 'player.twitch.tv', key = player ? location.href : location.hostname + location.pathname;
  if (key === channelCacheKey) {
    performanceTotals.channelCacheHits++;
    return channelCacheValue;
  }
  channelCacheKey = key;
  channelCacheValue = player ? (new URL(location.href).searchParams.get('channel') || '').toLowerCase() : (location.pathname.split('/').filter(Boolean)[0] || '').toLowerCase();
  return channelCacheValue;
}
let videoCache = null,
  videoCacheUntil = -Infinity,
  videoCacheChannel = '',
  videoCacheRouteId = null,
  videoCacheAt = -Infinity,
  videoCacheLayoutAt = -Infinity;

let monitorVideoSample = null;

function beginMonitorVideoSample() { monitorVideoSample = {}; }
function endMonitorVideoSample() { monitorVideoSample = null; }

function playbackContext(v, doc = document) {
  const hidden = actualDocumentHidden(doc), pip = !!v && (doc.pictureInPictureElement === v || v.webkitPresentationMode === 'picture-in-picture');
  return{hidden, pip, visual: !hidden || pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')};
}

// External media elements must not become targets for playback or audio control.
function nativeVideoCandidate(video) {
  if (!video?.isConnected) return false;
  try {
    const source = video.currentSrc || video.src;
    if (source && /^https?:/i.test(source)) {
      const host = new URL(source).hostname;
      if (!/(^|\.)(twitch\.tv|ttvnw\.net)$/.test(host)) return false;
    }
  } catch {}
  return true;
}

function playerContainer(video) {
  try {
    return !!video.closest?.('[data-a-target="video-player"],[data-test-selector="video-player"],.video-player');
  } catch {
    return false;
  }
}

let videoBindingAt = -Infinity, videoBindingChannel = '', videoBindingRoute = null, videoBinding = null;

function selectPrimaryVideo(candidates, channel, id, now) {
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(b.container) - Number(a.container) || b.area - a.area);
  const preferred = candidates[0].container ? candidates.filter(c => c.container) : candidates;
  if (preferred.length < 2) return preferred[0].video;
  const sameScope = videoBindingChannel === channel && videoBindingRoute === id;
  if (!sameScope || now < videoBindingAt || now - videoBindingAt >= 5000) {
    videoBindingAt = now;
    videoBindingChannel = channel;
    videoBindingRoute = id;
    videoBinding = null;
    // Bounded, read-only binding discovery; a field match alone is not sufficient.
    for (const candidate of preferred.slice(0, 2)) {
      if (typeof locateQualityController !== 'function') continue;
      try {
        const result = locateQualityController(candidate.video, document);
        if (result.controller?.binding === 'verified') {
          videoBinding = candidate.video;
          return videoBinding;
        }
      } catch {}
    }
  }
  return preferred.some(c => c.video === videoBinding) ? videoBinding : preferred[0].video;
}

function mainVideo(force = false, channel = currentChannel()) {
  const pip = document.pictureInPictureElement;
  if (pip?.tagName === 'VIDEO' && nativeVideoCandidate(pip)) return pip;
  const now = performance.now();
  const route = routeState.current, id = route?.id ?? null, state = playbackState.get(channel)?.kind;
  const critical = !!shielded || !!returningChannel || !!route && (!route.playing || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || route.backgroundPass || route.backgroundHeld) || state === 'native-continuity';
  const healthy = v => !critical && (state === 'clean' || state === 'backup' && route?.playbackConfirmed) && (!route || route.channel === channel && route.playbackConfirmed) && v?.isConnected && !v.paused && !v.seeking && !v.ended && v.readyState >= 3;
  const sampled = monitorVideoSample;
  if (!force && sampled?.channel === channel && sampled.id === id && sampled.state === state && sampled.critical === critical && nativeVideoCandidate(sampled.video)) {
    performanceTotals.monitorVideoScansAvoided = (performanceTotals.monitorVideoScansAvoided || 0) + 1;
    return sampled.video;
  }
  function reuse(v) {
    if (sampled) Object.assign(sampled, {channel, id, state, critical, video: v});
    return v;
  }
  const stable = healthy(videoCache);
  if (!force && !critical && channel === videoCacheChannel && id === videoCacheRouteId && now >= videoCacheAt && now < videoCacheUntil && (stable || now - videoCacheAt < 1000) && nativeVideoCandidate(videoCache)) {
    if (stable && now - videoCacheLayoutAt >= 0 && now - videoCacheLayoutAt < 1000) {
      performanceTotals.videoCacheHits++;
      performanceTotals.videoLayoutChecksAvoided++;
      return reuse(videoCache);
    }
    if (videoCache.clientWidth > 0 && videoCache.clientHeight > 0) {
      videoCacheLayoutAt = now;
      performanceTotals.videoCacheHits++;
      return reuse(videoCache);
    }
  }
  performanceTotals.videoScans++;
  const candidates = [];
  for (const v of document.querySelectorAll('video')) {
    if (!nativeVideoCandidate(v)) continue;
    if (v.webkitPresentationMode === 'picture-in-picture') return v;
    const width = v.clientWidth, height = v.clientHeight;
    if (width > 0 && height > 0) candidates.push({video: v, area: width * height, container: playerContainer(v)});
  }
  const best = selectPrimaryVideo(candidates, channel, id, now);
  videoCache = best;
  videoCacheChannel = channel;
  videoCacheRouteId = id;
  videoCacheAt = videoCacheLayoutAt = now;
  videoCacheUntil = now + (healthy(best) ? 3000 : 1000);
  return reuse(best);
}
window.addEventListener('resize', () => {
  videoCacheUntil = -Infinity;
  if (typeof wakeMonitor === 'function') wakeMonitor();
});

