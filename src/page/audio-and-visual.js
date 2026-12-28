function savedMutePreference() {
  try {
    const raw = localStorage.getItem('video-muted');
    if (raw === null) return null;
    const value = JSON.parse(raw);
    if (typeof value === 'boolean') return value;
    if (typeof value?.default === 'boolean') return value.default;
  } catch {}
  return null;
}

function captureAudio(v, state) {
  const pref = savedMutePreference();
  const muted = pref !== null ? pref : (state?.\u0070\u0072\u0065Roll ? false : v.muted);
  return{muted, volume: v.volume};
}

function restoreVisual() {
  if (!shielded || shielded.visualApplied === false) return;
  const{video, opacity, priority} = shielded;
  if (video.style.getPropertyValue('opacity') === '0') {
    if (opacity) video.style.setProperty('opacity', opacity, priority); else video.style.removeProperty('opacity');
  }
  shielded.visualApplied = false;
}

// Browser policy is not always exposed. Only positive permission or trusted
// user activation authorizes an automatic transition to audible playback.
function audioPolicyAllows(video, gesture = false) {
  try {
    if (gesture || navigator.userActivation?.isActive === true) return true;
    if (typeof navigator.getAutoplayPolicy === 'function') {
      const policy = navigator.getAutoplayPolicy(video);
      if (policy === 'allowed') return true;
      if (policy === 'allowed-muted' || policy === 'disallowed') return false;
    }
  } catch {}
  try { return navigator.userActivation?.hasBeenActive === true; } catch { return false; }
}

function createAudioRestoreGate(allows, preference, emit) {
  let pending = null;
  function cancel(reason) {
    if (!pending) return;
    pending = null;
    emit('cancelled', {reason});
  }
  function apply(video, original) {
    // Restore the previously audible volume only if the current volume is zero.
    const wasPlaying = !video.paused;
    if (!original.muted && video.volume === 0 && original.volume > 0) video.volume = original.volume;
    if (video.muted !== original.muted) video.muted = original.muted;
    if (original.muted || !wasPlaying || !video.paused) return true;
    // The policy check is advisory. If making this *playing* element audible
    // synchronously caused a pause, restore muted playback once, not in a loop.
    video.muted = true;
    try {
      const resumed = video.play();
      if (resumed && typeof resumed.catch === 'function') resumed.catch(() => emit('resume-rejected', {reason: 'Muted playback resume rejected'}));
    } catch { emit('resume-rejected', {reason: 'Muted playback resume rejected'}); }
    emit('blocked', {reason: 'Browser paused during audio restoration; manual unmute required'});
    return false;
  }
  function request(video, channel, original, gesture = false) {
    cancel('Superseded audio restoration');
    if (!video || !original || video.isConnected === false || video.ended) return;
    if (original.muted) { apply(video, original); return; }
    if (!video.muted && (video.volume > 0 || original.volume === 0)) return;
    if ((gesture || !video.paused) && allows(video, gesture)) {
      if (apply(video, original)) return;
      pending = {video, channel, original: {...original}, preference: preference(), volume: video.volume, manualOnly: true};
      return;
    }
    pending = {video, channel, original: {...original}, preference: preference(), volume: video.volume};
    emit('deferred', {reason: video.paused ? 'Playback paused' : 'Audible autoplay permission unconfirmed', muted: video.muted});
  }
  function poll(video, channel) {
    if (!pending) return;
    if (channel !== pending.channel || video && video !== pending.video || pending.video.isConnected === false || pending.video.ended) {
      cancel('Playback context changed');
      return;
    }
    if (!video) return;
    if (!video.muted && video.volume > 0) { cancel('Player restored audio'); return; }
    // Respect a changed mute preference or a new zero-volume selection rather
    // than overriding the viewer. A paused video is never restarted here.
    if (preference() === true && pending.preference !== true || pending.volume > 0 && video.volume === 0) {
      cancel('Audio preference changed');
      return;
    }
    if (pending.manualOnly || video.paused || !allows(video)) return;
    const attempt = pending;
    pending = null;
    if (apply(video, attempt.original)) emit('completed', {muted: video.muted});
    else pending = {...attempt, volume: video.volume, manualOnly: true};
  }
  function carry(video, channel) {
    if (!pending) return null;
    const original = pending.video === video && pending.channel === channel && !(preference() === true && pending.preference !== true) ? pending.original : null;
    cancel('Quiet suppression resumed');
    return original;
  }
  return {request, poll, carry, cancel};
}
const audioRestoreGate = createAudioRestoreGate(audioPolicyAllows, () => savedMutePreference(), (kind, data) => debug('audio-restore-' + kind, data));

function applyQuietVisual(v, context = null) {
  if (!shielded || shielded.video !== v) return;
  const pip = (context || playbackContext(v)).pip;
  if (pip) {
    restoreVisual();
    return;
  }
  if (!shielded.visualApplied) {
    shielded.opacity = v.style.getPropertyValue('opacity');
    shielded.priority = v.style.getPropertyPriority('opacity');
    shielded.visualApplied = true;
  }
  if (v.style.getPropertyValue('opacity') !== '0' || v.style.getPropertyPriority('opacity') !== 'important') v.style.setProperty('opacity', '0', 'important'); else performanceTotals.styleWritesAvoided++;
}

function shieldMode() {
  return shielded ? (shielded.visualApplied ? 'hidden-and-muted-inline' : 'muted-only-pip') : 'inactive';
}

function quietStats(now = performance.now()) {
  const current = audioSnapshot ? Math.max(0, now - shieldStarted) : 0;
  const seconds = ms => Math.round(ms / 10) / 100;
  return{
    quietCurrentSeconds: seconds(current),
    quietTotalSeconds: seconds(quietTotalMs + current),
    quietLastSeconds: seconds(quietLastMs)
  };
}

function restore(target = null, forceSound = false, gesture = false, evidence = null) {
  if (!shielded && !audioSnapshot) return;
  const original = audioSnapshot, releasedMode = shieldMode();
  if (original) {
    quietLastMs = Math.max(0, performance.now() - shieldStarted);
    quietTotalMs += quietLastMs;
  }
  restoreVisual();
  shielded = null;
  audioSnapshot = null;
  releaseAt = 0;
  releaseCheck = null;
  debug('quiet-fallback-released', {
    muted: original?.muted,
    kind: forceSound ? 'manual' : 'automatic',
    hidden: actualDocumentHidden(),
    shieldMode: releasedMode,
    visualShieldApplied: false,
    ...(evidence || {}),
    ...quietStats()
  });
  restoring = true;
  try {
    // Never unmute an obsolete player during channel navigation or replacement.
    if (target && original) {
      const desired = forceSound ? {muted: false, volume: original.volume || 0.5} : original;
      audioRestoreGate.request(target, quietChannel, desired, gesture);
    }
  } finally {
    restoring = false;
  }
}
document.addEventListener('volumechange', e => {
  if (restoring || manualBypass || shielded?.video !== e.target) return;
  if (!e.target.muted) {
    try {
      e.target.muted = true;
      debug('shield-unmute-corrected', {kind: 'volumechange'}, 'page', 1000);
    } catch {}
  }
  e.stopImmediatePropagation();
}, true);

