const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('twitch-continuity.user.js','utf8');
function slice(a,b){return src.slice(findAnchor(src, a),findAnchor(src, b,findAnchor(src, a)+a.length));}
function extract(a,b,n){return vm.runInNewContext(slice(a,b)+'\n'+n);}
const makeHealth=extract('function createPlaybackHealthTracker(','const playbackHealth=','createPlaybackHealthTracker');
const makeNudges=extract('function createNudgeTracker(','function recoveryErrorName(','createNudgeTracker');
const makeWatch=extract('function createRouteRenderWatchdog(','function createBufferedStallTracker(','createRouteRenderWatchdog');
{
 // Execute the actual page route controller, including the quality transaction
 // and watchdog confirmation; replay the synthetic upgrade trigger.
 const handler=slice('function createRouteTransition(','\ninstall(window,report');
 const confirm=slice('function confirmQualityPlayback(','const routeRenderWatchdog=');
 const triggerAt=60000;
 const run=vm.runInNewContext(`(()=>{
 let time=${triggerAt},status='',routePhase='',routeSince=0,routeId=2,lastQuality='',returningChannel='',routeCooldown=0,quietChannel='',delaySwitches=0,liveReturns=0,qualityAttempts=0,qualitySuccesses=0,qualityRollbacks=0,standbySwitches=0;
 const doc={hidden:true,pip:true},Date={now:()=>time},performance={now:()=>time},AUTO_RECOVERY=true,MIN_FALLBACK_HEIGHT=144;
 const events=[],resets=[],nativeReturnHold=new Map(),lastBackupAt=new Map(),playbackState=new Map(),recentEvents=new Map();
 const performanceTotals={optionalResetsDeferred:0,nativeReturnsDeferred:0,qualityRollbacksRendered:0};
 const video={currentTime:20.1,paused:false,readyState:4,videoHeight:360,videoWidth:640,seeking:false,ended:false,ahead:5.85};
 const base={id:2,channel:'test',nativePinned:true,playing:true,tokenRef:'token-1',variant:'old',master:'oldMaster',nativeHeight:360,label:'360p',nativeQualityVariants:[],qualityAfter:0,checkedEdge:1000};
 const routeState={current:{...base}},currentChannel=()=> 'test',mainVideo=()=>video,bufferedAhead=v=>v?.ahead||0,playbackContext=()=>({hidden:doc.hidden,pip:doc.pip,visual:true,context:doc.hidden?'background-pip':'foreground-pip'});
 const findReset=()=>()=>resets.push(routeState.current?.id??null),debug=(event,data)=>events.push({event,data}),recordRecoveryVisibility=()=>{},shieldChannel=()=>{},protect=()=>{},publishRoute=()=>{},trackContinuity=()=>{};
 const bufferTracker={canSwitch:()=>false};
 ${handler}
 ${confirm}
 const actions=[],routeRenderWatchdog=makeWatch((kind,route,data)=>confirmQualityPlayback(kind,route,data),(kind,route)=>{actions.push(kind);if(kind==='reset')endRoute('startup failed',false);});
 routeRenderWatchdog.sample(video,'test',routeState.current,time-1000,{hidden:true,pip:true,frames:600});
 video.currentTime+=1;routeRenderWatchdog.sample(video,'test',routeState.current,time,{hidden:true,pip:true,frames:630});
 const candidate={variant:'high',master:'highMaster',type:'verified-native',tokenRef:'token-1',nativeHeight:1080,checkedEdge:2000,label:'1080p'};
 const ready={id:2,channel:'test',routeEvent:'quality-ready',candidate};
 handleRouteEvent(ready);assert.equal(resets.length,0);assert.equal(qualityAttempts,0);assert.equal(performanceTotals.optionalResetsDeferred,1);
 time+=90000;handleRouteEvent(ready);assert.equal(resets.length,0,'unlimited background defer, not 45-second expiry');
 // Fresh foreground offer, not replay of a cached candidate.
 doc.hidden=false;handleRouteEvent(ready);assert.equal(resets.length,1);assert.equal(qualityAttempts,1);assert(routeState.current.qualitySwitch);assert.equal(routeState.current.qualityRollback.variant,'old');
 handleRouteEvent({id:3,channel:'test',routeEvent:'playing'});assert.equal(qualitySuccesses,0);assert(routeState.current.qualityRollback);
 // Old resolution advancing must not commit the new quality.
 video.currentTime=0;video.readyState=4;video.videoHeight=360;video.paused=false;
 routeRenderWatchdog.sample(video,'test',routeState.current,time+1000,{frames:0});
 video.currentTime=1;routeRenderWatchdog.sample(video,'test',routeState.current,time+2000,{frames:30});assert.equal(qualitySuccesses,0);
 // A received playlist without actual rendered media must still roll back.
 video.videoHeight=0;video.readyState=0;video.paused=false;video.currentTime=0;
 for(const step of [3000,5000,8000,11000,13000])routeRenderWatchdog.sample(video,'test',routeState.current,time+step,{frames:0});
 assert.deepEqual(actions,['play','reset']);assert.equal(qualityRollbacks,1);assert.equal(routeState.current.variant,'old');assert(routeState.current.qualityRestoring);assert(!routeState.current.qualitySwitch);assert.equal(qualitySuccesses,0);
 handleRouteEvent({id:4,channel:'test',routeEvent:'playing'});assert(routeState.current.qualityRestoring);
 video.videoHeight=360;video.readyState=4;video.paused=false;video.currentTime=0;routeRenderWatchdog.sample(video,'test',routeState.current,time+14000,{frames:0});
 video.currentTime=1;routeRenderWatchdog.sample(video,'test',routeState.current,time+15000,{frames:30});
 assert.equal(performanceTotals.qualityRollbacksRendered,1);assert(!routeState.current.qualityRestoring);
 // New foreground upgrade, then real advancing 1080p confirms only once.
 time+=100000;handleRouteEvent({...ready,id:4});assert(routeState.current.qualitySwitch);
 handleRouteEvent({id:5,channel:'test',routeEvent:'playing'});
 video.videoHeight=1080;video.currentTime=0;routeRenderWatchdog.sample(video,'test',routeState.current,time+1000,{frames:0});
 video.currentTime=1;routeRenderWatchdog.sample(video,'test',routeState.current,time+2000,{frames:30});
 assert.equal(qualitySuccesses,1);assert(!routeState.current.qualitySwitch);assert.equal(routeState.current.qualityRollback,null);
 video.currentTime=2;routeRenderWatchdog.sample(video,'test',routeState.current,time+3000,{frames:60});assert.equal(qualitySuccesses,1);
 // Independent route optional returns and source upgrades are also deferred.
 routeState.current={...base,id:6,nativePinned:false,playing:true};doc.hidden=true;
 const resetCount=resets.length;
 handleRouteEvent({...ready,id:6,routeEvent:'live-ready'});handleRouteEvent({...ready,id:6,routeEvent:'upgrade'});assert.equal(resets.length,resetCount);
 // Active-route emergency marker failure is never deferred.
 handleRouteEvent({id:6,channel:'test',routeEvent:'failed',reason:'Backup gained Continuity markers'});
 assert.equal(resets.length,resetCount+1);assert.equal(routeState.current,null);
 })()`,{assert,makeWatch});
 console.log('PASS: actual logged background upgrade trigger deferred indefinitely; foreground upgrade transaction, wrong-height guard, routed-but-unrendered rollback, real render commit and emergency fallback');
}
{
 let now=0,valid=true,events=[];
 const n=makeNudges((kind,data)=>events.push({kind,data}),()=>now);
 const bg={hidden:true,pip:true,context:'background-pip'},fg={hidden:false,pip:true,context:'foreground-pip'};
 const a=n.begin({kind:'startup-empty',id:3,channel:'test',context:bg,current:()=>valid});
 now=5000;n.sweep(bg);assert.equal(n.snapshot().pending,1);assert(events.some(e=>e.kind==='pending'));
 valid=false;now=5100;n.sweep(bg);assert.equal(n.snapshot().obsolete,1);
 const b=n.begin({kind:'startup-empty',id:4,channel:'test',context:bg,current:()=>true});
 now=23000;assert.equal(n.settle(a,true,fg),false);assert.equal(n.settle(b,true,fg),true);
 const s=n.snapshot();assert.equal(s.accepted,1);assert.equal(s.obsolete,1);assert.equal(s.lateObsoleteSettlements,1);assert.equal(s.pending,0);assert.equal(s.byOutcomeContext['foreground-pip'].accepted,1);
 const accepted=events.find(e=>e.kind==='accepted');assert.equal(accepted.data.requestContext,'background-pip');assert.equal(accepted.data.outcomeContext,'foreground-pip');
 const c=n.begin({kind:'startup-empty',id:5,channel:'test',context:bg,current:()=>true});n.invalidate(bg,'Viewer playback interaction');assert.equal(n.settle(c,true,fg),false);
 console.log('PASS: pending play promises, obsolete route or manual interaction, delayed foreground resolution and outcome context are distinct');
}
{
 const h=makeHealth(),video={currentTime:0,paused:false,readyState:4,seeking:false,ended:false};
 let now=0,frames=0,mode='foreground-no-pip';
 const tick=(advance=true,expected=true,shield=false,dt=500,routeId=1)=>{now+=dt;if(advance){video.currentTime+=dt/1000;if(mode!=='background-no-pip')frames+=dt/1000*30;}h.sample(now,mode,video,'test',{expected,shield,frames,routeId,verified:true});};
 for(const m of ['foreground-no-pip','foreground-pip','background-no-pip','background-pip']){
   mode=m;h.rebase(now,m);for(let i=0;i<12;i++)tick();
 }
 let s=h.snapshot();for(const m of Object.keys(s)){assert(s[m].playingSeconds>=5);assert.equal(s[m].stallEpisodes,0);}
 assert.equal(s['foreground-pip'].observedFps,30);assert.equal(s['background-no-pip'].observedFps,null);
 video.currentTime=0;video.readyState=0;h.reset(now,mode,'quality',2,'test');
 for(let i=0;i<8;i++)tick(false,true,true,500,2);
 s=h.snapshot();assert.equal(s[mode].stallEpisodes,1);assert(s[mode].stalledSeconds>=2.5);assert.equal(s[mode].restartsPending,1);
 mode='foreground-pip';h.rebase(now,mode);video.readyState=4;
 for(let i=0;i<4;i++)tick(true,true,false,500,2);
 s=h.snapshot();assert.equal(s['background-pip'].restartsSucceeded,1);assert.equal(s['foreground-pip'].restartsConfirmedHere,1);
 video.paused=true;for(let i=0;i<10;i++)tick(false,false,false,500,2);
 assert.equal(h.snapshot()[mode].stallEpisodes,0);assert(h.snapshot()[mode].pausedSeconds>=4);
 h.rebase(now+60000,mode);now+=60000;assert(h.snapshot()[mode].unknownSeconds>=60);
 h.reset(now,mode,'quality',3,'test');h.resetFailed(mode,'quality',3);assert.equal(h.snapshot()[mode].restartsFailed,1);
 h.reset(now,mode,'quality',4,'test');h.reset(now+100,mode,'native',4,'test');assert.equal(h.snapshot()[mode].restartsSuperseded,1);
 now+=21000;tick(false,true,false,500,null);assert.equal(h.snapshot()[mode].restartsTimedOut,1);
 for(const b of Object.values(h.snapshot()))assert(Math.abs(b.timeSeconds-(b.playingSeconds+b.suppressedPlayingSeconds+b.stalledSeconds+b.waitingSeconds+b.pausedSeconds+b.unknownSeconds))<0.05,'time buckets reconcile');
 console.log('PASS: per-context duration/frame evidence, stall versus pause/unknown, cross-context restart outcome, timeout, supersession and reconciled totals');
}
{
 // Replay synthetic video progress. Long intervals with coherent
 // clock/frame movement are healthy; sparse gaps without evidence are unknown.
 const h=makeHealth(),v={readyState:4,paused:false,seeking:false,ended:false};
 h.rebase(0,'background-pip');
 for(let t=0;t<=100000;t+=1000){v.currentTime=t/1000;h.sample(t,'background-pip',v,'test',{expected:true,shield:false,frames:t/1000*30,routeId:2,verified:true});}
 const b=h.snapshot()['background-pip'];
 assert(b.playingSeconds>87,'synthetic sequence confirms sustained healthy hidden PiP');assert(b.observedFps>29&&b.observedFps<31);assert.equal(b.stallEpisodes,0);
 console.log('PASS: synthetic progression confirms healthy background PiP clock and near-30 fps after recovery');
}

{
 // A restart can resume the player's media clock while still in quiet fallback.
 // That must be recorded independently of verified viewing recovery.
 const h=makeHealth(),v={currentTime:0,readyState:4,paused:false,seeking:false,ended:false};
 const mode='foreground-no-pip';
 h.reset(0,mode,'native',1,'test');
 for(let t=250;t<=30000;t+=250){v.currentTime=t/1000;h.sample(t,mode,v,'test',{expected:true,shield:true,frames:Math.round(t/1000*30),routeId:null,verified:false});}
 let b=h.snapshot()[mode];
 assert.equal(b.restartPlayback.requested,1);assert.equal(b.restartPlayback.resumed,1);assert.equal(b.restartPlayback.failed,0);assert.equal(b.restartPlayback.timedOut,0);
 assert.equal(b.verifiedViewingRecovery.succeeded,0);assert.equal(b.verifiedViewingRecovery.timedOut,1);
 assert(b.suppressedPlayingSeconds>29);
 for(let t=30250;t<=31500;t+=250){v.currentTime=t/1000;h.sample(t,mode,v,'test',{expected:true,shield:false,frames:Math.round(t/1000*30),routeId:null,verified:true});}
 b=h.snapshot()[mode];
 assert.equal(b.restartPlayback.resumed,1);assert.equal(b.restartPlayback.confirmedHere,1);
 assert.equal(b.verifiedViewingRecovery.lateRecoveries,1);assert.equal(b.verifiedViewingRecovery.confirmedHere,1);
 assert.equal(b.restartPlayback.pending,0);assert.equal(b.verifiedViewingRecovery.pending,0);
 // A subsequent reset supersedes a verified-viewing pending attempt without
 // rewriting the already confirmed media restart.
 const g=makeHealth();g.reset(0,mode,'backup',1,'test');
 for(let t=250;t<=2000;t+=250){v.currentTime=t/1000;g.sample(t,mode,v,'test',{expected:true,shield:true,frames:Math.round(t/1000*30),routeId:1,verified:false});}
 g.reset(2100,mode,'native',1,'test');b=g.snapshot()[mode];
 assert.equal(b.restartPlayback.resumed,1);assert.equal(b.restartPlayback.superseded,0);assert.equal(b.verifiedViewingRecovery.superseded,1);
 // Advancing the wrong route cannot confirm an unrelated requested reset.
 const wrong=makeHealth();wrong.reset(0,mode,'backup',2,'test');
 for(let t=250;t<=2500;t+=250){v.currentTime=t/1000;wrong.sample(t,mode,v,'test',{expected:true,shield:false,frames:Math.round(t/1000*30),routeId:9,verified:true});}
 assert.equal(wrong.snapshot()[mode].restartPlayback.resumed,0);
 assert.equal(wrong.snapshot()[mode].restartPlayback.pending,1);
 wrong.resetFailed(mode,'backup',2);assert.equal(wrong.snapshot()[mode].restartPlayback.failed,1);
 console.log('PASS: independent media restart and verified viewing ledgers, quiet progression, late viewing recovery, supersession and unrelated route rejection');
}
