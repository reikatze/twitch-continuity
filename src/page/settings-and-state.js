let status = 'Waiting for HLS', stalls = 0, total = 0, start = 0;
let interceptedEvents = 0;
const diagnostic = new Map();
const catalogs = new Map();
const probeResults = new Map();
let probeCount = 0, sweeps = 0, lastSweep = 'Waiting';
let sweepChannel = '';
let sourceCodecLabel = 'Waiting for playlist';
const recentEvents = new Map();
const playbackState = new Map();

function createConfigurableOptions(storage) {
  const key = 'twitch-continuity-options-v1';
  const defaults = Object.freeze({
    minFallbackHeight: 144,
    independentBackup: true,
    persistentReserveSessions: true,
    reserveSessionCount: 2,
    reserveRefreshSeconds: 30,
    quietFallback: true,
    blockEndpoint: true,
    strictSegments: false,
    autoRecovery: true,
    foregroundEmulation: true,
    adaptiveRequestProtection: true,
    loggingMode: 'adaptive'
  });
  const heights = [0, 144, 160, 360, 480, 720], modes = ['minimal', 'adaptive', 'verbose'];
  const valid = (name, value) => Object.hasOwn(defaults, name) && (name === 'minFallbackHeight' ? heights.includes(value) : name === 'loggingMode' ? modes.includes(value) : name === 'reserveSessionCount' ? [1, 2].includes(value) : name === 'reserveRefreshSeconds' ? [30, 60].includes(value) : typeof value === 'boolean');
  let saved = {...defaults};
  try {
    const data = JSON.parse(storage?.getItem(key) || 'null');
    if (data && typeof data === 'object') for (const name of Object.keys(defaults)) if (valid(name, data[name])) saved[name] = data[name];
  } catch {}
  const active = Object.freeze({...saved});
  function persist(next) {
    try {
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(key, JSON.stringify(next));
      saved = next;
      return true;
    } catch {
      return false;
    }
  }
  return{
    defaults,
    active,
    get saved() {
      return{...saved};
    },
    get pending() {
      return Object.keys(defaults).some(name => name !== 'loggingMode' && saved[name] !== active[name]);
    },
    set(name, value) {
      return valid(name, value) && persist({...saved, [name]: value});
    },
    reset() {
      return persist({...defaults});
    }
  };
}
let configStorage = null;
try {
  configStorage = window.localStorage;
} catch {}
const configurableOptions = createConfigurableOptions(configStorage);
foregroundVisibility = createForegroundVisibility(document, window, configurableOptions.active.foregroundEmulation);
const QUIET_CONTINUITY_EVENTS = configurableOptions.active.quietFallback;
const STRICT_CONTINUITY_SEGMENTS = configurableOptions.active.strictSegments;
const BLOCK_CONTINUITY_ENDPOINT = configurableOptions.active.blockEndpoint;
let continuityEndpointRequests = 0;
const AUTO_RECOVERY = configurableOptions.active.autoRecovery;
const ADAPTIVE_REQUEST_PROTECTION = configurableOptions.active.adaptiveRequestProtection;
let markedSegmentsCount = 0, strictDenied = 0, recoveryAttempts = 0, lastRecoveryStatus = 'Ready';
const lastBackupAt = new Map();
