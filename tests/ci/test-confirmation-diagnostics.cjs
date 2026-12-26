const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const cut=(a,b)=>code.slice(findAnchor(code, a),findAnchor(code, b,findAnchor(code, a)));
const source=cut('function install(','\nlet status=');
const exposed=source.slice(0,source.lastIndexOf('\n}'))+`
scope.__test={routeEvent,healthyOptionalBackup,checkUpgrade,alignment,catalogAlignmentRejection,recordRequestRejection,recoverCatalogRendition,perfDelta,bind:(route,binding,target)=>{routeBound=route.id;catalogBinding=binding;routeNative=target;upgradeAt=Date.now();}};
}`;
const watchdog=cut('function createRouteRenderWatchdog(','function createBufferedStallTracker(');
const pageFunctions=cut('function publishRoute(','function publishLoggingMode(')+cut('function confirmQualityPlayback(','\nconst bufferedStallTracker=');
const bootstrap=cut('function makeWorkerCodecProbe(','\nlet performanceFlushId=');
const start=Date.parse('2026-12-21T16:00:00Z'),BASE='https://video.ttvnw.net/';
const descriptor=h=>({url:BASE+h+'.m3u8?session=PRIVATE_VALUE',resolution:Math.round(h*16/9)+'x'+h,codecs:'avc1.640028,mp4a.40.2',fps:'30',bandwidth:h*1000,tokenRef:'token-1',singleMaster:'#EXTM3U\n'});
const routeBase={id:4,channel:'test',playing:true,playbackConfirmed:false,nativePinned:true,variant:BASE+'native.m3u8',type:'verified-native',label:'1080p',tokenRef:'token-1',nativeHeight:1080};
function makeBridge({hidden=false,pip=false,quality=false,nativePinned=true}={}){
 let now=start;class Clock extends Date{static now(){return now;}}
 const route={...routeBase,nativePinned,type:nativePinned?'verified-native':'embed',qualitySwitch:quality},routeState={current:route},messages=[],posts=[],handlers=[];
 const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const log={mode:'adaptive',steady:true,paused:false,channel:'test',routeId:4};
 const boot=vm.runInNewContext(bootstrap+'\nworkerBootstrap',{MIN_FALLBACK_HEIGHT:144,STRICT_CONTINUITY_SEGMENTS:false,BLOCK_CONTINUITY_ENDPOINT:true,ALLOW_INDEPENDENT_BACKUP:true,ADAPTIVE_REQUEST_PROTECTION:true,routeState,loggingMode:'adaptive',engineLogState:log,performanceTotals:{workerBootstrapReuse:0},install});
 const self={fetch:async()=>new Response('native media'),location:{href:'https://www.twitch.tv/test'},postMessage:x=>posts.push(x),addEventListener:(n,fn)=>handlers.push(fn)};
 const worker=vm.createContext({self,importScripts(){},URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 new vm.Script(boot('blob:worker')).runInContext(worker);
 const workerRoute=()=>vm.runInContext('__tcRoute.current',worker);
 const send=data=>{const copy=structuredClone(data);messages.push(copy);for(const fn of handlers)fn({data:copy,stopImmediatePropagation(){}});};
 const pageEnv={routeState,engineLogState:log,currentChannel:()=>route.channel,routedWorkers:new Set([{deref:()=>({postMessage:send})}]),performanceTotals:{routeConfirmationPublishes:0,routesRendered:0,routeRenderPending:0,routeBackgroundClockConfirmed:0,routeClockAdvanced:0},debug:()=>{},debugLog:{alias:x=>x},recordRecoveryVisibility(){},QUALITY:quality,AUTO_RECOVERY:true};
 const page=vm.runInNewContext('let status="",routePhase="",qualitySuccesses=0,lastQuality="";\n'+watchdog+'\n'+pageFunctions+'\n({watch:routeRenderWatchdog,confirm:confirmRoutePlayback,quality:()=>qualitySuccesses})',pageEnv);
 const video={currentTime:0,videoWidth:1920,videoHeight:1080,readyState:4,paused:false,seeking:false,ended:false};
 const advance=n=>{now+=n;};
 const tick=(t,frames,context={hidden,pip})=>{video.currentTime=t/1000;page.watch.sample(video,'test',route,t,{...context,frames});};
 return {route,routeState,messages,posts,workerRoute,api:self.__test,page,pageEnv,send,advance,tick,now:()=>now,flush:()=>vm.runInContext('__tcLog.flushPerformance();__tcReport.flush()',worker)};
}
// Actual page publishRoute -> structured-cloned workerBootstrap message ->
// engine routeEvent. The old implementation left worker.playbackConfirmed false.
for(const ctx of [{hidden:false,pip:false},{hidden:false,pip:true},{hidden:true,pip:false},{hidden:true,pip:true},{quality:true},{nativePinned:false}]){
 const f=makeBridge(ctx);
 assert.equal(f.workerRoute().playbackConfirmed,false);
 f.api.routeEvent(f.workerRoute(),'playing');assert.equal(f.api.perfDelta.routeHeartbeatUnconfirmed,1);
 assert.equal(f.page.confirm('pending',f.route,{}),false);assert.equal(f.messages.length,0);
 assert.equal(f.page.confirm('rendered',{...f.route,id:99},{height:1080}),false);assert.equal(f.messages.length,0);
 f.tick(0,0);f.tick(500,15);
 assert.equal(f.route.playbackConfirmed,true);assert.equal(f.workerRoute().playbackConfirmed,true);
 assert.equal(f.messages.filter(m=>Object.hasOwn(m,'__continuityRoute')).length,1);
 assert.equal(f.pageEnv.performanceTotals.routeConfirmationPublishes,1);
 if(ctx.quality){assert.equal(f.page.quality(),1);assert.equal(f.workerRoute().qualitySwitch,false);}
 f.tick(1000,30);f.page.confirm('rendered',f.route,{height:1080});
 assert.equal(f.messages.length,1,'confirmation and quality flags must not publish twice');
 if(!f.route.nativePinned){
  // Backup optimization also requires fresh page-owned evidence and a bound route.
  f.api.bind(f.workerRoute(),null,{root:{},url:BASE+'native.m3u8'});
  f.send({__continuityBackgroundPolicy:{channel:'test',routeId:4,moving:true,at:f.now(),hidden:false}});
  assert(f.api.healthyOptionalBackup(f.workerRoute()));
 }
 f.api.routeEvent(f.workerRoute(),'playing');f.advance(1000);f.api.routeEvent(f.workerRoute(),'playing');assert.equal(f.api.perfDelta.routeHeartbeatsSkipped,1);f.advance(2000);f.api.routeEvent(f.workerRoute(),'playing');
 assert.equal(f.posts.filter(p=>p.__localContinuity?.routeEvent==='playing').length,3);
 assert.equal(f.posts.at(-1).__localContinuity.compactHeartbeat,true);
 assert.equal(f.api.perfDelta.routeHeartbeatChecks,4);assert.equal(f.api.perfDelta.routeHeartbeatEligible,3);assert.equal(f.api.perfDelta.compactRouteHeartbeats,1);
 f.send({__continuityLogging:'verbose'});f.api.routeEvent(f.workerRoute(),'playing');assert(!f.posts.at(-1).__localContinuity.compactHeartbeat);assert.equal(f.api.perfDelta.routeHeartbeatDetailRequired,1);
 f.flush();
}
console.log('PASS: actual page watchdog -> cloned worker route message -> compact heartbeat; all four contexts, native and backup, pending/stale/duplicate and quality confirmation');
const media=(seq=100,offset=0,extra='')=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-PROGRAM-DATE-TIME:'+new Date(start+offset).toISOString()+'\n'+extra+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(seq+i)+'.ts\n').join('');
const marker='#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-PRIVATE_MARKER"\n',upcoming='#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-future",START-DATE="'+new Date(start+14000).toISOString()+'",DURATION=4\n';
function fallbackFixture(){
 const ds=[1080,720,480,360,160].map(descriptor),route={...routeBase,variant:ds[0].url,playbackConfirmed:true,master:ds[0].singleMaster},state={current:route};
 const contents=new Map(ds.map(d=>[d.url,media()])),requests=[],events=[],log={mode:'adaptive'};
 const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,opts)=>{requests.push(String(u));const data=contents.get(String(u));if(typeof data==='function')return data(opts);return new Response(data);}};
 install(scope,e=>events.push(e),144,null,false,true,state,true,log);
 const binding={id:route.id,entries:new Map(ds.map(d=>[d.url,d])),last:{d:ds[0],text:media()},recovering:false};
 scope.__test.bind(route,binding,{url:route.variant,root:{}});
 return {api:scope.__test,route,ds,state,contents,requests,events,binding,checks:()=>events.filter(e=>e.catalogFallbackCheck),go:()=>scope.__test.recoverCatalogRendition(route,binding,ds[0],'Exposed rendition no longer verified'),flush:()=>log.flushPerformance()};
}
(async()=>{
 {
  const f=fallbackFixture();
  f.contents.set(f.ds[1].url,media(100,0,marker));f.contents.set(f.ds[2].url,media(100,0,upcoming));
  await f.go();const byHeight=Object.fromEntries(f.checks().map(e=>[e.qualityHeight,e]));
  assert.equal(byHeight[720].result,'Continuity markers present');assert.equal(byHeight[480].result,'Continuity marker imminent');
  assert.equal(byHeight[480].upcomingSeconds,2);
  assert.equal(byHeight[360].outcome,'verified');assert.equal(byHeight[160].outcome,'not-checked');
  assert.equal(f.requests.length,3);assert(!f.requests.includes(f.ds[4].url));
  assert(f.events.some(e=>e.routeEvent==='catalog-fallback-ready'&&e.qualityHeight===360));
  assert.equal(f.api.perfDelta.catalogFallbackNotChecked,1);assert.equal(f.api.perfDelta.catalogFallbackRejected,2);assert.equal(f.api.perfDelta.catalogFallbackVerified,1);
  const createLog=vm.runInNewContext('('+cut('function createDebugLog(','\nconst debugLog=')+')',{TextEncoder});
  const log=createLog();for(const event of f.checks())log.record(event,'worker-1');
  const entries=log.snapshot().entries;assert.equal(entries.length,4);assert(entries.every(e=>e.event==='catalog-fallback-check'&&e.priority));
  assert(!JSON.stringify(entries).includes('PRIVATE_VALUE'));assert(!JSON.stringify(entries).includes('PRIVATE_MARKER'));assert.equal(entries[1].data.upcomingSeconds,2);
  f.flush();
 }
 {
  const f=fallbackFixture();
  f.contents.set(f.ds[1].url,media(100,-4000));f.contents.set(f.ds[2].url,media(100,0,'#EXT-X-KEY:METHOD=NONE\n'));f.contents.set(f.ds[3].url,()=>new Response('PRIVATE_BODY',{status:503}));
  await f.go();const byHeight=Object.fromEntries(f.checks().map(e=>[e.qualityHeight,e]));
  assert.equal(byHeight[720].result,'Behind previously verified live edge');assert.equal(byHeight[720].edgeLagSeconds,4);
  assert.equal(byHeight[480].result,'Stateful HLS tags prevent safe catalog alignment');assert.equal(byHeight[360].result,'HTTP 503');
  assert(f.events.some(e=>e.routeEvent==='failed'));assert(!JSON.stringify(f.checks()).includes('PRIVATE_BODY'));
  f.flush();
 }
 {
  const f=fallbackFixture();
  f.contents.set(f.ds[1].url,()=>new Promise(r=>setTimeout(()=>r(new Response(media())),1150)));
  f.api.recordRequestRejection(f.ds[2].url,'media',{channel:'test'},403);
  f.contents.set(f.ds[3].url,media(100,0,'#EXT-X-ENDLIST\n'));
  await f.go();const byHeight=Object.fromEntries(f.checks().map(e=>[e.qualityHeight,e]));
  assert.equal(byHeight[720].outcome,'not-completed');assert.equal(byHeight[720].result,'Verification deadline expired');
  assert.equal(byHeight[480].outcome,'deferred');assert.equal(byHeight[360].result,'Playlist has ended');
  assert(!f.requests.includes(f.ds[2].url));assert.equal(f.checks().length,4);
  await new Promise(r=>setTimeout(r,220));assert.equal(f.checks().length,4,'late completion cannot emit duplicate outcome');
  f.flush();
 }
 console.log('PASS: fallback check diagnostics preserve three-probe budget, selection and deadlines, distinguish markers/imminence, alignment, lag, HTTP error and deferred/unchecked/late outcomes, retain sanitized event data');
})().catch(e=>{console.error(e);process.exitCode=1});
