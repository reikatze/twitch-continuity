const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const engine=script.slice(findAnchor(script, 'function install('),findAnchor(script, '\nlet status='));
const root='https://usher.ttvnw.net/api/channel/hls/test.m3u8',base='https://video.ttvnw.net/live/',high=base+'high.m3u8',low=base+'low.m3u8';
const start=Date.parse('2026-12-21T09:54:30Z');
const media=(seq,date,extra='')=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-TARGETDURATION:6\n'+(Number.isFinite(date)?'#EXT-X-PROGRAM-DATE-TIME:'+new Date(date).toISOString()+'\n':'')+extra+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(seq+i)+'.ts\n').join('');
const codec='avc1.640028,mp4a.40.2';
const rend=(url,h,tokenRef='token-1')=>({url,resolution:h===1080?'1920x1080':'640x360',fps:'30',codecs:codec,bandwidth:h*1000,tokenRef,singleMaster:'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH='+h*1000+',RESOLUTION='+(h===1080?'1920x1080':'640x360')+',CODECS="'+codec+'",FRAME-RATE=30\n'+url+'\n'});
const hi=rend(high,1080),lo=rend(low,360),master=hi.singleMaster+lo.singleMaster.slice('#EXTM3U\n'.length);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(mode='advance'){
 let now=start,current=media(16455,start-12000),lowReads=0;
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {inspect,observeRoutedProgress,recoverStagnantNative,perfDelta};\n})',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const route={id:3,channel:'test',nativePinned:true,playing:true,forceSingle:true,variant:high,master:hi.singleMaster,tokenRef:hi.tokenRef,
   type:'verified-native',label:'1080p',nativeHeight:1080,nativeResolution:hi.resolution,nativeCodecs:codec,nativeFps:'30',nativeBandwidth:hi.bandwidth,nativeQualityVariants:[hi,lo]};
 const state={current:route},events=[],requests=[];
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,o)=>{
   requests.push(String(u));if(String(u).startsWith(root))return new Response(master);
   if(u===high)return new Response(current);
   if(u===low){lowReads++;const i=mode==='advance'?lowReads:1;return new Response(media(16455+i,start-12000+i*2000,mode==='marked'?'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-private"\n':''));}
   throw Error('unexpected request');
 }};
 const e=install(scope,x=>events.push(x),144,null,false,true,state);
 return {e,events,requests,scope,state,route,get lowReads(){return lowReads},set:(body)=>{current=body;},tick:async(ms)=>{now+=ms;assert.equal(await(await scope.fetch(high)).text(),current,'routed playlist must remain byte-identical');},advance:ms=>now+=ms,now:()=>now};
}
async function routedScenario(mode){
 const f=fixture(mode);await f.scope.fetch(root);
 await f.tick(0);await f.tick(2000);await f.tick(2000);
 assert(!f.events.some(x=>x.routeEvent==='playlist-stagnant'),'brief repeated playlist must not count as stagnation');
 await f.tick(2000);
 assert.equal(f.events.filter(x=>x.routeEvent==='playlist-stagnant').length,1);
 assert.equal(f.e.perfDelta.playlistStagnations,1);
 assert.equal(f.events.filter(x=>x.routeEvent==='playing').length,3,'stagnant playlist is not a playing heartbeat');
 await sleep(50);
 if(mode==='natural'){
   f.set(media(16456,start-10000));await f.tick(1000);
   assert(f.events.some(x=>x.routeEvent==='playlist-resumed'));assert.equal(f.e.perfDelta.playlistStagnationsRecovered,1);
   await sleep(2250);assert(!f.events.some(x=>x.routeEvent==='stagnation-ready'));assert.equal(f.lowReads,1);
 }else if(mode==='changed'){
   f.state.current={...f.route,id:4};f.state.cancelObsolete();await sleep(2250);
   assert(!f.events.some(x=>x.routeEvent==='stagnation-ready'));assert.equal(f.lowReads,1);
 }else{
   await sleep(2250);
   const candidate=f.events.find(x=>x.routeEvent==='stagnation-ready');
   if(mode==='advance'){
     assert(candidate);assert.equal(candidate.candidate.nativeHeight,360);assert.equal(candidate.candidate.tokenRef,'token-1');assert.equal(candidate.lastPdt,start);
     assert.equal(candidate.candidate.checkedEdge,start+4000);assert.equal(f.lowReads,2);
     assert.equal(f.e.perfDelta.stagnationAlternativesVerified,1);
     // No new probe during the rate limit and no swap in engine alone.
     await f.tick(4000);assert.equal(f.lowReads,2);assert.equal(f.state.current.id,3);
     f.state.current={...f.route,...candidate.candidate,id:4,playing:false,staleSwitch:true,staleBaselineEdge:start};
     const resetMaster=await(await f.scope.fetch(root)).text();
     assert.equal(resetMaster,lo.singleMaster);assert(f.events.some(x=>x.routeEvent==='master-routed'&&x.id===4));
   }else{
     assert(!candidate);assert(f.events.some(x=>x.routeEvent==='stagnation-exhausted'));assert.equal(f.lowReads,mode==='marked'?1:2);
   }
 }
}
async function runEngine(){
 await Promise.all(['advance','natural','changed','flat','marked'].map(routedScenario));
 console.log('PASS: actual routed HTTP-200 playlists detect sustained stagnation, preserve raw response, require two advancing clean polls, cancel on native resumption/route change, rate-limit, and withhold flat/marked alternates');
 // No trustworthy comparable date: diagnostic only, never switch by sequence alone.
 const f=fixture();let info=f.e.inspect(media(16455,NaN),high);f.e.observeRoutedProgress(f.route,media(16455,NaN),info,start);
 f.advance(3000);f.e.observeRoutedProgress(f.route,media(16455,NaN),info,start+3000);
 f.advance(3000);const st=f.e.observeRoutedProgress(f.route,media(16455,NaN),info,start+6000);
 assert(st.stagnant);await f.e.recoverStagnantNative(f.route,st);assert.equal(f.lowReads,0);
 const fresh=media(16456,NaN);f.e.observeRoutedProgress(f.route,fresh,f.e.inspect(fresh,high),start+8000);
 assert(f.events.some(x=>x.routeEvent==='playlist-resumed'));
 console.log('PASS: sequence-only stagnation remains diagnostic, missing comparable timeline withholds switching');
 const stale=fixture();stale.state.current={...stale.route,id:4,variant:low,master:lo.singleMaster,nativeHeight:360,nativeResolution:lo.resolution,nativeBandwidth:lo.bandwidth,playing:false,staleSwitch:true,checkedEdge:start+4000,staleBaselineEdge:start};
 assert.equal(await(await stale.scope.fetch(root)).text(),master,'candidate regressing during reset must not replace master');
 assert(stale.events.some(x=>x.routeEvent==='failed'&&x.id===4));assert(!stale.events.some(x=>x.routeEvent==='master-routed'));
 console.log('PASS: final reset verification rejects a candidate that regressed since its advancing verification');
}
runEngine().catch(e=>{console.error(e);process.exitCode=1});
const bufferSource=script.slice(findAnchor(script, 'function createBufferTracker('),findAnchor(script, '\nconst bufferTracker='));
const makeBuffer=vm.runInNewContext(bufferSource+'\ncreateBufferTracker');
{
 // Replay the timing/evidence in the supplied production debug export.
 // The minimal replay remains portable after the original export is removed.
 const replay=[[0,'media-waiting',2,false,0.06],[1,'media-pause',2,true,0.06],[13397,'media-canplay',4,true,0.51],[13519,'media-play',4,false,4],[13519,'media-playing',4,false,4]];
 const log={entries:replay.map(([at,event,ready,paused,ahead])=>({at,event,data:{ready,paused,ahead}}))};
 const events=[],tracker=makeBuffer((name,data)=>events.push({name,data})),v={readyState:4,paused:false};
 const waiting=log.entries.find(e=>e.event==='media-waiting'&&e.data.ahead===0.06),resume=log.entries.find(e=>e.event==='media-playing'&&e.at>waiting.at);
 for(const e of log.entries.filter(e=>e.at>=waiting.at&&e.at<=resume.at)){
   if(!e.event.startsWith('media-'))continue;Object.assign(v,{readyState:e.data.ready,paused:e.data.paused});
   tracker.event(e.event.slice(6),v,'test',e.at,true,e.data.ahead);
   if(e.event==='media-pause')assert(tracker.active(v,'test'));
 }
 assert.equal(events[0].name,'buffer-underflow-start');assert.equal(events[1].name,'buffer-underflow-paused');
 assert.equal(tracker.snapshot(resume.at).totalSeconds,13.52);assert.equal(tracker.snapshot(resume.at).autoPauses,1);assert.equal(tracker.active(v,'test'),false);
 console.log('PASS: synthetic timing replay classifies the 13.52-second episode as buffer underflow rather than ordinary pause');
}
{
 const events=[],t=makeBuffer((name,data)=>events.push({name,data})),v={paused:true,readyState:2};
 t.event('pause',v,'test',0,true,0.06);assert(!t.active(v,'test'));assert(!t.canSwitch(v,'test',4000,0.06));
 v.paused=false;t.event('waiting',v,'test',5000,true,0.06);v.paused=true;t.event('pause',v,'test',5001,true,0.06);
 assert(t.sample(v,'test',8001,true,false,0.06));assert(t.canSwitch(v,'test',8001,0.06));
 t.manual(8002);assert(!t.canSwitch(v,'test',8500,0.06));v.paused=false;t.event('waiting',v,'test',8501,true,0.06);assert(!t.active(v,'test'));
 t.event('waiting',v,'test',10000,true,0.06);v.paused=true;t.event('pause',v,'test',12001,true,0.06);assert(!t.active(v,'test'),'late viewer pause must not authorize reset');
 v.paused=false;t.event('waiting',v,'test',15000,true,0.06);assert(!t.sample(v,'other',18001,true,false,0.06));
 v.paused=false;t.event('waiting',v,'test',20000,true,0.06);v.readyState=4;assert(!t.sample(v,'test',23000,true,true,4));assert(!t.canSwitch(v,'test',23000,4));
 console.log('PASS: manual/preexisting/delayed pauses, channel changes, and naturally refilled buffers cannot authorize a switch');
}
{
 const handler=script.slice(findAnchor(script, 'function createRouteTransition('),findAnchor(script, '\nfunction endRoute('))+'\n'+script.slice(findAnchor(script, 'function handleRouteEvent('),findAnchor(script, '\ninstall(window,report'));
 const run=vm.runInNewContext(`(()=>{
 let time=5000,status='',routePhase='',routeSince=0,routeId=3,lastQuality='',shielded=null,resetCount=0;
 const AUTO_RECOVERY=true,MIN_FALLBACK_HEIGHT=144,performance={now:()=>time},document={hidden:false};
 const actualDocumentHidden=()=>document.hidden;
 const video={paused:true,readyState:2,seeking:false,ended:false},base={id:3,channel:'test',nativePinned:true,playing:true,tokenRef:'token-1',nativeHeight:1080,label:'1080p'};
 const routeState={current:{...base}},performanceTotals={stagnationSwitches:0,stagnationSwitchesSucceeded:0};
 const currentChannel=()=>'test',mainVideo=()=>video,bufferedAhead=()=>0.06,findReset=()=>()=>resetCount++;
 const playbackContext=()=>({hidden:document.hidden,pip:false,visual:!document.hidden}),recordRecoveryVisibility=()=>{},debug=()=>{},shieldChannel=()=>{},protect=()=>{},publishRoute=()=>{},endRoute=()=>{},trackContinuity=()=>{},lastBackupAt=new Map(),playbackState=new Map();
 const bufferTracker=makeBuffer(()=>{});
 ${handler}
 const candidate={variant:'low',master:'master',type:'verified-native',tokenRef:'token-1',nativeHeight:360,checkedEdge:12000};
 const ready={id:3,channel:'test',routeEvent:'stagnation-ready',candidate,lastPdt:10000};
 handleRouteEvent({id:3,channel:'test',routeEvent:'playlist-stagnant',lastPdt:10000});
 assert(routeState.current.stagnant);handleRouteEvent(ready);assert.equal(resetCount,0,'no captured underflow');
 video.paused=false;bufferTracker.event('waiting',video,'test',1000,true,0.06);video.paused=true;bufferTracker.event('pause',video,'test',1001,true,0.06);
 document.hidden=true;handleRouteEvent({...ready,lastPdt:9000});assert.equal(resetCount,0,'hidden stale epoch still rejected');document.hidden=false;
 handleRouteEvent({...ready,lastPdt:9000});assert.equal(resetCount,0,'different stale epoch');
 handleRouteEvent({...ready,candidate:{...candidate,tokenRef:'other'}});assert.equal(resetCount,0);
 handleRouteEvent({id:3,channel:'test',routeEvent:'playlist-resumed'});handleRouteEvent(ready);assert.equal(resetCount,0);
 handleRouteEvent({id:3,channel:'test',routeEvent:'playlist-stagnant',lastPdt:10000});document.hidden=true;handleRouteEvent(ready);
 assert.equal(resetCount,1,'a genuine underflow may recover in the background');assert.equal(routeState.current.nativeHeight,360);assert.equal(routeState.current.id,4);
 assert(routeState.current.staleSwitch);assert(!routeState.current.playing);assert.equal(routeState.current.staleBaselineEdge,10000);
 assert(routeState.current.qualityAfter>Date.now());handleRouteEvent(ready);assert.equal(resetCount,1);
 handleRouteEvent({id:4,channel:'test',routeEvent:'playing'});assert.equal(performanceTotals.stagnationSwitchesSucceeded,1);
 assert(!routeState.current.staleSwitch);assert(routeState.current.playing);
 })()`,{assert,makeBuffer,Date});
 console.log('PASS: page-gated rendition reset requires matching stale epoch, actual underflow in either visibility state, active route, same token and lower resolution; success and old-route events tracked');
}
{
 const src=script.slice(findAnchor(script, 'function createRenderStarvationTracker('),findAnchor(script, '\nconst renderStarvation='));
 const create=vm.runInNewContext(src+'\ncreateRenderStarvationTracker'),events=[],track=create((name,data)=>events.push({name,data})),v={};
 assert(!track(v,'test',0,true,379.26,8042,30));
 assert(!track(v,'test',5170,true,384.43,8068,30)); // ~5fps, above conservative 15% threshold
 assert(track(v,'test',10340,true,389.60,8070,30)); // 2 frames over 5.17 seconds
 assert(!track(v,'test',15500,true,394.77,8154,30)); // advancing at normal cadence again
 assert.equal(events[0].name,'render-starvation-start');assert.equal(events[1].name,'render-starvation-end');
 assert(!track(v,'test',20000,false,400,8154,30));
 console.log('PASS: recorded post-buffer frame starvation detected separately from data underflow, with no reset based on cadence alone');
}

// Validate the complete monitor path for a buffering pause: existing stall
// counters must count it without treating a viewer's later pause the same way.
{
 const src=script.slice(findAnchor(script, 'function createStableMonitorPolicy('),findAnchor(script, 'const monitorScheduler=createMonitorScheduler(monitorTick);'));
 vm.runInNewContext(`(()=>{
 let now=1000,channel='test',previous=null,lastTime=0,lastFrames=null,sameSince=0,recoverySince=0,start=0,total=0,stalls=0,ends=0;
 let quietChannel='',returningChannel='',routeSince=Date.now(),routePhase='',lastQuality='',logNoProgress=false,shielded=null,audioSnapshot=null,panel=null;
 let logProgressAt=0,logTime=null,logPresented=null,releaseAt=0,releaseCheck=null;
 const gapEvidence=[],cooldownQueue={pending:()=>false,cancel:reason=>gapEvidence.push(reason)},bufferedStallTracker={rebase:()=>gapEvidence.push('buffered')},backgroundGate={rebase:()=>gapEvidence.push('background'),sample(){},blocked:()=>false},diagnosticPauseGate={rebase:()=>gapEvidence.push('pause')},debug=(...args)=>gapEvidence.push(args);
 const playbackContext=v=>({hidden:document.hidden,pip:false,visual:!document.hidden,context:'test'}),idleSearchCoordinator={sample:()=>{},stop:()=>gapEvidence.push('idle')},idleSearchOwner=null,routedIdleOwner=null,playbackNudgeTracker={sweep:()=>{}},playbackHealth={sample:()=>{},rebase:()=>gapEvidence.push('health')},AUTO_RECOVERY=true,ALLOW_INDEPENDENT_BACKUP=true,routeRenderWatchdog={sample:()=>{},rebase:()=>gapEvidence.push('render'),wantsPlayback:()=>true,hasConfirmed:()=>true},routeState={current:null},playbackState=new Map([['test',{kind:'clean'}]]),document={hidden:false};
 const performance={now:()=>now},performanceTotals={monitorTicks:0,monitorFastTicks:0,monitorSteadyTicks:0,monitorEventTicks:0,monitorObservationGaps:0,monitorUnobservedMs:0};
 const v={currentTime:0,readyState:4,paused:false,ended:false,seeking:false,frames:0,ahead:4};
 const currentChannel=()=>channel,mainVideo=()=>v,readVideoQuality=v=>({totalVideoFrames:v.frames});
 const bufferTracker=makeBuffer(()=>{}),bufferingEligible=()=>true,bufferedAhead=v=>v.ahead,renderStarvation=()=>false;
 let sawBufferPause=false;
 const prunePageState=()=>{},trackContinuity=()=>{},publishRoute=()=>{},endRoute=()=>ends++,protect=()=>{},maybeRecover=()=>{},observePlayback=(v,channel,now,q,b)=>{if(v.paused&&b)sawBufferPause=true;},measurePageCategory=()=>{},recordPageWork=()=>{},sampleUsage=()=>{};
 ${src}
 function step(progress){now+=250;if(progress){v.currentTime+=0.25;if(!document.hidden)v.frames+=8;}return monitorTick(250);}
 for(let i=0;i<4;i++)step(true);
 v.readyState=2;v.ahead=0.06;bufferTracker.event('waiting',v,channel,now,true,v.ahead);
 v.paused=true;bufferTracker.event('pause',v,channel,now+1,true,v.ahead);
 for(let i=0;i<54;i++)step(false);
 assert.equal(stalls,1);assert(start>0);assert(sawBufferPause);
 v.paused=false;v.readyState=4;v.ahead=4;bufferTracker.event('playing',v,channel,now,true,4);step(true);
 assert.equal(start,0);assert(total>=13500);
 v.paused=true;bufferTracker.event('pause',v,channel,now,true,4);
 routeState.current={nativePinned:true,playing:true,id:8,channel};routeSince=Date.now()-20000;
 for(let i=0;i<60;i++)step(false);
 assert.equal(stalls,1,'viewer pause must not add a buffering stall');assert.equal(ends,0,'viewer pause must not trigger route transport timeout');
 // Renew active playback; two old transport observations are deliberately
 // separated from the next callback by a synthetic browser suspension.
 v.paused=false;document.hidden=true;step(true);
 routeSince=Date.now()-20000;step(false);step(false);
 const beforeTotal=total,observedAt=now;
 now+=60000;monitorTick(250,'timer',{reason:'Delayed monitor callback',elapsed:60000,observedAt});
 assert.equal(ends,0,'delayed callback cannot trigger stale transport recovery');
 assert.equal(stalls,1,'gap cannot create a synthetic stall');
 assert.equal(total,beforeTotal);
 assert.equal(performanceTotals.monitorObservationGaps,1);
 assert.equal(performanceTotals.monitorUnobservedMs,60000);
 assert(gapEvidence.includes('health')&&gapEvidence.includes('background')&&gapEvidence.includes('idle'));
 assert.equal(logProgressAt,now);
 // Once there is new evidence of a real stall and unchanged transport,
 // the same recovery remains eligible after its existing grace period.
 for(let i=0;i<10;i++)step(false);
 assert(ends>0,'fresh unchanged transport observations still authorize recovery');
 })()`,{assert,makeBuffer,Date});
 console.log('PASS: integrated monitoring counts hidden buffering-induced pauses as stalls, confirms clock/refill recovery and leaves deliberate paused playback alone');
}
{
 const factory=vm.runInNewContext('('+script.slice(findAnchor(script, 'function createDebugLog('),findAnchor(script, '\nconst debugLog='))+')');
 const log=factory(()=>1000);
 log.record({routeEvent:'stagnation-ready',channel:'private-channel',lastPdt:1234,candidate:{variant:'https://video.ttvnw.net/private-stream?sig=private-signature',master:'PRIVATE_MASTER',label:'360p',type:'verified-native',tokenRef:'token-1'}},'worker-1');
 log.add('buffer-underflow-paused',{channel:'channel-1',elapsed:1000,ahead:0.06});
 log.add('render-starvation-start',{channel:'channel-1',observedFps:0.4,expectedFps:30});
 const snapshot=log.snapshot(),text=JSON.stringify(snapshot);
 assert(!text.includes('private-channel')&&!text.includes('private-stream')&&!text.includes('private-signature')&&!text.includes('PRIVATE_MASTER'));
 assert(snapshot.entries.every(e=>e.priority));assert.equal(snapshot.entries.at(-1).data.observedFps,0.4);
 console.log('PASS: new recovery records retain private aliases, redact signed route data, and preserve buffering/cadence evidence');
}
