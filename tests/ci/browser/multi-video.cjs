'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const {Script} = require('node:vm');
const {compile} = require('../../../tools/build-userscript.cjs');

// Compile the selected source before probing it. On a source-only main commit
// the published root file may legitimately still contain the prior version.
function instrumentCandidate(root = path.resolve(__dirname, '../../..')) {
  const candidate = compile(root).output;
  const end = /\}\)\(\);\s*$/;
  assert(end.test(candidate), 'Expected the outer userscript wrapper');
  const instrumented = candidate.replace(end, `
Object.defineProperty(window, '__tcSmokeChooseVideo', {
  value: (channel, force = true) => mainVideo(force, channel)?.id ?? null
});
})();
`);
  // Only the temporary browser fixture gets a test entry point. The compiled
  // distribution on disk is never rewritten and the production logic is intact.
  new Script(instrumented);
  return instrumented;
}

async function testMultiVideo(context, url, name) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.addInitScript({content: instrumentCandidate()});
    await page.goto(url + '/multi-video');
    await page.waitForFunction(() => typeof window.__tcSmokeChooseVideo === 'function');
    const result = await page.evaluate(() => {
      const choose = window.__tcSmokeChooseVideo;
      const root = document.createElement('main');
      root.id = 'root';
      document.body.append(root);
      const addVideo = (id, width, height, {container = false, hidden = false, source} = {}) => {
        const host = document.createElement('div');
        if (container) host.setAttribute('data-a-target', 'video-player');
        const video = document.createElement('video');
        video.id = id;
        video.preload = 'none';
        video.style.cssText = 'display:' + (hidden ? 'none' : 'block') + ';width:' + width + 'px;height:' + height + 'px';
        if (source) video.src = source;
        host.append(video);
        root.append(host);
        return video;
      };

      const native = addVideo('native', 500, 280, {container: true});
      const larger = addVideo('larger-unscoped', 900, 500);
      const foreign = addVideo('foreign', 1000, 560, {container: true, source: 'https://video.ttvnw.net.example.invalid/clip.mp4'});
      const hidden = addVideo('hidden', 1200, 700, {container: true, hidden: true});
      const dimensions = [
        [native.clientWidth, native.clientHeight],
        [larger.clientWidth, larger.clientHeight],
        [hidden.clientWidth, hidden.clientHeight]
      ];
      const selected = {};
      selected.preferContainer = choose('fixture-container');

      // A field match is weaker evidence than a verified controller binding.
      // Use real DOM ancestry with a representative controller on a synthetic
      // fiber, exercising the actual bounded locator rather than mocking it.
      const smaller = addVideo('smaller-bound', 320, 180, {container: true});
      let setters = 0, bindingReads = 0;
      const controller = {
        videoElement: smaller,
        setQuality() {setters++;},
        getQuality() {return {name: '720p', height: 720};},
        getQualities() {return [{name: '720p', height: 720}];}
      };
      Object.defineProperty(smaller, '__reactFiber$tcSmoke', {
        configurable: true, enumerable: true, value: {stateNode: controller, return: null}
      });
      selected.fieldOnly = choose('fixture-field');
      controller.getHTMLVideoElement = () => {bindingReads++; return smaller;};
      selected.verified = choose('fixture-binding');
      const initialReads = bindingReads;
      selected.cached = choose('fixture-binding', false);
      const cachedReads = bindingReads;
      smaller.remove();
      selected.detached = choose('fixture-binding', false);

      // Browser engines differ in support for the presentation API. Stub only
      // its selected-element property so both exercise the same DOM decision.
      let pip = foreign;
      const ownPiP = Object.getOwnPropertyDescriptor(document, 'pictureInPictureElement');
      Object.defineProperty(document, 'pictureInPictureElement', {configurable: true, get: () => pip});
      try {
        selected.foreignPip = choose('fixture-pip');
        pip = larger;
        selected.nativePip = choose('fixture-pip');
        larger.remove();
        selected.detachedPip = choose('fixture-pip');
        pip = null;
      } finally {
        if (ownPiP) Object.defineProperty(document, 'pictureInPictureElement', ownPiP);
        else delete document.pictureInPictureElement;
      }

      // With no valid player container, retain the visible-area fallback.
      native.remove();
      const plainSmall = addVideo('plain-small', 200, 100);
      const plainLarge = addVideo('plain-large', 700, 390);
      selected.areaFallback = choose('fixture-fallback');
      plainLarge.style.display = 'none';
      selected.hiddenFallback = choose('fixture-fallback-hidden');
      root.remove();
      selected.noVideo = choose('fixture-empty');
      return {selected, dimensions, initialReads, cachedReads, setters};
    });

    assert.deepEqual(result.dimensions, [[500, 280], [900, 500], [0, 0]], 'Fixture must use real, measurable DOM geometry');
    assert.deepEqual(result.selected, {
      preferContainer: 'native',
      fieldOnly: 'native',
      verified: 'smaller-bound',
      cached: 'smaller-bound',
      detached: 'native',
      foreignPip: 'native',
      nativePip: 'larger-unscoped',
      detachedPip: 'native',
      areaFallback: 'plain-large',
      hiddenFallback: 'plain-small',
      noVideo: null
    });
    assert(result.initialReads > 0, 'Verified controller must actually be inspected');
    assert.equal(result.cachedReads, result.initialReads, 'A stable cached selection must not re-scan controllers');
    assert.equal(result.setters, 0, 'Primary video identification must be read-only');
    assert.deepEqual(errors, [], 'Uncaught browser JavaScript errors on multi-video fixture');
    console.log('PASS: ' + name + ' primary video selection with real DOM geometry, verified controller binding, cache invalidation and simulated PiP');
  } finally {
    await page.close();
  }
}

module.exports = {instrumentCandidate, testMultiVideo};
