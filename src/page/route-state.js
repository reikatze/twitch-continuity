const MIN_FALLBACK_HEIGHT = configurableOptions.active.minFallbackHeight;
const ALLOW_INDEPENDENT_BACKUP = configurableOptions.active.independentBackup;
const routeState = {current: null, recoverySearch: null, preparationEnabled: true, reserveConfig: {enabled: configurableOptions.active.persistentReserveSessions === true, count: configurableOptions.active.reserveSessionCount, interval: configurableOptions.active.reserveRefreshSeconds}, expectedChannel: typeof exceptionChannel === 'function' ? exceptionChannel() : ''};
let routeId = 0, routePhase = 'Ready', routeSince = 0, delaySwitches = 0, liveReturns = 0, routeCooldown = 0, returningChannel = '';
const routedWorkers = new Set(), workerOrigins = new Map(), nativeReturnHold = new Map();
let idleSearchOwner = null, routedIdleOwner = null;

function createCooldownCandidateQueue({
  clock = () => Date.now(),
  schedule = setTimeout,
  cancelTimer = clearTimeout,
  deadline,
  acceptDue = () => false,
  priority = () => false,
  block,
  verify,
  ready,
  emit
}) {
  let pending = null, timer = null, inflight = null, armedAt = null;
  function disarm() {
    if (timer !== null) {
      cancelTimer(timer);
      timer = null;
      armedAt = null;
    }
  }
  function cancel(reason) {
    if (!pending) return;
    const old = pending;
    pending = null;
    disarm();
    inflight?.abort();
    inflight = null;
    emit('cancelled', old, reason);
  }
  function validAge(c, now = clock()) {
    return Number.isFinite(c.verifiedAt) && now >= c.verifiedAt && now - c.verifiedAt <= 20000;
  }
  function preferred(next, old) {
    if (!validAge(old)) return true;
    if (next.variant === old.variant && next.tokenRef === old.tokenRef && next.verifiedAt <= old.verifiedAt) return false;
    if (Number.isFinite(next.verifiedEdge) && Number.isFinite(old.verifiedEdge) && Math.abs(next.verifiedEdge - old.verifiedEdge) > 2000) return next.verifiedEdge > old.verifiedEdge;
    if (priority(next) !== priority(old)) return priority(next);
    if (next.verifiedAt - old.verifiedAt >= 3000) return true;
    if (old.verifiedAt - next.verifiedAt >= 3000) return false;
    return(next.candidateHeight || 0) > (old.candidateHeight || 0) || (next.candidateHeight || 0) === (old.candidateHeight || 0) && ((next.candidateFps || 0) > (old.candidateFps || 0) || (next.candidateFps || 0) === (old.candidateFps || 0) && next.verifiedAt >= old.verifiedAt);
  }
  function arm() {
    if (inflight || !pending) return;
    const at = deadline(pending);
    if (timer !== null && armedAt === at) return;
    disarm();
    armedAt = at;
    timer = schedule(() => {
      timer = null;
      armedAt = null;
      void flush();
    }, Math.max(0, at - clock()));
  }
  async function flush() {
    const entry = pending;
    if (!entry || inflight) return;
    const reason = block(entry);
    if (reason) {
      cancel(reason);
      return;
    }
    if (!validAge(entry)) {
      cancel('Candidate descriptor expired');
      return;
    }
    if (clock() < deadline(entry)) {
      arm();
      return;
    }
    const controller = new AbortController();
    inflight = controller;
    emit('recheck', entry, 'Cooldown expired; fresh verification');
    let result;
    try {
      result = await verify(entry, controller.signal);
    } catch {
      result = {reason: 'Fresh media verification failed'};
    }
    if (pending !== entry || inflight !== controller || controller.signal.aborted) return;
    inflight = null;
    const changed = block(entry);
    if (changed) {
      cancel(changed);
      return;
    }
    if (clock() < deadline(entry)) {
      arm();
      return;
    }
    if (!result?.candidate || !validAge(result.candidate) || result.candidate.variant !== entry.variant || result.candidate.tokenRef !== entry.tokenRef || result.candidate.channel !== entry.channel || result.candidate.cooldownReverified !== true) {
      pending = null;
      emit('rejected', entry, result?.reason || 'Fresh verification did not confirm the candidate');
      return;
    }
    pending = null;
    emit('verified', result.candidate, 'Exact rendition freshly verified');
    ready(result.candidate);
  }
  function offer(candidate) {
    if (!candidate?.variant || !candidate.master || !validAge(candidate) || block(candidate) || clock() >= deadline(candidate) && !acceptDue(candidate)) return false;
    if (pending && pending.channel !== candidate.channel) cancel('Channel changed');
    if (pending && !preferred(candidate, pending)) return true;
    const update = !!pending;
    if (inflight) {
      inflight.abort();
      inflight = null;
    }
    pending = candidate;
    emit(update ? 'updated' : 'queued', candidate, 'Retained until cooldown expiry');
    arm();
    return true;
  }
  function check() {
    if (pending) {
      const reason = block(pending);
      if (reason) cancel(reason); else if (!validAge(pending)) cancel('Candidate descriptor expired'); else arm();
    }
  }
  return{offer, cancel, check, pending: () => !!pending};
}

function cooldownBlock(candidate) {
  if (!ALLOW_INDEPENDENT_BACKUP) return'Independent backup disabled';
  if (typeof backgroundGate !== 'undefined' && (backgroundGate.blocked(candidate.channel) || backgroundGate.preserve(candidate.channel, null))) return'Background playback retained or restart allowance used';
  if (candidate.channel !== currentChannel()) return'Channel changed';
  if (routeState.current) return'Route already active';
  if (returningChannel) return'Returning to native';
  if (playbackState.get(candidate.channel)?.kind !== 'native-continuity') return'Native playback no longer needs recovery';
  return'';
}
let acceleratedRecoveryChannel = '', acceleratedRecoveryAt = -Infinity;

function earlyRecoveryEligible(candidate) {
  const loss = routeState.recoverySearch, now = Date.now();
  if (!loss || loss.channel !== candidate.channel || now >= loss.until || !Number.isFinite(loss.resetReturnedAt) || candidate.type === loss.type || !candidate.tokenRef || candidate.tokenRef === loss.tokenRef || acceleratedRecoveryChannel === candidate.channel && now - acceleratedRecoveryAt < 30000 || cooldownBlock(candidate)) return false;
  const v = mainVideo(), c = playbackContext(v);
  return !!(shielded && v && !c.hidden && !c.pip && !v.paused && !v.seeking && !v.ended && v.readyState >= 2);
}
const cooldownQueue = createCooldownCandidateQueue({
  deadline: candidate => earlyRecoveryEligible(candidate) ? Math.min(routeCooldown, routeState.recoverySearch.at + 3000) : routeCooldown,
  acceptDue: candidate => Date.now() < routeCooldown && earlyRecoveryEligible(candidate),
  priority: earlyRecoveryEligible,
  block: cooldownBlock,
  verify: (candidate, signal) => routeState.reverifyCooldownCandidate?.(candidate, signal),
  ready: candidate => requestDelayed({...candidate, acceleratedRecovery: Date.now() < routeCooldown && earlyRecoveryEligible(candidate)}),
  emit: (kind, candidate, reason) => {
    const counter = {
      queued: 'cooldownCandidatesQueued',
      updated: 'cooldownCandidatesUpdated',
      cancelled: 'cooldownCandidatesCancelled',
      recheck: 'cooldownRechecks',
      verified: 'cooldownVerified',
      rejected: 'cooldownRejected'
    }[kind];
    if (counter) performanceTotals[counter]++;
    const loss = routeState.recoverySearch;
    if (loss?.channel === candidate.channel) {
      const retained = ['queued', 'updated', 'recheck'].includes(kind);
      loss.queuedUntil = retained ? Math.min(routeCooldown + 2000, candidate.verifiedAt + 20000) : 0;
      loss.alternativeQueued = retained && candidate.type !== loss.type && !!candidate.tokenRef && candidate.tokenRef !== loss.tokenRef;
      publishRoute();
    }
    if (typeof trackContinuity === 'function' && (kind === 'queued' || ['verified', 'rejected', 'cancelled'].includes(kind))) trackContinuity(kind === 'queued' ? 'cooldown-start' : 'cooldown-end', {}, candidate.channel);
    debug('route-cooldown-' + kind, {
      channel: debugLog.alias(candidate.channel),
      type: candidate.type,
      label: candidate.label,
      tokenRef: candidate.tokenRef,
      qualityHeight: candidate.candidateHeight,
      elapsed: Math.max(0, Date.now() - candidate.verifiedAt),
      reason
    }, 'page');
  }
});

