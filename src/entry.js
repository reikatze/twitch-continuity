/* @tc:metadata */
(function() {
'use strict';

// An excluded page never initializes the runtime. Only preference and navigation
// controls remain, so a mode transition uses a fresh document.
const exceptionKey = 'twitch-continuity-channel-exceptions-v1';
const reservedChannelPaths = new Set(['directory','downloads','settings','subscriptions','inventory','drops','wallet','videos','search','following','creatorcamp','products','turbo','prime','store','jobs','login','signup','activate','friends','messages','moderator','dashboard','collections','clips','team','p','popout','embed','squad','u','security','communities','broadcast']);
let exceptionStorage = null;
try { exceptionStorage = window.localStorage; } catch {}

let foregroundVisibility = null;

// Keep browser visibility evidence private to this document. Changing the
// public getters does not change browser scheduling, focus or lifecycle.
function createForegroundVisibility(doc, view, requested) {
  const descriptor = name => {
    for (let target = doc; target; target = Object.getPrototypeOf(target)) {
      const d = Object.getOwnPropertyDescriptor(target, name);
      if (d) return d;
    }
    return null;
  };
  const originalHidden = descriptor('hidden')?.get;
  const hidden = () => originalHidden ? !!Reflect.apply(originalHidden, doc, []) : !!doc.hidden;
  const listeners = new Set();
  let active = false, reason = requested ? 'Unsupported document' : 'Disabled';
  const onVisibility = event => {
    if (event.target !== doc) return;
    if (active) event.stopImmediatePropagation();
    if (event.isTrusted === false) return;
    for (const listener of [...listeners]) {
      try { listener(event); } catch (error) { if (typeof view.reportError === 'function') view.reportError(error); }
    }
  };
  const onVendorVisibility = event => {
    if (active && event.target === doc) event.stopImmediatePropagation();
  };
  const originals = new Map();
  const restore = () => {
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(doc, name, original);
      else delete doc[name];
    }
  };
  const subscribe = listener => {
    if (!active) {
      doc.addEventListener('visibilitychange', listener);
      return () => doc.removeEventListener('visibilitychange', listener);
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  try {
    const host = view.location.hostname;
    if (requested && view.location.protocol === 'https:' && (host === 'www.twitch.tv' || host === 'player.twitch.tv') && view.top === view) {
      const properties = [['hidden', false], ['visibilityState', 'visible']];
      for (const pair of [['webkitHidden', false], ['webkitVisibilityState', 'visible']]) if (descriptor(pair[0])) properties.push(pair);
      // Require the genuine getters and writable instance descriptors before
      // changing anything. Do not modify shared browser prototypes.
      if (properties.some(([name]) => typeof descriptor(name)?.get !== 'function' || Object.getOwnPropertyDescriptor(doc, name)?.configurable === false)) throw Error('Native visibility getters unavailable');
      for (const [name, value] of properties) {
        originals.set(name, Object.getOwnPropertyDescriptor(doc, name));
        Object.defineProperty(doc, name, {configurable: true, enumerable: descriptor(name).enumerable, get: () => value});
      }
      view.addEventListener('visibilitychange', onVisibility, true);
      if (properties.length > 2) view.addEventListener('webkitvisibilitychange', onVendorVisibility, true);
      active = true;
      reason = 'Emulated foreground visibility';
    }
  } catch {
    active = false;
    try { restore(); } catch {}
    try { view.removeEventListener('visibilitychange', onVisibility, true); view.removeEventListener('webkitvisibilitychange', onVendorVisibility, true); } catch {}
    reason = 'Native visibility retained';
  }
  return {hidden, subscribe, snapshot: () => ({requested: !!requested, active, reason, hidden: hidden()})};
}
function actualDocumentHidden(doc = document) {
  return doc === document && foregroundVisibility ? foregroundVisibility.hidden() : !!doc.hidden;
}
function onActualVisibilityChange(listener) {
  if (foregroundVisibility) return foregroundVisibility.subscribe(listener);
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

// The update check reads only the public distribution header. No playback data
// is sent, and no downloaded JavaScript is evaluated or installed.
const updateDownloadUrl = 'https://raw.githubusercontent.com/reikatze/twitch-continuity/refs/heads/main/twitch-continuity.user.js';
const updateStorageKey = 'twitch-continuity-update-check-v1';
const updateInterval = 4 * 60 * 60 * 1000;
const installedUpdateVersion = '__TC_VERSION__';

function updateVersionParts(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function updateIsNewer(remote, installed) {
  const a = updateVersionParts(remote), b = updateVersionParts(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

function parseUpdateHeader(text) {
  const block = /^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==\r?$/m.exec(text);
  if (!block || block.index !== 0) return null;
  const tags = name => [...block[1].matchAll(new RegExp('^//\\s*@' + name + '[ \\t]+([^\\r\\n]+)$', 'gm'))].map(m => m[1].trim());
  const names = tags('name'), namespaces = tags('namespace'), versions = tags('version');
  if (names.length !== 1 || names[0] !== 'Twitch Continuity' || namespaces.length !== 1 || namespaces[0] !== 'local.twitch.continuity' || versions.length !== 1) return null;
  return updateVersionParts(versions[0]) ? versions[0] : null;
}

async function readPublishedUpdateVersion(fetcher, timeoutMs = 8000) {
  const controller = new AbortController(), limit = 8192;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let reader = null;
  try {
    const response = await fetcher(updateDownloadUrl, {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'no-store', redirect: 'error', headers: {Range: 'bytes=0-8191'},
      signal: controller.signal
    });
    if (response.status !== 200 && response.status !== 206 || !response.body?.getReader) return null;
    reader = response.body.getReader();
    const bytes = new Uint8Array(limit);
    let used = 0;
    const decoder = new TextDecoder();
    while (used < limit) {
      const {done, value} = await reader.read();
      if (done) break;
      const count = Math.min(limit - used, value.length);
      bytes.set(value.subarray(0, count), used);
      used += count;
      const text = decoder.decode(bytes.subarray(0, used));
      if (/^\/\/ ==\/UserScript==\r?$/m.test(text)) return parseUpdateHeader(text);
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    if (reader) try { void reader.cancel().catch(() => {}); } catch {}
    controller.abort();
  }
}

// Serialize the timestamp reservation with a same-origin Web Lock. An
// unavailable lock or storage must not turn into repeated uncoordinated checks.
function createUpdateChecker(storage, locks, fetchVersion, clock = Date.now) {
  function read() {
    try {
      if (!storage) return null;
      const raw = storage.getItem(updateStorageKey), saved = raw ? JSON.parse(raw) : null;
      return {
        attemptedAt: Number.isSafeInteger(saved?.attemptedAt) && saved.attemptedAt >= 0 ? saved.attemptedAt : null,
        version: updateVersionParts(saved?.version) ? saved.version : null
      };
    } catch { return null; }
  }
  function nextDelay() {
    const saved = read();
    if (!saved || typeof locks?.request !== 'function') return null;
    if (saved.attemptedAt === null) return 0;
    return Math.max(0, Math.min(updateInterval, saved.attemptedAt + updateInterval - clock()));
  }
  async function check() {
    if (nextDelay() !== 0) return read()?.version ?? null;
    try {
      await locks.request(updateStorageKey, {mode: 'exclusive'}, async () => {
        const saved = read(), now = clock();
        if (!saved || saved.attemptedAt !== null && now - saved.attemptedAt < updateInterval) return;
        const reservation = {attemptedAt: now, version: saved.version};
        // Reserve before starting I/O, including attempts that ultimately fail.
        storage.setItem(updateStorageKey, JSON.stringify(reservation));
        const version = await fetchVersion();
        if (updateVersionParts(version) && read()?.attemptedAt === now) {
          storage.setItem(updateStorageKey, JSON.stringify({attemptedAt: now, version}));
        }
      });
    } catch {}
    return read()?.version ?? null;
  }
  return {check, nextDelay, version: () => read()?.version ?? null};
}

let updateLocks = null;
try { updateLocks = navigator.locks; } catch {}
const updateNativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
const releaseUpdateChecker = createUpdateChecker(exceptionStorage, updateLocks,
  () => updateNativeFetch ? readPublishedUpdateVersion(updateNativeFetch) : Promise.resolve(null));
let detachUpdateIndicator = null;

function stopUpdateIndicator() {
  detachUpdateIndicator?.();
  detachUpdateIndicator = null;
}

// Only a visible overlay schedules work. A cached notification can be shown
// immediately, even if the next check is not due.
function startUpdateIndicator(link, layoutChanged) {
  stopUpdateIndicator();
  let stopped = false, pending = false, timer = null;
  function render() {
    if (stopped) return;
    const version = releaseUpdateChecker.version();
    const visible = updateIsNewer(version, installedUpdateVersion);
    const display = visible ? 'block' : 'none';
    if (visible) link.title = 'Install Twitch Continuity v' + version;
    if (link.style.display !== display) {
      link.style.display = display;
      layoutChanged();
    }
  }
  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (stopped || pending || actualDocumentHidden()) return;
    const delay = releaseUpdateChecker.nextDelay();
    if (delay !== null) timer = setTimeout(run, Math.max(0, delay));
  }
  async function run() {
    timer = null;
    render();
    if (stopped || pending || actualDocumentHidden()) return;
    pending = true;
    try { await releaseUpdateChecker.check(); } finally {
      pending = false;
      render();
      // If storage/locking did not permit a reservation, avoid a tight retry loop.
      if (releaseUpdateChecker.nextDelay() !== 0) schedule();
      else if (!stopped && !actualDocumentHidden()) timer = setTimeout(run, updateInterval);
    }
  }
  function refresh() {
    render();
    schedule();
  }
  const changed = e => {
    if (e.key === updateStorageKey || e.key === null) refresh();
  };
  const unsubscribeVisibility = onActualVisibilityChange(refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('storage', changed);
  detachUpdateIndicator = () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    unsubscribeVisibility();
    window.removeEventListener('pageshow', refresh);
    window.removeEventListener('storage', changed);
  };
  refresh();
  return refresh;
}

function createUpdateLink(color) {
  const link = document.createElement('a');
  link.href = updateDownloadUrl;
  link.textContent = 'Update available';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  Object.assign(link.style, {
    display: 'none', flex: '0 0 auto', marginTop: '3px', minWidth: '0',
    color, font: '600 11px/1.3 system-ui, sans-serif', textAlign: 'left',
    textDecoration: 'underline', overflowWrap: 'anywhere'
  });
  return link;
}

function exceptionChannel() {
  const player = location.hostname === 'player.twitch.tv';
  const channel = (player ? new URL(location.href).searchParams.get('channel') || '' : location.pathname.match(/^\/([a-z0-9_]{1,25})(?:\/(?:about|videos|clips|schedule|collections|featured))?\/?$/i)?.[1] || '').toLowerCase();
  return /^[a-z0-9_]{1,25}$/.test(channel) && (player || !reservedChannelPaths.has(channel)) ? channel : '';
}
function readChannelExceptions() {
  try {
    const saved = JSON.parse(exceptionStorage?.getItem(exceptionKey) || '[]');
    if (Array.isArray(saved)) return new Set(saved.filter(c => typeof c === 'string' && /^[a-z0-9_]{1,25}$/i.test(c)).map(c => c.toLowerCase()));
  } catch {}
  return new Set();
}
let channelExceptions = readChannelExceptions();
let exceptionRoute = exceptionChannel();
const excludedPage = channelExceptions.has(exceptionRoute);
let exceptionUiRefresh = null, exceptionTransition = false, continuityNavigationHook = null;
function refreshExceptionBoundary() {
  if (exceptionTransition) return;
  const channel = exceptionChannel();
  if (channel === exceptionRoute) return;
  exceptionRoute = channel;
  channelExceptions = readChannelExceptions();
  applyExceptionBoundary();
  continuityNavigationHook?.(channel);
}
function applyExceptionBoundary() {
  const changed = !exceptionTransition && channelExceptions.has(exceptionRoute) !== excludedPage;
  if (changed) exceptionTransition = true;
  exceptionUiRefresh?.();
  if (changed) location.reload();
}
function updateExceptionHeart(button) {
  const excluded = channelExceptions.has(exceptionRoute);
  button.textContent = excluded ? '♥' : '♡';
  button.style.color = excluded ? 'var(--tc-overlay-accent, #9147ff)' : '#a0a0aa';
  button.disabled = !exceptionRoute || !exceptionStorage || exceptionTransition;
  button.style.cursor = button.disabled ? 'default' : 'pointer';
  button.setAttribute('aria-pressed', String(excluded));
  button.title = !exceptionRoute ? 'Open a live channel to set an exception' : !exceptionStorage ? 'Channel exceptions require local storage' : excluded ? 'Enable continuity for ' + exceptionRoute + ' (reloads)' : 'Exclude ' + exceptionRoute + ' (reloads)';
  button.setAttribute('aria-label', button.title);
}
function createExceptionHeart(button) {
  Object.assign(button.style, {width: '24px', height: '24px', padding: '0', fontSize: '18px', lineHeight: '1', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto'});
  updateExceptionHeart(button);
  button.addEventListener('click', () => {
    if (exceptionTransition || !exceptionStorage || !exceptionRoute || exceptionRoute !== exceptionChannel()) return;
    const next = readChannelExceptions();
    if (next.has(exceptionRoute)) next.delete(exceptionRoute); else next.add(exceptionRoute);
    try {
      exceptionStorage.setItem(exceptionKey, JSON.stringify([...next].sort()));
    } catch {
      button.title = 'Could not save the channel exception';
      button.setAttribute('aria-label', button.title);
      return;
    }
    channelExceptions = next;
    applyExceptionBoundary();
  });
  return button;
}
// Observe SPA route changes without polling. Prefer the native navigation
// event, with a history fallback for browsers that do not provide it.
if (window.navigation?.addEventListener) {
  window.navigation.addEventListener('currententrychange', refreshExceptionBoundary);
} else {
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function(...args) {
      const result = Reflect.apply(original, this, args);
      refreshExceptionBoundary();
      return result;
    };
  }
}
window.addEventListener('popstate', refreshExceptionBoundary);
window.addEventListener('hashchange', refreshExceptionBoundary);
window.addEventListener('storage', e => {
  if (e.storageArea !== exceptionStorage || e.key !== exceptionKey && e.key !== null) return;
  exceptionRoute = exceptionChannel();
  channelExceptions = readChannelExceptions();
  applyExceptionBoundary();
});
window.addEventListener('pageshow', e => {
  if (!e.persisted) return;
  exceptionTransition = false;
  exceptionRoute = exceptionChannel();
  channelExceptions = readChannelExceptions();
  applyExceptionBoundary();
});
function startExcludedOverlay() {
  const preferences = createOverlayPreference(exceptionStorage);
  let node = null, layout = null;
  function toggle() {
    if (node) {
      preferences.setVisible(false);
      stopUpdateIndicator();
      exceptionUiRefresh = null;
      node.remove();
      node = layout = null;
      return;
    }
    if (!document.documentElement) return;
    preferences.setVisible(true);
    const a = preferences.appearance;
    const rgb = [1,3,5].map(i => parseInt(a.color.slice(i,i+2),16));
    const lum = rgb.map(v => v / 255 <= .04045 ? v / 255 / 12.92 : ((v / 255 + .055) / 1.055) ** 2.4);
    const light = lum[0] * .2126 + lum[1] * .7152 + lum[2] * .0722 >= .18;
    node = document.createElement('aside');
    Object.assign(node.style, {position:'fixed', top:'80px', right:'16px', zIndex:'2147483647', padding:'11px 10px', border:'1px solid ' + a.borderColor, borderRadius:'8px', font:'12px monospace', boxSizing:'border-box', overflow:'hidden', overflowWrap:'anywhere', display:'flex', flexDirection:'column', backgroundColor:'rgba(' + rgb.join(',') + ',' + a.opacity / 100 + ')', color:light ? '#111114' : '#efeff1', boxShadow:'0 3px 12px rgba(0,0,0,0.18)'});
    node.style.setProperty('--tc-overlay-accent', a.borderColor);
    node.setAttribute('aria-label', 'Twitch Continuity channel exception');
    const header = document.createElement('div'), grip = document.createElement('div'), body = document.createElement('div'), actions = document.createElement('div');
    Object.assign(header.style,{display:'flex',flexWrap:'wrap',alignItems:'flex-start',gap:'5px'});
    Object.assign(grip.style,{flex:'1 1 170px',minWidth:'0',cursor:'grab',touchAction:'none',userSelect:'none',whiteSpace:'pre-wrap'});
    grip.tabIndex = 0;
    grip.title = 'Drag to move overlay, or use arrow keys';
    grip.textContent = 'Twitch Continuity\nChannel excluded';
    Object.assign(body.style,{overflow:'auto',minHeight:'0',flex:'1 1 auto',marginTop:'6px'});
    body.textContent = 'Continuity processing and diagnostics are inactive.';
    Object.assign(actions.style,{display:'flex',gap:'5px',marginLeft:'auto'});
    function button(label) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label;
      Object.assign(b.style,{border:'1px solid rgba(239,239,241,.35)',borderRadius:'5px',background:'#25232c',color:'#efeff1',padding:'3px 5px',font:'inherit',cursor:'pointer',minHeight:'24px',boxSizing:'border-box',display:'inline-flex',alignItems:'center',justifyContent:'center',lineHeight:'1'});
      return b;
    }
    const heart = createExceptionHeart(button('')), reset = button('Reset Position'), min = button('−');
    reset.title = 'Restore default overlay size and position';
    min.style.width = '24px'; min.style.padding = '0';
    actions.append(heart,reset,min);
    header.append(grip,actions);
    node.append(header,body);
    const link = document.createElement('a');
    link.href = 'https://github.com/reikatze/twitch-continuity';
    link.textContent = link.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    Object.assign(link.style,{display:a.showProjectUrl ? 'block' : 'none',marginTop:'8px',color:light ? '#382162' : '#d9c2ff',font:'11px/1.3 system-ui,sans-serif',textAlign:'left',overflowWrap:'anywhere'});
    function corner(side, cursor) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-label','Resize overlay from bottom ' + side + '; use arrow keys');
      Object.assign(b.style,{position:'absolute',bottom:'0',[side]:'0',width:'20px',height:'11px',zIndex:'2',background:'transparent',border:'0',padding:'0',cursor,touchAction:'none'});
      return b;
    }
    const left = corner('left','nesw-resize'), right = corner('right','nwse-resize');
    const updateLink = createUpdateLink(light ? '#382162' : '#d9c2ff');
    updateLink.style.marginTop = a.showProjectUrl ? '3px' : '8px';
    node.append(link,updateLink,left,right);
    document.documentElement.append(node);
    layout = createOverlayLayout(node,body,grip,min,reset,left,right,preferences,() => false,() => {});
    layout.apply();
    startUpdateIndicator(updateLink, () => layout?.apply());
    exceptionUiRefresh = () => updateExceptionHeart(heart);
  }
  window.addEventListener('resize', () => layout?.apply());
  window.addEventListener('keydown', e => {
    if (e.altKey && e.shiftKey && e.code === 'KeyB') {
      e.preventDefault();
      if (!e.repeat) toggle();
    }
  });
  if (preferences.visible) {
    if (document.documentElement) toggle(); else document.addEventListener('DOMContentLoaded', toggle, {once:true});
  }
}
if (excludedPage) {
  startExcludedOverlay();
  return;
}

/* @tc:runtime */
/* @tc:page */ })();
