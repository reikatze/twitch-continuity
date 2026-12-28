function bufferedAhead(v) {
  try {
    const buffered = v.buffered, time = v.currentTime;
    for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= time && buffered.end(i) >= time) return buffered.end(i) - time;
  } catch {}
  return 0;
}

function createBufferTracker(emit, observationsCurrent = () => true) {
  let episode = null, episodes = 0, autoPauses = 0, totalMs = 0, lastMs = 0, manualUntil = -Infinity;
  function finish(now, reason) {
    if (!episode) return;
    const old = episode;
    episode = null;
    lastMs = Math.max(0, now - old.started);
    totalMs += lastMs;
    emit('buffer-underflow-end', {channel: old.channel, elapsed: lastMs, reason, paused: old.autoPaused});
  }
  function match(v, channel) {
    return!!episode && episode.video === v && episode.channel === channel;
  }
  function event(name, v, channel, now, eligible, ahead) {
    if (episode && !match(v, channel)) finish(now, 'Video or channel changed');
    if (!eligible) {
      finish(now, 'Playback transition');
      return;
    }
    if ((name === 'waiting' || name === 'stalled') && !episode && now >= manualUntil && !v.paused && v.readyState <= 2 && ahead <= 0.75) {
      episode = {
        video: v,
        channel,
        started: now,
        lastWait: now,
        autoPaused: false
      };
      episodes++;
      emit('buffer-underflow-start', {channel, ahead, ready: v.readyState});
    } else if (match(v, channel)) {
      if ((name === 'waiting' || name === 'stalled') && !v.paused && ahead <= 0.75 && v.readyState <= 2) episode.lastWait = now;
      if (name === 'pause') {
        if (now - episode.lastWait <= 1000 && ahead <= 0.75 && v.readyState <= 2) {
          if (!episode.autoPaused) {
            episode.autoPaused = true;
            autoPauses++;
            emit('buffer-underflow-paused', {channel, ahead, elapsed: now - episode.started});
          }
        } else finish(now, 'Pause without recent low-buffer waiting');
      }
      if (name === 'playing') finish(now, 'Player resumed'); else if (['seeking', 'emptied', 'ended', 'error'].includes(name)) finish(now, 'Playback changed');
    }
  }
  function sample(v, channel, now, eligible, progressed, ahead) {
    if (!episode) return false;
    if (!match(v, channel) || !eligible) {
      finish(now, 'Playback context changed');
      return false;
    }
    if (v.paused && !episode.autoPaused) {
      finish(now, 'Pause not attributed to buffering');
      return false;
    }
    if (!v.paused && progressed && v.readyState >= 3 && ahead >= 0.75) {
      finish(now, 'Buffer and playback recovered');
      return false;
    }
    return true;
  }
  function canSwitch(v, channel, now, ahead) {
    return observationsCurrent() && match(v, channel) && now - episode.started >= 3000 && (!v.paused || episode.autoPaused) && v.readyState <= 2 && ahead <= 0.75;
  }
  return{
    event,
    sample,
    canSwitch,
    active: match,
    finish,
    manual: now => {
      manualUntil = now + 1500;
      finish(now, 'Viewer playback interaction');
    },
    snapshot: (now) => ({
      episodes,
      autoPauses,
      totalSeconds: Math.round((totalMs + (episode ? Math.max(0, now - episode.started) : 0)) / 10) / 100,
      lastSeconds: Math.round(lastMs / 10) / 100,
      activeSeconds: episode ? Math.round(Math.max(0, now - episode.started) / 10) / 100 : 0
    })
  };
}
const bufferTracker = createBufferTracker((name, data) => {
  const{hidden, pip} = playbackContext(mainVideo());
  recordRecoveryVisibility(name === 'buffer-underflow-start' ? 'underflows' : name === 'buffer-underflow-paused' ? 'underflowPauses' : 'underflowsEnded', hidden, pip);
  debug(name, {...data, channel: debugLog.alias(data.channel), hidden, pip});
}, () => !monitorScheduler.requiresRebase());

function bufferingEligible(v, channel) {
  const route = routeState.current, state = playbackState.get(channel);
  return!!(v && !shielded && !audioSnapshot && !returningChannel && !v.seeking && !v.ended && (!route || route.channel === channel && route.playing && !route.recovering && !route.qualitySwitch && !route.staleSwitch) && (state?.kind === 'clean' || state?.kind === 'backup'));
}

function createRenderStarvationTracker(emit) {
  let window = null, active = false;
  return(v, channel, now, eligible, time, frames, nominal) => {
    if (!eligible || !Number.isFinite(time) || !Number.isFinite(frames) || !(nominal >= 15) || window?.video !== v || window?.channel !== channel || (window && (time < window.time || frames < window.frames || now < window.at))) {
      if (active) emit('render-starvation-end', {channel: window?.channel || channel, reason: 'Playback context changed'});
      active = false;
      window = eligible && Number.isFinite(time) && Number.isFinite(frames) && nominal >= 15 ? {
        video: v,
        channel,
        at: now,
        time,
        frames
      } : null;
      return active;
    }
    if (now - window.at < 4000) return active;
    const delta = time - window.time, observed = delta >= 3 ? (frames - window.frames) / delta : null, elapsed = now - window.at;
    window = {
      video: v,
      channel,
      at: now,
      time,
      frames
    };
    if (observed === null) return active;
    if (!active && observed < nominal * 0.15) {
      active = true;
      emit('render-starvation-start', {
        channel,
        elapsed,
        observedFps: Math.round(observed * 100) / 100,
        expectedFps: nominal,
        reason: 'Media clock advancing but very few video frames'
      });
    } else if (active && observed >= nominal * 0.5) {
      active = false;
      emit('render-starvation-end', {
        channel,
        elapsed,
        observedFps: Math.round(observed * 100) / 100,
        expectedFps: nominal,
        reason: 'Frame cadence recovered'
      });
    }
    return active;
  };
}
const renderStarvation = createRenderStarvationTracker((name, data) => debug(name, {...data, channel: debugLog.alias(data.channel)}));

function maybeRecover(v, channel, now, quality, noTime, context = playbackContext(v), frames = Number.isFinite(quality?.totalVideoFrames) ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : null) {
  const route = routeState.current, state = playbackState.get(channel);
  const eligible = !!(v && v.readyState >= 2 && !v.paused && !v.ended && !v.seeking && !shielded && !audioSnapshot && !returningChannel && (state?.kind === 'clean' || state?.kind === 'backup') && (!route || route.playing && !route.recovering && !route.stagnant && routeRenderWatchdog.hasConfirmed(route)) && Date.now() - (lastBackupAt.get(channel) || 0) <= 20000);
  bufferedStallTracker.sample(v, channel, now, {eligible, frames, ahead: eligible && noTime ? bufferedAhead(v) : 0, ...context});
}
