function makeWorkerCodecProbe() {
  let counter = 0;
  const pending = new Map();
  self.addEventListener('message', event => {
    const data = event.data;
    if (!data || !Object.hasOwn(data, '__continuityCodecAnswer')) return;
    const item = pending.get(data.__continuityCodecAnswer);
    if (!item) return;
    event.stopImmediatePropagation();
    clearTimeout(item.timer);
    pending.delete(data.__continuityCodecAnswer);
    item.resolve(typeof data.supported === 'boolean' ? data.supported : null);
  }, true);
  return codecs => new Promise(resolve => {
    const id = ++counter;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(null);
    }, 400);
    pending.set(id, {timer, resolve});
    self.postMessage({__continuityCodecQuestion: id, codecs});
  });
}

function makeWorkerReporter(post, delay = 150, limit = 32) {
  let queue = [], timer = null;
  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    post({__localContinuityBatch: batch});
  }
  const send = event => {
    const diagnostic = event && typeof event === 'object' && !event.playback && !event.status && !event.routeEvent && !event.routeCandidate && !event.continuityPreparation && !event.engineError && (event.requestMetric || event.playlistSample || event.diagnostic || event.catalog || event.probeResult || event.probeStarted || event.masterMap || event.tokenMetadata || event.tokenFingerprint || event.sourceCodec || event.requestProtectionDeferred || event.catalogFallbackCheck || event.performanceCounters === true && event.periodic === true);
    const at = Date.now();
    if (!diagnostic) {
      flush();
      post({__localContinuity: event, __continuityAt: at});
      return;
    }
    queue.push({at, event});
    if (queue.length >= limit) flush(); else if (timer === null) timer = setTimeout(flush, delay);
  };
  send.flush = flush;
  return send;
}
let workerStaticSource = null;

function workerBootstrap(source) {
  if (workerStaticSource === null) {
    workerStaticSource = 'self.addEventListener("message",e=>{const d=e.data;if(!d)return;if(Object.hasOwn(d,"__continuityRoute")){e.stopImmediatePropagation();__tcRoute.current=d.__continuityRoute;__tcRoute.recoverySearch=d.__continuityRecoverySearch;__tcRoute.cancelObsolete?.();}else if(Object.hasOwn(d,"__continuityBackgroundPolicy")){e.stopImmediatePropagation();if(__tcRoute.updateBackgroundPolicy)__tcRoute.updateBackgroundPolicy(d.__continuityBackgroundPolicy);else __tcRoute.backgroundPolicy=d.__continuityBackgroundPolicy;}else if(Object.hasOwn(d,"__continuityPrepareChannel")){e.stopImmediatePropagation();__tcRoute.prepareChannel?.(d.__continuityPrepareChannel,d.speculate===true);}else if(Object.hasOwn(d,"__continuityPeerMedia")){e.stopImmediatePropagation();__tcRoute.acceptPeerMedia?.(d.__continuityPeerMedia);}else if(Object.hasOwn(d,"__continuityIdleSearch")){e.stopImmediatePropagation();void __tcRoute.runIdleSearch?.(d.__continuityIdleSearch);}else if(Object.hasOwn(d,"__continuityIdleCancel")){e.stopImmediatePropagation();__tcRoute.cancelIdleSearch?.(d.__continuityIdleCancel);}else if(Object.hasOwn(d,"__continuityLogging")){e.stopImmediatePropagation();if(["minimal","adaptive","verbose"].includes(d.__continuityLogging))__tcLog.mode=d.__continuityLogging;}else if(Object.hasOwn(d,"__continuityTelemetry")){e.stopImmediatePropagation();__tcLog.updateTelemetry?.(d.__continuityTelemetry);}else if(Number.isInteger(d.__continuityFlushPerformance)){e.stopImmediatePropagation();__tcLog.flushPerformance?.();__tcReport.flush?.();self.postMessage({__continuityPerformanceFlushed:d.__continuityFlushPerformance});}},true);' + 'const __tcReport=(' + makeWorkerReporter.toString() + ')(s=>self.postMessage(s));(' + install.toString() + ')(self,__tcReport,' + MIN_FALLBACK_HEIGHT + ',(' + makeWorkerCodecProbe.toString() + ')(),' + STRICT_CONTINUITY_SEGMENTS + ',' + BLOCK_CONTINUITY_ENDPOINT + ',' + ALLOW_INDEPENDENT_BACKUP + '?__tcRoute:null,' + (typeof QUIET_CONTINUITY_EVENTS === 'undefined' || QUIET_CONTINUITY_EVENTS) + ',__tcLog,' + ADAPTIVE_REQUEST_PROTECTION + ');';
  } else performanceTotals.workerBootstrapReuse++;
  const log = typeof engineLogState === 'undefined' ? {mode: loggingMode} : {
    mode: loggingMode,
    steady: engineLogState.steady,
    paused: engineLogState.paused,
    channel: engineLogState.channel,
    routeId: engineLogState.routeId
  };
  return'const __tcRoute={preparationEnabled:true,reserveConfig:' + JSON.stringify(routeState.reserveConfig || null) + ',publishPeerMedia:item=>self.postMessage({__continuityPeerMedia:item}),expectedChannel:' + JSON.stringify(routeState.expectedChannel || '') + ',current:' + JSON.stringify(routeState.current) + ',recoverySearch:' + JSON.stringify(routeState.recoverySearch || null) + ',backgroundPolicy:' + JSON.stringify(routeState.backgroundPolicy || null) + '};const __tcLog=' + JSON.stringify(log) + ';' + workerStaticSource + 'importScripts(' + JSON.stringify(source) + ');';
}
let performanceFlushId = 0;
const performanceFlushPending = new Map();

function flushPerformanceForExport(timeoutMs = 750) {
  engineLogState.flushPerformance?.();
  const refs = [];
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) {
      routedWorkers.delete(ref);
      continue;
    }
    refs.push([ref, worker]);
  }
  if (!refs.length) return Promise.resolve({requested: 0, responded: 0, unavailable: 0, timedOut: 0});
  const id = ++performanceFlushId, pending = new Set(refs.map(([ref]) => ref));
  return new Promise(resolve => {
    const result = {requested: refs.length, responded: 0, unavailable: 0, timedOut: 0};
    let timer = null, done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      performanceFlushPending.delete(id);
      result.timedOut = pending.size;
      resolve(result);
    };
    const ack = ref => {
      if (pending.delete(ref)) {
        result.responded++;
        if (!pending.size) finish();
      }
    };
    performanceFlushPending.set(id, ack);
    timer = setTimeout(finish, timeoutMs);
    for (const[ref, worker]of refs) try {
      worker.postMessage({__continuityFlushPerformance: id});
    } catch {
      if (pending.delete(ref)) result.unavailable++;
    }
    if (!pending.size) finish();
  });
}
const NativeWorker = window.Worker;
// Relay only same-document observations, never record the payload in diagnostics.
const peerRelayCache = new Map();
let lastPeerSender = null, lastPeerWasPage = false;
function relayPeerMedia(item, sender = null) {
  if (!ALLOW_INDEPENDENT_BACKUP || item?.channel !== currentChannel() || exceptionTransition || typeof item.text !== 'string' || item.text.length > 65536 || typeof item.variant?.singleMaster !== 'string' || item.variant.singleMaster.length > 65536 || !Number.isFinite(item.at) || Date.now() < item.at || Date.now() - item.at > 2500) return;
  lastPeerSender = sender ? new WeakRef(sender) : null;
  lastPeerWasPage = !sender;
  const id = item.channel + '|' + item.variant.url;
  peerRelayCache.delete(id);
  peerRelayCache.set(id, item);
  while (peerRelayCache.size > 4) peerRelayCache.delete(peerRelayCache.keys().next().value);
  if (sender) routeState.acceptPeerMedia?.(item);
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) { routedWorkers.delete(ref); continue; }
    if (worker !== sender) try { worker.postMessage({__continuityPeerMedia: item}); } catch {}
  }
}
function prepareNavigationChannel(channel) {
  if (!ALLOW_INDEPENDENT_BACKUP || exceptionTransition) return;
  peerRelayCache.clear();
  const eligible = channel && !channelExceptions.has(channel) ? channel : '';
  const target = lastPeerSender?.deref();
  routeState.prepareChannel?.(eligible, lastPeerWasPage);
  lastPeerSender = null;
  lastPeerWasPage = false;
  for (const ref of routedWorkers) {
    const worker = ref.deref();
    if (!worker) { routedWorkers.delete(ref); continue; }
    try { worker.postMessage({__continuityPrepareChannel: eligible, speculate: worker === target}); } catch {}
  }
}
routeState.publishPeerMedia = item => relayPeerMedia(item);
continuityNavigationHook = prepareNavigationChannel;

// Track the actual native quality commands without retaining their arguments or changing playback.
function observeWorkerQualityCommand(message) {
  const name = message?.funcName;
  if (name === 'setQuality' || name === 'setAutoQualityMode' || name === 'setAutoMaxQuality') {
    if (Number.isInteger(message.id) && Array.isArray(message.args) && message.args.length > 0 && message.args.length <= 4) {
      performanceTotals.workerQualityCommandsObserved++;
      if (name === 'setAutoMaxQuality') performanceTotals.workerAutoCeilingsObserved++;
    }
  }
}
let debugWorkerCounter = 0;
window.Worker = class extends NativeWorker{
  #continuityInstrumented = false;
  postMessage(message, ...args) {
    if (this.#continuityInstrumented) try { observeWorkerQualityCommand(message); } catch {}
    return super.postMessage(message, ...args);
  }
  constructor(url, opts) {
  let wrapper = null;
  const source = String(url);
  if (source.startsWith('blob:') && opts?.type !== 'module') {
    try {
      wrapper = URL.createObjectURL(new Blob([workerBootstrap(source)], {type: 'text/javascript'}));
    } catch {}
  }
  super(wrapper || url, opts);
  if (wrapper) {
    this.#continuityInstrumented = true;
    const origin = 'worker-' + (++debugWorkerCounter);
    debug('worker-created', {}, origin);
    const ref = new WeakRef(this);
    routedWorkers.add(ref);
    workerOrigins.set(origin, ref);
    if (ALLOW_INDEPENDENT_BACKUP) for (const [id, item] of peerRelayCache) {
      const age = Date.now() - item.at;
      if (age < 0 || age > 2500 || item.channel !== currentChannel()) peerRelayCache.delete(id);
      else try { this.postMessage({__continuityPeerMedia: item}); } catch {}
    }
    this.addEventListener('message', e => {
      const data = e.data;
      if (data && Object.hasOwn(data, '__continuityPeerMedia')) {
        e.stopImmediatePropagation();
        relayPeerMedia(data.__continuityPeerMedia, this);
        return;
      }
      if (data && Number.isInteger(data.__continuityPerformanceFlushed)) {
        e.stopImmediatePropagation();
        performanceFlushPending.get(data.__continuityPerformanceFlushed)?.(ref);
        return;
      }
      if (data && Object.hasOwn(data, '__localContinuityBatch')) {
        e.stopImmediatePropagation();
        const started = performance.now();
        try {
          if (Array.isArray(data.__localContinuityBatch) && data.__localContinuityBatch.length <= 32) {
            performanceTotals.workerMessages++;
            performanceTotals.workerBatches++;
            performanceTotals.workerEventsBatched += data.__localContinuityBatch.length;
            for (const item of data.__localContinuityBatch) {
              workerEventCategories.record(item.event, true);
              report(item.event, origin, item.at);
            }
          }
        } finally {
          recordPageWork(started);
        }
        return;
      }
      if (data && Object.hasOwn(data, '__localContinuity')) {
        const started = performance.now();
        try {
          e.stopImmediatePropagation();
          performanceTotals.workerMessages++;
          performanceTotals.workerImmediateMessages++;
          workerEventCategories.record(data.__localContinuity);
          report(data.__localContinuity, origin, data.__continuityAt);
        } finally {
          recordPageWork(started);
        }
        return;
      }
      if (data && Number.isInteger(data.__continuityCodecQuestion) && typeof data.codecs === 'string' && /^[a-z0-9.,-]{1,180}$/i.test(data.codecs)) {
        e.stopImmediatePropagation();
        let supported = null;
        try {
          if (typeof window.MediaSource?.isTypeSupported === 'function') supported = window.MediaSource.isTypeSupported('video/mp4; codecs="' + data.codecs + '"');
        } catch {}
        this.postMessage({__continuityCodecAnswer: data.__continuityCodecQuestion, supported});
      }
    }, true);
    setTimeout(() => URL.revokeObjectURL(wrapper), 60000);
  }
}};
