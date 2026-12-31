'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const {assemble} = require('../../tools/build-userscript.cjs');
const {loadDeclarations} = require('./component-loader.cjs');
const {testClock, mediaPlaylist, masterPlaylist} = require('./component-fixtures.cjs');
const ROOT = 'https://usher.ttvnw.net/api/channel/hls/test.m3u8';
const BASE = 'https://video.ttvnw.net/live/';
const media = (time, n, source, extra = '', marked = false) => mediaPlaylist({
  now:time, sequence: (source === 'native' ? 100 : 500) + n, liveSequence:150+n,
  extra:'#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n'+extra,
  marked, segmentStart:n, segmentName:i=>source+'-'+i+'.ts'
});
const methods = ['reserveWindow','reserveIdentity','createReserveTrack','buildReserveWindow','reserveMasterAddress'];
const pure = loadDeclarations('runtime/reserve-sessions.js', methods, {URL,Date});
const code = assemble(path.resolve(__dirname,'../..')).output;
const body = code.slice(code.indexOf('function install('),code.indexOf('\nlet status ='));
const exposed = body.slice(0,body.lastIndexOf('\n}'))+'\nreturn {inspect,perfDelta,reservePool,cancelReserves,track:()=>reserveTrack};\n}';
const settle = () => new Promise(resolve=>setTimeout(resolve,20));
function fixture(config = {enabled:true,count:2,interval:30}, strict = false) {
  const clock = testClock(), requests = [], events = [];
  let n=0, marked=false, reserveMarked=false;
  const start=clock.now()-12000;
  const state={current:null,expectedChannel:'test',preparationEnabled:true,reserveConfig:config,
    backgroundPolicy:{channel:'test',routeId:null,at:clock.now(),hidden:false,pip:false,moving:true}};
  const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},
    fetch:async(input,init)=>{
      const u=new URL(input);requests.push({u,init});
      if(u.hostname==='gql.twitch.tv'){
        const type=JSON.parse(init.body).variables.playerType;
        return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:JSON.stringify({expires:(clock.now()+120000)/1000,kind:type}),signature:'private-'+type}}}));
      }
      if(u.hostname==='usher.ttvnw.net')return new Response(masterPlaylist(BASE+(u.searchParams.get('player_type')||'native')+'.m3u8'));
      const type=u.pathname.split('/').at(-1).replace('.m3u8','');
      return new Response(media(start+n*2000,n,type,'',type==='native'?marked:reserveMarked));
    }};
  const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:clock.Date,Promise});
  const api=install(scope,e=>events.push(e),144,null,strict,true,state);
  return {api,scope,state,requests,events,clock,start,step(k=1){n+=k;clock.advance(k*2000);state.backgroundPolicy.at=clock.now();},
    mark(v=true){marked=v;},markReserves(v=true){reserveMarked=v;},poll:()=>scope.fetch(BASE+'native.m3u8'),
    count:host=>requests.filter(r=>r.u.hostname===host).length};
}
test('persistent anonymous catalogs are independent, reused and refresh only on eligible native polls',async()=>{
  const f=fixture();
  await f.scope.fetch(ROOT+'?token=private-native&sig=private-native&play_session_id=private-native');await settle();
  assert.equal(f.count('gql.twitch.tv'),2);
  const masters=f.requests.filter(r=>r.u.hostname==='usher.ttvnw.net'&&r.u.searchParams.has('player_type'));
  assert.equal(masters.length,2);
  assert.notEqual(masters[0].u.searchParams.get('play_session_id'),masters[1].u.searchParams.get('play_session_id'));
  assert(masters.every(r=>!r.u.href.includes('private-native')));
  assert(f.requests.filter(r=>r.init?.credentials==='omit').length===6);
  const initial=f.count('video.ttvnw.net');
  f.step(14);await f.poll();await settle();
  assert.equal(f.count('video.ttvnw.net'),initial+1);
  f.step();await f.poll();await settle();
  assert.equal(f.count('video.ttvnw.net'),initial+4);
  assert.equal(f.count('gql.twitch.tv'),2);
  f.state.backgroundPolicy.intentionalPause=true;f.step(15);await f.poll();await settle();
  assert.equal(f.count('video.ttvnw.net'),initial+5);
  f.state.prepareChannel('other');
  assert.equal(f.api.reservePool('test','embed'),null);
  assert(!f.requests.some(r=>/\.ts$/.test(r.u.pathname)));
});
test('one session, 60 second cadence and expiry-driven catalog renewal',async()=>{
  const f=fixture({enabled:true,count:1,interval:60});
  await f.scope.fetch(ROOT);await settle();
  assert.equal(f.count('gql.twitch.tv'),1);
  f.step(15);await f.poll();await settle();assert.equal(f.api.perfDelta.reservePlaylistChecks,1);
  f.step(15);await f.poll();await settle();assert.equal(f.api.perfDelta.reservePlaylistChecks,2);
  f.step(30);await f.poll();await settle();assert.equal(f.count('gql.twitch.tv'),2);
});
test('disabled and strict settings do not open persistent reserves',async()=>{
  for(const f of [fixture({enabled:false}),fixture({enabled:true},true)]){
    await f.scope.fetch(ROOT);await settle();
    assert.equal(f.api.perfDelta.reserveSessionsOpened||0,0);
    assert.equal(f.requests.filter(r=>r.init?.credentials==='omit').length,0);
  }
});
test('pure transaction preserves overlap URIs, increases sequence, and signals source discontinuity',()=>{
  const f=fixture(), now=f.start;
  const window=(n,source,extra='')=>{const text=media(now+n*2000,n,source,extra);return pure.reserveWindow(text,f.api.inspect(text,BASE+source+'.m3u8'));};
  const track=pure.createReserveTrack('test',BASE+'native.m3u8',window(0,'native'),now);
  const next=pure.buildReserveWindow(track,window(1,'embed'),'embed',now+2000);
  assert.match(next.text,/#EXT-X-MEDIA-SEQUENCE:101\n/);
  assert.match(next.text,/native-1\.ts/);assert.match(next.text,/embed-6\.ts/);
  assert.match(next.text,/#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME/);
  assert.equal(track.active,false);
  const returned=pure.buildReserveWindow(next,window(2,'native'),'native',now+4000);
  assert.match(returned.text,/#EXT-X-MEDIA-SEQUENCE:102\n/);assert.match(returned.text,/embed-6\.ts/);
  assert.match(returned.text,/native-7\.ts/);
  assert.equal(pure.buildReserveWindow(track,window(5,'embed'),'embed',now),null);
  assert.equal(pure.buildReserveWindow(track,window(0,'embed'),'embed',now),null);
  assert.equal(window(1,'embed','#EXT-X-KEY:METHOD=NONE\n'),null);
  assert.equal(window(1,'embed','#EXT-X-TWITCH-PREFETCH:other.ts\n'),null);
  const shifted=window(1,'embed');shifted.segments[0].start+=500;
  assert.equal(pure.buildReserveWindow(track,shifted,'embed',now),null);
});
test('native poll uses a verified reserve, retains its source, then returns to native without route candidate',async()=>{
  const f=fixture();
  await f.scope.fetch(ROOT);await f.poll();await settle();
  assert.equal(f.api.track()?.active,false);
  f.step();f.mark();let text=await (await f.poll()).text();
  assert.match(text,/#EXT-X-MEDIA-SEQUENCE:101\n/);
  assert.match(text,/embed-6\.ts/);
  assert.equal(f.api.track().currentSource,'embed');
  f.step();text=await (await f.poll()).text();assert.match(text,/embed-7\.ts/);
  assert.equal(f.api.perfDelta.reserveResetFreeSwitches,1);
  f.step();f.mark(false);text=await (await f.poll()).text();
  assert.match(text,/native-8\.ts/);
  assert.equal(f.api.perfDelta.reserveNativeReturns,1);
  assert(!f.events.some(e=>e.routeCandidate));
  assert(f.events.some(e=>e.reserve===true));
});
test('incompatible candidates are rejected, held briefly only after switching, then relinquished',async()=>{
  const f=fixture();
  await f.scope.fetch(ROOT);await f.poll();
  f.step();f.mark();await f.poll();assert(f.api.track()?.active);
  f.markReserves();f.step();const held=await (await f.poll()).text();assert.equal(held,f.api.track().text);
  f.step(3);await f.poll();assert(f.events.some(e=>e.reserveFallback));
  assert.equal(f.api.track(),null);
});

function routedFixture(nativePinned = true) {
  const clock = testClock(), requests = [], events = [], start = clock.now()-12000;
  let n=0, marked=false, reserveMarked=false, omitLive=false, extra='', pending=false;
  const nativeURL=BASE+'native.m3u8', nativeMaster=masterPlaylist(nativeURL);
  const item={url:nativeURL,resolution:'1280x720',codecs:'avc1.640028,mp4a.40.2',fps:'30',bandwidth:1000000,tokenRef:'anchor-token',singleMaster:nativeMaster};
  const route={id:9,channel:'test',nativePinned,playing:true,playbackConfirmed:true,variant:nativeURL,master:nativeMaster,tokenRef:item.tokenRef,type:nativePinned?'verified-native':'autoplay',label:'720p',nativeHeight:720,nativeResolution:item.resolution,nativeFps:item.fps,nativeCodecs:item.codecs,nativeBandwidth:item.bandwidth,renditionChoices:[item],nativeQualityVariants:[item],forceSingle:true};
  const state={current:route,expectedChannel:'test',preparationEnabled:true,reserveConfig:{enabled:true,count:2,interval:30},
    backgroundPolicy:{channel:'test',routeId:9,at:clock.now(),hidden:false,pip:false,moving:true}};
  let release;
  const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(input,init)=>{
    const u=new URL(input);requests.push({u,init});
    if(u.hostname==='gql.twitch.tv'){
      const type=JSON.parse(init.body).variables.playerType;
      return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:JSON.stringify({expires:(clock.now()+120000)/1000,kind:type}),signature:'private-'+type}}}));
    }
    if(u.hostname==='usher.ttvnw.net')return new Response(masterPlaylist(BASE+(u.searchParams.get('player_type')||'native')+'.m3u8'));
    const type=u.pathname.split('/').at(-1).replace('.m3u8','');
    if (pending && type!=='native' && init?.credentials==='omit') await new Promise(resolve=>{const prev=release;release=()=>{prev?.();resolve();};});
    let text=media(start+n*2000,n,type,type==='native'?extra:'',type==='native'?marked:reserveMarked);
    if(type==='native' && omitLive)text=text.replace(/^#EXT-X-TWITCH-LIVE-SEQUENCE:.*\n/m,'');
    return new Response(text);
  }};
  const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:clock.Date,Promise});
  const api=install(scope,e=>events.push(e),144,null,false,true,state);
  return {api,scope,state,route,events,requests,clock,step(k=1){n+=k;clock.advance(k*2000);state.backgroundPolicy.at=clock.now();},
    mark(v=true){marked=v;},markReserves(v=true){reserveMarked=v;},omitLive(v=true){omitLive=v;},extra(t){extra=t;},
    delay(){pending=true;},release(){pending=false;release?.();},poll:()=>scope.fetch(nativeURL),master:()=>scope.fetch(ROOT),
    policy(p){Object.assign(state.backgroundPolicy,p,{at:clock.now()});}};
}

for(const nativePinned of [true,false])test('routed '+(nativePinned?'native':'independent')+' keeps reserves alive, switches and restores same catalog generation',async()=>{
  const f=routedFixture(nativePinned);
  await f.master();await settle();await f.poll();await settle();
  assert.equal(f.api.track()?.routeId,9);
  assert.equal(f.api.perfDelta.reserveSessionsOpened,2);
  f.step(15);await f.poll();await settle();
  assert.equal(f.api.perfDelta.reservePlaylistChecks,4);
  f.step();f.mark();
  const output=await (await f.poll()).text();assert.match(output,/embed-21\.ts/);
  assert.equal(f.api.perfDelta.reserveRoutedSwitches,1);
  assert.equal(f.state.current.id,9);
  assert(f.events.some(e=>e.routeEvent==='reserve-window'&&e.kind==='reserve'));
  assert(!f.events.some(e=>e.routeEvent==='failed'||e.routeEvent==='catalog-fallback-checking'));
  f.step();f.mark(false);
  const returned=await(await f.poll()).text();assert.match(returned,/native-22\.ts/);
  assert.equal(f.api.perfDelta.reserveNativeReturns,1);
  assert(f.events.some(e=>e.routeEvent==='reserve-window'&&e.kind==='original'));
  f.state.current={...f.route,id:10};f.state.cancelObsolete();
  assert.equal(f.api.track(),null);
});
test('advancing background playback may switch without reset, including missing live index with exact old URI overlap',async()=>{
  const f=routedFixture();await f.master();await settle();await f.poll();
  f.step();f.policy({hidden:true,preserve:true,moving:true});f.mark();f.omitLive();
  const result=await f.poll();assert.equal(result.status,200);
  assert.match(await result.text(),/embed-6\.ts/);
  assert.equal(f.api.perfDelta.reserveBackgroundSwitches,1);
  assert(!f.events.some(e=>e.routeEvent==='background-pass'||e.routeEvent==='failed'));
});
test('unobserved background cannot switch; original pass-through and baseline invalidation remain intact',async()=>{
  const f=routedFixture();await f.master();await settle();await f.poll();
  f.step();f.policy({hidden:true,preserve:true,moving:false});f.mark();
  const result=await f.poll();assert.equal(result.status,200);
  assert.match(await result.text(),/native-6\.ts/);
  assert(!f.api.perfDelta.reserveRoutedSwitches);
  assert.equal(f.api.track(),null);
  assert(f.events.some(e=>e.routeEvent==='background-pass'));
});
test('unknown playlist tags explain rejected baseline, independent segments flag supported',async()=>{
  const f=routedFixture();await f.master();await settle();f.extra('#EXT-X-TWITCH-PREFETCH:future.ts\n');await f.poll();
  assert.equal(f.api.track(),null);
  assert(f.events.some(e=>e.reserveDiagnostic&&e.reason==='Prefetch identity not verified'));
  f.step();f.extra('#EXT-X-INDEPENDENT-SEGMENTS\n');await f.poll();
  assert(f.api.track()?.independent);
});
test('routed incompatible reserve windows hold briefly then withhold raw reassigned identities',async()=>{
  const f=routedFixture();await f.master();await settle();await f.poll();
  f.step();f.mark();await f.poll();assert(f.api.track()?.active);
  f.markReserves();f.step();const held=await(await f.poll()).text();assert.equal(held,f.api.track().text);
  f.step(3);const result=await f.poll();assert.equal(result.status,409);
  assert(f.events.some(e=>e.reserveFallback));
  assert(f.events.some(e=>e.routeEvent==='failed'));
});
test('route changed during fresh reserve probe cannot commit obsolete response',async()=>{
  const f=routedFixture();await f.master();await settle();await f.poll();
  f.step();f.mark();f.delay();const pending=f.poll();await settle();
  f.state.current={...f.route,id:10};f.state.cancelObsolete();f.release();
  assert.equal((await pending).status,409);
  assert.equal(f.api.track(),null);
  assert(!f.api.perfDelta.reserveRoutedSwitches);
});
