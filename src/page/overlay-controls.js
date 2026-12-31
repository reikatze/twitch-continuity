function togglePanel() {
  if (panel) {
    overlayPreference.setVisible(false);
    stopUpdateIndicator();
    exceptionUiRefresh = null;
    for (const[id, entry]of overlaySections) overlayOpen.set(id, entry.details.open);
    if (catalogDetails) catalogOpen = catalogDetails.open;
    panelLayout?.setWorking?.(false);
    panel.remove();
    overlaySections.clear();
    panel = panelText = panelLayout = catalogDetails = catalogSummary = catalogText = null;
    overlayRefreshPolicy.reset();
    return;
  }
  if (!document.documentElement) return;
  overlayPreference.setVisible(true);
  panel = document.createElement('aside');
  Object.assign(panel.style, {
    position: 'fixed',
    top: '80px',
    right: '16px',
    zIndex: '2147483647',
    padding: '11px 10px',
    border: '1px solid #9147ff',
    borderRadius: '8px',
    font: '12px monospace',
    width: 'min(440px,82vw)',
    boxSizing: 'border-box',
    maxWidth: '86vw',
    maxHeight: '80vh',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    display: 'flex',
    flexDirection: 'column',
    gap: '0',
    pointerEvents: 'auto',
    boxShadow: '0 3px 12px rgba(0,0,0,0.18)'
  });
  panel.setAttribute('aria-label', 'Twitch Continuity diagnostics');
  const overlayNode = panel;
  const ledLayer = document.createElement('div'), projectLink = document.createElement('a'), updateLink = createUpdateLink('var(--tc-overlay-link)');
  ledLayer.setAttribute('aria-hidden', 'true');
  Object.assign(ledLayer.style, {
    position: 'absolute', inset: '0', borderRadius: 'inherit', overflow: 'hidden',
    pointerEvents: 'none', zIndex: '1', display: 'none'
  });
  overlayNode.append(ledLayer);
  let ledsEnabled = true, working = false, ledsRunning = false, ledAnimations = [];
  const leds = [];
  function setWorking(active) {
    working = !!active;
    const next = working && ledsEnabled && !actualDocumentHidden();
    if (next === ledsRunning) return;
    ledsRunning = next;
    for (const animation of ledAnimations) animation.cancel();
    ledAnimations = [];
    ledLayer.style.display = next ? 'block' : 'none';
    if (!next) return;
    const motion = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('offset-path', 'inset(1.5px round 6px)');
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = 4200, count = 4;
    for (let i = 0; i < count; i++) {
      let dot = leds[i];
      if (!dot) {
        dot = document.createElement('span');
        Object.assign(dot.style, {
          position: 'absolute', width: '3px', height: '3px', borderRadius: '50%',
          backgroundColor: 'var(--tc-overlay-led)', pointerEvents: 'none'
        });
        ledLayer.append(dot);
        leds.push(dot);
      }
      const style = dot.style;
      // Motion paths follow the current containing box even after a resize.
      // Older motion-path implementations fall back to stationary corner dots.
      style.offsetPath = motion ? 'inset(1.5px round 6px)' : 'none';
      style.offsetAnchor = 'center';
      style.left = motion ? '0' : i === 0 || i === 3 ? '6px' : 'auto';
      style.right = !motion && (i === 1 || i === 2) ? '6px' : 'auto';
      style.top = motion ? '0' : i < 2 ? '1px' : 'auto';
      style.bottom = !motion && i >= 2 ? '1px' : 'auto';
      style.offsetDistance = (i * 100 / count) + '%';
      if (motion && !reduced && typeof dot.animate === 'function') {
        try {
          ledAnimations.push(dot.animate([{offsetDistance: '0%'}, {offsetDistance: '100%'}], {
            duration, iterations: Infinity, easing: 'linear', delay: -i * duration / count
          }));
        } catch {}
      }
    }
  }
  function applyAppearance({color, opacity, borderColor, showProjectUrl, workingLeds}) {
    const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const linear = rgb.map(value => {
      const c = value / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    const luminance = linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
    const light = luminance >= .18, midTone = luminance >= .10 && luminance <= .32;
    const foreground = midTone ? (light ? '#000000' : '#ffffff') : light ? '#111114' : '#efeff1';
    const style = overlayNode.style;
    style.backgroundColor = 'rgba(' + rgb.join(',') + ',' + opacity / 100 + ')';
    style.color = foreground;
    style.borderColor = borderColor;
    style.setProperty('--tc-overlay-accent', borderColor);
    const borderRgb = [1, 3, 5].map(i => parseInt(borderColor.slice(i, i + 2), 16));
    style.setProperty('--tc-overlay-led', 'rgb(' + borderRgb.map(value => Math.round(value + (255 - value) * .25)).join(',') + ')');
    style.setProperty('--tc-overlay-muted', midTone ? foreground : light ? '#292631' : '#d0cbd6');
    style.setProperty('--tc-overlay-divider', light ? 'rgba(17,17,20,.26)' : 'rgba(239,239,241,.24)');
    style.setProperty('--tc-overlay-link', midTone ? foreground : light ? '#382162' : '#d9c2ff');
    const linkDisplay = showProjectUrl ? 'block' : 'none';
    if (projectLink.style.display !== linkDisplay) {
      projectLink.style.display = linkDisplay;
      updateLink.style.marginTop = showProjectUrl ? '3px' : '8px';
      overlayWidth();
    }
    ledsEnabled = workingLeds;
    setWorking(working);
  }
  function makeText(margin) {
    const pre = document.createElement('pre');
    Object.assign(pre.style, {
      margin,
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      font: 'inherit',
      lineHeight: '1.35'
    });
    return pre;
  }
  const header = document.createElement('div'), body = document.createElement('div');
  body.id = 'twitch-continuity-overlay-body';
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'flex-start',
    flexWrap: 'wrap',
    gap: '5px',
    flex: '0 0 auto',
    minWidth: '0'
  });
  Object.assign(body.style, {overflow: 'auto', minHeight: '0', flex: '1 1 auto', overscrollBehavior: 'contain'});
  panelText = makeText('0');
  panelText.tabIndex = 0;
  panelText.title = 'Drag to move overlay, or use arrow keys';
  panelText.setAttribute('aria-label', 'Twitch Continuity diagnostics; drag to move or use arrow keys');
  Object.assign(panelText.style, {
    flex: '1 1 170px',
    minWidth: '0',
    cursor: 'grab',
    touchAction: 'none',
    userSelect: 'none'
  });
  header.append(panelText);
  panel.append(header, body);
  if (overlayPreference.hint) {
    const hint = makeText('6px 0 0');
    hint.textContent = 'ALT + SHIFT + B — hide overlay';
    hint.style.color = 'var(--tc-overlay-muted)';
    body.append(hint);
  }
  const actions = document.createElement('div');
  Object.assign(actions.style, {display: 'flex', gap: '5px', marginTop: '6px', flexWrap: 'wrap'});
  function logButton(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    Object.assign(b.style, {
      border: '1px solid rgba(239,239,241,.35)',
      borderRadius: '5px',
      background: '#25232c',
      color: '#efeff1',
      padding: '3px 6px',
      font: 'inherit',
      cursor: 'pointer'
    });
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  const resetButton = logButton('Reset Position'), minButton = logButton('−');
  resetButton.title = 'Restore default overlay size and position';
  resetButton.setAttribute('aria-label', resetButton.title);
  minButton.setAttribute('aria-controls', body.id);
  for (const b of[resetButton, minButton]) Object.assign(b.style, {
    flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    padding: '3px 5px', minHeight: '24px', boxSizing: 'border-box', lineHeight: '1', textAlign: 'center'
  });
  Object.assign(minButton.style, {width: '24px', height: '24px', padding: '0', fontSize: '14px'});
  const headerActions = document.createElement('div');
  Object.assign(headerActions.style, {display: 'flex', gap: '5px', flex: '0 0 auto', marginLeft: 'auto'});
  const exceptionHeart = createExceptionHeart(logButton(''));
  exceptionUiRefresh = () => updateExceptionHeart(exceptionHeart);
  headerActions.append(exceptionHeart, resetButton, minButton);
  header.append(headerActions);
  actions.append(logButton('Export', exportDebugLog), logButton('Mark issue', () => {
    debug('user-marked-issue', videoSnapshot(mainVideo(), currentChannel()));
    logNotice = 'Issue marked';
    refreshOverlayNow();
  }), logButton('Clear event log', () => {
    debugLog.clear();
    logNotice = '';
    refreshOverlayNow();
  }));
  body.append(actions);
  function makeSection(id, title) {
    const details = document.createElement('details');
    details.open = overlayOpen.get(id) === true;
    Object.assign(details.style, {marginTop: '7px', borderTop: '1px solid var(--tc-overlay-divider)', paddingTop: '6px'});
    const summary = document.createElement('summary'),
      label = document.createElement('span'),
      suffix = document.createElement('span');
    label.textContent = title;
    Object.assign(summary.style, {cursor: 'pointer', userSelect: 'none', fontWeight: 'bold', lineHeight: '1.4'});
    Object.assign(suffix.style, {fontWeight: 'normal', color: 'var(--tc-overlay-muted)', fontSize: '11px'});
    summary.append(label, suffix);
    const sectionBody = makeText('6px 0 0');
    details.append(summary, sectionBody);
    overlaySections.set(id, {details, body: sectionBody, suffix});
    details.addEventListener('toggle', () => {
      if (overlaySections.get(id)?.details !== details) return;
      overlayOpen.set(id, details.open);
      const entry = overlaySections.get(id);
      if (entry) {
        entry.lastRenderedAt = -Infinity;
        entry.signature = null;
      }
      overlayWidth();
      refreshOverlayNow();
    });
    body.append(details);
    return details;
  }
  makeSection('playing', 'Currently playing');
  makeSection('continuity', 'Continuity information');
  const codecSection = makeSection('codecs', 'Codec information');
  catalogDetails = document.createElement('details');
  catalogDetails.open = catalogOpen;
  const createdCatalogDetails = catalogDetails;
  catalogDetails.addEventListener('toggle', () => {
    if (catalogDetails === createdCatalogDetails) refreshOverlayNow();
  });
  Object.assign(catalogDetails.style, {marginTop: '7px', paddingTop: '2px', paddingLeft: '8px'});
  catalogSummary = document.createElement('summary');
  catalogSummary.textContent = 'Backup codec catalog';
  Object.assign(catalogSummary.style, {cursor: 'pointer', fontWeight: 'bold', userSelect: 'none'});
  catalogText = makeText('6px 0 0');
  catalogText.textContent = 'Waiting for backup masters';
  catalogDetails.append(catalogSummary, catalogText);
  codecSection.append(catalogDetails);
  makeSection('priority', 'Search priority');
  makeSection('performance', 'Performance counters');
  const options = makeSection('options', 'Configurable options');
  const configSelects = new Map();
  const configNotice = makeText('6px 0 0');
  configNotice.setAttribute('role', 'status');
  const reloadButton = logButton('Apply & reload', () => {
    if (configurableOptions.pending) window.location.reload();
  });
  const resetOptions = logButton('Reset playback & logging', () => {
    if (!configurableOptions.reset()) {
      syncOptions('Could not save defaults. Check site storage permissions.');
      return;
    }
    changeLogging(configurableOptions.saved.loggingMode);
    syncOptions('Defaults restored.');
  });
  function changeLogging(value) {
    if (loggingMode === value) return;
    loggingMode = value;
    engineLogState.mode = value;
    logSamples.clear();
    if (typeof publishLoggingMode === 'function') publishLoggingMode();
    debug('logging-mode', {kind: loggingMode});
    refreshOverlayNow();
  }
  function syncOptions(message = '') {
    const saved = configurableOptions.saved;
    for (const[name, {select, caption, labelText, entries}]of configSelects) {
      select.value = String(name === 'loggingMode' ? loggingMode : saved[name]);
      const active = configurableOptions.active[name];
      const pending = name !== 'loggingMode' && saved[name] !== active;
      const activeLabel = entries.find(([value]) => value === active)?.[1]?.replace(' (default)', '');
      caption.textContent = labelText + (pending ? ' (active: ' + activeLabel + ')' : '') + ':';
    }
    reloadButton.disabled = !configurableOptions.pending;
    reloadButton.style.opacity = reloadButton.disabled ? '.55' : '1';
    configNotice.textContent = [message, configurableOptions.pending ? 'Playback changes saved. Reload Twitch to apply.' : 'No playback changes pending.'].filter(Boolean).join(' ');
  }
  function optionRow(labelText) {
    const label = document.createElement('label'), caption = document.createElement('span');
    caption.textContent = labelText + ':';
    Object.assign(label.style, {
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: '4px',
      marginTop: '6px'
    });
    label.append(caption);
    options.append(label);
    return{label, caption};
  }
  function optionDropdown(name, labelText, entries) {
    const {label, caption} = optionRow(labelText);
    const select = document.createElement('select');
    Object.assign(select.style, {
      background: '#25232c',
      color: '#efeff1',
      font: 'inherit',
      border: '1px solid #777',
      borderRadius: '4px',
      maxWidth: '100%',
      padding: '3px'
    });
    for (const[value, text]of entries) {
      const opt = document.createElement('option');
      opt.value = String(value);
      opt.textContent = text;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      const item = entries.find(([value]) => String(value) === select.value);
      if (!item) {
        syncOptions();
        return;
      }
      const saved = configurableOptions.set(name, item[0]);
      if (name === 'loggingMode') changeLogging(item[0]);
      syncOptions(saved ? '' : name === 'loggingMode' ? 'Logging changed for this page only; storage unavailable.' : 'Could not save setting. Check site storage permissions.');
    });
    configSelects.set(name, {select, caption, labelText, entries});
    label.append(select);
  }
  const toggleEntries = name => [[true, configurableOptions.defaults[name] ? 'On (default)' : 'On'], [false, configurableOptions.defaults[name] ? 'Off' : 'Off (default)']];
  optionDropdown('minFallbackHeight', 'Minimum fallback resolution', [[0, 'Original quality only'], [144, '144p (default)'], [160, '160p'], [360, '360p'], [480, '480p'], [720, '720p']]);
  optionDropdown('independentBackup', 'Independent backup', toggleEntries('independentBackup'));
  optionDropdown('persistentReserveSessions', 'Persistent reserve sessions', toggleEntries('persistentReserveSessions'));
  optionDropdown('reserveSessionCount', 'Reserve sessions', [[1, 'One'], [2, 'Two (default)']]);
  optionDropdown('reserveRefreshSeconds', 'Reserve refresh interval', [[30, '30 seconds (default)'], [60, '60 seconds']]);
  optionDropdown('quietFallback', 'Quiet fallback', toggleEntries('quietFallback'));
  optionDropdown('blockEndpoint', 'Endpoint protection', toggleEntries('blockEndpoint'));
  optionDropdown('strictSegments', 'Strict marked segments', toggleEntries('strictSegments'));
  optionDropdown('autoRecovery', 'Automatic recovery', toggleEntries('autoRecovery'));
  optionDropdown('foregroundEmulation', 'Foreground emulation', toggleEntries('foregroundEmulation'));
  optionDropdown('adaptiveRequestProtection', 'Adaptive request protection', toggleEntries('adaptiveRequestProtection'));
  const optionActions = document.createElement('div');
  Object.assign(optionActions.style, {display: 'flex', gap: '5px', marginTop: '6px', flexWrap: 'wrap'});
  optionDropdown('loggingMode', 'Logging detail', [['minimal', 'Minimal'], ['adaptive', 'Adaptive (default)'], ['verbose', 'Verbose']]);
  optionActions.append(reloadButton, resetOptions);
  options.append(optionActions, configNotice);
  syncOptions();
  const appearanceHeading = document.createElement('div');
  appearanceHeading.textContent = 'Overlay appearance';
  Object.assign(appearanceHeading.style, {fontWeight: 'bold', marginTop: '10px'});
  options.append(appearanceHeading);
  function appearanceColor(label) {
    const input = document.createElement('input');
    input.type = 'color';
    Object.assign(input.style, {
      width: '42px', height: '24px', padding: '2px', boxSizing: 'border-box', cursor: 'pointer',
      background: '#25232c', border: '1px solid #777', borderRadius: '4px'
    });
    optionRow(label).label.append(input);
    return input;
  }
  const colorInput = appearanceColor('Background color'), borderInput = appearanceColor('Border color');
  const opacityInput = document.createElement('input'), opacityValue = document.createElement('span');
  opacityInput.type = 'range';
  opacityInput.min = '0';
  opacityInput.max = '100';
  opacityInput.step = '1';
  Object.assign(opacityInput.style, {width: '115px', minWidth: '40px', maxWidth: '100%', margin: '0', accentColor: 'var(--tc-overlay-accent)', cursor: 'pointer'});
  Object.assign(opacityValue.style, {minWidth: '4ch', textAlign: 'right', fontVariantNumeric: 'tabular-nums'});
  opacityValue.setAttribute('aria-hidden', 'true');
  const opacityControls = document.createElement('span');
  Object.assign(opacityControls.style, {display: 'inline-flex', alignItems: 'center', gap: '5px', maxWidth: '100%'});
  opacityControls.append(opacityInput, opacityValue);
  optionRow('Background opacity').label.append(opacityControls);
  function appearanceToggle(label) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    Object.assign(input.style, {margin: '0', width: '16px', height: '16px', accentColor: 'var(--tc-overlay-accent)', cursor: 'pointer'});
    optionRow(label).label.append(input);
    return input;
  }
  const urlInput = appearanceToggle('Show project URL'), ledsInput = appearanceToggle('Working LEDs');
  const appearanceNotice = makeText('4px 0 0');
  appearanceNotice.setAttribute('role', 'status');
  function displayOpacity() {
    opacityValue.textContent = opacityInput.value + '%';
    opacityInput.setAttribute('aria-valuetext', opacityValue.textContent);
  }
  function syncAppearance() {
    const appearance = overlayPreference.appearance;
    colorInput.value = appearance.color;
    opacityInput.value = String(appearance.opacity);
    borderInput.value = appearance.borderColor;
    urlInput.checked = appearance.showProjectUrl;
    ledsInput.checked = appearance.workingLeds;
    displayOpacity();
    applyAppearance(appearance);
  }
  function previewAppearance() {
    const appearance = {
      color: colorInput.value, opacity: Number(opacityInput.value), borderColor: borderInput.value,
      showProjectUrl: urlInput.checked, workingLeds: ledsInput.checked
    };
    displayOpacity();
    applyAppearance(appearance);
    return appearance;
  }
  function commitAppearance() {
    const saved = overlayPreference.setAppearance(previewAppearance());
    appearanceNotice.textContent = saved ? '' : 'Appearance changed for this page only; site storage unavailable.';
  }
  for (const input of[colorInput, borderInput, opacityInput]) {
    input.addEventListener('input', previewAppearance);
    input.addEventListener('change', commitAppearance);
  }
  for (const input of[urlInput, ledsInput]) input.addEventListener('change', commitAppearance);
  const resetAppearanceButton = logButton('Reset appearance', () => {
    const saved = overlayPreference.resetAppearance();
    syncAppearance();
    appearanceNotice.textContent = saved ? 'Appearance defaults restored.' : 'Appearance reset for this page only; site storage unavailable.';
  });
  resetAppearanceButton.style.marginTop = '6px';
  options.append(resetAppearanceButton, appearanceNotice);
  function resizeGrip(side, title, cursor) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title + '; use arrow keys');
    Object.assign(b.style, {
      position: 'absolute', bottom: '0', [side]: '0',
      width: '20px', height: '11px', zIndex: '2', boxSizing: 'border-box',
      appearance: 'none', background: 'transparent', border: '0', padding: '0',
      outlineOffset: '-2px', cursor, touchAction: 'none', userSelect: 'none'
    });
    return b;
  }
  const leftGrip = resizeGrip('left', 'Resize overlay from bottom left', 'nesw-resize'), rightGrip = resizeGrip('right', 'Resize overlay from bottom right', 'nwse-resize');
  projectLink.href = 'https://github.com/reikatze/twitch-continuity';
  projectLink.textContent = projectLink.href;
  projectLink.target = '_blank';
  projectLink.rel = 'noopener noreferrer';
  Object.assign(projectLink.style, {
    display: 'block',
    flex: '0 0 auto',
    marginTop: '8px',
    minWidth: '0',
    color: 'var(--tc-overlay-link)',
    font: '11px/1.3 system-ui, sans-serif',
    textAlign: 'left',
    textDecoration: 'underline',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere'
  });
  panel.append(projectLink, updateLink, leftGrip, rightGrip);
  syncAppearance();
  document.documentElement.append(panel);
  panelLayout = createOverlayLayout(panel, body, panelText, minButton, resetButton, leftGrip, rightGrip, overlayPreference, () => [...overlaySections.values()].some(e => e.details.open), refreshOverlayNow);
  panelLayout.setWorking = setWorking;
  startUpdateIndicator(updateLink, overlayWidth);
  overlayWidth();
  refreshOverlayNow();
  overlayWidth();
}
window.addEventListener('resize', () => panelLayout?.apply());
onActualVisibilityChange(() => {
  if (actualDocumentHidden()) panelLayout?.setWorking?.(false);
});
window.addEventListener('keydown', e => {
  if (e.altKey && e.shiftKey && e.code === 'KeyL') {
    e.preventDefault();
    exportDebugLog();
    return;
  }
  if (e.altKey && e.shiftKey && e.code === 'KeyU') {
    e.preventDefault();
    if (e.isTrusted !== true) return;
    manualRestore(true);
    refreshOverlayNow();
    return;
  }
  if (e.altKey && e.shiftKey && e.code === 'KeyB') {
    e.preventDefault();
    if (!e.repeat) togglePanel();
  }
});

