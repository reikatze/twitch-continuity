'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {assemble} = require('../../tools/build-userscript.cjs');
const path = require('node:path');
const code = assemble(path.resolve(__dirname, '../..')).output;
const body = code.slice(code.indexOf('function install('), code.indexOf('\nlet status ='));
const exposed = body.slice(0, body.lastIndexOf('\n}')) + '\nreturn {prepareChannel,cancelPreparation,roots,inspect,retainMedia,reusePreparedMedia,acceptPeerMedia,peerCandidate,getMaster,perfDelta};\n}';
const base = 'https://video.ttvnw.net/live/';
const address = 'https://usher.ttvnw.net/api/channel/hls/test.m3u8';
const variant = name => ({url: base + name + '.m3u8', resolution: '1280x720', codecs: 'avc1.640028,mp4a.40.2', fps: '30', bandwidth: 1000000});
const master = name => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\n' + variant(name).url + '\n';
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
function fixture(enabled = true) {
  let now = Date.parse('2026-12-21T06:00:00Z'), marked = false;
  const requests = [], events = [], peers = [];
  const state = enabled ? {current: null, preparationEnabled: true, publishPeerMedia: item => peers.push(item), backgroundPolicy: {channel:'test', at:now, routeId:null, hidden:false, pip:false}} : null;
  class Clock extends Date { static now() { return now; } }
  const media = (bad = false, extra = '') => '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-TWITCH-LIVE-SEQUENCE:150\n#EXT-X-PROGRAM-DATE-TIME:' + new Date(now).toISOString() + '\n' + extra +
    (bad ? '#EXT-X-DATERANGE:ID="\\x73\\x74\\x69\\x74\\x63\\x68\\x65\\x64-\\x61\\x64"\n'.replace(/\\x([a-f\d]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))) : '') + Array.from({length:6},(_,i) => '#EXTINF:2,live\n' + i + '.ts\n').join('');
  const scope = {location:{href:'https://www.twitch.tv/test'}, MediaSource:{isTypeSupported:()=>true}, fetch: async (input, init) => {
    const u = new URL(input); requests.push({u,init});
    if (u.hostname === 'gql.twitch.tv') return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIGNATURE'}}}));
    if (u.hostname === 'usher.ttvnw.net') return new Response(master(u.searchParams.get('player_type') || 'native'));
    return new Response(media(marked));
  }};
  const install = vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
  const api = install(scope, event=>events.push(event),144,null,false,true,state);
  return {api,scope,state,events,requests,peers,media,advance:ms=>{now+=ms; if(state)state.backgroundPolicy.at=now;},now:()=>now,mark:()=>{marked=true;}};
}
test('early acquisition overlaps native master and reuses exactly two pools, with bounded initial media checks', async () => {
  const f=fixture();
  await f.scope.fetch(address); await settle();
  assert.equal(f.requests.filter(r=>r.u.hostname==='gql.twitch.tv').length,4);
  assert.equal(f.api.perfDelta.earlyPreparationStarts,1);
  assert.equal(f.api.perfDelta.earlyPreparationReuses,1);
  assert.equal(f.requests.filter(r=>r.u.hostname==='video.ttvnw.net').length,2);
  assert.equal(f.api.roots.get('test').candidates.length,4);
  await f.scope.fetch(address); await settle();
  assert.equal(f.requests.filter(r=>r.u.hostname==='gql.twitch.tv').length,4);
});
test('disabled mode makes no speculative or peer requests', async () => {
  const f=fixture(false);
  await f.scope.fetch(address); await f.scope.fetch(variant('native').url);
  assert.equal(f.requests.length,2);
  assert.equal(f.peers.length,0);
});
test('navigation cancellation aborts a prospective channel and clears reusable media', async () => {
  const f=fixture(); await f.scope.fetch(address); await settle();
  f.state.prepareChannel('next');
  f.state.prepareChannel('');
  assert(f.api.perfDelta.preparationCancelled>=1);
  assert.equal(f.api.reusePreparedMedia('test',variant('embed')),null);
  await settle();
});
test('warm media is one-use, exact-session and short-lived; invalid media is not retained', () => {
  const f=fixture(), v=variant('embed'), text=f.media();
  f.api.retainMedia('test',v,text,f.api.inspect(text,v.url));
  assert.equal(f.api.reusePreparedMedia('other',v),null);
  assert.equal(f.api.reusePreparedMedia('test',v).text,text);
  assert.equal(f.api.reusePreparedMedia('test',v),null);
  f.api.retainMedia('test',v,text,f.api.inspect(text,v.url));
  f.advance(2501);
  assert.equal(f.api.reusePreparedMedia('test',v),null);
  const ended=text+'#EXT-X-ENDLIST\n';
  f.api.retainMedia('test',v,ended,f.api.inspect(ended,v.url));
  assert.equal(f.api.reusePreparedMedia('test',v),null);
});
test('peer observation requires a safe catalog, same channel, exact codec, a compatible timeline and fresh receipt', () => {
  const f=fixture(), v={...variant('native'),root:{channel:'test'}};
  const p={channel:'test',at:f.now(),text:f.media(),variant:{...variant('peer'),singleMaster:master('peer'),tokenRef:'token-1'}};
  f.api.acceptPeerMedia(p);
  const info=f.api.inspect(f.media(),v.url);
  assert.equal(f.api.peerCandidate(v,info)?.variant.url,p.variant.url);
  assert.equal(f.api.peerCandidate({...v,root:{channel:'other'}},info),null);
  assert.equal(f.api.peerCandidate({...v,codecs:'av01.0.04M.08,mp4a.40.2'},info),null);
  f.advance(2501);
  assert.equal(f.api.peerCandidate(v,info),null);
  f.api.acceptPeerMedia({...p,at:f.now(),text:f.media(true)});
  assert.equal(f.api.peerCandidate(v,info),null);
  assert(!JSON.stringify(f.events).includes('PRIVATE_TOKEN'));
});
test('a same-channel peer can satisfy discovery without a new playlist request, while downstream reset verification stays intact', async () => {
  const f=fixture();
  await f.scope.fetch(address); await settle();
  const p={channel:'test',at:f.now(),text:f.media(),variant:{...variant('peer'),singleMaster:master('peer'),tokenRef:'token-1'}};
  f.api.acceptPeerMedia(p);
  f.mark();
  const before=f.requests.length;
  await f.scope.fetch(variant('native').url);
  const selected=f.events.find(e=>e.routeCandidate);
  assert.equal(selected?.type,'peer-player');
  assert.equal(selected.variant,p.variant.url);
  assert(!Object.hasOwn(selected,'peerText'));
  assert.equal(f.requests.slice(before).filter(r=>r.u.href===p.variant.url).length,0);
});
test('native observation stays off the diagnostic event stream', async () => {
  const f=fixture();
  await f.scope.fetch(address); await settle();
  await f.scope.fetch(variant('native').url);
  assert.equal(f.peers.length,1);
  assert.equal(f.peers[0].variant.url,variant('native').url);
  assert(!f.events.some(e=>e.text||e.singleMaster||e.__continuityPeerMedia));
});
test('console contexts use a separate platform and native-compatible player type', async () => {
  const f=fixture();
  for(const type of ['ps4','ps5']) {
    await f.api.getMaster({channel:'test',url:address},type);
    const token=f.requests.filter(r=>r.u.hostname==='gql.twitch.tv').at(-1);
    const vars=JSON.parse(token.init.body).variables;
    assert.equal(vars.platform,type); assert.equal(vars.playerType,'site');
    const masterRequest=f.requests.filter(r=>r.u.hostname==='usher.ttvnw.net').at(-1).u;
    assert.equal(masterRequest.searchParams.get('platform'),type); assert.equal(masterRequest.searchParams.get('player_type'),'site');
  }
});
