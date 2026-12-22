const MIN_FALLBACK_HEIGHT = configurableOptions.active.minFallbackHeight;
const ALLOW_INDEPENDENT_BACKUP = configurableOptions.active.independentBackup;
const routeState = {current: null, recoverySearch: null};
let routeId = 0, routePhase = 'Ready', routeSince = 0, delaySwitches = 0, liveReturns = 0, routeCooldown = 0, returningChannel = '';
const routedWorkers = new Set(), workerOrigins = new Map(), nativeReturnHold = new Map();
let idleSearchOwner = null, routedIdleOwner = null;

function createCooldownCandidateQueue({
  clock = () => Date.now(),
  schedule = setTimeout,
  cancelTimer = clearTimeout,
  deadline,
  block,
  verify,
  ready,
  emit
}) {
  let pending = null, timer = null, inflight = null;
  function disarm() {
    if (timer !== null) {
      cancelTimer(timer);
      timer = null;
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
    if (next.verifiedAt - old.verifiedAt >= 3000) return true;
    if (old.verifiedAt - next.verifiedAt >= 3000) return false;
    return(next.candidateHeight || 0) > (old.candidateHeight || 0) || (next.candidateHeight || 0) === (old.candidateHeight || 0) && ((next.candidateFps || 0) > (old.candidateFps || 0) || (next.candidateFps || 0) === (old.candidateFps || 0) && next.verifiedAt >= old.verifiedAt);
  }
  function arm() {
    if (timer !== null || inflight || !pending) return;
    timer = schedule(() => {
      timer = null;
      void flush();
    }, Math.max(0, deadline() - clock()));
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
    if (clock() < deadline()) {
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
    if (clock() < deadline()) {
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
    if (!candidate?.variant || !candidate.master || !validAge(candidate) || block(candidate) || clock() >= deadline()) return false;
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
      if (reason) cancel(reason); else if (!validAge(pending)) cancel('Candidate descriptor expired');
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
const cooldownQueue = createCooldownCandidateQueue({
  deadline: () => routeCooldown,
  block: cooldownBlock,
  verify: (candidate, signal) => routeState.reverifyCooldownCandidate?.(candidate, signal),
  ready: candidate => requestDelayed(candidate),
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

