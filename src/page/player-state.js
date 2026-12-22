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

function playbackContext(v, doc = document) {
  const hidden = !!doc.hidden, pip = !!v && (doc.pictureInPictureElement === v || v.webkitPresentationMode === 'picture-in-picture');
  return{hidden, pip, visual: !hidden || pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')};
}

function mainVideo(force = false, channel = currentChannel()) {
  const pip = document.pictureInPictureElement;
  if (pip?.tagName === 'VIDEO' && pip.isConnected) return pip;
  const now = performance.now();
  const route = routeState.current, id = route?.id ?? null, state = playbackState.get(channel)?.kind;
  const critical = !!shielded || !!returningChannel || !!route && (!route.playing || route.recovering || route.stagnant || route.qualitySwitch || route.qualityRestoring || route.backgroundPass || route.backgroundHeld) || state === 'native-continuity';
  const healthy = v => !critical && state === 'clean' && (!route || route.channel === channel && route.playbackConfirmed) && v?.isConnected && !v.paused && !v.seeking && !v.ended && v.readyState >= 3;
  const stable = healthy(videoCache);
  if (!force && !critical && channel === videoCacheChannel && id === videoCacheRouteId && now >= videoCacheAt && now < videoCacheUntil && (stable || now - videoCacheAt < 1000) && videoCache?.isConnected) {
    if (stable && now - videoCacheLayoutAt >= 0 && now - videoCacheLayoutAt < 1000) {
      performanceTotals.videoCacheHits++;
      performanceTotals.videoLayoutChecksAvoided++;
      return videoCache;
    }
    if (videoCache.clientWidth > 0 && videoCache.clientHeight > 0) {
      videoCacheLayoutAt = now;
      performanceTotals.videoCacheHits++;
      return videoCache;
    }
  }
  performanceTotals.videoScans++;
  let best = null, area = 0;
  for (const v of document.querySelectorAll('video')) {
    if (!v.isConnected) continue;
    if (v.webkitPresentationMode === 'picture-in-picture') return v;
    const width = v.clientWidth, height = v.clientHeight;
    if (width > 0 && height > 0 && width * height > area) {
      area = width * height;
      best = v;
    }
  }
  videoCache = best;
  videoCacheChannel = channel;
  videoCacheRouteId = id;
  videoCacheAt = videoCacheLayoutAt = now;
  videoCacheUntil = now + (healthy(best) ? 3000 : 1000);
  return best;
}
window.addEventListener('resize', () => {
  videoCacheUntil = -Infinity;
  if (typeof wakeMonitor === 'function') wakeMonitor();
});

