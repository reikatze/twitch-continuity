function showInitialOverlay() {
  if (overlayPreference.visible && !panel) togglePanel();
}
if (document.documentElement) showInitialOverlay(); else document.addEventListener('DOMContentLoaded', showInitialOverlay, {once: true});
