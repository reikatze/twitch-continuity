const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
let now=Date.parse('2026-12-21T06:00:00Z');class Clock extends Date{static now(){return now;}}
const install=vm.runInNewContext('('+code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='))+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
const create=vm.runInNewContext('('+code.slice(findAnchor(code, 'function createDebugLog('),findAnchor(code, '\nconst debugLog='))+')');
const tracker=vm.runInNewContext('('+code.slice(findAnchor(code, 'function createContinuityTracker('),findAnchor(code, '\nconst continuityTracker='))+')');
const root='https://usher.ttvnw.net/api/channel/hls/test.m3u8',base='https://video.ttvnw.net/live/';
const media=marked=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T06:00:00Z\n'+(marked?'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-PRIVATE_MARKER"\n':'')+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(100+i)+'.ts\n').join('');
const url=t=>base+t+'.m3u8?secret=PRIVATE_URL';
const master=t=>'#EXTM3U\n'+[1080,720,360,160].map(h=>'#EXT-X-STREAM-INF:BANDWIDTH='+h*1000+',RESOLUTION='+Math.round(h*16/9)+'x'+h+',CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\n'+url(t+'-'+h)+'\n').join('');
function fixture(clean,logging=null){
 const events=[],requests=[],requestOptions=[],state={current:null},log=create();let good=clean,slow=new Set(),advance=0;
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,opts)=>{
  u=String(u);requests.push(u);requestOptions.push(opts);
  if(u.includes('gql.twitch.tv'))return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIGNATURE'}}}));
  if(u.startsWith(root)){const q=new URL(u).searchParams;return new Response(master(q.get('player_type')||'native-'+(q.get('generation')||'1')));}
  const t=new URL(u).pathname.split('/').at(-1).replace('.m3u8','');
  if(slow.has(t))await new Promise((res,rej)=>{const timer=setTimeout(res,1600);opts?.signal?.addEventListener('abort',()=>{clearTimeout(timer);rej(new Error('Aborted'));},{once:true});});
  return new Response(media(!good(t)).replace("SEQUENCE:100","SEQUENCE:"+(100+advance)).replace("2026-12-21T06:00:00Z",new Date(Date.parse("2026-12-21T06:00:00Z")+advance*2000).toISOString()));
 }};
 install(scope,e=>{events.push(e);log.record(e,'worker-1');},144,null,false,true,state,true,logging);
 return {events,requests,requestOptions,state,log,scope,advance:n=>{advance=n;},setClean:x=>{good=x;},setSlow:x=>{slow=new Set(x);},master:async g=>await(await scope.fetch(root+'?generation='+g)).text()};
}
async function rotation(){
 const f=fixture(()=>false);await f.master(1);const read=()=>f.scope.fetch(url('native-1-1080'));
 await read();now+=2500;await read();now+=2500;f.setClean(t=>t.startsWith('popout'));await read();
 const quick=f.events.filter(e=>e.sourcePriority&&e.kind==='preferred');
 assert.deepEqual(quick.map(e=>e.type),['embed','popout']);
 const c=f.events.find(e=>e.routeCandidate);assert(c);assert.equal(c.type,'popout');
 const all=f.events.filter(e=>e.sourceRetry&&e.type==='embed');assert(all.some(e=>e.failureStreak>=2&&e.penaltyPoints>0&&e.effectiveScore<e.baseScore));
 assert(f.events.some(e=>e.sourceRetry&&e.type==='popout'&&e.clean&&e.failureStreak===0));
 assert(f.events.filter(e=>e.sweepFinished&&e.kind==='preferred').every(e=>e.checked<=2));
 // A clean native response ends the temporary failure/rotation state.
 f.setClean(t=>t.startsWith('native-1'));now+=2500;await read();
 f.setClean(()=>false);now+=2500;await read();
 const last=f.events.filter(e=>e.sourceRetry&&e.type==='embed').at(-1);assert.equal(last.failureStreak,1);assert.equal(last.penaltyPoints,0);
 // A long-term full sweep cannot be starved by rotation.
 now+=7000;await read();assert.equal(f.events.filter(e=>e.sweepFinished).at(-1).kind,'full');
 assert(!JSON.stringify(f.log.snapshot()).includes('PRIVATE_URL'));
}
async function priorityAfterLoss(){
 const f=fixture(()=>false);await f.master(1);
 f.state.recoverySearch={id:40,channel:'test',at:now,until:now+12000};
 const read=()=>f.scope.fetch(url('native-1-1080'));
 await read();now+=2500;await read();now+=2500;await read();now+=2500;await read();
 const rounds=f.events.filter(e=>e.sweepStarted);
 assert.deepEqual(rounds.map(e=>e.kind),['full','full','full','preferred']);
 assert.deepEqual(rounds.map(e=>e.lossPriority),[true,true,true,false]);
 // Nothing beyond the three-round bound, even while the loss window is active.
 f.setClean(t=>t.startsWith('native-1'));now+=2500;await read();
 f.setClean(()=>false);now+=2500;await read();
 assert.equal(f.events.filter(e=>e.sweepStarted&&e.lossPriority).length,3);
 console.log('PASS: actual loss-priority burst gives three full sweeps, while retaining ordinary cadence and normal rotation afterward');
}
async function retainedSearch(){
 const f=fixture(()=>false);await f.master(1);
 f.state.recoverySearch={id:41,channel:'test',at:now,until:now+12000,queuedUntil:now+8000};
 const read=()=>f.scope.fetch(url('native-1-1080'));
 await read();now+=2500;await read();assert.equal(f.events.filter(e=>e.sweepStarted).length,0);
 f.state.recoverySearch.queuedUntil=0;await read();assert.equal(f.events.filter(e=>e.sweepStarted).length,1);
 assert(f.events.filter(e=>e.sourcePriority&&e.kind==='ranking-update').length<=1);
 console.log('PASS: retained candidate suspends sweeps and rejection resumes discovery with batched rankings');
}
async function retainedAlternative(){
 const f=fixture(()=>false);await f.master(1);
 const read=()=>f.scope.fetch(url('native-1-1080'));
 f.state.recoverySearch={id:52,channel:'test',type:'embed',tokenRef:'old',at:now,until:now+12000,resetReturnedAt:now,queuedUntil:now+12000,alternativeQueued:false};
 const policy=hidden=>{f.state.backgroundPolicy={channel:'test',routeId:null,hidden,pip:false,at:now};};
 policy(true);await read();assert.equal(f.events.filter(e=>e.sweepStarted).length,0);
 policy(false);await read();assert.equal(f.events.filter(e=>e.sweepStarted).length,1);
 now+=2500;policy(false);f.setClean(t=>t.startsWith('popout'));await read();
 assert.equal(f.events.filter(e=>e.routeCandidate).at(-1).type,'popout');
 f.state.recoverySearch.alternativeQueued=true;now+=2500;policy(false);await read();assert.equal(f.events.filter(e=>e.sweepStarted).length,2);
 console.log('PASS: same-source retention permits bounded foreground alternative search and distinct retention suppresses further sweeps');
}
async function concurrentDiscovery(){
 const f=fixture(()=>false);await f.master(1);
 const a=f.scope.fetch(url('native-1-1080')),b=f.scope.fetch(url('native-1-720'));
 await Promise.all([a,b]);assert.equal(f.events.filter(e=>e.sweepStarted).length,1);
 console.log('PASS: simultaneous native rendition requests share one discovery round per engine and channel');
}
async function sustainedSearch(){
 const f=fixture(()=>false,{mode:'adaptive'});await f.master(1);
 const read=()=>f.scope.fetch(url('native-1-1080'));
 await read();now+=7000;await read();now+=7000;await read();
 const first=f.events.filter(e=>e.sweepFinished);
 assert.equal(first.length,3);assert(first.every(e=>e.kind==='full'&&e.checked===e.continuityFound));
 assert.equal(first[0].immediate,true);
 now+=2500;await read();
 const reduced=f.events.filter(e=>e.sweepFinished).at(-1);
 assert.equal(reduced.reduced,true);assert.equal(reduced.kind,'preferred');
 assert(reduced.checked>2&&reduced.checked<=10&&reduced.checked<first[0].checked);
 assert(!f.events.some(e=>e.probeResult&&e.outcome==='Checking media'),'adaptive progress is consolidated');
 assert(f.events.some(e=>e.probeStarted>1&&e.aggregate));
 const tokens=()=>f.requests.filter(u=>u.includes('gql.twitch.tv')).length;
 const before=tokens();now+=10000;await read();
 const periodic=f.events.filter(e=>e.sweepFinished).at(-1);
 assert.equal(periodic.kind,'full');assert.equal(periodic.reduced,false);
 assert(tokens()-before>=1&&tokens()-before<4,'selective refresh does not renew every catalog simultaneously');
 now+=2500;f.setClean(t=>t.startsWith('popout'));await read();
 assert(f.events.some(e=>e.routeCandidate&&e.type==='popout'),'a clean sampled source still routes promptly');
 console.log('PASS: all-marked full sweeps reduce parallel fanout, preserve periodic full coverage, selectively refresh masters and consolidate adaptive progress');
}
async function rapidStandby(cleanOnRecheck,confirmed=true){
 const f=fixture(t=>!t.startsWith('native'));await f.master(1);await f.scope.fetch(url('native-1-1080'));
 const c=f.events.find(e=>e.routeCandidate);assert(c&&c.standbys.length);
 f.state.current={...c,id:99,playbackConfirmed:confirmed};await f.master(2);
 const next=c.standbys[0], name=new URL(next.variant).pathname.split('/').at(-1).replace('.m3u8','');
 let checks=0;f.setClean(t=>t===name&&(++checks===1||cleanOnRecheck));
 now+=1000;await f.scope.fetch(c.variant);
 assert(f.events.some(e=>e.standbyCheck&&e.wave===3),'rapid loss requires additional fresh verification');
 const ready=f.events.find(e=>e.routeEvent==='standby-ready');
 assert.equal(!!ready,cleanOnRecheck);
 if(ready)assert.equal(ready.candidate.variant,next.variant);
 assert(checks>=2);
 console.log('PASS: rapid standby loss rechecks candidate within shared deadline; '+(cleanOnRecheck?'clean candidate accepted':'newly marked candidate rejected'));
}
async function secondWave(slowFirst=false){
 const f=fixture(t=>!t.startsWith('native'));await f.master(1);await f.scope.fetch(url('native-1-1080'));
 const c=f.events.find(e=>e.routeCandidate);assert(c&&c.standbys.length===6);
 f.state.current={...c,id:1};await f.master(2);
 const tail=c.standbys[5],tailName=new URL(tail.variant).pathname.split('/').at(-1).replace('.m3u8','');
 f.setClean(t=>t===tailName);
 if(slowFirst)f.setSlow(c.standbys.slice(0,4).map(b=>new URL(b.variant).pathname.split('/').at(-1).replace('.m3u8','')));
 now+=5000;
 const begin=Date.now();await f.scope.fetch(c.variant);const elapsed=Date.now()-begin;
 const ready=f.events.find(e=>e.routeEvent==='standby-ready');assert(ready);assert.equal(ready.candidate.variant,tail.variant);assert(f.events.some(e=>e.routeEvent==='standby-wave'&&e.wave===2));
 assert(f.events.some(e=>e.standbyCheck&&e.wave===2&&e.result==='Clean reverified'));assert(!f.events.some(e=>e.routeEvent==='failed'));
 assert(elapsed<1450,'shared deadline should be respected: '+elapsed);
 if(!slowFirst)assert.equal(f.events.filter(e=>e.standbyCheck).length,6);
}
async function cancellationRound(){
 const f=fixture(t=>t==='embed-160');await f.master(1);
 f.setSlow(['embed-1080','popout-1080','popout-160','autoplay-1080','autoplay-160','picture-by-picture-1080','picture-by-picture-160','native-1-160']);
 const began=Date.now();await f.scope.fetch(url('native-1-1080'));
 const elapsed=Date.now()-began,c=f.events.find(e=>e.routeCandidate);
 assert(c);assert.equal(c.type,'embed');assert(elapsed>=280&&elapsed<1400,'grace interval: '+elapsed);
 await new Promise(r=>setTimeout(r,100));
 assert(f.events.some(e=>e.requestMetric&&e.result==='Obsolete search'));
 const summary=f.events.find(e=>e.sweepFinished);assert(summary.checked<summary.total);
 console.log('PASS: real backup search retains quality grace and cancels obsolete probes');
}

{
 let t=0;const b=tracker(()=>t),emit=(n,d={})=>b.observe(n,'channel-1',d);
 emit('continuity-event',{'\x70\x72\x65\x52\x6f\x6c\x6c':false});emit('source-retry',{type:'embed',kind:'full',clean:true,checked:3});t=1500;emit('backup-playing',{type:'embed'});t=6000;emit('backup-loss',{type:'embed'});emit('source-retry',{type:'embed',kind:'route-loss',clean:false,checked:1});emit('source-retry',{type:'embed',kind:'preferred',clean:false,checked:2});emit('source-retry',{type:'popout',kind:'preferred',clean:true,checked:2});t=10000;emit('backup-playing',{type:'popout'});
 const x=b.snapshot().active;assert.equal(x.firstBackupSource,'embed');assert.equal(x.lastBackupSource,'popout');assert.equal(x.firstRecoveredSource,'popout');assert.equal(x.backupLosses,1);assert.equal(x.recoveries[0].seconds,4);assert.equal(x.sourceResults.embed.routeLosses,1);assert.equal(x.sourceResults.embed.failedRounds,1);assert.equal(x.sourceResults.popout.cleanRounds,1);
}
console.log('PASS: per-event source-specific recovery metrics');
{
 let t=0;const trackerInstance=tracker(()=>t),emit=(name,data={})=>trackerInstance.observe(name,'channel-1',data);
 emit('continuity-event');emit('quiet-start');t=1000;
 emit('pass-recovery-checking');
 emit('pass-catalog-check',{outcome:'rejected',result:'Continuity markers present'});
 emit('pass-catalog-check',{outcome:'verified'});emit('pass-catalog-check',{outcome:'not-checked'});
 emit('pass-independent-checking');emit('pass-independent-exhausted',{checked:2});emit('pass-recovery-unavailable');
 emit('pass-recovery-checking');emit('pass-independent-checking');emit('pass-independent-ready',{checked:1});
 emit('pass-independent-switch');
 const p=trackerInstance.snapshot().active.passRecovery;
 assert.equal(p.rounds,2);assert.equal(p.unavailable,1);assert.equal(p.catalogChecked,2);assert.equal(p.catalogMarked,1);assert.equal(p.catalogVerified,1);assert.equal(p.catalogNotChecked,1);
 assert.equal(p.independentRounds,2);assert.equal(p.independentChecked,3);assert.equal(p.independentVerified,1);assert.equal(p.independentUnavailable,1);assert.equal(p.independentSwitchRequests,1);
 assert.equal(trackerInstance.snapshot().active.searchRounds,0,'optional pass probes are separate from full discovery sweeps');
 t=2000;emit('quiet-tail-released');emit('quiet-release');
 let active=trackerInstance.snapshot().active;assert.equal(active.viewingState,'Restored (verified clean tail)');assert(active.quietTailActive);assert.equal(active.quietTailReleases,1);assert.equal(active.quietSeconds,2);assert.equal(active.outcome,'Active');
 t=2500;emit('quiet-tail-reengaged');emit('quiet-start');active=trackerInstance.snapshot().active;assert.equal(active.viewingState,'Suppressed');assert(!active.quietTailActive);assert.equal(active.quietTailReengagements,1);
 t=3000;emit('quiet-tail-released');emit('quiet-release');t=4000;emit('native-clean',{nativeHeight:1080});
 const final=trackerInstance.snapshot();assert.equal(final.active,null);assert.equal(final.completed.length,1);assert.equal(final.completed[0].outcome,'Verified native');assert.equal(final.completed[0].quietSeconds,2.5);assert.equal(final.completed[0].quietTailReleases,2);assert(!final.completed[0].quietTailActive);
 console.log('PASS: per-event optional catalog and independent recovery counts, quiet-tail restoration, reengagement, and final playlist-clean completion');
}

async function idleRediscovery(){
 const f=fixture(()=>false);await f.master(1);await f.scope.fetch(url('native-1-1080'));
 assert(!f.events.some(e=>e.routeCandidate));
 const before=f.requests.length;now+=8000;f.setClean(t=>t.startsWith('popout'));
 await f.state.runIdleSearch({id:71,channel:'test'});
 const c=f.events.find(e=>e.idleSearchId===71);assert(c,'idle search produces independently verified candidate');assert.equal(c.type,'popout');
 assert.equal(f.requests[before],url('native-1-1080'));assert.equal(f.requestOptions[before].cache,'no-store');
 assert(f.events.some(e=>e.idleSearchResult&&e.id===71&&e.result==='Verified backup candidate'));
 const p=fixture(()=>false);await p.master(1);await p.scope.fetch(url('native-1-1080'));p.setClean(t=>t==='native-1-1080');
 now+=8000;await p.state.runIdleSearch({id:72,channel:'test'});assert(!p.events.some(e=>e.idleSearchId===72));
 now+=8000;await p.state.runIdleSearch({id:73,channel:'test'});assert(!p.events.some(e=>e.idleSearchId===73),'static clean native is not enough');
 p.advance(4);now+=8000;await p.state.runIdleSearch({id:74,channel:'test'});const live=p.events.find(e=>e.idleSearchId===74);assert(live&&live.nativePinned);assert.equal(live.verifiedSeq,104);
 const q=fixture(()=>false);await q.master(1);await q.scope.fetch(url('native-1-1080'));q.setClean(t=>t.startsWith('popout'));now+=8000;
 q.setSlow(['native-1-1080']);const task=q.state.runIdleSearch({id:75,channel:'test'});q.setSlow([]);await q.scope.fetch(url('native-1-1080'));await task;
 assert(!q.events.some(e=>e.idleSearchId===75),'real native request cancels autonomous recovery');
 assert(!q.events.some(e=>e.idleSearchResult&&e.id===75),'cancelled result is obsolete');
 console.log('PASS: fresh no-store paused-player rediscovery, advancing native re-verification, cancellation on resumed native polls');
}
async function routedIdle(){
 const f=fixture(t=>!t.startsWith('native'));await f.master(1);await f.scope.fetch(url('native-1-1080'));
 const c=f.events.find(e=>e.routeCandidate);assert(c);f.state.current={...c,id:11};await f.master(2);await f.scope.fetch(c.variant);
 f.state.current.playing=true;await new Promise(r=>setTimeout(r,30));
 const before=f.requests.length;now+=8000;await f.state.runIdleSearch({id:101,channel:'test',routeId:11});
 assert.equal(f.requests[before],c.variant);assert.equal(f.requestOptions[before].cache,'no-store');
 assert(f.events.some(e=>e.idleSearchResult&&e.id===101&&e.result==='Routed source still verified; player startup stalled'));
 assert(!f.events.some(e=>e.idleSearchId===101),'never reselect a clean existing route after a stall');
 now+=8000;f.setClean(()=>false);await f.state.runIdleSearch({id:102,channel:'test',routeId:11});
 assert(f.events.some(e=>e.idleSearchResult&&e.id===102&&e.result==='Routed source gained Continuity markers'));
 now+=8000;f.setClean(t=>!t.startsWith('native'));
 const name=new URL(c.variant).pathname.split('/').at(-1).replace('.m3u8','');
 f.setSlow([name]);const task=f.state.runIdleSearch({id:103,channel:'test',routeId:11});f.setSlow([]);await f.scope.fetch(c.variant);await task;
 assert(!f.events.some(e=>e.idleSearchResult&&e.id===103),'real routed request cancels autonomous probe');
 await new Promise(r=>setTimeout(r,30));now+=8000;f.setSlow([name]);
 const obsolete=f.state.runIdleSearch({id:104,channel:'test',routeId:11});f.state.current={...c,id:12};f.state.cancelObsolete();await obsolete;
 assert(!f.events.some(e=>e.idleSearchResult&&e.id===104),'route replacement cancels autonomous probe');
 console.log('PASS: active empty-player idle search uses fresh exact route, detects markers, avoids clean-source reset and cancels on player poll or route change');
}
async function discoveryCatalog(){
 const f=fixture(t=>!t.startsWith('native'));await f.master(1);await f.scope.fetch(url('native-1-1080'));
 const candidate=f.events.find(e=>e.routeCandidate);assert(candidate);assert(candidate.renditionChoices.length>=3);
 assert(candidate.renditionChoices.every(v=>v.tokenRef===candidate.tokenRef&&v.url.includes(candidate.type+'-')));
 f.state.current={...candidate,id:51};const routed=await f.master(2);
 assert((routed.match(/^#EXT-X-STREAM-INF:/gm)||[]).length>=3);
 assert(f.events.some(e=>e.routeEvent==='catalog-ready'&&e.id===51&&e.count>=3));
 console.log('PASS: real backup discovery retains only the selected original source master group, and fresh reset exposes multiple verified choices');
}
(async()=>{await discoveryCatalog();await idleRediscovery();await routedIdle();await cancellationRound();await rotation();await priorityAfterLoss();await sustainedSearch();await rapidStandby(true);await rapidStandby(false);await rapidStandby(true,false);await retainedSearch();await retainedAlternative();await concurrentDiscovery();await secondWave();await secondWave(true);console.log('PASS: rotating quick searches discover Popout early, temporary failure penalty resets on native clean, full sweep coverage, fifth/sixth standby checks and bounded shared deadline');})().catch(e=>{console.error(e);process.exitCode=1;});

{
 const t=tracker(()=>now);
 t.observe('continuity-event','channel-1',{roll:'\x6d\x69\x64\x2d\x72\x6f\x6c\x6c'});
 assert.equal(t.snapshot().active.roll,'\x6d\x69\x64\x2d\x72\x6f\x6c\x6c');
 t.observe('continuity-event','channel-1',{'\x70\x72\x65\x52\x6f\x6c\x6c':true});
 assert.equal(t.snapshot().active.roll,'\x6d\x69\x64\x2d\x72\x6f\x6c\x6c');
 t.finish('Verified native');
 t.observe('continuity-event','channel-1',{});
 assert.equal(t.snapshot().active.roll,'unknown');
 t.observe('continuity-event','channel-1',{roll:'\x70\x72\x65\x2d\x72\x6f\x6c\x6c'});
 assert.equal(t.snapshot().active.roll,'\x70\x72\x65\x2d\x72\x6f\x6c\x6c');
 console.log('PASS: explicit catalog roll classification and subsequent known evidence replace unknown without overwriting established classification');
}

{
 let t=0;const b=tracker(()=>t),emit=(n,d={})=>b.observe(n,'channel-1',d);
 emit('continuity-event');emit('quiet-start');t=800;emit('backup-playing',{type:'embed'});t=2500;emit('backup-rendered',{height:1080,viewing:false});
 t=3000;emit('quiet-release',{verifiedProgress:true,playback:'backup'});t=3500;emit('quiet-start');
 t=5000;emit('native-clean',{nativeHeight:1080});t=7000;emit('quiet-release',{verifiedProgress:true,playback:'clean',renderedHeight:1080});
 const x=b.snapshot().completed[0];assert.equal(x.timeToFirstBackupRoutedSeconds,.8);assert.equal(x.timeToFirstBackupRenderedSeconds,2.5);assert.equal(x.timeToFirstBackupUnsuppressedSeconds,3);
 assert.equal(x.firstBackupRenderedHeight,1080);assert.equal(x.nativeHeight,1080);assert.equal(x.renderedHeight,1080);
 console.log('PASS: separately measured backup routing, rendering, unsuppressed viewing and restored native height');
}

{
 let t=0;const b=tracker(()=>t),emit=(n,d={})=>b.observe(n,'channel-1',d);
 emit('continuity-event',{hidden:true});t=2000;emit('foreground-restored');emit('search-start');t=2500;emit('candidate-found');emit('cooldown-start');t=4000;emit('cooldown-end');emit('backup-selected',{id:1,type:'embed',verifiedAt:2500});t=4500;emit('backup-playing',{id:1,type:'embed'});t=5000;emit('backup-loss',{id:1,type:'embed',startup:true});t=5500;emit('backup-selected',{id:2,type:'popout',verifiedAt:5500});t=6000;emit('backup-playing',{id:2,type:'popout'});t=7000;emit('backup-rendered',{id:2,viewing:false});t=7500;emit('quiet-release',{id:2,verifiedProgress:true,playback:'backup'});
 const x=b.snapshot().active;assert.equal(x.initialBackgroundWaitSeconds,2);assert.equal(x.firstSearchToCandidateSeconds,.5);assert.equal(x.cooldownWaitSeconds,1.5);assert.equal(x.startupBackupLosses,1);assert.equal(x.backupAttempts[0].outcome,'Lost before render');assert.equal(x.backupAttempts[1].routedToRenderedSeconds,1);assert.equal(x.backupAttempts[1].routedToViewingSeconds,1.5);
}
