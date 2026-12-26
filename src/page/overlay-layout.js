function createOverlayPreference(storage) {
  const key = 'twitch-continuity-overlay-v1';
  const pair = (v, a, b, min) => v && Number.isFinite(v[a]) && Number.isFinite(v[b]) && v[a] >= min && v[b] >= min && v[a] <= 100000 && v[b] <= 100000 ? {[a]: Math.round(v[a]), [b]: Math.round(v[b])} : null;
  const layout = v => ({
    position: pair(v?.position, 'x', 'y', 0),
    size: pair(v?.size, 'width', 'height', 1),
    minimized: v?.minimized === true
  });
  const defaults = Object.freeze({color: '#18181b', opacity: 76, borderColor: '#9147ff', showProjectUrl: true, workingLeds: true});
  const validColor = (v, fallback) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback;
  const appearance = v => ({
    color: validColor(v?.color, defaults.color),
    opacity: Number.isFinite(v?.opacity) && v.opacity >= 0 && v.opacity <= 100 ? Math.round(v.opacity) : defaults.opacity,
    borderColor: validColor(v?.borderColor, defaults.borderColor),
    showProjectUrl: typeof v?.showProjectUrl === 'boolean' ? v.showProjectUrl : defaults.showProjectUrl,
    workingLeds: typeof v?.workingLeds === 'boolean' ? v.workingLeds : defaults.workingLeds
  });
  let value = {visible: true, hint: true, ...layout(null), appearance: appearance(null)};
  try {
    const saved = JSON.parse(storage?.getItem(key) || 'null');
    if (saved && typeof saved.visible === 'boolean' && typeof saved.hint === 'boolean') value = {visible: saved.visible, hint: saved.hint, ...layout(saved), appearance: appearance(saved.appearance)};
  } catch {}
  function save() {
    try {
      if (!storage || typeof storage.setItem !== 'function') return false;
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }
  return{
    get visible() {
      return value.visible;
    },
    get hint() {
      return value.hint;
    },
    get minimized() {
      return value.minimized;
    },
    get layout() {
      return layout(value);
    },
    get appearance() {
      return appearance(value.appearance);
    },
    setAppearance(next) {
      value = {...value, appearance: appearance({...value.appearance, ...next})};
      return save();
    },
    resetAppearance() {
      value = {...value, appearance: appearance(null)};
      return save();
    },
    setVisible(visible) {
      value = {...value, visible: !!visible, hint: value.hint && !!visible};
      save();
    },
    setLayout(next) {
      value = {...value, ...layout({...value, ...next})};
      save();
    },
    resetLayout() {
      value = {...value, ...layout(null)};
      save();
    }
  };
}
let overlayStorage = null;
try {
  overlayStorage = window.localStorage;
} catch {}
const overlayPreference = createOverlayPreference(overlayStorage);

function createOverlayLayout(node, body, grip, minButton, resetButton, leftGrip, rightGrip, preference, expanded, refresh) {
  const margin = 8, clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const view = () => ({
    width: Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1280),
    height: Math.max(1, window.innerHeight || document.documentElement.clientHeight || 720)
  });
  function limits(v) {
    const maxW = Math.max(1, v.width - 2 * margin), maxH = Math.max(1, v.height - 2 * margin);
    return{maxW, maxH, minW: Math.min(240, maxW), minH: Math.min(144, maxH)};
  }
  function sizeFor(layout, v) {
    const lim = limits(v), open = !layout.minimized && expanded(), automatic = open ? 540 : 440;
    const width = layout.size && !layout.minimized ? clamp(layout.size.width, lim.minW, lim.maxW) : Math.min(automatic, v.width * (open ? .86 : .82), lim.maxW);
    const height = layout.size && !layout.minimized ? clamp(layout.size.height, lim.minH, lim.maxH) : null;
    return{
      width: Math.max(1, Math.round(width)),
      height,
      cap: Math.max(1, Math.min(lim.maxH, height ?? Math.floor(v.height * .80)))
    };
  }
  function bounds(fallback) {
    const r = node.getBoundingClientRect?.();
    return r && r.width > 0 && r.height > 0 ? {x: r.left, y: r.top, width: r.width, height: r.height} : fallback;
  }
  function position(x, y, w, h, v) {
    return{
      x: Math.round(clamp(x, Math.min(margin, v.width - 1), Math.max(Math.min(margin, v.width - 1), v.width - w - margin))),
      y: Math.round(clamp(y, Math.min(margin, v.height - 1), Math.max(Math.min(margin, v.height - 1), v.height - h - margin)))
    };
  }
  let gesture = null, placed = null;
  function place(x, y) {
    node.style.left = x + 'px';
    node.style.top = y + 'px';
    node.style.right = 'auto';
  }
  function apply() {
    const layout = preference.layout, v = view(), size = sizeFor(layout, v);
    body.style.display = layout.minimized ? 'none' : 'block';
    leftGrip.style.display = rightGrip.style.display = layout.minimized ? 'none' : 'block';
    minButton.textContent = layout.minimized ? '+' : '−';
    minButton.title = layout.minimized ? 'Restore overlay' : 'Minimize overlay';
    minButton.setAttribute('aria-label', minButton.title);
    minButton.setAttribute('aria-expanded', String(!layout.minimized));
    node.style.width = size.width + 'px';
    node.style.height = size.height === null ? 'auto' : size.height + 'px';
    node.style.maxHeight = size.cap + 'px';
    node.style.maxWidth = Math.max(1, v.width - 2 * margin) + 'px';
    const rect = bounds({x: 0, y: 0, width: size.width, height: size.height ?? Math.min(220, size.cap)});
    const desired = layout.position || {x: v.width - 16 - rect.width, y: 80};
    const fitted = position(desired.x, desired.y, rect.width, rect.height, v);
    place(fitted.x, fitted.y);
    node.style.maxHeight = Math.max(1, Math.min(size.cap, v.height - fitted.y - margin)) + 'px';
    placed = {...fitted, width: rect.width, height: rect.height};
    return placed;
  }
  function preview(kind, rect, dx, dy, v) {
    if (kind === 'move') {
      const p = position(rect.x + dx, rect.y + dy, rect.width, rect.height, v);
      place(p.x, p.y);
      return{position: p};
    }
    const l = limits(v),
      width = Math.round(clamp(rect.width + (kind === 'left' ? -dx : dx), l.minW, l.maxW)),
      height = Math.round(clamp(rect.height + dy, l.minH, l.maxH));
    const p = position(kind === 'left' ? rect.x + rect.width - width : rect.x, rect.y, width, height, v);
    node.style.width = width + 'px';
    node.style.height = height + 'px';
    node.style.maxHeight = l.maxH + 'px';
    place(p.x, p.y);
    return{position: p, size: {width, height}};
  }
  function currentRect() {
    return bounds(placed || apply());
  }
  function bind(handle, kind) {
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.isPrimary === false || gesture || kind !== 'move' && preference.minimized) return;
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture?.(e.pointerId);
      gesture = {
        id: e.pointerId,
        kind,
        rect: currentRect(),
        x: e.clientX,
        y: e.clientY,
        next: null
      };
      handle.style.cursor = kind === 'move' ? 'grabbing' : kind === 'left' ? 'nesw-resize' : 'nwse-resize';
    });
    handle.addEventListener('pointermove', e => {
      const g = gesture;
      if (!g || g.id !== e.pointerId || g.kind !== kind) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.next && !dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      g.next = preview(kind, g.rect, dx, dy, view());
    });
    const finish = (e, commit) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId || g.kind !== kind) return;
      gesture = null;
      handle.style.cursor = kind === 'move' ? 'grab' : kind === 'left' ? 'nesw-resize' : 'nwse-resize';
      if (commit && g.next) preference.setLayout(g.next);
      apply();
    };
    handle.addEventListener('pointerup', e => finish(e, true));
    handle.addEventListener('pointercancel', e => finish(e, false));
    handle.addEventListener('lostpointercapture', e => finish(e, false));
    handle.addEventListener('keydown', e => {
      const d = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[e.key];
      if (!d || e.altKey || e.ctrlKey || e.metaKey || kind !== 'move' && preference.minimized) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 40 : 12, rect = currentRect();
      preference.setLayout(preview(kind, rect, d[0] * step, d[1] * step, view()));
      apply();
    });
  }
  bind(grip, 'move');
  bind(leftGrip, 'left');
  bind(rightGrip, 'right');
  minButton.addEventListener('click', () => {
    gesture = null;
    preference.setLayout({minimized: !preference.minimized});
    apply();
    refresh();
  });
  resetButton.addEventListener('click', () => {
    gesture = null;
    preference.resetLayout();
    apply();
    refresh();
  });
  return{apply};
}

function overlayWidth() {
  panelLayout?.apply();
}

