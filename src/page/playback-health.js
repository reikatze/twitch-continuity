function createRouteRenderWatchdog(emit, act) {
  let state = null, intent = {channel: '', expected: false}, lastReset = -Infinity, manualChannel = '', manualAt = -Infinity;
  function manual(channel, now) {
    manualChannel = channel;
    manualAt = now;
    intent = {channel, expected: false};
    if (state?.channel === channel) state.expected = false;
  }
  function sample(v, channel, route, now, {
    hidden = false,
    pip = false,
    shield = false,
    frames = null,
    safe = true,
    underflow = false
  } = {}) {
    const visual = !hidden || pip;
    if (!route || route.channel !== channel) {
      if (state?.channel === channel) intent = {channel, expected: state.expected};
      state = null;
      if (v && !v.seeking && !v.ended && (manualChannel !== channel || now - manualAt >= 5000) && (!shield || !v.paused)) intent = {channel, expected: !v.paused};
      return;
    }
    if (state?.id !== route.id || state.channel !== channel) {
      const expected = state?.channel === channel ? state.expected : intent.channel === channel && intent.expected;
      state = {
        id: route.id,
        channel,
        expected,
        video: null,
        baseline: null,
        confirmed: false,
        rendered: false,
        clockOnly: false,
        backgroundConfirmed: false,
        lastProgressAt: -Infinity,
        reported: false,
        nudgedAt: null,
        reset: false,
        hidden,
        pip
      };
    }
    if (!v || !route.playing || !safe || v.seeking || v.ended) {
      state.baseline = null;
      return;
    }
    if (state.video !== v) {
      if (state.video !== null) {
        state.confirmed = false;
        state.rendered = false;
        state.clockOnly = false;
        state.backgroundConfirmed = false;
        state.reported = false;
      }
      state.video = v;
      state.baseline = null;
      state.lastProgressAt = -Infinity;
    }
    if (state.hidden !== hidden || state.pip !== pip) {
      state.hidden = hidden;
      state.pip = pip;
      state.baseline = null;
      state.lastProgressAt = -Infinity;
    }
    if (state.confirmed && !shield && (manualChannel !== channel || now - manualAt >= 5000)) state.expected = !v.paused || underflow;
    const time = v.currentTime;
    if (!Number.isFinite(time)) return;
    if (!state.baseline || time < state.baseline.time || (visual && Number.isFinite(frames) && Number.isFinite(state.baseline.frames) && frames < state.baseline.frames)) {
      state.baseline = {
        at: now,
        time,
        frames,
        observed: 1,
        lastAt: now
      };
      state.lastClockTime = time;
      state.lastClockAt = now;
      state.lastProgressAt = -Infinity;
      return;
    }
    const base = state.baseline;
    if (now - base.lastAt >= 200) {
      base.observed++;
      base.lastAt = now;
    }
    if (Math.abs(time - state.lastClockTime) >= 0.04 && (!(route.qualitySwitch || route.qualityRestoring) || v.videoHeight === route.nativeHeight)) {
      if (time > state.lastClockTime && !v.paused && v.readyState >= 2) state.lastProgressAt = now;
      state.lastClockTime = time;
      state.lastClockAt = now;
    }
    const frameAvailable = Number.isFinite(frames) && Number.isFinite(base.frames);
    const correctHeight = !(route.qualitySwitch || route.qualityRestoring) || v.videoHeight === route.nativeHeight;
    const clockAdvanced = correctHeight && !v.paused && v.readyState >= 2 && time - base.time >= 0.25;
    const visuallyAdvanced = clockAdvanced && visual && frameAvailable && frames > base.frames;
    if (!shield && clockAdvanced && (!visual || !frameAvailable || visuallyAdvanced)) {
      const data = {
        elapsed: now - base.at,
        time,
        frames,
        ready: v.readyState,
        paused: v.paused,
        hidden,
        pip,
        context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip'),
        width: v.videoWidth,
        height: v.videoHeight
      };
      if (!visual && !state.backgroundConfirmed) {
        state.backgroundConfirmed = true;
        emit('background-clock', route, data);
      } else if (visual && !frameAvailable && !state.clockOnly && !state.rendered) {
        state.clockOnly = true;
        emit('clock-advanced', route, data);
      }
      if (visuallyAdvanced && !state.rendered) {
        state.rendered = true;
        emit('rendered', route, data);
      }
      state.confirmed = true;
      if (manualChannel !== channel || now - manualAt >= 5000) state.expected = true;
    }
    if (state.confirmed) return;
    if (clockAdvanced && (!visual || !frameAvailable || visuallyAdvanced) && shield) {
      state.baseline = {
        at: now,
        time,
        frames,
        observed: 1,
        lastAt: now
      };
      return;
    }
    const elapsed = now - base.at, stalledElapsed = now - state.lastClockAt;
    if (elapsed >= 3000 && base.observed >= 3 && !state.reported) {
      state.reported = true;
      emit('pending', route, {
        elapsed,
        time,
        frames,
        ready: v.readyState,
        paused: v.paused,
        hidden,
        pip,
        context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')
      });
    }
    if (base.observed < 3 || !state.expected || !safe) return;
    if (stalledElapsed >= 5000 && state.nudgedAt === null) {
      state.nudgedAt = now;
      act('play', route, v, hidden, pip);
      return;
    }
    if (stalledElapsed >= 8000 && (state.nudgedAt === null || now - state.nudgedAt >= 5000) && !state.reset && now - lastReset >= 30000) {
      state.reset = true;
      lastReset = now;
      act('reset', route, v, hidden, pip);
    }
  }
  return{
    sample,
    manual,
    wantsPlayback(channel) {
      return state?.channel === channel ? state.expected : intent.channel === channel && intent.expected;
    },
    hasConfirmed(route) {
      return!!(route && state?.id === route.id && state.confirmed);
    },
    hasRecentClock(route, now) {
      return!!(route && state?.id === route.id && state.confirmed && now - state.lastProgressAt <= 2500);
    },
    rebase() {
      if (state) {
        state.baseline = null;
        state.lastProgressAt = -Infinity;
      }
    },
    status: () => !state ? '—' : state.hidden && !state.pip && state.backgroundConfirmed ? 'Playback confirmed (background clock)' : state.rendered ? 'Rendered' : state.confirmed ? (state.clockOnly ? 'Playback advancing (frame count unavailable)' : 'Playback advancing (clock evidence)') : state.reported ? 'Verified playlist; awaiting playback' : 'Awaiting playback confirmation'
  };
}

function createBufferedStallTracker(emit, nudge) {
  let state = null, lastNudge = -Infinity, manualUntil = -Infinity;
  function close(now, reason, hidden = state?.hidden ?? false, pip = state?.pip ?? false) {
    if (state?.reported) emit('end', {elapsed: Math.max(0, now - state.at), reason, hidden, pip});
    state = null;
  }
  function sample(v, channel, now, {
    eligible = false,
    frames = null,
    ahead = 0,
    hidden = false,
    pip = false
  } = {}) {
    if (!eligible || !v || now < manualUntil) {
      close(now, 'Playback context changed', hidden, pip);
      return;
    }
    const time = v.currentTime;
    if (!Number.isFinite(time)) {
      close(now, 'Clock unavailable', hidden, pip);
      return;
    }
    function reset() {
      state = {
        video: v,
        channel,
        at: now,
        time,
        frames,
        reported: false,
        attempted: false,
        observed: 1,
        lastAt: now,
        hidden,
        pip
      };
    }
    if (state?.video !== v || state.channel !== channel) {
      close(now, 'Playback context changed', hidden, pip);
      reset();
      return;
    }
    state.hidden = hidden;
    state.pip = pip;
    if (Math.abs(time - state.time) >= 0.04) {
      close(now, 'Playback advanced', hidden, pip);
      reset();
      return;
    }
    if (ahead < 0.75) {
      close(now, 'Insufficient buffered media', hidden, pip);
      return;
    }
    if (now - state.lastAt >= 200) {
      state.observed++;
      state.lastAt = now;
    }
    const elapsed = now - state.at;
    if (elapsed >= 2000 && state.observed >= 3 && !state.reported) {
      state.reported = true;
      emit('start', {
        elapsed,
        ahead,
        time,
        frames,
        ready: v.readyState,
        hidden,
        pip
      });
    }
    if (elapsed >= 5000 && state.observed >= 3 && !state.attempted && now - lastNudge >= 8000) {
      state.attempted = true;
      lastNudge = now;
      nudge(v, hidden, pip);
    }
  }
  return{
    sample,
    manual(now) {
      close(now, 'Viewer interaction');
      manualUntil = now + 5000;
    },
    rebase(now) {
      close(now, 'Page lifecycle suspension');
    }
  };
}

function createPlaybackHealthTracker() {
  const modes = ['foreground-no-pip', 'foreground-pip', 'background-no-pip', 'background-pip'];
  const buckets = Object.fromEntries(modes.map(mode => [
    mode,
    {
      timeMs: 0,
      playingMs: 0,
      suppressedPlayingMs: 0,
      stalledMs: 0,
      waitingMs: 0,
      pausedMs: 0,
      unknownMs: 0,
      stallEpisodes: 0,
      frameMs: 0,
      frames: 0,
      restartsRequested: 0,
      restartsSucceeded: 0,
      restartsFailed: 0,
      restartsSuperseded: 0,
      restartsTimedOut: 0,
      restartLateRecoveries: 0,
      restartsConfirmedHere: 0,
      playbackResumed: 0,
      playbackFailed: 0,
      playbackSuperseded: 0,
      playbackTimedOut: 0,
      playbackLateResumptions: 0,
      playbackConfirmedHere: 0
    }
  ]));
  let last = null, stall = null, restart = null, serial = 0;
  const bucket = mode => buckets[mode] || null;
  function clearStall() {
    stall = null;
  }
  function rebase(now, mode, unobserved = false) {
    if (last && now >= last.now) {
      if (unobserved && restart) {
        restart.now += Math.max(0, now - Math.max(last.now, restart.now));
        restart.progressMs = 0;
        restart.playbackProgressMs = 0;
      }
      const b = bucket(last.mode);
      if (b) {
        b.timeMs += now - last.now;
        b.unknownMs += now - last.now;
      }
    }
    last = {now, mode};
    clearStall();
  }
  function finishRestart(result, mode) {
    if (!restart) return;
    const b = bucket(restart.mode);
    if (!restart.playbackResumed && !restart.playbackTimedOut) {
      if (result === 'superseded') b.playbackSuperseded++; else if (result === 'failed') b.playbackFailed++;
    }
    if (result === 'success') {
      if (restart.timedOut) b.restartLateRecoveries++; else b.restartsSucceeded++;
      bucket(mode).restartsConfirmedHere++;
    } else if (!restart.timedOut) {
      if (result === 'superseded') b.restartsSuperseded++; else b.restartsFailed++;
    }
    restart = null;
  }
  function reset(now, mode, kind, id, channel) {
    if (restart) finishRestart('superseded', mode);
    const b = bucket(mode);
    if (!b) return;
    b.restartsRequested++;
    restart = {
      serial: ++serial,
      now,
      mode,
      kind,
      id,
      channel,
      routeId: kind === 'native' ? null : id ?? null,
      timedOut: false,
      progressMs: 0,
      playbackResumed: false,
      playbackTimedOut: false,
      playbackProgressMs: 0
    };
    rebase(now, mode);
  }
  function resetFailed(mode, kind, id) {
    if (restart && restart.kind === kind && (id == null || restart.id === id)) finishRestart('failed', mode);
  }
  function sample(now, mode, v, channel, {
    expected = false,
    shield = false,
    frames = null,
    routeId = null,
    verified = false
  } = {}) {
    if (!bucket(mode) || !Number.isFinite(now)) return;
    const time = v?.currentTime, ready = v?.readyState ?? 0, paused = !!v?.paused, valid = !!v && !v.seeking && !v.ended;
    const current = {
      now,
      mode,
      v,
      channel,
      time,
      ready,
      paused,
      valid,
      expected,
      shield,
      frames,
      routeId,
      verified
    };
    if (restart && restart.channel !== channel) finishRestart('superseded', mode);
    if (restart && !restart.timedOut && now - restart.now >= 20000) {
      restart.timedOut = true;
      const b = bucket(restart.mode);
      b.restartsFailed++;
      b.restartsTimedOut++;
    }
    if (restart && !restart.playbackResumed && !restart.playbackTimedOut && now - restart.now >= 20000) {
      restart.playbackTimedOut = true;
      const b = bucket(restart.mode);
      b.playbackFailed++;
      b.playbackTimedOut++;
    }
    const b = last && bucket(last.mode), dt = last ? now - last.now : 0;
    if (b && dt > 0) {
      b.timeMs += dt;
      const same = last.mode === mode && last.channel === channel && last.v === v && last.routeId === routeId && last.valid && valid;
      const clockDelta = Number.isFinite(time) && Number.isFinite(last.time) ? time - last.time : NaN;
      const frameDelta = Number.isFinite(frames) && Number.isFinite(last.frames) ? frames - last.frames : NaN;
      const visual = mode !== 'background-no-pip';
      const advancing = same && !paused && ready >= 2 && clockDelta > 0.015 && clockDelta <= Math.max(0.5, dt / 1000 * 2.5) && (!visual || !Number.isFinite(frameDelta) || frameDelta > 0);
      const coherent = dt <= 2000 || advancing && clockDelta >= dt / 1000 * 0.75;
      if (!same || !coherent || clockDelta < 0) {
        b.unknownMs += dt;
        clearStall();
        if (restart) {
          restart.progressMs = 0;
          restart.playbackProgressMs = 0;
        }
      } else {
        if (restart && !restart.playbackResumed) {
          if (advancing && restart.routeId === routeId && last.now >= restart.now) {
            restart.playbackProgressMs += dt;
            if (restart.playbackProgressMs >= 500) {
              restart.playbackResumed = true;
              const requested = bucket(restart.mode);
              if (restart.playbackTimedOut) requested.playbackLateResumptions++; else requested.playbackResumed++;
              bucket(mode).playbackConfirmedHere++;
            }
          } else restart.playbackProgressMs = 0;
        }
        if (visual && expected && Number.isFinite(frameDelta) && frameDelta >= 0) {
          b.frameMs += dt;
          b.frames += frameDelta;
        }
        if (advancing && !shield && !last.shield) {
          b.playingMs += dt;
          clearStall();
          if (restart && verified && restart.routeId === routeId && last.now >= restart.now) {
            restart.progressMs += dt;
            if (restart.progressMs >= 500) finishRestart('success', mode);
          }
        } else if (advancing && (shield || last.shield)) {
          b.suppressedPlayingMs += dt;
          clearStall();
          if (restart) restart.progressMs = 0;
        } else if (!expected || !last.expected) {
          b.pausedMs += dt;
          clearStall();
          if (restart) restart.progressMs = 0;
        } else {
          if (restart) restart.progressMs = 0;
          if (!stall || stall.mode !== mode) stall = {mode, ms: 0, samples: 0, confirmed: false};
          stall.ms += dt;
          stall.samples++;
          if (stall.confirmed) b.stalledMs += dt; else {
            b.waitingMs += dt;
            if (stall.ms >= 2500 && stall.samples >= 3) {
              b.waitingMs -= stall.ms;
              b.stalledMs += stall.ms;
              b.stallEpisodes++;
              stall.confirmed = true;
            }
          }
        }
      }
    }
    last = current;
  }
  function snapshot() {
    return Object.fromEntries(modes.map(mode => {
      const b = buckets[mode], seconds = ms => Math.round(ms / 10) / 100;
      return[
        mode,
        {
          timeSeconds: seconds(b.timeMs),
          playingSeconds: seconds(b.playingMs),
          suppressedPlayingSeconds: seconds(b.suppressedPlayingMs),
          stalledSeconds: seconds(b.stalledMs),
          waitingSeconds: seconds(b.waitingMs),
          pausedSeconds: seconds(b.pausedMs),
          unknownSeconds: seconds(b.unknownMs),
          stallEpisodes: b.stallEpisodes,
          observedFrameSeconds: seconds(b.frameMs),
          observedFps: b.frameMs ? Math.round(b.frames * 10000 / b.frameMs) / 10 : null,
          restartsRequested: b.restartsRequested,
          restartsSucceeded: b.restartsSucceeded,
          restartsFailed: b.restartsFailed,
          restartsSuperseded: b.restartsSuperseded,
          restartsTimedOut: b.restartsTimedOut,
          restartsPending: restart?.mode === mode && !restart.timedOut ? 1 : 0,
          restartLateRecoveries: b.restartLateRecoveries,
          restartsConfirmedHere: b.restartsConfirmedHere,
          restartPlayback: {
            requested: b.restartsRequested,
            resumed: b.playbackResumed,
            failed: b.playbackFailed,
            superseded: b.playbackSuperseded,
            timedOut: b.playbackTimedOut,
            pending: restart?.mode === mode && !restart.playbackResumed && !restart.playbackTimedOut ? 1 : 0,
            lateResumptions: b.playbackLateResumptions,
            confirmedHere: b.playbackConfirmedHere
          },
          verifiedViewingRecovery: {
            requested: b.restartsRequested,
            succeeded: b.restartsSucceeded,
            failed: b.restartsFailed,
            superseded: b.restartsSuperseded,
            timedOut: b.restartsTimedOut,
            pending: restart?.mode === mode && !restart.timedOut ? 1 : 0,
            lateRecoveries: b.restartLateRecoveries,
            confirmedHere: b.restartsConfirmedHere
          }
        }
      ];
    }));
  }
  return{
    sample,
    rebase,
    reset,
    resetFailed,
    snapshot,
    cancelRestart: mode => finishRestart('superseded', mode)
  };
}
const playbackHealth = createPlaybackHealthTracker();

function recordRestartDiagnostic(event, data) {
  if (event !== 'player-reset-request' && event !== 'player-reset-failed') return;
  const c = playbackContext(mainVideo()), now = performance.now();
  if (event === 'player-reset-request') playbackHealth.reset(now, c.context, data.kind, data.id, currentChannel()); else playbackHealth.resetFailed(c.context, data.kind, data.id);
}

