function createBackgroundRestartGuard(emit, clock = () => performance.now()) {
  let channel = '',
    hidden = false,
    pip = false,
    used = false,
    held = false,
    suspected = false,
    attemptAt = 0,
    attemptSamples = 0,
    previous = null,
    lastProgress = -Infinity,
    stable = 0,
    progressSamples = 0;
  const totals = {
    attempts: 0,
    blocked: 0,
    holds: 0,
    rearmedByProgress: 0,
    rearmedByForeground: 0,
    suspectedStartups: 0,
    passThroughs: 0,
    passThroughEnded: 0
  };
  function emitState(kind, data = {}) {
    emit(kind, {...data, hidden, pip, context: (hidden ? 'background' : 'foreground') + (pip ? '-pip' : '-no-pip')});
  }
  function resetBudget() {
    used = false;
    held = false;
    suspected = false;
    attemptAt = 0;
    attemptSamples = 0;
    stable = 0;
    progressSamples = 0;
  }
  function context(next, visibility, isPip) {
    if (next !== channel) {
      channel = next;
      resetBudget();
      previous = null;
      lastProgress = -Infinity;
    }
    const returning = hidden && !visibility && (used || held);
    hidden = !!visibility;
    pip = !!isPip;
    if (returning) {
      totals.rearmedByForeground++;
      emitState('rearmed-foreground', {reason: 'Viewer returned to foreground'});
      resetBudget();
    }
  }
  function allow(kind) {
    if (!hidden) return true;
    if (used || held) {
      if (!held) {
        totals.blocked++;
        emitState('reset-blocked', {kind, reason: 'Restart allowance already used; wait for playback or foreground'});
      }
      return false;
    }
    used = true;
    attemptAt = clock();
    attemptSamples = 0;
    stable = 0;
    progressSamples = 0;
    lastProgress = -Infinity;
    previous = null;
    totals.attempts++;
    emitState('reset-allowed', {kind, reason: 'One background restart for this playback episode'});
    return true;
  }
  function hold(reason) {
    if (!hidden || held) return false;
    held = true;
    used = true;
    totals.holds++;
    emitState('held', {reason});
    return true;
  }
  function sample(v, routeId, now, frames, visual, eligible, expected) {
    const time = v?.currentTime, valid = !!v && !v.paused && !v.seeking && !v.ended && v.readyState >= 2 && Number.isFinite(time);
    const current = {
      v,
      id: routeId,
      now,
      time,
      frames,
      valid
    };
    const old = previous;
    if (old?.v === v && old.id === routeId && now - old.now >= 0 && now - old.now < 100 && old.valid === valid) return null;
    previous = current;
    const dt = old ? now - old.now : 0,
      delta = old ? time - old.time : NaN,
      frameDelta = old && Number.isFinite(frames) && Number.isFinite(old.frames) ? frames - old.frames : null;
    const coherent = !!(old && old.v === v && old.id === routeId && old.valid && valid && dt > 0 && Number.isFinite(delta) && (dt <= 2500 || dt <= 10000 && delta >= dt / 1000 * .65) && delta <= Math.max(0.35, dt / 1000 * 2.5) && delta >= 0);
    const advancing = eligible && coherent && delta > 0.015 && (!visual || frameDelta === null || frameDelta > 0);
    if (advancing) {
      lastProgress = now;
      stable += Math.min(dt, delta * 1000);
      progressSamples++;
      if (hidden && (used || held) && stable >= 8000 && progressSamples >= 4) {
        totals.rearmedByProgress++;
        emitState('rearmed-progress', {id: routeId, elapsed: Math.round(stable), reason: 'Actual sustained playback recovered'});
        resetBudget();
        return'recovered';
      }
    } else if (!coherent || !eligible || !valid || now - lastProgress > 1500) {
      stable = 0;
      progressSamples = 0;
      if (!valid || !coherent) lastProgress = -Infinity;
    }
    if (hidden && used && !suspected && expected && v && v.readyState < 2 && now - attemptAt >= 8000) {
      if (!old || old.now !== now) attemptSamples++;
      if (attemptSamples >= 3) {
        suspected = true;
        totals.suspectedStartups++;
        emitState('startup-suspected', {
          id: routeId,
          ready: v.readyState,
          elapsed: Math.round(now - attemptAt),
          reason: 'Player remains uninitialized after background restart'
        });
      }
    } else if (valid || !expected) attemptSamples = 0;
    return null;
  }
  function recent(v, routeId, now) {
    return!!(v && previous?.v === v && previous.id === routeId && !v.paused && !v.seeking && !v.ended && v.readyState >= 2 && now - lastProgress <= 2500);
  }
  function preserve(v, routeId, now, expected = true, continuingPiP = false) {
    return!!((hidden || pip && continuingPiP) && v && previous?.v === v && previous.id === routeId && !v.seeking && !v.ended && v.readyState >= 2 && (recent(v, routeId, now) || v.paused && !expected));
  }
  function pass(start, routeId) {
    if (start) totals.passThroughs++; else totals.passThroughEnded++;
  }
  return{
    context,
    allow,
    hold,
    sample,
    recent,
    preserve,
    pass,
    rebase(now) {
      previous = null;
      lastProgress = -Infinity;
      stable = 0;
      progressSamples = 0;
      attemptSamples = 0;
      if (used && !suspected) attemptAt = now;
    },
    get used() {
      return hidden && used;
    },
    get held() {
      return hidden && held;
    },
    get hidden() {
      return hidden;
    },
    snapshot: () => ({
      policy: 'One background restart before sustained playback or foreground',
      allowanceUsed: !!(hidden && used),
      waitingForPlayback: !!(hidden && held),
      startupSuspected: !!(hidden && suspected),
      ...totals
    })
  };
}
const backgroundRestartGuard = createBackgroundRestartGuard((kind, data) => debug('background-recovery-' + kind, data));
const backgroundGate = (() => {
  let lastPolicy = null, lastBroadcast = -Infinity, passStall = null;
  function sync(channel = currentChannel(), v = mainVideo()) {
    const c = playbackContext(v);
    backgroundRestartGuard.context(currentChannel(), c.hidden, c.pip);
    return c;
  }
  function preserveSample(channel, route, v, c, now, expected) {
    const state = playbackState.get(channel), pass = route ? !!route.backgroundPass : !!state?.backgroundPass;
    if (!c.hidden && !(c.pip && pass)) return false;
    const qualified = route ? route.channel === channel && !!route.playing : ['clean', 'native-continuity'].includes(state?.kind);
    return!!(qualified && backgroundRestartGuard.preserve(v, route?.id ?? null, now, expected, pass));
  }
  function preserve(channel, route = routeState.current, v = mainVideo()) {
    if (currentChannel() !== channel) return false;
    const c = sync(channel, v);
    return preserveSample(channel, route, v, c, performance.now(), routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused);
  }
  function broadcast(force = false, sample = null) {
    const channel = sample ? sample.channel : currentChannel(),
      v = sample ? sample.v : mainVideo(false, channel),
      c = sample ? sample.c : sync(channel, v),
      route = routeState.current;
    const now = performance.now(),
      routeId = route?.id ?? null,
      spent = backgroundRestartGuard.used,
      held = backgroundRestartGuard.held;
    const expected = sample ? sample.expected : routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused;
    const retaining = preserveSample(channel, route, v, c, now, expected);
    const pass = route ? route.channel === channel && !!route.backgroundPass : !!playbackState.get(channel)?.backgroundPass;
    const moving = backgroundRestartGuard.recent(v, routeId, now);
    const tailReleased = !!(pass && typeof quietTailGate !== 'undefined' && quietTailGate.activeFor(route));
    const intentionalPause = !!(pass && v?.paused && !expected && !v.seeking && !v.ended && v.readyState >= 2);
    const renewal = c.hidden || pass ? 2500 : route?.channel === channel && !route.nativePinned && route.playing && route.playbackConfirmed && moving ? 5000 : Infinity;
    if (!force && lastPolicy && lastPolicy.channel === channel && lastPolicy.hidden === c.hidden && lastPolicy.pip === c.pip && lastPolicy.routeId === routeId && lastPolicy.preserve === retaining && lastPolicy.spent === spent && lastPolicy.held === held && lastPolicy.pass === pass && lastPolicy.moving === moving && lastPolicy.intentionalPause === intentionalPause && lastPolicy.tailReleased === tailReleased && now - lastBroadcast < renewal) return;
    const policy = {
      channel,
      hidden: c.hidden,
      pip: c.pip,
      routeId,
      preserve: retaining,
      pass,
      moving,
      intentionalPause,
      tailReleased,
      spent,
      held,
      at: Date.now()
    };
    lastPolicy = policy;
    lastBroadcast = now;
    routeState.updateBackgroundPolicy?.(policy);
    routeState.backgroundPolicy = policy;
    for (const ref of routedWorkers) {
      const worker = ref.deref();
      if (!worker) {
        routedWorkers.delete(ref);
        continue;
      }
      try {
        worker.postMessage({__continuityBackgroundPolicy: policy});
        performanceTotals.backgroundPolicyMessages++;
      } catch {}
    }
  }
  function blocked(channel) {
    if (currentChannel() !== channel) return false;
    sync(channel);
    return backgroundRestartGuard.used;
  }
  function allow(kind, channel) {
    if (currentChannel() !== channel) return false;
    sync(channel);
    const allowed = backgroundRestartGuard.allow(kind);
    if (!allowed || backgroundRestartGuard.used) broadcast(true);
    return allowed;
  }
  function hold(route, reason) {
    const channel = route?.channel || currentChannel();
    if (!sync(channel).hidden || channel !== currentChannel()) return false;
    backgroundRestartGuard.hold(reason);
    if (route && routeState.current?.id === route.id) {
      route.backgroundHeld = true;
      route.recovering = false;
      routeSince = Date.now();
    }
    status = 'Background playback startup stalled';
    routePhase = 'Waiting for playback or foreground tab';
    routeState.recoverySearch = null;
    if (typeof cooldownQueue !== 'undefined') cooldownQueue.cancel('Background restart allowance exhausted');
    if (typeof idleSearchCoordinator !== 'undefined') idleSearchCoordinator.stop('Background player recovery held');
    publishRoute();
    return true;
  }
  function foreground() {
    const v = mainVideo(), channel = currentChannel(), c = sync(channel, v), route = routeState.current;
    if (!c.hidden && route?.backgroundHeld) {
      route.backgroundHeld = false;
      route.foregroundRecoveryAt = performance.now() + 3500;
      route.recovering = false;
      routeSince = Date.now();
      status = 'Foreground restored; checking playback';
      routePhase = status;
      transportTimedOut.rebase();
      routeRenderWatchdog.rebase();
      publishRoute();
    }
    broadcast(true);
  }
  function sample(v, channel, route, now, c, frames) {
    backgroundRestartGuard.context(channel, c.hidden, c.pip);
    const state = playbackState.get(channel), eligible = !!(state && (state.kind === 'clean' || state.kind === 'backup' || state.kind === 'native-continuity') && (!route || route.playing || route.backgroundHeld || route.backgroundPass));
    const expected = routeRenderWatchdog.wantsPlayback(channel) || !!v && !v.paused;
    const result = backgroundRestartGuard.sample(v, route?.id ?? null, now, frames, c.visual, eligible, expected);
    if (result === 'recovered' && route?.backgroundHeld && routeState.current?.id === route.id) {
      route.backgroundHeld = false;
      routeSince = Date.now();
      status = 'Background playback recovered';
      routePhase = status;
      publishRoute();
    }
    if (!c.hidden && route?.foregroundRecoveryAt) {
      const moving = backgroundRestartGuard.recent(v, route.id, now);
      if (moving || v?.paused && !expected) {
        route.foregroundRecoveryAt = 0;
      } else if (now >= route.foregroundRecoveryAt) {
        route.foregroundRecoveryAt = 0;
        if (expected && !v?.ended && !v?.seeking) endRoute('Foreground recovery after background startup stalled', false);
      }
    }
    if (route?.backgroundPass && !route.backgroundHeld && AUTO_RECOVERY && expected && v && !v.seeking && !v.ended && !backgroundRestartGuard.recent(v, route.id, now)) {
      if (!passStall || passStall.id !== route.id || passStall.video !== v || now - passStall.last > 10000 || now < passStall.last) passStall = {
        id: route.id,
        video: v,
        at: now,
        last: now,
        count: 1
      }; else if (now - passStall.last >= 200) {
        passStall.last = now;
        passStall.count++;
      }
      if (passStall.count >= 3 && now - passStall.at >= 8000) {
        passStall = null;
        debug('background-recovery-pass-stalled', {id: route.id, reason: 'No observed playback progress during retained interruption', ...c});
        endRoute('Retained interruption stopped advancing; returning to native', false);
      }
    } else passStall = null;
    if (routeState.current === route) broadcast(false, {channel, v, c, expected}); else broadcast();
  }
  return{
    sync,
    broadcast,
    blocked,
    allow,
    hold,
    preserve,
    foreground,
    sample,
    rebase(now) {
      passStall = null;
      backgroundRestartGuard.rebase(now);
    },
    pass: (start, id) => backgroundRestartGuard.pass(start, id),
    snapshot: () => backgroundRestartGuard.snapshot()
  };
})();

