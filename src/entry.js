/* @tc:metadata */
(function() {
'use strict';

// An excluded page never initializes the runtime. Only preference and navigation
// controls remain, so a mode transition uses a fresh document.
const exceptionKey = 'twitch-continuity-channel-exceptions-v1';
const reservedChannelPaths = new Set(['directory','downloads','settings','subscriptions','inventory','drops','wallet','videos','search','following','creatorcamp','products','turbo','prime','store','jobs','login','signup','activate','friends','messages','moderator','dashboard','collections','clips','team','p','popout','embed','squad','u','security','communities','broadcast']);
let exceptionStorage = null;
try { exceptionStorage = window.localStorage; } catch {}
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
    Object.assign(link.style,{display:a.showProjectUrl ? 'block' : 'none',marginTop:'4px',color:light ? '#382162' : '#d9c2ff',font:'11px/1.3 system-ui,sans-serif',textAlign:'left',overflowWrap:'anywhere'});
    function corner(side, cursor) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-label','Resize overlay from bottom ' + side + '; use arrow keys');
      Object.assign(b.style,{position:'absolute',bottom:'0',[side]:'0',width:'20px',height:'11px',zIndex:'2',background:'transparent',border:'0',padding:'0',cursor,touchAction:'none'});
      return b;
    }
    const left = corner('left','nesw-resize'), right = corner('right','nwse-resize');
    node.append(link,left,right);
    document.documentElement.append(node);
    layout = createOverlayLayout(node,body,grip,min,reset,left,right,preferences,() => false,() => {});
    layout.apply();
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
