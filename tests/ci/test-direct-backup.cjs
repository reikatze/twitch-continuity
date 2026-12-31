const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const source=code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='));
const BASE='https://video.ttvnw.net/live/',ROOT='https://usher.ttvnw.net/api/channel/hls/test.m3u8';
const codec='avc1.640028,mp4a.40.2',start=Date.parse('2026-12-21T09:00:00Z');
const d=(h,fps=30,tokenRef='token-A',extra='')=>{
 const url=BASE+h+'.m3u8?session=PRIVATE_SESSION',resolution=Math.round(h*16/9)+'x'+h,bandwidth=h*1000;
 const header='#EXT-X-STREAM-INF:BANDWIDTH='+bandwidth+',RESOLUTION='+resolution+',CODECS="'+codec+'",FRAME-RATE='+fps+',VIDEO="v'+h+'"';
 const common='#EXTM3U\n#EXT-X-VERSION:3\n';
 const video='#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="v'+h+'",NAME="'+h+'p",AUTOSELECT=YES,DEFAULT=YES';
 return {url,resolution,bandwidth,fps:String(fps),codecs:codec,tokenRef,singleMaster:common+extra+video+'\n'+header+'\n'+url+'\n'};
};
const low=d(160),anchor=d(360),high=d(1080,60),marked=d(720,60),other=d(480,30,'token-B'),drift=d(540),alt=d(600,30,'token-A','#EXT-X-SESSION-KEY:METHOD=AES-128,URI="https://video.ttvnw.net/key"\n');
const independent0=d(360,30,'token-B'),independent={...independent0,url:BASE+'independent.m3u8',singleMaster:independent0.singleMaster.replace(independent0.url,BASE+'independent.m3u8')};
const choices=[anchor,low,high,marked,other,drift,alt];
const master=anchor.singleMaster+high.singleMaster.slice('#EXTM3U\n#EXT-X-VERSION:3\n'.length);
const media=(seq=100,offset=0,marker=false,extra='')=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-PROGRAM-DATE-TIME:'+new Date(start+offset).toISOString()+'\n'+(marker?'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-PRIVATE_MARKER"\n':'')+extra+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(seq+i)+'.ts\n').join('');
function fixture(nativePinned=true,overrides={},strict=false,config={}){
 let now=start,delay=new Map(),body=new Map(choices.map(q=>[q.url,media()]));
 body.set(marked.url,media(100,0,true));body.set(drift.url,media(100,1500));
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+source+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const route={id:5,channel:'test',nativePinned,playing:true,variant:anchor.url,master:anchor.singleMaster,tokenRef:anchor.tokenRef,type:nativePinned?'verified-native':'embed',label:'360p',nativeHeight:360,nativeResolution:anchor.resolution,nativeFps:anchor.fps,nativeCodecs:codec,nativeBandwidth:anchor.bandwidth,candidateHeight:360,nativeQualityVariants:choices,renditionChoices:choices,...overrides};
 const state={current:route},events=[],requests=[],log=[];if(config.reserves){state.reserveConfig={enabled:true,count:2,interval:30};state.expectedChannel='test';state.preparationEnabled=true;state.backgroundPolicy={channel:'test',routeId:route.id,at:now,hidden:false,pip:false,moving:true};}body.set(independent.url,media());
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,opts)=>{
  u=String(u);requests.push([u,opts]);if(u.startsWith(ROOT))return new Response(new URL(u).searchParams.has('player_type')?independent.singleMaster:master);
  if(u.includes('gql.twitch.tv')){
   if(config.tokenDelay)await new Promise(r=>setTimeout(r,config.tokenDelay));
   return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:JSON.stringify({channel:'test',player_type:'fixture',salt:'different'}),signature:'independent-signature'}}}));
  }
  const v=body.get(u)||media();
  if(delay.has(u)&&!opts?.cache)await new Promise(r=>setTimeout(r,delay.get(u)));
  return new Response(v);
 }};
 install(scope,e=>{events.push(e);if(!config.noAck&&e.routeEvent==='catalog-fallback-checking'&&state.current?.id===e.id){state.current.recovering=true;state.current.catalogSize=3;}},144,null,strict,true,state);
 return {scope,state,events,requests,route,body,delay,now:()=>now,advance:x=>{now+=x;},read:async u=>await(await scope.fetch(u)).text(),event:(name)=>events.filter(e=>e.routeEvent===name)};
}

const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
function policy(f,extra={}){f.state.updateBackgroundPolicy({channel:'test',routeId:f.state.current.id,hidden:false,pip:false,preserve:false,moving:true,spent:false,held:false,pass:false,at:f.now(),...extra});}
async function setup(config={},context={}){
 const f=fixture(true,{},false,config);await f.read(ROOT);await f.read(anchor.url);
 f.advance(4000);policy(f,context);
 for(const b of [anchor,high,low])f.body.set(b.url,media(102,4000,true));
 f.body.set(independent.url,media(102,4000));
 return f;
}
(async()=>{
 {
  const f=await setup({reserves:true});await wait(30);
  const before=f.requests.filter(([u])=>u.includes('gql.twitch.tv')).length;
  assert.equal(before,2);
  assert.equal((await f.scope.fetch(anchor.url)).status,409);
  assert(f.event('direct-backup-ready').length);
  assert.equal(f.requests.filter(([u])=>u.includes('gql.twitch.tv')).length,before,'fresh verified reserve avoids duplicate token acquisition');
  const g=await setup({reserves:true});await wait(30);
  g.body.set(independent.url,media(102,4000,true));
  const prior=g.requests.filter(([u])=>u.includes('gql.twitch.tv')).length;
  await g.scope.fetch(anchor.url);
  assert(g.requests.filter(([u])=>u.includes('gql.twitch.tv')).length>prior,'marked reserve falls back to fresh acquisition');
  assert(!g.event('direct-backup-ready').length);
  console.log('PASS: retained independent catalogs reduce recovery acquisition while failed reserve verification permits a fresh source');
 }
 {
  const f=await setup();assert.equal((await f.scope.fetch(anchor.url)).status,409);
  assert.equal(f.event('direct-backup-checking').length,1);
  const ready=f.event('direct-backup-ready').at(-1);assert(ready,JSON.stringify(f.events.filter(e=>e.routeEvent)));
  assert.equal(ready.candidate.variant,independent.url);assert.notEqual(ready.candidate.tokenRef,f.route.tokenRef);
  assert.equal(f.event('failed').length,0);assert.equal(f.event('catalog-fallback-ready').length,0);
  assert(f.requests.filter(([u])=>u.includes('gql.twitch.tv')).length<=2);
  f.state.current={...ready.candidate,id:6,channel:'test',nativePinned:false,directBackup:true,playing:false};
  assert((await f.read(ROOT)).includes(independent.url));assert(f.event('master-routed').some(e=>e.id===6));
  console.log('PASS: after actual native catalog loss, bounded fresh independent verification supplies a direct backup with a master recheck');
 }
 {
  const f=await setup();await f.read(anchor.url);
  const ready=f.event('direct-backup-ready').at(-1);assert(ready);
  f.state.current={...ready.candidate,id:6,channel:'test',nativePinned:false,directBackup:true,playing:false};
  f.body.set(independent.url,media(100,0));
  await f.read(ROOT);assert(!f.event('master-routed').some(e=>e.id===6));
  assert(f.event('failed').some(e=>e.id===6));
  console.log('PASS: regressed direct backup cannot be routed at reset');
 }
 {
  const f=await setup();f.body.set(independent.url,media(102,4000,true));await f.read(anchor.url);
  assert.equal(f.event('direct-backup-exhausted').length,1);assert.equal(f.event('direct-backup-ready').length,0);assert.equal(f.event('failed').length,1);
  const g=await setup();g.body.set(independent.url,media(90,-20000));await g.read(anchor.url);
  assert.equal(g.event('direct-backup-ready').length,0);assert.equal(g.event('failed').length,1);
  console.log('PASS: marked, stale or unverified independent media retains original native fallback');
 }
 {
  for(const context of [{hidden:true},{pip:true},{at:start-20000}]){
   const f=await setup({},context);await f.read(anchor.url);
   assert.equal(f.event('direct-backup-checking').length,0);assert.equal(f.event('failed').length,1);
  }
  const g=await setup({noAck:true});await g.read(anchor.url);assert.equal(g.event('direct-backup-checking').length,0);assert.equal(g.event('failed').length,1);
  console.log('PASS: background, PiP, expired foreground evidence and unacknowledged catalog loss cannot start direct recovery');
 }
 {
  const f=await setup({tokenDelay:1500});const began=Date.now();await f.read(anchor.url);
  assert(Date.now()-began<1450);assert.equal(f.event('direct-backup-exhausted').length,1);assert.equal(f.event('failed').length,1);
  await wait(300);assert.equal(f.event('direct-backup-ready').length,0);
  assert(f.requests.filter(([u,o])=>u.includes('gql.twitch.tv')&&o.signal.aborted).length>0);
  console.log('PASS: direct recovery shares a 1250ms deadline, cancels slow token probes and ignores late responses');
 }
 {
  const f=await setup({tokenDelay:100});const pending=f.read(anchor.url);await wait(30);policy(f,{hidden:true});await pending;
  assert.equal(f.event('direct-backup-ready').length,0);assert.equal(f.event('failed').length,1);
  const g=await setup({tokenDelay:100});const old=g.read(anchor.url);await wait(30);g.state.current={...g.route,id:6};g.state.cancelObsolete();await old;
  assert.equal(g.event('direct-backup-ready').length,0);assert.equal(g.event('failed').length,0);
  console.log('PASS: changing visibility or route cancels in-flight direct recovery without obsolete route promotion');
 }
 {
  const f=fixture(false,{standbys:[]});await f.read(ROOT);await f.read(anchor.url);
  f.advance(4000);policy(f);
  for(const b of choices)f.body.set(b.url,media(102,4000,true));
  await f.read(anchor.url);await f.read(anchor.url);
  assert.equal(f.events.filter(e=>e.sourceRetry&&e.kind==='route-loss'&&e.type==='embed').length,1,'catalog loss attributed once before fallback');
  console.log('PASS: marked backup catalog loss updates source reliability once');
 }
 async function setupPass(config={},nativePinned=true,overrides={}){
  const f=fixture(nativePinned,overrides,false,config);await f.read(ROOT);await f.read(anchor.url);
  f.advance(4000);policy(f,{hidden:true,preserve:true});
  for(const b of choices)f.body.set(b.url,media(102,4000,true));
  f.body.set(independent.url,media(102,4000));
  assert.equal(await f.read(anchor.url),media(102,4000,true));
  assert.equal(f.event('background-pass').at(-1).kind,'started');
  assert.equal(f.event('direct-backup-checking').length,0);
  f.advance(2000);policy(f,{pass:true});
  for(const b of choices)f.body.set(b.url,media(103,6000,true));
  f.body.set(independent.url,media(103,6000));
  return f;
 }
 {
  const f=await setupPass();assert.equal(await f.read(anchor.url),media(103,6000,true));await wait(40);
  const ready=f.event('direct-backup-ready').at(-1);assert(ready,JSON.stringify(f.events.filter(e=>e.routeEvent)));
  assert.equal(ready.kind,'optional');assert.equal(ready.candidate.variant,independent.url);
  assert.notEqual(ready.candidate.tokenRef,f.route.tokenRef);assert.equal(f.event('failed').length,0);assert.equal(f.state.current.id,5);
  // Page acceptance is separate; routing the candidate still requires a fresh reset-time check.
  f.state.current={...ready.candidate,id:6,channel:'test',nativePinned:false,directBackup:true,playing:false};
  assert((await f.read(ROOT)).includes(independent.url));assert(f.event('master-routed').some(e=>e.id===6));
  console.log('PASS: foreground restoration after background pass checks fresh independent sources without disrupting the current fetch');
  const g=await setupPass();g.body.set(high.url,media(103,6000));await g.read(anchor.url);await wait(40);
  assert.equal(g.event('pass-recovery-ready').length,1);assert.equal(g.event('direct-backup-checking').length,0);
  console.log('PASS: freshly verified same-session alternative takes priority over optional independent search');
 }
 {
  const f=await setupPass();f.body.set(independent.url,media(103,6000,true));await f.read(anchor.url);await wait(40);
  assert.equal(f.event('direct-backup-ready').length,0);assert.equal(f.event('direct-backup-exhausted').length,1);
  assert.equal(f.event('direct-backup-exhausted')[0].kind,'optional');assert.equal(f.event('failed').length,0);
  f.advance(5000);policy(f,{pass:true});assert.equal(await f.read(anchor.url),media(103,6000,true));await wait(40);
  assert.equal(f.event('direct-backup-checking').length,1,'independent acquisition must be rate bounded');
  f.advance(8000);policy(f,{pass:true});for(const b of choices)f.body.set(b.url,media(109,18000,true));
  f.body.set(independent.url,media(109,18000));await f.read(anchor.url);await wait(40);
  assert.equal(f.event('direct-backup-checking').length,2);assert.equal(f.event('direct-backup-ready').length,1);
  console.log('PASS: unsuccessful optional independent search retains player, observes twelve-second cadence, and can retry');
 }
 {
  for(const context of [{hidden:true,preserve:true},{pip:true},{intentionalPause:true},{tailReleased:true},{moving:false,intentionalPause:true}]){
   const f=await setupPass();policy(f,{pass:true,...context});await f.read(anchor.url);await wait(20);assert.equal(f.event('direct-backup-checking').length,0);
  }
  const f=await setupPass();f.body.set(independent.url,media(90,-20000));await f.read(anchor.url);await wait(40);assert.equal(f.event('direct-backup-ready').length,0);assert.equal(f.event('failed').length,0);
  console.log('PASS: background, PiP, manual pause, released tail, and stale alternative cannot promote optional independent recovery');
 }
 {
  const f=await setupPass({tokenDelay:150});await f.read(anchor.url);await wait(30);assert.equal(f.event('direct-backup-checking').length,1);
  policy(f,{pass:true,pip:true});await wait(180);assert.equal(f.event('direct-backup-ready').length,0);assert.equal(f.event('failed').length,0);
  const g=await setupPass({tokenDelay:150});await g.read(anchor.url);await wait(30);
  g.state.current={...g.route,id:6};g.state.cancelObsolete();await wait(180);assert.equal(g.event('direct-backup-ready').length,0);assert.equal(g.event('failed').length,0);
  console.log('PASS: optional independent probe cannot promote after PiP entry or a route change');
  const h=await setupPass({tokenDelay:150});await h.read(anchor.url);await wait(30);
  policy(h,{pass:true,tailReleased:true});await wait(180);assert.equal(h.event('direct-backup-ready').length,0);assert.equal(h.event('failed').length,0);
  assert.equal(h.event('direct-backup-exhausted').at(-1)?.outcome,'obsolete');
  const j=await setupPass({tokenDelay:150});await j.read(anchor.url);await wait(30);
  j.body.set(anchor.url,media(103,6000));await j.read(anchor.url);await wait(180);
  assert.equal(j.event('background-pass-ended').length,1);assert.equal(j.event('direct-backup-ready').length,0);
  console.log('PASS: verified tail or clean current playlist cancels pending optional independent promotion');
 }
 {
  // A backup that enters a marked pass must acquire new independent sessions,
  // even when the original standby shortlist is empty or expired.
  const oldNative={...anchor,url:BASE+'old-native.m3u8',tokenRef:'original-token',singleMaster:anchor.singleMaster.replace(anchor.url,BASE+'old-native.m3u8')};
  const f=await setupPass({},false,{nativeOriginal:oldNative,nativeOriginalVariants:[oldNative],nativeUrl:oldNative.url,standbys:[]});
  f.body.set(oldNative.url,media(103,6000,true));
  await f.read(anchor.url);await wait(60);
  const ready=f.event('direct-backup-ready').at(-1);assert(ready,JSON.stringify(f.events.filter(e=>e.routeEvent)));
  assert.equal(ready.kind,'optional');assert.equal(ready.candidate.nativeOriginal.url,oldNative.url);
  assert.equal(ready.candidate.nativeUrl,oldNative.url);assert.equal(ready.candidate.variant,independent.url);
  assert.equal(new Set(f.requests.filter(([u])=>u.includes('gql.twitch.tv')).map(([,o])=>JSON.parse(o.body).variables.playerType)).size,4);
  assert.equal(f.event('failed').length,0);
  console.log('PASS: marked independent route acquires all primary sources in parallel and preserves the original native reference');
 }
 {
  const f=await setupPass({},false,{standbys:[]});
  for(let i=0;i<7;i++){
   if(i){f.advance(5000);policy(f,{pass:true});}
   const offset=f.now()-start;
   for(const b of choices)f.body.set(b.url,media(103+i*3,offset,true));
   f.body.set(independent.url,media(103+i*3,offset,true));
   await f.read(anchor.url);await wait(40);
  }
  assert.equal(f.events.filter(e=>e.sourceRetry&&e.kind==='route-loss'&&e.type==='embed').length,1,'confirmed loss counted once across repeated marked checks');
  const rounds=f.event('pass-recovery-checking');
  assert.equal(rounds.length,7);
  assert.deepEqual(rounds.map(e=>e.reduced),[false,false,false,true,true,false,true]);
  assert(f.events.some(e=>e.sourceRetry&&e.kind==='pass-catalog'&&e.failureStreak>=2&&e.penaltyPoints>0));
  assert(f.events.some(e=>e.sourcePriority&&e.kind==='ranking-update'&&!e.order.startsWith('embed')));
  assert(f.events.some(e=>e.sourceRetry&&e.kind==='pass-independent'&&e.clean===false));
  assert(f.event('pass-independent-deferred').some(e=>e.reason.includes('cadence')));
  assert.equal(f.event('direct-backup-ready').length,0);
  assert.equal(f.event('failed').length,0);
  console.log('PASS: repeated marked recovery lowers probe fanout, refreshes ranking and retains periodic full coverage');
 }
 {
  const original={...anchor,url:BASE+'native-fresh.m3u8',tokenRef:'original-token',singleMaster:anchor.singleMaster.replace(anchor.url,BASE+'native-fresh.m3u8')};
  const f=await setupPass({},false,{nativeOriginal:original,nativeOriginalVariants:[original],nativeUrl:original.url,standbys:[],returnAfter:start+60000});
  f.body.set(original.url,media(100,0));f.body.set(independent.url,media(103,6000,true));
  await f.read(anchor.url);await wait(50);
  assert.equal(f.event('pass-native-ready').length,0,'requires advancing verification');
  f.advance(5000);policy(f,{pass:true});
  for(const b of choices)f.body.set(b.url,media(106,11000,true));
  f.body.set(original.url,media(102,5000));
  f.body.set(independent.url,media(106,11000,true));
  await f.read(anchor.url);await wait(50);
  assert.equal(f.event('pass-native-ready').length,1,JSON.stringify(f.events.filter(e=>e.nativeMonitor||e.routeEvent==='pass-native-ready')));
  assert.equal(f.event('pass-native-ready')[0].candidate.variant,original.url);
  assert(f.events.some(e=>e.nativeMonitor&&e.edgeLagSeconds===6&&e.result==='Verified advancing native'));
  assert.equal(f.event('direct-backup-ready').length,0);
  console.log('PASS: suppressed foreground permits a fresh advancing native source six seconds behind despite normal return cooldown');
 }
 {
  const original={...anchor,url:BASE+'native-parallel.m3u8',tokenRef:'original-token',singleMaster:anchor.singleMaster.replace(anchor.url,BASE+'native-parallel.m3u8')};
  const f=await setupPass({tokenDelay:80},false,{nativeOriginal:original,nativeOriginalVariants:[original],nativeUrl:original.url,standbys:[]});
  f.body.set(original.url,media(100,0));f.body.set(independent.url,media(103,6000,true));
  await f.read(anchor.url);await wait(160);
  f.advance(13000);policy(f,{pass:true});
  for(const b of choices)f.body.set(b.url,media(110,19000,true));
  f.body.set(original.url,media(107,13000));f.body.set(independent.url,media(110,19000));
  const before=f.requests.length;
  await f.read(anchor.url);await wait(25);
  assert(f.requests.slice(before).some(([u])=>u===original.url),'native verification starts before slower token acquisition completes');
  assert(f.requests.slice(before).some(([u])=>u.includes('gql.twitch.tv')),'independent acquisition is in flight in the same round');
  await wait(160);
  assert.equal(f.event('pass-native-ready').length+f.event('direct-backup-ready').length,1,'only one candidate may be promoted per recovery round');
  assert.equal(f.event('pass-native-ready').length,1);
  assert(f.event('direct-backup-exhausted').some(e=>e.outcome==='obsolete'));
  console.log('PASS: concurrent native and independent verification can select only one candidate');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
{
 const handler=code.slice(findAnchor(code, 'function createRouteTransition('),findAnchor(code, '\nfunction endRoute('))+'\n'+code.slice(findAnchor(code, 'function handleRouteEvent('),findAnchor(code, '\ninstall(window,report'));
 vm.runInNewContext(`(()=>{
 let routeId=5,status='',routePhase='',routeSince=0,lastQuality='',resets=0,commits=0,fallbacks=0,hidden=false,pip=false,commitPass=true,resetAvailable=true,passSwitches=0;
 const old={id:5,channel:'test',nativePinned:true,playing:true,recovering:true,tokenRef:'t',catalogSize:5};
 const routeState={current:{...old}},performanceTotals={directBackupSwitches:0,directBackupRouted:0};
 const currentChannel=()=> 'test',mainVideo=()=>({paused:false,seeking:false,ended:false}),playbackContext=()=>({hidden,pip}),performance={now:()=>0},findReset=()=>resetAvailable?()=>resets++:null,canCommitPassRecovery=()=>commitPass&&!hidden&&!pip,trackContinuity=(name)=>{if(name==='pass-independent-switch')passSwitches++},protect=()=>{},shieldChannel=()=>{},publishRoute=()=>commits++,debug=()=>{},endRoute=()=>fallbacks++,nativeReturnHold=new Map();
 ${handler}
 const good={id:5,channel:'test',routeEvent:'direct-backup-ready',verifiedAt:Date.now(),candidate:{tokenRef:'other',variant:'v',master:'m',checkedEdge:1}};
 handleRouteEvent({...good,verifiedAt:Date.now()-2100});assert.equal(resets,0);assert.equal(fallbacks,1);
 hidden=true;handleRouteEvent(good);assert.equal(resets,0);assert.equal(fallbacks,2);
 hidden=false;pip=true;handleRouteEvent(good);assert.equal(resets,0);assert.equal(fallbacks,3);
 pip=false;handleRouteEvent({...good,candidate:{...good.candidate,tokenRef:'t'}});assert.equal(resets,0);assert.equal(fallbacks,4);
 handleRouteEvent(good);assert.equal(resets,1);assert.equal(routeState.current.id,6);assert.equal(routeState.current.nativePinned,false);assert.equal(routeState.current.directBackup,true);assert.equal(performanceTotals.directBackupSwitches,1);
 assert(routeState.current.returnAfter>Date.now());handleRouteEvent(good);assert.equal(resets,1);
 routeState.current={...old,id:6,nativePinned:false,recovering:false,backgroundPass:true};
 const optional={...good,id:6,kind:'optional'};
 commitPass=false;handleRouteEvent(optional);assert.equal(resets,1);assert.equal(fallbacks,4);
 commitPass=true;handleRouteEvent({...optional,verifiedAt:Date.now()-3000});assert.equal(resets,1);assert.equal(fallbacks,4);
 resetAvailable=false;handleRouteEvent(optional);assert.equal(resets,1);assert.equal(fallbacks,4);
 resetAvailable=true;handleRouteEvent({...optional,candidate:{...optional.candidate,tokenRef:'t'}});assert.equal(resets,1);assert.equal(fallbacks,4);
 handleRouteEvent(optional);assert.equal(resets,2);assert.equal(passSwitches,1);assert.equal(routeState.current.id,7);assert.equal(routeState.current.nativePinned,false);
 handleRouteEvent(optional);assert.equal(resets,2);
 })()`,{assert,Date});
 console.log('PASS: page authorizes one foreground direct reset only for fresh cross-session candidate; stale, hidden, PiP or same-session evidence falls back');
}
