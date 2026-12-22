function shieldChannel(channel, \u0070\u0072\u0065Roll = false) {
  playbackState.set(channel, {kind: 'native-continuity', at: Date.now(), \u0070\u0072\u0065Roll});
}

function createRenditionPlaybackTracker(emit) {
  let state = null, last = null;
  function sample(v, route, now, c, frames, shield = false) {
    if (!v || !route || route.catalogSize <= 1 || !route.playing || shield || v.paused || v.seeking || v.ended || v.readyState < 2 || !route.catalogHeights?.includes(v.videoHeight + 'p') || !Number.isFinite(v.currentTime)) {
      state = null;
      if (!route || route?.id !== last?.id) last = null;
      return;
    }
    const h = v.videoHeight, t = v.currentTime;
    if (!state || state.id !== route.id || state.video !== v || state.height !== h || state.context !== c.context || t < state.time || now - state.lastAt > 2000) {
      state = {
        id: route.id,
        video: v,
        height: h,
        context: c.context,
        time: t,
        frames,
        at: now,
        lastAt: now,
        samples: 1
      };
      return;
    }
    if (now - state.lastAt < 200) return;
    state.lastAt = now;
    state.samples++;
    const frameKnown = Number.isFinite(frames) && Number.isFinite(state.frames);
    if (state.samples < 3 || t - state.time < 0.5 || c.visual && frameKnown && frames <= state.frames) return;
    const evidence = c.visual && frameKnown ? 'rendered' : 'clock-advanced';
    if (last?.id === route.id && last.video === v && last.height === h && (last.evidence === 'rendered' || last.evidence === evidence)) return;
    const previousHeight = last?.id === route.id && last.video === v ? last.height : null;
    last = {id: route.id, video: v, height: h, evidence};
    emit(route, {
      id: route.id,
      qualityHeight: h,
      currentHeight: previousHeight,
      width: v.videoWidth,
      context: c.context,
      hidden: c.hidden,
      pip: c.pip,
      elapsed: now - state.at,
      result: evidence
    });
  }
  return{sample};
}
const renditionPlaybackTracker = createRenditionPlaybackTracker((route, data) => {
  route.renderedRenditionHeight = data.qualityHeight;
  debug('route-rendition-' + data.result, data);
});

function createIdleSearchCoordinator(send, cancel, emit) {
  let state = null, serial = 0, active = null;
  function stop(reason) {
    if (active) {
      const old = active;
      active = null;
      cancel(old);
      emit('cancelled', old, reason);
    }
  }
  function sample({
    channel,
    owner,
    now,
    keep,
    eligible,
    context,
    routeId = null
  }) {
    if (!keep || !channel) {
      stop('Playback resumed or context changed');
      state = null;
      return;
    }
    if (state?.channel !== channel || state?.routeId !== routeId) {
      stop('Channel or route changed');
      state = {
        channel,
        routeId,
        count: 0,
        next: now,
        started: now
      };
    }
    if (active && (active.owner !== owner || !eligible || now - active.at > 12000)) stop('Native playback, owner, or deadline changed');
    if (!eligible || !owner || active || state.count >= 6 || now < state.next || now - state.started > 70000) return;
    const job = {
      id: ++serial,
      channel,
      owner,
      routeId,
      at: now,
      context
    };
    state.count++;
    state.next = now + 8000;
    active = job;
    emit('started', job, 'No player playlist activity; fresh bounded search');
    if (!send(job)) {
      active = null;
      emit('cancelled', job, 'Player worker unavailable');
    }
  }
  return{
    sample,
    stop,
    accept(id, channel, owner, now = null) {
      return!!active && active.id === id && active.channel === channel && active.owner === owner && (now === null || now >= active.at && now - active.at <= 12000);
    },
    finish(id, channel, owner, result) {
      if (!this.accept(id, channel, owner)) return null;
      const job = active;
      active = null;
      emit('finished', job, result);
      return job;
    }
  };
}

function sendIdleJob(job, cancel = false) {
  if (job.owner === 'page') {
    if (cancel) routeState.cancelIdleSearch?.(job.id); else if (routeState.runIdleSearch) void routeState.runIdleSearch({id: job.id, channel: job.channel, routeId: job.routeId}); else return false;
    return true;
  }
  const worker = workerOrigins.get(job.owner)?.deref();
  if (!worker) return false;
  try {
    worker.postMessage(cancel ? {__continuityIdleCancel: job.id} : {__continuityIdleSearch: {id: job.id, channel: job.channel, routeId: job.routeId}});
    return true;
  } catch {
    return false;
  }
}
const idleSearchCoordinator = createIdleSearchCoordinator(sendIdleJob, job => sendIdleJob(job, true), (kind, job, reason) => {
  if (kind === 'started') {
    performanceTotals.idleSearches++;
    recordRecoveryVisibility('idleSearches', job.context.hidden, job.context.pip);
  } else if (kind === 'cancelled') performanceTotals.idleSearchCancelled++;
  debug('idle-search-' + kind, {id: job.id, channel: debugLog.alias(job.channel), reason, ...job.context});
});

