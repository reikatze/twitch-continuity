function readVideoQuality(v) {
  try {
    if (v && typeof v.getVideoPlaybackQuality === 'function') {
      performanceTotals.qualityReads++;
      return v.getVideoPlaybackQuality();
    }
  } catch {}
  return null;
}

function presentedFrames(v) {
  try {
    const q = readVideoQuality(v);
    return Number.isFinite(q?.totalVideoFrames) ? q.totalVideoFrames - (q.droppedVideoFrames || 0) : null;
  } catch {
    return null;
  }
}

function createQuietTailGate(emit, clock = () => performance.now(), wall = () => Date.now()) {
  let st = null;
  const totals = {
    earlyReleases: 0,
    reengaged: 0,
    rejected: 0,
    mappedRoutes: 0,
    startupRecalibrations: 0
  };
  function ranges(v) {
    try {
      const b = v?.buffered;
      if (!b || b.length > 1) return null;
      return b.length === 0 ? {empty: true} : Number.isFinite(b.start(0)) && Number.isFinite(b.end(0)) && b.end(0) > b.start(0) ? {start: b.start(0), end: b.end(0)} : null;
    } catch {
      return null;
    }
  }
  function revoke(reason, permanent = false) {
    if (!st) return;
    const wasReleased = st.released;
    st.released = false;
    st.calibrated = 0;
    st.calibrationPdt = null;
    st.calibrationEnd = null;
    st.progress = null;
    if (wasReleased) {
      totals.reengaged++;
      emit('reengaged', {id: st.id, reason});
    }
    if (permanent && !st.invalid) {
      st.invalid = true;
      totals.rejected++;
      emit('rejected', {id: st.id, reason});
    }
  }
  function accepts(event, route, v, origin) {
    if (!route || event.id !== route.id || event.channel !== route.channel || event.tokenRef !== route.tokenRef || !Number.isSafeInteger(event.epoch) || !Number.isSafeInteger(event.serial)) return false;
    if (event.kind === 'reset') {
      if (st?.id === route.id && st.origin !== origin) {
        revoke('Different worker rebound the source', true);
        return true;
      }
      if (st?.id === route.id && st.epoch >= event.epoch) return false;
      revoke('Source rebound');
      st = {
        id: route.id,
        channel: route.channel,
        origin,
        epoch: event.epoch,
        serial: event.serial,
        createdAt: clock(),
        startupSeek: false,
        startupSeeking: false,
        video: null,
        firstPdt: null,
        mediaStart: null,
        invalid: false,
        released: false,
        calibrated: 0,
        startupCalibrated: 0,
        startupPdt: null,
        markerPolls: 0,
        markedEnd: null,
        tailEnd: null,
        tailAt: -Infinity,
        markedInflight: 0,
        cleanDeliveredCount: 0
      };
      return true;
    }
    if (!st || st.id !== route.id || st.origin !== origin || st.epoch !== event.epoch || event.serial <= st.serial) return false;
    st.serial = event.serial;
    if (st.invalid) return false;
    if (event.kind === 'invalid') {
      revoke(event.reason || 'Timeline invalidated', true);
      return true;
    }
    if (event.kind === 'anchor') {
      const b = ranges(v);
      if (!st.video && v) st.video = v;
      if (st.video !== v || !v || !b?.empty || v.readyState >= 2 || !Number.isFinite(v.currentTime) || Math.abs(v.currentTime) > 1 || !Number.isFinite(event.firstPdt)) {
        revoke('No empty startup buffer for timeline anchor', true);
        return true;
      }
      st.firstPdt = st.firstPdt === null ? event.firstPdt : Math.min(st.firstPdt, event.firstPdt);
      return true;
    }
    if (event.kind === 'complete') {
      st.markedEnd = null;
      st.tailEnd = null;
      st.markerPolls = 0;
      st.released = false;
      st.calibrated = 0;
      st.progress = null;
      return true;
    }
    if (event.kind === 'marked-request') {
      st.markedInflight = event.markedInflight;
      st.cleanDeliveredCount = 0;
      st.cleanDeliveredEnd = null;
      revoke('Marked media requested again');
      return true;
    }
    if (event.kind === 'tail') {
      if (!Number.isFinite(event.markedEnd) || event.tailCount < 0) {
        revoke('Unknown marked boundary', true);
        return true;
      }
      if (st.markedEnd === null || event.markedEnd > st.markedEnd + 250) {
        revoke('Marked boundary advanced');
        st.markerPolls = 0;
      }
      st.markedEnd = event.markedEnd;
      st.markedDuration = event.markedDuration;
      st.tailEnd = event.tailCount >= 2 ? event.tailEnd : null;
      st.tailAt = event.at;
      if (st.tailEnd === null) {
        st.markerPolls = 0;
        revoke('Clean suffix not established');
      } else st.markerPolls++;
    }
    if (event.kind === 'tail' || event.kind === 'delivery') {
      st.markedInflight = event.markedInflight;
      st.markedDeliveredEnd = event.markedDeliveredEnd;
      st.cleanDeliveredEnd = event.cleanDeliveredEnd;
      st.cleanDeliveredCount = event.cleanDeliveredCount;
      st.deliveredEnd = event.deliveredEnd;
      return true;
    }
    return false;
  }
  function allow(v, route, channel, now = clock(), visual = true) {
    if (!st || st.id !== route?.id || st.channel !== channel || st.invalid) return false;
    if (st.firstPdt === null) return false;
    if (!v || st.video !== v || v.ended) {
      revoke('Video changed or sought', true);
      return false;
    }
    if (v.seeking && st.mediaStart !== null) {
      if (!st.startupSeeking) revoke('Video changed or sought', true);
      return false;
    }
    if (!route.backgroundPass && st.mediaStart !== null && st.startupCalibrated >= 2) return false;
    if (v.seeking) return false;
    const b = ranges(v);
    if (st.startupSeek && st.startupCalibrated < 2) {
      if (st.startupSeeking) return false;
      if (route.backgroundPass || now - st.createdAt > 8000 || !b || b.empty || Math.abs(b.start - st.mediaStart) > 0.1 || v.currentTime < st.mediaStart - 0.1) {
        revoke('Startup seek mapping no longer reliable', true);
        return false;
      }
    }
    if (st.firstPdt !== null && st.mediaStart === null && b && !b.empty) {
      st.mediaStart = b.start;
      emit('anchor', {id: st.id, firstPdt: st.firstPdt, time: b.start});
    }
    if (!route.backgroundPass) {
      if (b && !b.empty && Number.isFinite(st.mediaStart) && Number.isFinite(st.deliveredEnd) && st.startupPdt !== st.deliveredEnd && (!st.startupSeek || st.deliveredEnd > st.startupSeekPdt)) {
        const predicted = st.mediaStart + (st.deliveredEnd - st.firstPdt) / 1000;
        if (Math.abs(b.end - predicted) <= 0.5) {
          st.startupPdt = st.deliveredEnd;
          st.startupCalibrated++;
          if (st.startupCalibrated === 2) {
            totals.mappedRoutes++;
            emit('mapped', {id: st.id, time: v.currentTime, firstPdt: st.firstPdt});
          }
        }
      }
      return false;
    }
    if (st.startupCalibrated < 2) {
      if (st.markerPolls >= 2 && !st.mappingReported) {
        st.mappingReported = true;
        emit('fallback', {id: st.id, reason: 'Startup media-time mapping not confirmed; wait for a fully clean playlist'});
      }
      return false;
    }
    if (!Number.isFinite(st.mediaStart) || !Number.isFinite(st.firstPdt) || !b || b.empty || !Number.isFinite(st.markedEnd) || !Number.isFinite(st.tailEnd) || wall() - st.tailAt > 10000 || wall() - st.tailAt < 0 || st.markedInflight !== 0 || st.markerPolls < 2 || st.cleanDeliveredCount < 2 || !Number.isFinite(st.markedDeliveredEnd) || st.markedDeliveredEnd < st.markedEnd - 250 || !Number.isFinite(st.cleanDeliveredEnd) || st.cleanDeliveredEnd <= st.markedEnd || !Number.isFinite(st.deliveredEnd) || Math.abs(st.cleanDeliveredEnd - st.deliveredEnd) > 250 || st.cleanDeliveredEnd > st.tailEnd + 250 || !Number.isFinite(st.markedDuration) || st.markedDuration <= 0 || st.markedDuration > 12) {
      revoke('Insufficient fresh clean-tail evidence');
      return false;
    }
    const predicted = st.mediaStart + (st.deliveredEnd - st.firstPdt) / 1000;
    if (!Number.isFinite(predicted) || b.end > predicted + 0.75) {
      revoke('Buffered timeline differs from delivered segments');
      return false;
    }
    if (Math.abs(b.end - predicted) <= 0.5 && st.cleanDeliveredEnd !== st.calibrationPdt && (!Number.isFinite(st.calibrationEnd) || b.end > st.calibrationEnd + 0.25)) {
      st.calibrationPdt = st.cleanDeliveredEnd;
      st.calibrationEnd = b.end;
      st.calibrated++;
    }
    const bound = st.mediaStart + (st.markedEnd - st.firstPdt) / 1000 + Math.max(1.5, st.markedDuration + 0.5);
    const time = v.currentTime;
    if (!Number.isFinite(time) || !Number.isFinite(bound) || time < bound || b.end < bound + 0.25 || b.start > time + 0.1) {
      if (st.released) revoke('Playback before the safe boundary');
      return false;
    }
    if (st.released) return true;
    if (st.calibrated < 2 || v.paused || v.readyState < 3) return false;
    const frames = visual ? presentedFrames(v) : null, old = st.progress;
    st.progress = {now, time, frames};
    const dt = old ? now - old.now : 0, delta = old ? time - old.time : 0;
    if (!old || dt < 200 || dt > 2500 || delta < 0.1 || delta > Math.max(0.5, dt / 1000 * 2.5) || visual && (!Number.isFinite(frames) || !Number.isFinite(old.frames) || frames <= old.frames)) return false;
    st.released = true;
    totals.earlyReleases++;
    emit('released', {
      id: st.id,
      time,
      bound,
      markedEnd: st.markedEnd,
      tailEnd: st.tailEnd,
      cleanDeliveredCount: st.cleanDeliveredCount
    });
    return true;
  }
  function invalidate(video, reason, route = null, now = clock()) {
    if (st?.video !== video || st.mediaStart === null || st.invalid) return;
    const b = ranges(video);
    if (reason === 'Media seeking' && route?.id === st.id && route.channel === st.channel && !route.backgroundPass && !st.startupSeek && !st.released && st.startupCalibrated < 2 && now - st.createdAt >= 0 && now - st.createdAt <= 4000 && video.readyState <= 2 && b && !b.empty && Math.abs(b.start - st.mediaStart) <= 0.1 && Number.isFinite(video.currentTime) && Math.abs(video.currentTime - st.mediaStart) <= 0.25 && Number.isFinite(st.firstPdt) && !Number.isFinite(st.markedEnd)) {
      st.startupSeek = true;
      st.startupSeeking = true;
      st.startupCalibrated = 0;
      st.startupPdt = null;
      st.startupSeekPdt = st.deliveredEnd ?? st.firstPdt;
      revoke('Startup seek; rebuild calibration');
      totals.startupRecalibrations++;
      emit('startup-recalibrating', {
        id: st.id,
        time: video.currentTime,
        reason: 'Initial seek within anchored first frame; require two fresh append confirmations'
      });
      return;
    }
    revoke(reason, true);
  }
  function seeked(video, route, now = clock()) {
    if (!st?.startupSeeking || st.video !== video || st.invalid) return;
    const b = ranges(video);
    if (route?.id !== st.id || route.channel !== st.channel || route.backgroundPass || now - st.createdAt > 4000 || video.seeking || video.ended || !Number.isFinite(video.currentTime) || !b || b.empty || Math.abs(b.start - st.mediaStart) > 0.1 || Math.abs(video.currentTime - st.mediaStart) > 0.25) {
      revoke('Startup seek changed anchored timeline', true);
      return;
    }
    st.startupSeeking = false;
    st.startupSeekPdt = Math.max(st.startupSeekPdt, st.deliveredEnd ?? st.firstPdt);
  }
  return{
    accept: accepts,
    allow,
    invalidate,
    seeked,
    get active() {
      return!!st?.released;
    },
    activeFor: route => !!(st?.released && st.id === route?.id && st.channel === route?.channel),
    snapshot: route => ({...totals, active: !!(st?.released && st.id === route?.id && st.channel === route?.channel)})
  };
}
const quietTailGate = createQuietTailGate((kind, data) => {
  debug('quiet-tail-' + kind, data);
  if (kind === 'released' || kind === 'reengaged') try {
    backgroundGate.broadcast(true);
  } catch {}
});

function protect(v, channel, now, context = null) {
  const state = playbackState.get(channel);
  const switching = routeState.current?.channel === channel && !routeState.current.playing || returningChannel === channel;
  const nativeContinuity = QUIET_CONTINUITY_EVENTS && (switching || state?.kind === 'native-continuity');
  if (quietChannel !== channel) {
    audioRestoreGate.cancel('Channel changed');
    restore();
    quietChannel = channel;
    manualBypass = false;
  }
  if (!nativeContinuity) manualBypass = false;
  const route = routeState.current;
  const tailClear = QUIET_CONTINUITY_EVENTS && !manualBypass && typeof quietTailGate !== 'undefined' && quietTailGate.allow(v, route, channel, now, (context || playbackContext(v)).visual);
  if (tailClear && nativeContinuity && !switching && !manualBypass) {
    if (shielded || audioSnapshot) {
      debug('shield-release-check', {kind: 'Verified draining clean tail', time: v.currentTime, hidden: actualDocumentHidden()});
      restore(v);
    }
    audioRestoreGate.poll(v, channel);
    return;
  }
  const blocking = nativeContinuity && !manualBypass;
  if (blocking && v) {
    releaseAt = 0;
    releaseCheck = null;
    if (state?.kind === 'native-continuity' && Date.now() - state.at >= 30000) debug('shield-held', {
      kind: 'Continuity status stale; waiting for clean evidence',
      age: Math.floor((Date.now() - state.at) / 15000) * 15
    }, 'page', 15000);
    const quietStarted = !audioSnapshot;
    if (quietStarted) {
      audioSnapshot = audioRestoreGate.carry(v, channel) || captureAudio(v, state);
      quietCount++;
      shieldStarted = now;
    }
    if (shielded?.video !== v) {
      restoreVisual();
      shielded = {
        video: v,
        opacity: v.style.getPropertyValue('opacity'),
        priority: v.style.getPropertyPriority('opacity'),
        visualApplied: false
      };
    }
    if (!v.muted) v.muted = true;
    applyQuietVisual(v, context);
    if (quietStarted) debug('quiet-fallback-start', {
      channel: debugLog.alias(channel),
      \u0070\u0072\u0065Roll: state?.\u0070\u0072\u0065Roll,
      muted: audioSnapshot.muted,
      ...(context || playbackContext(v)),
      shieldMode: shieldMode(),
      visualShieldApplied: !!shielded.visualApplied,
      ...quietStats(now)
    });
  } else if (shielded || audioSnapshot) {
    if (v && !manualBypass) {
      if (shielded?.video !== v) {
        restoreVisual();
        shielded = {
          video: v,
          opacity: v.style.getPropertyValue('opacity'),
          priority: v.style.getPropertyPriority('opacity'),
          visualApplied: false
        };
      }
      if (!v.muted) {
        v.muted = true;
        debug('shield-unmute-corrected', {kind: 'release-wait'}, 'page', 1000);
      }
      applyQuietVisual(v, context);
    }
    if (!releaseAt || releaseCheck?.video !== v) {
      releaseAt = now + 2000;
      releaseCheck = {video: v, time: v?.currentTime, frames: presentedFrames(v), started: now};
      debug('shield-release-wait', {playback: state?.kind, kind: 'waiting for playback progress'});
    }
    if (now >= releaseAt && v && (state?.kind === 'clean' || state?.kind === 'backup') && !switching) {
      const frames = presentedFrames(v);
      const progressed = v.readyState >= 2 && !v.seeking && !v.paused && v.currentTime - releaseCheck.time >= 0.25 && (!(context || playbackContext(v)).visual || frames === null || releaseCheck.frames === null || frames > releaseCheck.frames);
      const timedOut = now - releaseCheck.started >= 8000;
      if (progressed || timedOut) {
        debug('shield-release-check', {
          kind: progressed ? 'Playback advancing' : 'Verified source; progress timeout',
          time: v.currentTime,
          frames,
          ready: v.readyState,
          paused: v.paused,
          hidden: actualDocumentHidden()
        });
        const visual = (context || playbackContext(v)).visual;
        restore(v, false, false, {
          verifiedProgress: progressed,
          playback: state.kind,
          renderedHeight: progressed && visual && frames !== null && releaseCheck.frames !== null && frames > releaseCheck.frames ? v.videoHeight : null
        });
      }
    }
  } else {
    audioRestoreGate.poll(v, channel);
  }
}

function manualRestore(gesture = false) {
  debug('manual-audio-restore');
  manualBypass = true;
  const v = mainVideo();
  const hadShield = !!(shielded || audioSnapshot);
  if (hadShield) restore(v, true, gesture);
  else if (v) audioRestoreGate.request(v, currentChannel(), {muted: false, volume: v.volume || 0.5}, gesture);
}
window.addEventListener('pagehide', () => {
  idleSearchCoordinator.stop('Page closing');
  cooldownQueue.cancel('Page closing');
  audioRestoreGate.cancel('Page closing');
  restore();
  debug('pagehide');
});

