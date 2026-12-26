function createContinuityTracker(clock = () => Date.now(), limit = 100) {
  let active = null, completed = [], discarded = 0, count = 0;
  const seconds = ms => Math.round(Math.max(0, ms) / 10) / 100;
  function snapshotOne(b, now) {
    if (!b) return null;
    const{
      quietAt,
      quietMs,
      nativeReady,
      lastLossAt,
      lastLossSource,
      cooldownAt, cooldownMs, lastSourceLossId,
      ...safe
    } = b;
    return{
      ...safe,
      viewingState: b.endedAt !== undefined ? 'Event ended' : quietAt !== null ? 'Suppressed' : b.quietTailActive ? 'Restored (verified clean tail)' : 'Not suppressed',
      durationSeconds: seconds((b.endedAt ?? now) - b.startedAt),
      initialBackgroundWaitSeconds: b.initialBackgroundWaitMs === null ? null : seconds(b.initialBackgroundWaitMs),
      timeToFirstSearchSeconds: b.firstSearchAt === null ? null : seconds(b.firstSearchAt - b.startedAt),
      firstSearchToCandidateSeconds: b.firstSearchAt === null || b.firstCandidateAt === null ? null : seconds(b.firstCandidateAt - b.firstSearchAt),
      cooldownWaitSeconds: seconds(cooldownMs + (cooldownAt === null ? 0 : (b.endedAt ?? now) - cooldownAt)),
      backupAttempts: b.backupAttempts.map(a => ({
        ...a,
        selectedToRoutedSeconds: a.routedAt == null ? null : seconds(a.routedAt - a.selectedAt),
        routedToRenderedSeconds: a.routedAt == null || a.renderedAt == null ? null : seconds(a.renderedAt - a.routedAt),
        routedToViewingSeconds: a.routedAt == null || a.viewingAt == null ? null : seconds(a.viewingAt - a.routedAt),
        verifiedToSelectedSeconds: a.verifiedAt == null ? null : seconds(a.selectedAt - a.verifiedAt)
      })),
      quietSeconds: seconds(quietMs + (quietAt === null ? 0 : now - quietAt)),
      timeToFirstBackupSeconds: b.firstBackupAt === null ? null : seconds(b.firstBackupAt - b.startedAt),
      timeToFirstBackupRoutedSeconds: b.firstBackupAt === null ? null : seconds(b.firstBackupAt - b.startedAt),
      timeToFirstBackupRenderedSeconds: b.firstBackupRenderedAt === null ? null : seconds(b.firstBackupRenderedAt - b.startedAt),
      timeToFirstBackupUnsuppressedSeconds: b.firstBackupViewingAt === null ? null : seconds(b.firstBackupViewingAt - b.startedAt)
    };
  }
  function finish(reason) {
    if (!active) return;
    const now = clock();
    if (active.quietAt !== null) {
      active.quietMs += Math.max(0, now - active.quietAt);
      active.quietAt = null;
    }
    active.endedAt = now;
    active.quietTailActive = false;
    active.outcome = reason;
    completed.push(active);
    active = null;
    if (completed.length > limit) {
      completed.shift();
      discarded++;
    }
  }
  function observe(name, channel, data = {}) {
    if (!/^channel-\d+$/.test(channel || '')) return;
    const now = clock();
    if (active && active.channel !== channel) {
      if (name === 'continuity-event' || name === 'channel-change') finish('Channel changed'); else return;
    }
    if (name === 'continuity-event') {
      const roll = ['\x70\x72\x65\x2d\x72\x6f\x6c\x6c', '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c'].includes(data.roll) ? data.roll : data.\u0070\u0072\u0065Roll === true ? '\x70\x72\x65\x2d\x72\x6f\x6c\x6c' : data.\u0070\u0072\u0065Roll === false ? '\x6d\x69\x64\x2d\x72\x6f\x6c\x6c' : 'unknown';
      if (!active) active = {
        id: ++count,
        channel,
        startedAt: now,
        roll,
        searchRounds: 0,
        fullRounds: 0,
        preferredRounds: 0,
        reducedRounds: 0,
        checked: 0,
        continuityFound: 0,
        otherRejections: 0,
        passRecovery: {
          rounds: 0,
          unavailable: 0,
          reducedRounds: 0,
          catalogChecked: 0,
          catalogMarked: 0,
          catalogVerified: 0,
          catalogOtherRejected: 0,
          catalogNotChecked: 0,
          catalogDeferred: 0,
          catalogDeadline: 0,
          catalogObsolete: 0,
          independentRounds: 0,
          independentChecked: 0,
          independentVerified: 0,
          independentUnavailable: 0,
          independentDeadline: 0,
          independentCancelled: 0,
          independentSwitchRequests: 0
        },
        quietTailActive: false,
        quietTailReleases: 0,
        quietTailReengagements: 0,
        lastQuietTailReleaseAt: null,
        backupSwitches: 0,
        backupLosses: 0,
        startupBackupLosses: 0,
        firstSearchAt: null,
        firstCandidateAt: null,
        initialBackgroundWaitMs: typeof data.hidden === 'boolean' && !data.hidden ? 0 : null,
        initiallyHidden: typeof data.hidden === 'boolean' ? data.hidden : null,
        cooldownAt: null,
        cooldownMs: 0,
        backupAttempts: [],
        firstBackupSource: null,
        lastBackupSource: null,
        firstRecoveredSource: null,
        recoveries: [],
        sourceResults: {},
        lastSourceLossId: null,
        lastLossAt: null,
        lastLossSource: null,
        standbyChecks: 0,
        standbySwitches: 0,
        markedContinuityRequests: 0,
        markedContinuityHttpSuccess: 0,
        qualityRecoveries: 0,
        nativeHeight: 0,
        renderedHeight: 0,
        firstBackupAt: null,
        firstBackupRenderedAt: null,
        firstBackupViewingAt: null,
        firstBackupRenderedHeight: null,
        lastBackupRenderedHeight: null,
        quietAt: null,
        quietMs: 0,
        nativeReady: false,
        outcome: 'Active'
      };
      if (active.roll === 'unknown' && roll !== 'unknown') active.roll = roll;
      active.nativeReady = false;
      return;
    }
    if (name === 'quality-recovered' || name === 'native-quality-rendered') {
      const b = active || completed.at(-1);
      if (b?.channel === channel && (!b.endedAt || now - b.endedAt <= 60000)) {
        if (name === 'quality-recovered') b.qualityRecoveries++; else b.renderedHeight = Number(data.qualityHeight) || b.renderedHeight;
      }
      return;
    }
    if (!active || active.channel !== channel) return;
    const b = active, p = b.passRecovery;
    if (name === 'quiet-start' && b.initiallyHidden === null && typeof data.hidden === 'boolean') {
      b.initiallyHidden = data.hidden;
      if (!data.hidden) b.initialBackgroundWaitMs = 0;
    }
    if (name === 'foreground-restored' && b.initiallyHidden && b.initialBackgroundWaitMs === null) b.initialBackgroundWaitMs = now - b.startedAt;
    if (['search-start', 'pass-recovery-checking', 'direct-backup-checking', 'pass-independent-checking', 'standby-check'].includes(name)) b.firstSearchAt ??= now;
    if (name === 'candidate-found') b.firstCandidateAt ??= now;
    if (name === 'cooldown-start') b.cooldownAt ??= now;
    if (name === 'cooldown-end' && b.cooldownAt !== null) {
      b.cooldownMs += now - b.cooldownAt;
      b.cooldownAt = null;
    }
    if (name === 'backup-selected' && !b.backupAttempts.some(a => a.id === data.id)) {
      if (b.backupAttempts.length >= 16) b.backupAttempts.shift();
      b.backupAttempts.push({id: data.id, source: data.type, selectedAt: now, verifiedAt: Number.isFinite(data.verifiedAt) ? data.verifiedAt : null, routedAt: null, renderedAt: null, viewingAt: null, lostAt: null, outcome: 'Selected'});
    }
    const attempt = b.backupAttempts.find(a => a.id === data.id);
    if (attempt) {
      if (name === 'backup-playing') {attempt.routedAt ??= now; attempt.outcome = 'Routed';}
      if (name === 'backup-rendered') {
        attempt.renderedAt ??= now;
        if (data.viewing) attempt.viewingAt ??= now;
        attempt.outcome = attempt.viewingAt === null ? 'Rendered' : 'Viewing';
      }
      if (name === 'quiet-release' && data.verifiedProgress && data.playback === 'backup') {
        attempt.viewingAt ??= now;
        attempt.outcome = 'Viewing';
      }
      if (name === 'backup-loss' && attempt.lostAt === null) {
        attempt.lostAt = now;
        attempt.outcome = attempt.viewingAt !== null ? 'Lost after viewing' : attempt.renderedAt !== null ? 'Lost before viewing' : 'Lost before render';
      }
    }
    if (name === 'pass-recovery-checking') {p.rounds++; if (data.reduced) p.reducedRounds++;}
    if (name === 'pass-recovery-unavailable') p.unavailable++;
    if (name === 'pass-catalog-check') {
      if (data.outcome === 'not-checked') p.catalogNotChecked++; else {
        p.catalogChecked++;
        if (data.outcome === 'verified') p.catalogVerified++; else if (data.outcome === 'deferred') p.catalogDeferred++; else if (data.outcome === 'not-completed') p.catalogDeadline++; else if (data.outcome === 'obsolete') p.catalogObsolete++; else if (data.result === 'Continuity markers present') p.catalogMarked++; else p.catalogOtherRejected++;
      }
    }
    if (name === 'pass-independent-checking') p.independentRounds++;
    if (name === 'pass-independent-ready' || name === 'pass-independent-exhausted') {
      p.independentChecked += Number(data.checked) || 0;
      if (name === 'pass-independent-ready') p.independentVerified++; else if (data.outcome === 'obsolete') p.independentCancelled++; else if (data.outcome === 'not-completed') p.independentDeadline++; else p.independentUnavailable++;
    }
    if (name === 'pass-independent-switch') p.independentSwitchRequests++;
    if (name === 'quiet-tail-released') {
      b.quietTailActive = true;
      b.quietTailReleases++;
      b.lastQuietTailReleaseAt = now;
    }
    if (name === 'quiet-tail-reengaged') {
      b.quietTailActive = false;
      b.quietTailReengagements++;
    }
    if (name === 'search-start') {
      b.searchRounds++;
      if (data.kind === 'preferred') b.preferredRounds++; else b.fullRounds++;
      if (data.reduced) b.reducedRounds++;
    }
    if (name === 'search-finished') {
      b.checked += Number(data.checked) || 0;
      b.continuityFound += Number(data.continuityFound) || 0;
      b.otherRejections += Number(data.failures) || 0;
    }
    const source = ['embed', 'popout', 'autoplay', 'picture-by-picture', 'mobile_web', 'frontpage', 'site', 'native-variants'].includes(data.type) ? data.type : 'unknown';
    if (name === 'source-retry') {
      const item = b.sourceResults[source] ??= {
        fullRounds: 0,
        preferredRounds: 0,
        standbyRounds: 0,
        optionalRounds: 0,
        cleanRounds: 0,
        failedRounds: 0,
        checked: 0,
        routeLosses: 0
      };
      if (data.kind === 'route-loss') {
        if (data.routeId == null || b.lastSourceLossId !== data.routeId) item.routeLosses++;
        b.lastSourceLossId = data.routeId ?? null;
      } else {
        if (data.kind === 'preferred') item.preferredRounds++; else if (data.kind === 'standby') item.standbyRounds++; else if (data.kind?.startsWith('pass-')) item.optionalRounds++; else item.fullRounds++;
        item.checked += Number(data.checked) || 0;
        if (data.clean === true) item.cleanRounds++; else item.failedRounds++;
      }
    }
    if (name === 'source-restored') b.lastSourceLossId = null;
    if (name === 'standby-check') b.standbyChecks++;
    if (name === 'backup-loss') {
      b.backupLosses++;
      if (data.startup) b.startupBackupLosses++;
      b.lastLossAt = now;
      b.lastLossSource = source;
    }
    if (name === 'backup-playing') {
      b.backupSwitches++;
      if (data.standby) b.standbySwitches++;
      b.firstBackupAt ??= now;
      b.firstBackupSource ??= source;
      b.lastBackupSource = source;
      b.nativeReady = false;
      if (b.lastLossAt !== null) {
        b.firstRecoveredSource ??= source;
        if (b.recoveries.length < 16) b.recoveries.push({lostSource: b.lastLossSource, source, seconds: seconds(now - b.lastLossAt), standby: !!data.standby});
        b.lastLossAt = null;
        b.lastLossSource = null;
      }
    }
    if (name === 'backup-rendered') {
      b.firstBackupRenderedAt ??= now;
      if (Number(data.height) > 0) {
        b.firstBackupRenderedHeight ??= Number(data.height);
        b.lastBackupRenderedHeight = Number(data.height);
      }
      if (data.viewing) b.firstBackupViewingAt ??= now;
    }
    if (name === 'marked-continuity') {
      b.markedContinuityRequests++;
      if (/^HTTP 2\d\d$/.test(data.result || '')) b.markedContinuityHttpSuccess++;
    }
    if (name === 'quiet-start' && b.quietAt === null) {
      b.quietAt = now;
      b.quietTailActive = false;
    }
    if (name === 'native-clean') {
      b.quietTailActive = false;
      b.nativeReady = true;
      b.nativeHeight = Number(data.nativeHeight) || b.nativeHeight;
      if (b.quietAt === null) finish('Verified native');
    }
    if (name === 'quiet-release') {
      if (data.verifiedProgress && data.playback === 'backup') b.firstBackupViewingAt ??= now;
      if (data.verifiedProgress && data.playback === 'clean' && Number(data.renderedHeight) > 0) b.renderedHeight = Number(data.renderedHeight);
      if (b.quietAt !== null) {
        b.quietMs += Math.max(0, now - b.quietAt);
        b.quietAt = null;
      }
      if (b.nativeReady) finish('Verified native');
    }
    if (name === 'channel-change') finish('Channel changed');
  }
  return{
    observe,
    finish,
    count: () => count,
    snapshot: () => ({
      detected: count,
      discarded,
      completed: completed.map(b => snapshotOne(b, clock())),
      active: snapshotOne(active, clock())
    })
  };
}
const continuityTracker = createContinuityTracker();

function trackContinuity(name, data = {}, channel = currentChannel()) {
  try {
    continuityTracker.observe(name, debugLog.alias(channel), data);
  } catch {}
}
let tokenLogCount = 0,
  markedDeliveryCount = 0,
  preferredSource = 'embed',
  adaptiveOrder = 'embed (initial preference)',
  priorityChannel = '',
  priorityKind = '',
  earlyPreparations = 0,
  lastPreparation = 'None',
  qualityChecks = 0,
  qualityAttempts = 0,
  qualitySuccesses = 0,
  qualityRollbacks = 0,
  lastQuality = 'Waiting for verified native',
  standbyChecks = 0,
  standbySwitches = 0;

