'use strict';

const {loadRuntimeComponents} = require('./component-loader.cjs');
const initialTime = Date.parse('2026-12-21T06:00:00Z');

function testClock(initial = initialTime) {
  let now = initial;
  class Clock extends Date { static now() { return now; } }
  return {Date: Clock, now: () => now, advance: ms => (now += ms)};
}

function mediaPlaylist({now = initialTime, sequence = 100, liveSequence = 150, segments = 6, marked = false, extra = '', segmentStart = sequence, segmentName = n => n + '.ts'} = {}) {
  return '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:' + sequence + '\n' +
    (liveSequence == null ? '' : '#EXT-X-TWITCH-LIVE-SEQUENCE:' + liveSequence + '\n') +
    (now == null ? '' : '#EXT-X-PROGRAM-DATE-TIME:' + new Date(now).toISOString() + '\n') + extra +
    (marked ? '#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64"\n' : '') +
    Array.from({length: segments}, (_, i) => '#EXTINF:2,live\n' + segmentName(segmentStart + i) + '\n').join('');
}

function masterPlaylist(url) {
  return '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\n' + url + '\n';
}

function runtimeFixture(files, expose, overrides = {}) {
  const clock = testClock(), events = [];
  const scope = {location:{href:'https://www.twitch.tv/test'}, MediaSource:{isTypeSupported:()=>true},
    fetch:async()=>{throw Error('Unexpected network');}};
  // No real timers or network: each case controls time and flushes counters.
  const globals = {scope, report:event=>events.push(event), routeState:null, logState:null,
    activeRoute:()=>null, askMain:null, minFallbackHeight:144, adaptiveRequestProtection:true,
    URL, Response, AbortController, Date:clock.Date, Promise, setTimeout:()=>1, clearTimeout:()=>{}, ...overrides};
  const api = loadRuntimeComponents(files, expose, globals);
  return {api, clock, events};
}

module.exports = {testClock, mediaPlaylist, masterPlaylist, runtimeFixture};
