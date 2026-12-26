const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const extract=(a,b)=>script.slice(findAnchor(script, a),findAnchor(script, b,findAnchor(script, a)+a.length));
{
 const helper=extract('let videoCache=null','function savedMutePreference(');
 vm.runInNewContext(`(()=>{
 let now=0,channel='a',scans=0,layout=0,shielded=null,returningChannel='',videos=[],pip=null;
 const routeState={current:{id:1,channel:'a',playing:true,playbackConfirmed:true}},playbackState=new Map([['a',{kind:'clean'}]]),performanceTotals={videoScans:0,videoCacheHits:0,videoLayoutChecksAvoided:0};
 const video=(w,h)=>({tagName:'VIDEO',isConnected:true,readyState:4,paused:false,seeking:false,ended:false,width:w,height:h,get clientWidth(){layout++;return this.width;},get clientHeight(){layout++;return this.height;}});
 const a=video(1000,600),b=video(100,100);videos=[a,b];
 const document={get pictureInPictureElement(){return pip;},querySelectorAll:()=>{scans++;return videos;}};
 const performance={now:()=>now},currentChannel=()=>channel,events={},window={addEventListener:(n,f)=>events[n]=f};
 ${helper}
 assert.equal(mainVideo(),a);assert.equal(scans,1);assert.equal(layout,4);
 for(now=250;now<1000;now+=250)assert.equal(mainVideo(),a);
 assert.equal(scans,1);assert.equal(layout,4);
 assert.equal(mainVideo(),a);assert.equal(layout,6,'layout inspected at one second');
 now=2000;assert.equal(mainVideo(),a);assert.equal(scans,1);assert.equal(layout,8);
 now=3000;assert.equal(mainVideo(),a);assert.equal(scans,2,'full scan every three seconds');
 assert.equal(performanceTotals.videoLayoutChecksAvoided,3);
 console.log('PASS: stable video selection lasts three seconds and layout reads are reused for up to one second');
 now=3100;b.width=2000;b.height=1000;routeState.current={...routeState.current,id:2};assert.equal(mainVideo(),b);assert.equal(scans,3,'route identity invalidation');
 now=3200;b.isConnected=false;assert.equal(mainVideo(),a);assert.equal(scans,4);
 now=3300;pip=b;b.isConnected=true;assert.equal(mainVideo(),b);assert.equal(scans,4,'PiP video is authoritative');
 pip=null;events.resize();assert.equal(mainVideo(),b);assert.equal(scans,5);
 now=3400;routeState.current.recovering=true;assert.equal(mainVideo(),b);assert.equal(scans,6);
 now=3450;assert.equal(mainVideo(),b);assert.equal(scans,7,'recovering never reuses cache');
 console.log('PASS: route replacement, detached video, PiP, resize and critical recovery bypass the healthy cache');
 routeState.current.recovering=false;now=4000;assert.equal(mainVideo(),b);const before=scans;
 b.paused=true;now=5100;assert.equal(mainVideo(),b);assert.equal(scans,before+1,'paused video loses extended lifetime');
 b.paused=false;now=6500;assert.equal(mainVideo(),b);
 b.width=b.height=0;now=7500;assert.equal(mainVideo(),a,'periodic size check notices hidden old video');
 playbackState.set('a',{kind:'native-continuity'});now=7550;assert.equal(mainVideo(true),a);
 console.log('PASS: loss of healthy video state shortens cache lifetime and periodic layout check detects hidden video');
 })()`,{assert,console});
}
{
 const quality=extract('function qualityProbeData(', 'const qualityCapabilityProbe=');
 const {locate,inspect,cached}=vm.runInNewContext(quality+'\n({locate:locateQualityController,inspect:inspectQualityController,cached:createCachedQualityLocator})',{WeakRef});
 let now=0,scans=0,reads=0,setters=0;const events=[];
 const v={},other={};
 const makePlayer=(video,height)=>({video,quality:{name:height+'p',height,width:height*2},getHTMLVideoElement(){return this.video;},getQualities(){reads++;return [this.quality];},getQuality(){return this.quality;},isAutoQualityMode(){return true;},setQuality(){setters++;}});
 let player=makePlayer(v,360);
 const fiber={stateNode:{player},return:null};v.__reactFiber$test=fiber;
 const doc={querySelector:()=>null};
 const find=cached((video,onVerified)=>{scans++;return locate(video,doc,onVerified);},inspect,(kind)=>events.push(kind),()=>now,WeakRef);
 const one=find(v,'channel|1');assert.equal(one.controller.current.height,360);assert.equal(scans,1);
 player.quality={name:'720p',height:720,width:1280};now=45000;
 const two=find(v,'channel|1');assert.equal(two.controller.current.height,720);assert.equal(scans,1);assert.equal(two.searchedObjects,0);assert.equal(events.at(-1),'hit');
 assert(!JSON.stringify(two).includes('__reactFiber'));assert.equal(setters,0);
 console.log('PASS: weak verified-controller cache re-reads live quality on each sample without tree traversal, opaque references or setters');
 // Old controller still exists but its bound video has changed; cache must not read its catalog.
 player.video=other;const old=player;let wrongReads=0;old.getQualities=()=>{wrongReads++;return [];};
 player=makePlayer(v,1080);fiber.stateNode.player=player;now=50000;
 assert.equal(find(v,'channel|1').controller.current.height,1080);assert.equal(wrongReads,0);assert.equal(scans,2);
 now=50001;find(v,'channel|2');assert.equal(scans,3,'route scope invalidates');
 find.invalidate();find(v,'channel|2');assert.equal(scans,4,'media lifecycle invalidates');
 // A controller that still points to this video is periodically rediscovered.
 fiber.stateNode.player=makePlayer(v,480);now=171000;assert.equal(find(v,'channel|2').controller.current.height,480);assert.equal(scans,5);
 console.log('PASS: exact binding loss, route scope, media invalidation and 120-second rescan prevent obsolete controller reuse');
 let cacheReads=0;const weak=makePlayer(v,360);weak.getQualities=()=>{cacheReads++;return [weak.quality];};
 fiber.stateNode.player=weak;find.invalidate();find(v,'channel|3');assert.equal(cacheReads,1);
 // A field match is insufficient for cached lookup. Full scan may report
 // partial binding, but must not cache it.
 weak.video=v;weak.getHTMLVideoElement=()=>null;now++;
 const fallback=find(v,'channel|3');assert.equal(fallback.controller.binding,'field-match');assert.equal(cacheReads,2,'cache validation itself does not invoke field-only catalog reads');
 const n=scans;find(v,'channel|3');assert.equal(scans,n+1,'field-only lookup is not cached');
 assert.equal(setters,0);
 console.log('PASS: lost explicit binding never reuses cache; field-only controller stays uncached');
 const noWeak=cached((video,onVerified)=>{scans++;return locate(video,doc,onVerified);},inspect,()=>{},()=>now,null);const n0=scans;noWeak(v,'1');noWeak(v,'1');assert.equal(scans,n0+2);
 console.log('PASS: unavailable weak references safely retain original full scans');
}
{
 const make=vm.runInNewContext('('+extract('function createWorkerCategoryCounter(', '\nconst workerEventCategories=')+')');
 const c=make();
 const input=[
  [{routeEvent:'playing',channel:'private'},false,'routePlaying'],
  [{routeEvent:'failed',playback:'clean'},false,'routeTransition'],
  [{quietTimeline:true},false,'quietTimeline'],
  [{performanceCounters:true},false,'performance'],
  [{segmentDelivery:true},false,'segments'],
  [{routeCandidate:true},false,'recovery'],
  [{status:'Private status'},false,'playbackState'],
  [{requestMetric:true,endpoint:'PRIVATE_URL'},true,'requests'],
  [{playlistSample:true},true,'playlists'],
  [{probeResult:true},true,'search'],
  [{catalog:true},true,'catalog'],
  ['arbitrary content',false,'other']
 ];
 for(const [event,batched] of input)c.record(event,batched);
 const x=c.snapshot();assert.equal(Object.values(x).reduce((n,a)=>n+a.immediateEvents+a.batchedEvents,0),input.length);
 assert.equal(Object.values(x).reduce((n,a)=>n+a.immediateEvents,0),8);assert.equal(Object.values(x).reduce((n,a)=>n+a.batchedEvents,0),4);
 for(const [,batched,category] of input)assert.equal(x[category][batched?'batchedEvents':'immediateEvents'],1);
 x.routePlaying.immediateEvents=99;assert.equal(c.snapshot().routePlaying.immediateEvents,1);assert(!JSON.stringify(c.snapshot()).includes('PRIVATE'));
 console.log('PASS: worker event categories reconcile immediate and batched counts, contain no raw event data, and exported snapshots cannot mutate counters');
}

{
 const f=script.slice(findAnchor(script,'let resetControllerCache='),findAnchor(script,'function qualityProbeData('));
 const run=vm.runInNewContext(`(()=>{
 let now=0,channel='test',resets=0,video={isConnected:true};
 const performance={now:()=>now},performanceTotals={},currentChannel=()=>channel,mainVideo=()=>video;
 const state={getHTMLVideoElement:()=>video,setSrc:()=>resets++,setInitialPlaybackSettings(){}};
 const host={__reactContainer$test:{stateNode:state}};
 const document={querySelector:()=>host};
 ${f}
 findReset()();now=1000;findReset()();assert.equal(resets,2);assert.equal(performanceTotals.resetControllerScans,1);assert.equal(performanceTotals.resetControllerCacheHits,1);
 video={isConnected:true};now=2000;findReset()();assert.equal(performanceTotals.resetControllerScans,2);
 channel='other';findReset()();assert.equal(performanceTotals.resetControllerScans,3);
 now=8000;findReset()();assert.equal(performanceTotals.resetControllerScans,4);assert.equal(resets,5);
 })()`,{assert});
 console.log('PASS: verified reset controller cache is bounded and invalidated on video and channel changes');
}
