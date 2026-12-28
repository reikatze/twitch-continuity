const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const cut=(a,b)=>script.slice(findAnchor(script, a),findAnchor(script, b,findAnchor(script, a)));
const engine=cut('function install(','\nlet status=');
const expose=names=>engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {'+names+'};\n}';
const controls=cut('let loggingMode=','function debug(event,');
const report=cut('const report=(event','const MIN_FALLBACK_HEIGHT=');
{
 // Synthetic healthy route heartbeat sequence; no diagnostic recordings.
 const entries=Array.from({length:600},(_,i)=>({at:400000+i*250,source:'worker-1',data:{id:2,channel:'channel-1'}}));
 const result=vm.runInNewContext(`(()=>{
 let now=0,handled=0,recorded=0,signalled=0,stopped=0,routedIdleOwner=null;
 class Clock extends Date{static now(){return now;}}
 const performance={now:()=>now},performanceTotals={logSuppressed:0},currentChannel=()=> 'channel-1',playbackState=new Map([['channel-1',{kind:'clean'}]]),routeState={current:{id:2,channel:'channel-1',playbackConfirmed:true,playing:true,nativePinned:true}},idleSearchCoordinator={stop:()=>stopped++},handleRouteEvent=()=>handled++,signalMonitor=()=>signalled++,debugLog={record:()=>recorded++};
 ${controls.replaceAll('Date.now()', 'Clock.now()')}
 ${report.replaceAll('Date.now()', 'Clock.now()')}
 Object.assign(engineLogState,{steady:true,routeId:2,channel:'channel-1'});
 for(const e of entries){now=e.at;report({routeEvent:'playing',...e.data},e.source,e.at);}
 assert.equal(handled,entries.length);assert.equal(stopped,entries.length);assert.equal(signalled,entries.length);assert.equal(routedIdleOwner.at,entries.at(-1).at);
 const before=recorded;assert(before<entries.length/3);
 now+=1;report({routeEvent:'rendition-requested',id:2,channel:'channel-1'},'worker-1',now);
 now+=1;report({routeEvent:'playing',id:2,channel:'channel-1'},'worker-1',now);assert.equal(recorded,before+2,'transition and immediate next heartbeat retain full detail');
 loggingMode='verbose';now+=1;report({routeEvent:'playing',id:2,channel:'channel-1'},'worker-1',now);assert.equal(recorded,before+3);
 return {before,handled,skipped:performanceTotals.steadyRouteLogsSkipped};
 })()`,{assert,entries});
 console.log('PASS: synthetic healthy-route replay: '+entries.length+' operational heartbeats retained, '+result.before+' routine entries kept, '+result.skipped+' redundant entries suppressed; transition/verbose retain detail');
}
{
 // The real monitor snapshot logger retains changes immediately and
 // heartbeat summaries at 15 s, without slowing stall evidence.
 const source=cut('let logVideo=null,','\nfor(const name of [\'playing\',');
 vm.runInNewContext(`(()=>{
 const performanceTotals={},events=[],qualityReads={count:0};let routePhase='Healthy',loggingMode='adaptive',detailedUntil=0,shielded=null;
 const routeState={current:null},playbackState=new Map([['test',{kind:'clean'}]]),debugLog={alias:()=> 'channel-1'},debug=(name,data)=>events.push(name),quietStats=()=>({}),bufferedAhead=()=>4,playbackContext=()=>{throw Error('context must be shared')},readVideoQuality=()=>{throw Error('quality must be shared')};
 ${source}
 const v={currentTime:0,videoWidth:1920,videoHeight:1080,readyState:4,networkState:2,paused:false,seeking:false,ended:false,muted:false,volume:1};
 const context={hidden:true,pip:true,visual:true,context:'background-pip'};
 const sample=(time,steady=true)=>observePlayback(v,'test',time,{totalVideoFrames:Math.round(v.currentTime*30),droppedVideoFrames:0},false,context,Math.round(v.currentTime*30),steady);
 for(let t=0;t<=60000;t+=500){v.currentTime=t/1000;sample(t);}
 assert.equal(events.filter(x=>x==='video-state').length,5);
 assert.equal(performanceTotals.steadyVideoLogsSkipped,8);
 v.videoHeight=720;v.currentTime=60.5;sample(60500);assert.equal(events.filter(x=>x==='video-state').length,6);
 for(let t=61000;t<=65000;t+=500)sample(t,false);
 assert(events.includes('no-playback-progress'),'stall detection cannot be slowed');
 const count=events.filter(x=>x==='video-state').length;loggingMode='verbose';v.currentTime=66;sample(66000);v.currentTime=71;sample(71000);assert(events.filter(x=>x==='video-state').length>=count+2);
 })()`,{assert,Date});
 console.log('PASS: shared context/frame sample, 15 s Adaptive snapshots, immediate dimension changes and stalls, unchanged Verbose sampling');
}
{
 let now=0,nextId=0;const timers=new Map(),events=[],scope={fetch:async()=>new Response(''),location:{href:'https://www.twitch.tv/test'}};
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+expose('bump,peak,requestDiagnostic,samplePlaylist,inspect,perfDelta')+')',{URL,Response,AbortController,Date:Clock,Promise,setTimeout:(fn,ms)=>{timers.set(++nextId,{fn,at:now+ms});return nextId;},clearTimeout:key=>timers.delete(key)});
 const route={current:{id:5,channel:'test',nativePinned:true}},state={mode:'verbose'},api=install(scope,e=>events.push(e),144,null,false,true,route,true,state);
 function run(){assert.equal(timers.size,1);const [id,{fn,at}]=timers.entries().next().value;timers.delete(id);now=at;fn();}
 api.bump('networkRequests',2);api.peak('peakRoots',2);assert.equal(timers.values().next().value.at,1000);run();
 state.updateTelemetry({steady:true,paused:false,channel:'test',routeId:5});
 for(let i=0;i<4;i++)api.bump('networkRequests');
 api.peak('peakRoots',2);assert.equal(timers.values().next().value.at,9000);run();
 const perf=events.filter(e=>e.performanceCounters);assert.equal(perf.length,2);assert.equal(perf[1].counters.networkRequests,4);assert.equal(Object.keys(perf[1].peaks).length,0);
 api.bump('networkRequests',9);assert(timers.size);state.updateTelemetry({steady:false,paused:false,channel:'test',routeId:5});assert(!timers.size);assert.equal(events.at(-1).counters.networkRequests,9);
 api.bump('networkRequests',7);assert(state.flushPerformance());assert(!timers.size);assert.equal(events.at(-1).counters.networkRequests,7);assert(!state.flushPerformance(),'no double count');
 state.updateTelemetry({steady:false,paused:true,channel:'test',routeId:5});
 const url='https://video.ttvnw.net/test.m3u8',body='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,live\n1.ts\n#EXTINF:2,live\n2.ts\n';
 api.requestDiagnostic('player-playlist','HTTP 200',now,url,{channel:'test'});
 api.samplePlaylist('verified-native',body,url,api.inspect(body,url),{channel:'test',id:5});
 assert.equal(events.filter(e=>e.requestMetric||e.playlistSample).length,0);assert.equal(api.perfDelta.pausedWorkerDiagnosticsSkipped,2);
 api.requestDiagnostic('player-playlist','HTTP 503',now,url,{channel:'test'});assert(events.at(-1).requestMetric);
 api.requestDiagnostic('player-playlist','HTTP 200',now,url,{channel:'other'});assert(events.at(-1).requestMetric);
 route.current={id:6,channel:'test'};api.requestDiagnostic('player-playlist','HTTP 200',now,url,{channel:'test'});assert(events.at(-1).requestMetric,'stale pause never silences new route');
 state.flushPerformance();
 console.log('PASS: real engine counter batching at 1/4 s, exact totals/peak deltas, transition and export flush, scoped pause suppression before metric construction; failures and new routes unaffected');
}
{
 // Exercise the live background bridge, not only its pure restart guard.
 const source=cut('function createBackgroundRestartGuard(','\nfunction requestDelayed(');
 const res=vm.runInNewContext(`(()=>{
 let now=0,channel='test',hidden=true,scans=0,contexts=0,channelReads=0;
 const v={currentTime:0,readyState:4,paused:false,seeking:false,ended:false};
 const currentChannel=()=>{channelReads++;return channel},mainVideo=()=>{scans++;return v},playbackContext=()=>{contexts++;return {hidden,pip:true,visual:true,context:hidden?'background-pip':'foreground-pip'}};
 const performance={now:()=>now},performanceTotals={backgroundPolicyMessages:0},playbackState=new Map([['test',{kind:'clean'}]]),routeState={current:{id:2,channel:'test',playing:true}},routeRenderWatchdog={wantsPlayback:()=>true},debug=()=>{},messages=[];
 const routedWorkers=new Set([{deref:()=>({postMessage:data=>messages.push([now,data.__continuityBackgroundPolicy])})}]);
 ${source}
 const context={hidden:true,pip:true,visual:true,context:'background-pip'};
 for(let i=0;i<=40;i++){now=i*250;v.currentTime=i*.25;backgroundGate.sample(v,channel,routeState.current,now,context,i*8);}
 assert.equal(scans,0);assert.equal(contexts,0);assert.equal(channelReads,0);
 assert.equal(messages[0][1].preserve,false);assert.equal(messages[1][1].preserve,true);
 for(let i=2;i<messages.length;i++)assert.equal(messages[i][0]-messages[i-1][0],2500);
 assert.equal(performanceTotals.backgroundPolicyMessages,messages.length);
 hidden=false;backgroundGate.foreground();assert.equal(messages.at(-1)[1].hidden,false);
 return {sent:messages.length};
 })()`,{assert,Date});
 console.log('PASS: actual background policy bridge sends '+res.sent+' transition/heartbeat messages, reuses monitor context with zero redundant video/channel/context lookups, preserves 2.5 s evidence refresh');
}
(async()=>{
 // Test asynchronous export handshake, correct per-worker matching and timeout.
 const src=cut('let performanceFlushId=0;','const NativeWorker=');
 const scope={engineLogState:{flushPerformance:()=>scope.flushed++},flushed:0,routedWorkers:new Set(),setTimeout,clearTimeout,Promise};
 const api=vm.runInNewContext(src+'\n({flushPerformanceForExport,performanceFlushPending})',scope);
 const good={deref:()=>({postMessage:msg=>setTimeout(()=>api.performanceFlushPending.get(msg.__continuityFlushPerformance)?.(good),1)})};
 const dead={deref:()=>({postMessage:()=>{}})};
 const broken={deref:()=>({postMessage:()=>{throw Error('closed')}})};
 scope.routedWorkers.add(good);scope.routedWorkers.add(dead);scope.routedWorkers.add(broken);
 const result=await api.flushPerformanceForExport(30);assert.equal(scope.flushed,1);assert.equal(result.requested,3);assert.equal(result.responded,1);assert.equal(result.unavailable,1);assert.equal(result.timedOut,1);assert.equal(api.performanceFlushPending.size,0);
 // Verify actual worker boot message orders pending counters before ack.
 const install=vm.runInNewContext('('+engine+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
 const bootSource=cut('function makeWorkerCodecProbe(','\nlet performanceFlushId=');
 const boot=vm.runInNewContext(bootSource+'\nworkerBootstrap',{MIN_FALLBACK_HEIGHT:144,STRICT_CONTINUITY_SEGMENTS:false,BLOCK_CONTINUITY_ENDPOINT:true,ALLOW_INDEPENDENT_BACKUP:true,ADAPTIVE_REQUEST_PROTECTION:true,routeState:{current:null},loggingMode:'adaptive',engineLogState:{mode:'adaptive',steady:true,paused:false,channel:'test',routeId:null},performanceTotals:{workerBootstrapReuse:0},install});
 const posts=[],listeners=[],self={fetch:async()=>new Response('abc',{headers:{'content-length':'3'}}),location:{href:'https://www.twitch.tv/test'},postMessage:x=>posts.push(x),addEventListener:(name,fn)=>listeners.push(fn)};
 const worker=vm.createContext({self,importScripts(){},URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
 new vm.Script(boot('blob:worker')).runInContext(worker);
 await self.fetch('https://video.ttvnw.net/media.ts');
 for(const listener of listeners)listener({data:{__continuityFlushPerformance:77},stopImmediatePropagation(){}});
 assert(posts.some(x=>x.__localContinuity?.performanceCounters));assert.equal(posts.at(-1).__continuityPerformanceFlushed,77);
 const perf=posts.find(x=>x.__localContinuity?.performanceCounters).__localContinuity;assert.equal(perf.counters.playbackBytes,3);
 console.log('PASS: actual worker export flush orders counters before ack; bounded export reports missing/closed workers, cleans up pending requests');
})().catch(e=>{console.error(e);process.exitCode=1});

(async()=>{
 // Execute the actual export function with a local, synthetic payload and a
 // fake download anchor. Successful downloads must not leave a status notice.
 const source=cut('async function exportDebugLog()','\nlet logNotice=');
 const empty=()=>({}),zero=()=>0;
 let downloads=0,refreshes=0,body,fail=false;
 const scope={
  flushPerformanceForExport:async()=>{if(fail)throw Error('synthetic export failure');return {requested:1,responded:1};},
  diagnosticPauseGate:{paused:false,snapshot:empty},
  qualityCapabilityProbe:{sample(){},snapshot:empty},mainVideo:()=>null,currentChannel:()=> 'test',playbackContext:empty,
  routeState:{current:null},debug(){},videoSnapshot:empty,loggingMode:'adaptive',configurableOptions:{active:{}},
  performance:{now:zero},quietStats:empty,quietTailGate:{snapshot:empty},shieldMode:()=> 'inactive',shielded:null,
  foregroundVisibility:{snapshot:()=>({active:true,hidden:true})},backgroundGate:{snapshot:empty},playbackHealth:{snapshot:()=>({fixture:{restartPlayback:{resumed:1},verifiedViewingRecovery:{succeeded:0}}})},
  recoveryVisibilityStats:{},recoveryContextStats:{},playbackNudgeTracker:{snapshot:empty},performanceTotals:{},
  bufferTracker:{snapshot:empty},qualityChecks:0,qualityAttempts:0,qualitySuccesses:0,qualityRollbacks:0,
  standbyChecks:0,standbySwitches:0,continuityTracker:{snapshot:empty},
  performanceSnapshot:()=>({networkCoverage:{playback:{sizeAvailablePercent:51.94}}}),
  debugLog:{snapshot:()=>({entries:[]}),exportReplacer:(_,value)=>value},
  Blob:class{constructor(parts){body=JSON.parse(parts[0]);}},
  URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}},
  document:{documentElement:{append(){}},createElement:()=>({click(){downloads++;},remove(){}})},
  setTimeout(){},refreshOverlayNow(){refreshes++;},logNotice:'Issue marked'
 };
 const exportLog=vm.runInNewContext(source+'\nexportDebugLog',scope);
 await exportLog();
 assert.equal(downloads,1);assert.equal(scope.logNotice,'');assert.equal(refreshes,1);
 assert.equal(body.playbackHealth.byContext.fixture.restartPlayback.resumed,1);
 assert.equal(body.foregroundEmulation.hidden,true);
 assert.equal(body.performance.networkCoverage.playback.sizeAvailablePercent,51.94);
 fail=true;await exportLog();assert.equal(downloads,1);assert.equal(scope.logNotice,'Export failed; try again');assert.equal(refreshes,2);
 console.log('PASS: diagnostic download clears success notice, preserves failure notice, exports independent recovery and coverage summaries');
})().catch(e=>{console.error(e);process.exitCode=1});
