function publishRoute() {
  const route = routeState.current;
  if (route && !route.nativePinned && route.attemptSelectedId !== route.id) {
    route.attemptSelectedId = route.id;
    if (typeof trackContinuity === 'function') trackContinuity('backup-selected', {id: route.id, type: route.type, verifiedAt: route.verifiedAt}, route.channel);
  }
  routeState.cancelObsolete?.();
  if (typeof publishDiagnosticPolicy === 'function') {
    const channel = currentChannel(), id = routeState.current?.id ?? null;
    if (engineLogState.channel !== channel || engineLogState.routeId !== id) publishDiagnosticPolicy(false, channel, id, false);
  }
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityRoute: routeState.current, __continuityRecoverySearch: routeState.recoverySearch});
    } catch {}
  }
  try {
    if (typeof backgroundGate !== 'undefined') backgroundGate.broadcast(true);
  } catch {}
}

function publishLoggingMode() {
  engineLogState.mode = loggingMode;
  routeLogSamples.clear();
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityLogging: loggingMode});
    } catch {}
  }
}

function publishDiagnosticPolicy(steady, channel, routeId, paused = false) {
  steady = !!steady;
  paused = !!paused;
  routeId = routeId ?? null;
  if (engineLogState.steady === steady && engineLogState.paused === paused && engineLogState.channel === channel && engineLogState.routeId === routeId) return false;
  const policy = {steady, paused, channel, routeId};
  if (!steady || engineLogState.channel !== channel || engineLogState.routeId !== routeId || engineLogState.paused !== paused) routeLogSamples.clear();
  if (engineLogState.updateTelemetry) engineLogState.updateTelemetry(policy); else Object.assign(engineLogState, policy);
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    try {
      worker.postMessage({__continuityTelemetry: policy});
      performanceTotals.telemetryPolicyMessages++;
    } catch {}
  }
  return true;
}

