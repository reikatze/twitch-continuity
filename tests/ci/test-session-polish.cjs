const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const engine=code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='));
const expose=names=>engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {'+names+'};\n}';
const root='https://usher.ttvnw.net/api/channel/hls/test.m3u8',base='https://video.ttvnw.net/live/';
const start=Date.parse('2026-12-21T09:00:00Z'),codec='avc1.640028,mp4a.40.2';
const media=(seq=100,offset=0,extra='')=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-PROGRAM-DATE-TIME:'+new Date(start+offset).toISOString()+'\n'+extra+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(seq+i)+'.ts\n').join('');
function master(tag){return '#EXTM3U\n#EXT-X-VERSION:3\n'+[1080,720,360].map(h=>'#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="v'+h+'",NAME="'+h+'p",AUTOSELECT=YES,DEFAULT=YES\n#EXT-X-STREAM-INF:BANDWIDTH='+h*1000+',RESOLUTION='+Math.round(h*16/9)+'x'+h+',CODECS="'+codec+'",FRAME-RATE=30,VIDEO="v'+h+'"\n'+base+tag+'-'+h+'.m3u8?secret=PRIVATE_'+tag+'\n').join('');}
function fixture(){
 let now=start,serial=0;const timers=new Map(),events=[],requests=[],responses=new Map(),routeState={current:null},log={mode:'adaptive'};
 class Clock extends Date{static now(){return now;}}
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,opts)=>{u=String(u);requests.push([u,opts]);return responses.has(u)?await responses.get(u)(opts):new Response(media());}};
 const install=vm.runInNewContext('('+expose('register,readMaster,sourceGroup,nativeDescriptor,prepareNativeMonitors,verifiedCatalog,ensureBrowserSupport,variants,key,inspect,rememberActualMedia,newQuietTimeline,observeQuietPlaylist,nativePlaybackReport,bump,perfDelta,bindForTest:(route,d)=>{routeBound=route.id;bindCatalog(route,{list:[d],reason:"fixture"});catalogBinding.active=d;}')+')',{URL,Response,AbortController,Promise,Date:Clock,setTimeout:(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms});return id;},clearTimeout:id=>timers.delete(id)});
 const api=install(scope,e=>events.push(e),144,null,false,true,routeState,true,log);
 return {api,scope,routeState,log,events,requests,responses,timers,advance:n=>now+=n,now:()=>now,runTimers(){for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();}}};
}
(async()=>{
 {
  const f=fixture(),{api}=f;
  const oldUrl=root+'?token=OLD&sig=old',newUrl=root+'?token=NEW&sig=new';
  const oldText=master('old'),old=api.readMaster(oldText,oldUrl,true),r=api.register('test',oldUrl,old.list,oldText,oldUrl,old.plan);
  const playing=api.variants.get(api.key(old.list[0].url)),oldGroup=api.sourceGroup(playing);
  const freshText=master('new'),fresh=api.readMaster(freshText,newUrl,true);
  api.register('test',newUrl,fresh.list,freshText,newUrl,fresh.plan);
  assert.equal(r.nativeCandidates[0].url,fresh.list[0].url);
  assert.notEqual(playing.tokenRef,fresh.list[0].tokenRef);
  assert.equal(api.sourceGroup(playing).length,3,'original plan is retained after a native master changes');
  assert(api.sourceGroup(playing).every(d=>d.tokenRef===playing.tokenRef));
  const a=api.nativeDescriptor(playing),mon=api.prepareNativeMonitors({nativePinned:false,nativeOriginal:a,nativeOriginalVariants:oldGroup},fresh.list[0],r);
  assert.equal(mon.find(m=>m.role==='original').group.length,3);
  assert.equal(mon.find(m=>m.role==='reset').group.length,3);
  const route={id:1,channel:'test',type:'verified-native',nativePinned:true,variant:a.url,master:a.singleMaster,tokenRef:a.tokenRef,renditionChoices:[a],nativeQualityVariants:[a]};
  f.routeState.current=route;await api.ensureBrowserSupport(a);
  const catalog=await api.verifiedCatalog(route,media());
  assert.equal(catalog.list.length,3,'recover original, locally retained catalog even when handoff contains only anchor');
  assert(catalog.list.every(d=>d.url.includes('old-')&&d.tokenRef===a.tokenRef));
  assert(!catalog.master.includes('PRIVATE_new'));
  assert.equal(f.requests.filter(([u])=>u.includes('new-')).length,0);
  const restricted=await api.verifiedCatalog({...route,forceSingle:true},media());
  assert.equal(restricted.list.length,1);assert.match(restricted.reason,/Intentional recovery restriction/);
  const unsupported=await api.verifiedCatalog(route,media(100,0,'#EXT-X-PART:DURATION=0.5,URI="part.m4s"\n'));
  assert.equal(unsupported.list.length,1);assert.match(unsupported.reason,/Anchor timeline unverified/);
  console.log('PASS: master rotation preserves original and reset groups, recovered catalog never mixes sessions; safety gates remain intact');
 }
 {
  const f=fixture(),{api}=f,route={id:1,channel:'test',tokenRef:'token-A',variant:base+'media.m3u8'};
  f.routeState.current=route;api.newQuietTimeline(route);api.observeQuietPlaylist(route,media(),api.inspect(media(),route.variant));
  const timeline=()=>f.events.filter(e=>e.quietTimeline);
  await f.scope.fetch(base+'100.ts',{method:'HEAD'});await f.scope.fetch(base+'unknown.mp4',{method:'OPTIONS'});
  assert.equal(timeline().length,1,'bodyless requests neither anchor nor invalidate');
  await f.scope.fetch(base+'100.ts');
  assert(timeline().some(e=>e.kind==='anchor'));assert(timeline().some(e=>e.kind==='delivery'));
  await f.scope.fetch(base+'101.ts?secret=PRIVATE');
  const invalid=timeline().find(e=>e.kind==='invalid');assert.match(invalid.reason,/changed URL parameters/);
  assert(!JSON.stringify(timeline()).includes('PRIVATE'));
  const next={...route,id:2};f.routeState.current=next;api.newQuietTimeline(next);
  api.observeQuietPlaylist(next,media(200,200000),api.inspect(media(200,200000),next.variant));
  await f.scope.fetch(base+'105.ts');
  assert.match(timeline().at(-1).reason,/prior playback generation/);
  const third={...route,id:3};f.routeState.current=third;api.newQuietTimeline(third);
  api.observeQuietPlaylist(third,media(300,400000),api.inspect(media(300,400000),third.variant));
  f.responses.set(base+'extensionless',()=>new Response('media',{headers:{'content-type':'video/mp4'}}));
  await f.scope.fetch(base+'extensionless');assert.match(timeline().at(-1).reason,/unknown media/);
  const fourth={...route,id:4};f.routeState.current=fourth;api.newQuietTimeline(fourth);
  api.observeQuietPlaylist(fourth,media(400,600000),api.inspect(media(400,600000),fourth.variant));
  let resolve;f.responses.set(base+'400.ts',()=>new Promise(r=>resolve=r));
  const prior=f.scope.fetch(base+'400.ts');
  const fifth={...route,id:5};f.routeState.current=fifth;api.newQuietTimeline(fifth);
  api.observeQuietPlaylist(fifth,media(500,800000),api.inspect(media(500,800000),fifth.variant));
  resolve(new Response('media'));await prior;
  assert.match(timeline().at(-1).reason,/in-flight prior playback generation/);
  console.log('PASS: bodyless requests do not disrupt mapping; URL variants, prior-generation media and extensionless media fail closed with sanitized reasons');
  const sixth={...route,id:6};f.routeState.current=sixth;api.newQuietTimeline(sixth);
  let reject;f.responses.set(base+'unmapped.ts',()=>new Promise((r,j)=>reject=j));
  const unknown=f.scope.fetch(base+'unmapped.ts');
  assert.equal(timeline().at(-1).kind,'marked-request');assert.equal(timeline().at(-1).markedInflight,1);
  reject(new Error('Network error'));await assert.rejects(unknown);
  assert.equal(timeline().at(-1).markedInflight,0);assert(!timeline().some(e=>e.id===6&&e.kind==='invalid'));
  let settle;f.responses.set(base+'600.ts',()=>new Promise(r=>settle=r));
  const late=f.scope.fetch(base+'600.ts');api.observeQuietPlaylist(sixth,media(600,1000000),api.inspect(media(600,1000000),sixth.variant));
  settle(new Response('media'));await late;
  assert(timeline().some(e=>e.id===6&&e.kind==='anchor'));assert(timeline().some(e=>e.id===6&&e.kind==='delivery'));assert(!timeline().some(e=>e.id===6&&e.kind==='invalid'));
  assert.equal(api.perfDelta.startupMediaMappingsRecovered,1);assert.equal(api.perfDelta.unmappedMediaFailuresIgnored,1);
  console.log('PASS: failed unknown media release holds without invalidation; exact unambiguous startup mapping recovers on delivery');
 }
 {
  const f=fixture(),{api,routeState}=f,variant=base+'active.m3u8',route={id:16,channel:'test',nativePinned:true,playing:true,variant,type:'verified-native',tokenRef:'token-X'};
  routeState.current=route;api.bindForTest(route,{url:variant,resolution:'640x360',codecs:codec});
  const failed=new Error('Network error');f.responses.set(variant,()=>Promise.reject(failed));
  await assert.rejects(f.scope.fetch(variant),e=>e===failed);
  assert(f.events.some(e=>e.routeEvent==='transport-failed'&&e.id===16));
  const before=f.events.filter(e=>e.routeEvent==='transport-failed').length;
  const aborted=Object.assign(new Error('Aborted'),{name:'AbortError'});
  f.responses.set(variant,()=>Promise.reject(aborted));await assert.rejects(f.scope.fetch(variant));
  f.responses.set(variant+'?changed=1',()=>Promise.reject(failed));await assert.rejects(f.scope.fetch(variant+'?changed=1'));
  assert.equal(f.events.filter(e=>e.routeEvent==='transport-failed').length,before);
  let reject;f.responses.set(variant,()=>new Promise((r,j)=>reject=j));const obsolete=f.scope.fetch(variant);
  routeState.current={...route,id:17};reject(failed);await assert.rejects(obsolete);
  assert.equal(f.events.filter(e=>e.routeEvent==='transport-failed').length,before);
  console.log('PASS: current exact active native playlist failure reaches page; abort, URL change and obsolete requests cannot accelerate recovery');
 }
 {
  const f=fixture(),{api,log,routeState}=f;
  const clean={playback:'clean',status:'Native playback',channel:'test'},marked={playback:'native-continuity',status:'Quiet fallback',channel:'test'};
  log.updateTelemetry({steady:true,paused:false,channel:'test',routeId:null});
  const emitted=()=>f.events.filter(e=>e.playback).length;
  api.nativePlaybackReport(clean,'v1');f.advance(4000);api.nativePlaybackReport(clean,'v1');assert.equal(emitted(),1);
  f.advance(4000);api.nativePlaybackReport(clean,'v1');assert.equal(emitted(),2,'heartbeat retained');
  api.nativePlaybackReport(clean,'v2');assert.equal(emitted(),3,'rendition change immediate');
  api.nativePlaybackReport(marked);api.nativePlaybackReport(clean,'v2');assert.equal(emitted(),5,'state transitions immediate');
  log.updateTelemetry({steady:false,paused:false,channel:'test',routeId:null});api.nativePlaybackReport(clean,'v2');api.nativePlaybackReport(clean,'v2');assert.equal(emitted(),7);
  assert(f.events.some(e=>e.performanceCounters&&e.counters.steadyNativeReportsSkipped===1),'coalescing counted at urgency flush');
  log.updateTelemetry({steady:true,paused:false,channel:'test',routeId:null});api.bump('networkRequests');
  assert.equal([...f.timers.values()][0].at,f.now()+8000);
  log.updateTelemetry({steady:true,paused:false,channel:'other',routeId:null});assert.equal(f.timers.size,0,'scope change flushes telemetry');
  api.bump('networkRequests');assert(log.flushPerformance());assert.equal(f.events.at(-1).counters.networkRequests,1);
  log.mode='verbose';log.updateTelemetry({steady:true,paused:false,channel:'test',routeId:null});api.nativePlaybackReport(clean,'v2');api.nativePlaybackReport(clean,'v2');assert.equal(emitted(),9,'verbose never coalesced');
  console.log('PASS: steady native confirmations coalesced only when safe, transitions and verbose immediate; 8s telemetry, urgent/scope/export flushes');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
