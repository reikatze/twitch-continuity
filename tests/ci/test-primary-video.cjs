'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');

// Use the actual player selection and bounded controller locator together.
// Geometry, ancestry and PiP are supplied by a deterministic DOM-shaped fixture;
// no browser layout engine, media decoding or network requests are involved.
test('primary video selection integrates verified controller binding, cache invalidation and PiP', () => {
  const host = {};
  const videos = [];
  const document = {
    pictureInPictureElement: null,
    querySelector(selector) {
      assert.equal(selector, '#root');
      return host;
    },
    querySelectorAll(selector) {
      assert.equal(selector, 'video');
      return videos.filter(video => video.isConnected);
    }
  };

  function addVideo(id, width, height, {container = false, hidden = false, source = ''} = {}) {
    const parent = {parentElement: host};
    const video = {
      id,
      tagName: 'VIDEO',
      isConnected: true,
      hidden,
      currentSrc: source,
      parentElement: parent,
      get clientWidth() { return this.hidden ? 0 : width; },
      get clientHeight() { return this.hidden ? 0 : height; },
      closest(selector) {
        assert.equal(selector, '[data-a-target="video-player"],[data-test-selector="video-player"],.video-player');
        return container ? parent : null;
      },
      remove() { this.isConnected = false; }
    };
    videos.push(video);
    return video;
  }

  const performanceTotals = {videoScans: 0, videoCacheHits: 0, videoLayoutChecksAvoided: 0};
  const env = {
    document, window: {addEventListener() {}}, URL,
    performance: {now: () => 0},
    routeState: {current: null}, returningChannel: '', playbackState: new Map(),
    performanceTotals
  };
  const source = ['player-state.js', 'quality-controller.js']
    .map(file => fs.readFileSync(path.join(root, 'src/page', file), 'utf8'))
    .join('\n');
  const {mainVideo} = vm.runInNewContext(source + '\n({mainVideo})', env);
  const choose = (channel, force = true) => mainVideo(force, channel)?.id ?? null;

  const native = addVideo('native', 500, 280, {container: true});
  const larger = addVideo('larger-unscoped', 900, 500);
  const foreign = addVideo('foreign', 1000, 560, {
    container: true, source: 'https://video.ttvnw.net.example.invalid/clip.mp4'
  });
  addVideo('hidden', 1200, 700, {container: true, hidden: true});
  assert.equal(choose('fixture-container'), 'native');

  const smaller = addVideo('smaller-bound', 320, 180, {container: true});
  let setters = 0, bindingReads = 0;
  const controller = {
    videoElement: smaller,
    setQuality() { setters++; },
    getQuality() { return {name: '720p', height: 720}; },
    getQualities() { return [{name: '720p', height: 720}]; }
  };
  Object.defineProperty(smaller, '__reactFiber$tcFixture', {
    enumerable: true, value: {stateNode: controller, return: null}
  });

  // A field match alone must not outrank a larger native player.
  assert.equal(choose('fixture-field'), 'native');
  controller.getHTMLVideoElement = () => { bindingReads++; return smaller; };
  assert.equal(choose('fixture-binding'), 'smaller-bound');
  assert(bindingReads > 0, 'Verified controller must actually be inspected');

  const initialReads = bindingReads;
  const initialScans = performanceTotals.videoScans;
  assert.equal(choose('fixture-binding', false), 'smaller-bound');
  assert.equal(bindingReads, initialReads, 'Stable selection must not re-scan controllers');
  assert.equal(performanceTotals.videoScans, initialScans);
  smaller.remove();
  assert.equal(choose('fixture-binding', false), 'native');
  assert(performanceTotals.videoScans > initialScans, 'Detached cached video must trigger a new scan');

  document.pictureInPictureElement = foreign;
  assert.equal(choose('fixture-pip'), 'native');
  document.pictureInPictureElement = larger;
  assert.equal(choose('fixture-pip'), 'larger-unscoped');
  larger.remove();
  assert.equal(choose('fixture-pip'), 'native');
  document.pictureInPictureElement = null;

  native.remove();
  const plainSmall = addVideo('plain-small', 200, 100);
  const plainLarge = addVideo('plain-large', 700, 390);
  assert.equal(choose('fixture-fallback'), 'plain-large');
  plainLarge.hidden = true;
  assert.equal(choose('fixture-fallback-hidden'), 'plain-small');
  plainSmall.remove();
  plainLarge.remove();
  assert.equal(choose('fixture-empty'), null);
  assert.equal(setters, 0, 'Primary video identification must be read-only');
});
