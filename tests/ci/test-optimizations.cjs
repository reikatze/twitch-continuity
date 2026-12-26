const golden=require('./golden.cjs')('optimizations');
const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const next=fs.readFileSync('twitch-continuity.user.js','utf8');
let now=Date.parse('2026-12-21T06:00:00Z');
class Clock extends Date{static now(){return now;}}
const timers={Date:Clock,URL,Response,AbortController,setTimeout,clearTimeout,Promise};
function expose(code,names){
 const body=code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='));
 return vm.runInNewContext('('+body.slice(0,body.lastIndexOf('\n}'))+'\nreturn {'+names+'};\n})',timers);
}
const scope=()=>({location:{href:'https://www.twitch.tv/test'},fetch:async()=>new Response('')});
const base='https://video.ttvnw.net/live/master.m3u8';
{
 const current=expose(next,'readMaster,materializeMaster,perfDelta')(scope(),()=>{});
 const master='#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="a",URI="a.m3u8"\n#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="b",URI="b.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360,VIDEO="a",CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=60\n# comment\none.m3u8?x=1\n#EXT-X-STREAM-INF:BANDWIDTH=2000,VIDEO="b"\ntwo.m3u8\n#EXT-X-I-FRAME-STREAM-INF:URI="iframe.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=3000,VIDEO="b"\none.m3u8?x=1\n';
 const fixtures=[master,master.replaceAll('\n','\r\n'),master+'#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n',master+'#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key"\n',master.replace('# comment\n','# comment\n  \n'),master.replace('# comment\n','#EXT-X-STREAM-INF:BANDWIDTH=99\n'),master+'#EXT-X-STREAM-INF:BANDWIDTH=99\n','#EXTM3U\n'];
 for(const raw of fixtures){
   const result=current.readMaster(raw,base,true);
   golden.check(result.list);
   for(const v of result.list)golden.check(current.materializeMaster({...v,masterPlan:result.plan}));
   const legacy=current.readMaster(raw,base,false);
   golden.check(legacy.list);assert.equal(legacy.plan,null);
 }
 assert.equal(current.perfDelta.masterCombinedParses,5);assert.equal(current.perfDelta.masterNormalizations,7);
 console.log('PASS: combined parsing preserves metadata, bytes, duplicate renditions, CRLF, unsafe master checks, and malformed-master fallback');
}
{
 const events=[],mode={mode:'adaptive'},route={current:null};
 const e=expose(next,'stateDiagnostic,diagnose,perfDelta')(scope(),x=>events.push(x),144,null,false,true,route,true,mode);
 const a={catalog:true,type:'embed',variants:['1080p']},b={catalog:true,type:'embed',variants:['720p']};
 e.stateDiagnostic(a,'one');e.stateDiagnostic({...a,variants:['1080p']},'one');
 assert.equal(events.length,1);assert.equal(e.perfDelta.redundantDiagnosticsSkipped,1);
 e.stateDiagnostic(b,'one');e.stateDiagnostic(a,'one');e.stateDiagnostic(a,'two');e.stateDiagnostic(a,'one');
 assert.equal(events.length,5,'catalog transitions, including channel changes, must be transmitted');
 now+=1000;e.stateDiagnostic(a,'one');assert.equal(events.length,6);
 route.current={id:2};e.stateDiagnostic(a,'one');assert.equal(events.length,7);
 e.diagnose('embed','HTTP 503');e.diagnose('embed','HTTP 503');assert.equal(events.length,9);
 e.diagnose('embed','Master OK (1 variants)');e.diagnose('embed','Master OK (1 variants)');assert.equal(events.length,10);
 mode.mode='verbose';e.stateDiagnostic(a,'one');e.stateDiagnostic(a,'one');assert.equal(events.length,12);
 mode.mode='adaptive';e.stateDiagnostic(a,'one');assert.equal(events.length,13);
 console.log('PASS: duplicate display diagnostics suppressed; transitions, heartbeats, failures, mode and route changes preserved');
}
{
 const src=next.slice(findAnchor(next, 'function createMonitorScheduler('),findAnchor(next, 'const stableMonitorDelay='));
 const {createMonitorScheduler,createStableMonitorPolicy}=vm.runInNewContext(src+'\n({createMonitorScheduler,createStableMonitorPolicy})');
 const policy=createStableMonitorPolicy(),video={},second={};
 for(let t=0;t<=2750;t+=250)assert.equal(policy(true,'test',video,t),250);
 assert.equal(policy(true,'test',video,3000),500);
 assert.equal(policy(true,'test',video,3500),500);
 assert.equal(policy(false,'test',video,3750),250);
 assert.equal(policy(true,'test',video,4000),250);
 assert.equal(policy(true,'test',video,7000),500);
 assert.equal(policy(true,'other',video,7500),250);
 assert.equal(policy(true,'other',video,10500),500);
 assert.equal(policy(true,'other',second,11000),250);
 assert.equal(policy(true,'other',second,14000),500);
 assert.equal(policy(true,'other',second,13999),250);
 assert.equal(policy(true,'other',second,10999),250);
 // Deterministic timer: exactly one outstanding callback, wake interrupts
 // a slow timer, and wake during execution cannot create a second timer.
 let time=0,id=0,wakeInTick=false,desired=500;const pending=new Map(),calls=[];
 const scheduler=createMonitorScheduler(cadence=>{calls.push([time,cadence]);if(wakeInTick)scheduler.wake();return desired;},()=>time,(fn,ms)=>{pending.set(++id,{fn,at:time+ms});return id;},key=>pending.delete(key));
 function fire(){assert.equal(pending.size,1);const [key,{fn,at}]=pending.entries().next().value;pending.delete(key);time=at;fn();assert.equal(pending.size,1);}
 scheduler.start();scheduler.start();fire();assert.deepEqual(calls,[[250,250]]);
 assert.equal(pending.values().next().value.at,750);
 time=300;scheduler.wake();assert.equal(pending.values().next().value.at,550);
 fire();assert.deepEqual(calls.at(-1),[550,250]);wakeInTick=true;fire();
 assert.equal(pending.values().next().value.at,time+250);
 wakeInTick=false;desired=250;fire();assert.equal(pending.values().next().value.at,time+250);
 console.log('PASS: steady cadence halves monitor frequency; fast startup, interrupted timer, stall/transition reset, one scheduled callback');
}
async function fetchPaths(){
 const events=[], responses=[], requests=[];
 const s={location:{href:'https://www.twitch.tv/test'},fetch:async(input,init)=>{
   const url=String(input?.url||input);requests.push({input,init,url});
   if(url.includes('failed'))throw Error('failure');
   const media='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:4\n#EXTINF:2,Twitch \x41\x64\nfile.ts\n';
   const redirected=url.includes('redirect-playlist')?'https://video.ttvnw.net/live/redirect.m3u8':url.includes('redirect-media')?'https://video.ttvnw.net/live/extensionless':'';
   const r=new Response(redirected.includes('.m3u8')?media:'unchanged',{headers:{'content-length':'123','content-type':redirected.includes('extensionless')?'video/mp4':'text/plain'}});
   if(redirected)Object.defineProperty(r,'url',{value:redirected});
   let clones=0;const clone=r.clone.bind(r);r.clone=()=>{clones++;return clone();};
   responses.push({r,clones:()=>clones});return r;
 }};
 const e=expose(next,'perfDelta')(s,x=>events.push(x),144,null,false,true,{current:null});
 const ordinary='https://example.com/plain', input=new URL(ordinary),init={headers:{'X-Foo':'bar'}};
 assert.equal(await s.fetch(input,init),responses.at(-1).r);assert.equal(requests.at(-1).input,input);assert.equal(requests.at(-1).init,init);
 await s.fetch('https://example.com/segment.ts');assert.equal(e.perfDelta.ordinaryFetchFastPaths,undefined);assert.equal(e.perfDelta.playbackRequests,undefined);
 const outside=await s.fetch('https://example.com/redirect-playlist');assert(!outside.bodyUsed);assert.equal(responses.at(-1).clones(),0);assert.equal(events.length,0);
 const redirect=await s.fetch('https://www.twitch.tv/redirect-playlist');assert(!redirect.bodyUsed);assert.equal(responses.at(-1).clones(),1);assert(events.some(x=>x.playlistSample&&x.hasContinuityMarkers));
 await s.fetch('https://www.twitch.tv/redirect-media');assert.equal(responses.at(-1).clones(),0);
 await s.fetch(new Request('https://video.ttvnw.net/live/known.ts',{method:'HEAD'}));assert.equal(responses.at(-1).clones(),0);
 await s.fetch('https://video.ttvnw.net/live/known.m4a');
 await assert.rejects(s.fetch('https://video.ttvnw.net/live/failed.ts'),/failure/);
 assert.equal(e.perfDelta.playbackRequests,5);assert.equal(e.perfDelta.playbackBytes,369);assert.equal(e.perfDelta.playbackUnknown,1);
 assert.equal((await s.fetch('https://edge.\x61\x64\x73.twitch.tv/')).status,200);
 assert.equal(requests.length,8);
 console.log('PASS: ordinary request passthrough, redirects to playlists and media, HEAD, failed media, correct accounting, exact endpoint handling');
}
fetchPaths().catch(e=>{console.error(e);process.exitCode=1});
// Unscoped input returns the exact native promise with untouched arguments and
// never observes even a response that appears to redirect to a playback host.
{
 const response=new Response('native');
 Object.defineProperty(response,'url',{get(){throw Error('out-of-scope response must not be inspected');}});
 const promise=Promise.resolve(response), calls=[], events=[];
 const scope={location:{href:'https://www.twitch.tv/test'},fetch(input,init){calls.push([input,init]);return promise;}};
 const e=expose(next,'perfDelta')(scope,x=>events.push(x),144,null,false,true,{current:null});
 for(const input of ['https://twitch.tv.example.org/path','https://example.org/video.m3u8',new URL('https://example.org/'),new Request('https://example.org/'),'data:text/plain,hello','https://[invalid']) {
  const init={method:'GET'};
  assert.equal(scope.fetch(input,init),promise);
  assert.equal(calls.at(-1)[0],input);assert.equal(calls.at(-1)[1],init);
 }
 assert.equal(events.length,0);assert.equal(Object.keys(e.perfDelta).length,0);
 console.log('PASS: out-of-scope requests return native promise without response inspection, logging or counters');
}


// Exercise the actual monitoring loop as well as the isolated timer/policy.
{
 const source=next.slice(findAnchor(next, 'function createStableMonitorPolicy('),findAnchor(next, 'const monitorScheduler=createMonitorScheduler(monitorTick);'));
 const run=vm.runInNewContext(`(()=>{
 let now=0,channel='test',previous=null,lastTime=0,lastFrames=null,sameSince=0,recoverySince=0,start=0,total=0,stalls=0;
 let quietChannel='',returningChannel='',routeSince=0,routePhase='',lastQuality='',logNoProgress=false,shielded=null,audioSnapshot=null,panel=null;
 const playbackContext=v=>({hidden:document.hidden,pip:false,visual:!document.hidden,context:'test'}),idleSearchCoordinator={sample:()=>{}},idleSearchOwner=null,routedIdleOwner=null,playbackNudgeTracker={sweep:()=>{}},playbackHealth={sample:()=>{}},AUTO_RECOVERY=true,ALLOW_INDEPENDENT_BACKUP=true,routeRenderWatchdog={sample:()=>{},wantsPlayback:()=>true,hasConfirmed:()=>true},routeState={current:null},playbackState=new Map([['test',{kind:'clean'}]]),document={hidden:false};
 const performance={now:()=>now},performanceTotals={monitorTicks:0,monitorFastTicks:0,monitorSteadyTicks:0,monitorEventTicks:0};
 const v={currentTime:0,readyState:4,paused:false,ended:false,seeking:false,frames:0};
 const currentChannel=()=>channel,mainVideo=()=>v,readVideoQuality=v=>({totalVideoFrames:v.frames});
 const bufferTracker={active:()=>false,sample:()=>false},renderStarvation=()=>false;
 const prunePageState=()=>{},trackContinuity=()=>{},publishRoute=()=>{},endRoute=()=>{},protect=()=>{},maybeRecover=()=>{},observePlayback=()=>{},measurePageCategory=()=>{},recordPageWork=()=>{},sampleUsage=()=>{};
 ${source}
 const step=(ms,progress=true)=>{now+=ms;if(progress){v.currentTime+=ms/1000;v.frames+=Math.ceil(ms/40);}return monitorTick(ms);};
 for(let i=0;i<13;i++)assert.equal(step(250),250);
 assert.equal(step(250),500);assert.equal(step(500),500);
 assert.equal(step(500,false),250,'first missing progress returns to fast cadence');
 for(let i=0;i<13;i++)step(250);
 assert.equal(step(250),500);
 routeState.current={id:1,channel,playing:true};routeSince=Date.now();assert.equal(step(500),250);
 routeState.current=null;for(let i=0;i<13;i++)step(250);
 assert.equal(step(250),500);shielded={};assert.equal(step(500),250);
 shielded=null;for(let i=0;i<13;i++)step(250);
 assert.equal(step(250),500);v.readyState=2;assert.equal(step(500),250);
 v.readyState=4;routeState.current={id:2,channel,nativePinned:true,playing:true};routeSince=Date.now();
 for(let i=0;i<13;i++)step(250);assert.equal(step(250),500,'healthy pinned native route uses steady cadence');
 routeState.current.stagnant=true;assert.equal(step(500),250,'stagnation immediately restores fast cadence');
 routeState.current.stagnant=false;for(let i=0;i<13;i++)step(250);assert.equal(step(250),500);
 routeState.current.qualitySwitch=true;assert.equal(step(500),250);
 assert(performanceTotals.monitorFastTicks>0&&performanceTotals.monitorSteadyTicks>0);
 routeState.current.qualitySwitch=false;document.hidden=true;const originalStalls=stalls;
 for(let i=0;i<16;i++){now+=250;v.currentTime+=0.25;monitorTick(250,'event');}
 now+=500;v.currentTime+=0.5;assert.equal(monitorTick(500,'event'),500);
 assert.equal(stalls,originalStalls,'advancing hidden playback with unchanged frames is healthy');assert.equal(performanceTotals.monitorEventTicks,17);
 document.hidden=false;routeState.current={id:3,channel,playing:true,playbackConfirmed:true,nativePinned:false};playbackState.set(channel,{kind:'backup'});
 for(let i=0;i<16;i++)step(250);
 assert.equal(step(500),500,'confirmed backup can use steady cadence');assert(performanceTotals.stableBackupMonitorTicks>0);
 routeState.current.backgroundPass=true;assert.equal(step(500),250,'background pass restores fast monitor cadence');

 })()`,{assert});
 console.log('PASS: actual monitor loop slows only confirmed native progress in foreground/background and returns to fast cadence on no progress, routing, shield, or low readiness');
}

// Count URL construction work on the same valid master, rather than inferring
// CPU savings from timing noise in a synthetic fixture.
{
 const raw='#EXTM3U\n'+Array.from({length:12},(_,i)=>'#EXT-X-STREAM-INF:BANDWIDTH='+i+',RESOLUTION=640x360\nstream-'+i+'.m3u8\n').join('');
 function count(code,bodyText){
   let constructions=0;
   class CountingURL extends URL{constructor(...args){super(...args);constructions++;}}
   const body=code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='));
   const install=vm.runInNewContext('('+body.slice(0,body.lastIndexOf('\n}'))+'\nreturn function(raw,base){'+bodyText+'};\n})',{...timers,URL:CountingURL});
   const test=install(scope(),()=>{});test(raw,base);return constructions;
 }
 const before=24; // historical measured baseline
 const after=count(next,'readMaster(raw,base,true);');
 assert.equal(before,24);assert.equal(after,12);
 console.log('PASS: combined parser constructs 12 rendition URLs rather than 24 for a 12-rendition master');
}

golden.finish();
