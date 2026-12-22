function togglePanel() {
  if (panel) {
    overlayPreference.setVisible(false);
    for (const[id, entry]of overlaySections) overlayOpen.set(id, entry.details.open);
    if (catalogDetails) catalogOpen = catalogDetails.open;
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
    background: 'rgba(24,24,27,0.76)',
    color: '#efeff1',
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
    flex: '1 1 auto',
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
    hint.style.color = '#d0cbd6';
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
  const resetButton = logButton('Reset'), minButton = logButton('−');
  resetButton.title = 'Restore default overlay size and position';
  resetButton.setAttribute('aria-label', resetButton.title);
  minButton.setAttribute('aria-controls', body.id);
  for (const b of[resetButton, minButton]) Object.assign(b.style, {flex: '0 0 auto', padding: '3px 5px', minWidth: '23px', lineHeight: '1.15'});
  header.append(resetButton, minButton);
  actions.append(logButton('Export', exportDebugLog), logButton('Mark issue', () => {
    debug('user-marked-issue', videoSnapshot(mainVideo(), currentChannel()));
    logNotice = 'Issue marked';
    refreshOverlayNow();
  }));
  body.append(actions);
  function makeSection(id, title) {
    const details = document.createElement('details');
    details.open = overlayOpen.get(id) === true;
    Object.assign(details.style, {marginTop: '7px', borderTop: '1px solid rgba(239,239,241,0.24)', paddingTop: '6px'});
    const summary = document.createElement('summary'),
      label = document.createElement('span'),
      suffix = document.createElement('span');
    label.textContent = title;
    Object.assign(summary.style, {cursor: 'pointer', userSelect: 'none', fontWeight: 'bold', lineHeight: '1.4'});
    Object.assign(suffix.style, {fontWeight: 'normal', color: '#d0cbd6', fontSize: '11px'});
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
  const resetOptions = logButton('Reset options to defaults', () => {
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
    for (const[name, select]of configSelects) select.value = String(name === 'loggingMode' ? loggingMode : saved[name]);
    reloadButton.disabled = !configurableOptions.pending;
    reloadButton.style.opacity = reloadButton.disabled ? '.55' : '1';
    configNotice.textContent = [message, configurableOptions.pending ? 'Playback changes saved. Reload Twitch to apply.' : 'No playback changes pending.'].filter(Boolean).join(' ');
  }
  function optionDropdown(name, labelText, entries) {
    const label = document.createElement('label');
    label.textContent = labelText + ': ';
    Object.assign(label.style, {
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: '4px',
      marginTop: '6px'
    });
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
    configSelects.set(name, select);
    label.append(select);
    options.append(label);
  }
  const toggleEntries = name => [[true, configurableOptions.defaults[name] ? 'On (default)' : 'On'], [false, configurableOptions.defaults[name] ? 'Off' : 'Off (default)']];
  optionDropdown('minFallbackHeight', 'Minimum fallback resolution', [[0, 'Original quality only'], [144, '144p (default)'], [160, '160p'], [360, '360p'], [480, '480p'], [720, '720p']]);
  optionDropdown('independentBackup', 'Independent backup', toggleEntries('independentBackup'));
  optionDropdown('quietFallback', 'Quiet fallback', toggleEntries('quietFallback'));
  optionDropdown('blockEndpoint', 'Endpoint protection', toggleEntries('blockEndpoint'));
  optionDropdown('strictSegments', 'Strict marked segments', toggleEntries('strictSegments'));
  optionDropdown('autoRecovery', 'Automatic recovery', toggleEntries('autoRecovery'));
  optionDropdown('adaptiveRequestProtection', 'Adaptive request protection', toggleEntries('adaptiveRequestProtection'));
  const optionActions = document.createElement('div');
  Object.assign(optionActions.style, {display: 'flex', gap: '5px', marginTop: '6px', flexWrap: 'wrap'});
  optionDropdown('loggingMode', 'Logging detail', [['minimal', 'Minimal'], ['adaptive', 'Adaptive (default)'], ['verbose', 'Verbose']]);
  optionActions.append(reloadButton, resetOptions);
  options.append(optionActions, configNotice);
  syncOptions();
  const clear = logButton('Clear event log', () => {
    debugLog.clear();
    logNotice = 'Event log cleared (summaries retained)';
    refreshOverlayNow();
  });
  clear.style.marginTop = '6px';
  options.append(clear);
  const footer = document.createElement('div');
  Object.assign(footer.style, {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flex: '0 0 auto',
    marginTop: '3px'
  });
  function resizeGrip(label, title, cursor) {
    const b = logButton(label);
    b.title = title;
    b.setAttribute('aria-label', title + '; use arrow keys');
    Object.assign(b.style, {
      background: 'transparent',
      border: '0',
      padding: '0 2px',
      color: '#c6aedf',
      cursor,
      touchAction: 'none',
      userSelect: 'none',
      lineHeight: '1',
      minWidth: '20px',
      height: '15px'
    });
    return b;
  }
  const leftGrip = resizeGrip('◣', 'Resize overlay from bottom left', 'nesw-resize'), rightGrip = resizeGrip('◢', 'Resize overlay from bottom right', 'nwse-resize');
  footer.append(leftGrip, rightGrip);
  const projectLink = document.createElement('a');
  projectLink.href = 'https://github.com/reikatze/twitch-continuity';
  projectLink.textContent = projectLink.href;
  projectLink.target = '_blank';
  projectLink.rel = 'noopener noreferrer';
  Object.assign(projectLink.style, {
    display: 'block',
    flex: '0 0 auto',
    marginTop: '4px',
    color: '#d9c2ff',
    font: '11px/1.3 system-ui, sans-serif',
    textAlign: 'center',
    textDecoration: 'underline',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere'
  });
  panel.append(footer, projectLink);
  document.documentElement.append(panel);
  panelLayout = createOverlayLayout(panel, body, panelText, footer, minButton, resetButton, leftGrip, rightGrip, overlayPreference, () => [...overlaySections.values()].some(e => e.details.open), refreshOverlayNow);
  overlayWidth();
  refreshOverlayNow();
  overlayWidth();
}
window.addEventListener('resize', () => panelLayout?.apply());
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

