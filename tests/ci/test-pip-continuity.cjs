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
const choices=[anchor,low,high,marked,other,drift,alt];
const master=anchor.singleMaster+high.singleMaster.slice('#EXTM3U\n#EXT-X-VERSION:3\n'.length);
const media=(seq=100,offset=0,marker=false,extra='')=>'#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-PROGRAM-DATE-TIME:'+new Date(start+offset).toISOString()+'\n'+(marker?'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-PRIVATE_MARKER"\n':'')+extra+Array.from({length:6},(_,i)=>'#EXTINF:2,live\n'+(seq+i)+'.ts\n').join('');
function fixture(nativePinned=true,overrides={},strict=false){
 let now=start,delay=new Map(),body=new Map(choices.map(q=>[q.url,media()]));
 body.set(marked.url,media(100,0,true));body.set(drift.url,media(100,1500));
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+source+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const route={id:5,channel:'test',nativePinned,playing:true,variant:anchor.url,master:anchor.singleMaster,tokenRef:anchor.tokenRef,type:nativePinned?'verified-native':'embed',label:'360p',nativeHeight:360,nativeResolution:anchor.resolution,nativeFps:anchor.fps,nativeCodecs:codec,nativeBandwidth:anchor.bandwidth,candidateHeight:360,nativeQualityVariants:choices,renditionChoices:choices,...overrides};
 const state={current:route},events=[],requests=[],log=[];
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(u,opts)=>{
  u=String(u);requests.push([u,opts]);if(u.startsWith(ROOT))return new Response(master);
  if(u.includes('gql.twitch.tv'))return new Response('{}');
  const v=body.get(u)||media();
  if(delay.has(u))await new Promise(r=>setTimeout(r,delay.get(u)));
  return new Response(v);
 }};
 install(scope,e=>events.push(e),144,null,strict,true,state);
 return {scope,state,events,requests,route,body,delay,advance:x=>{now+=x;},read:async u=>await(await scope.fetch(u)).text(),event:(name)=>events.filter(e=>e.routeEvent===name)};
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 async function setup(pinned=true,overrides={}){
   const f=fixture(pinned,overrides);await f.read(ROOT);await f.read(anchor.url);
   let elapsed=0;
   f.policy=(hidden,pip,extra={})=>f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden,pip,preserve:hidden,moving:true,pass:!hidden,spent:false,at:start+elapsed,...extra});
   f.tick=(ms=2000)=>{elapsed+=ms;f.advance(ms)};
   f.mark=(seq=101,offset=2000)=>f.body.set(anchor.url,media(seq,offset,true));
   f.policy(true,true);f.tick();f.mark();
   assert.equal(await f.read(anchor.url),media(101,2000,true));assert.equal(f.event('background-pass').at(-1).kind,'started');return f;
 }
 for(const pinned of [true,false]){
  const f=await setup(pinned);
  f.policy(false,true);f.tick();f.mark(102,4000);
  assert.equal(await f.read(anchor.url),media(102,4000,true));assert.equal(f.event('background-pass').at(-1).kind,'continuing');
  assert(!f.event('catalog-fallback-checking').length&&!f.event('failed').length&&!f.event('pass-recovery-ready').length);
  f.policy(true,true,{pass:true});f.tick();f.mark(103,6000);
  assert.equal(await f.read(anchor.url),media(103,6000,true));
  f.policy(false,true);f.tick();f.body.set(anchor.url,media(104,8000));
  assert.equal(await f.read(anchor.url),media(104,8000));assert.equal(f.event('background-pass-ended').length,1);assert.equal(f.state.current.id,5);
  console.log('PASS: '+(pinned?'native-pinned':'independent')+' routed pass survives Background PiP → Foreground PiP → Background PiP, then clears in place');
 }
 {
  const f=await setup();f.policy(false,false);
  f.tick();f.mark(102,4000);for(const d of choices)if(d.url!==anchor.url)f.body.set(d.url,media(102,4000,true));
  assert.equal(await f.read(anchor.url),media(102,4000,true));
  await pause(20);assert(!f.event('failed').length&&!f.event('catalog-fallback-checking').length&&!f.event('pass-recovery-ready').length);
  f.tick(4000);f.policy(false,false);f.mark(104,8000);f.body.set(high.url,media(104,8000));
  assert.equal(await f.read(anchor.url),media(104,8000,true));
  await pause(30);const ready=f.event('pass-recovery-ready').at(-1);
  assert(ready);assert.equal(ready.candidate.variant,high.url);assert.equal(ready.candidate.tokenRef,anchor.tokenRef);
  assert(!f.event('failed').length&&!f.event('catalog-fallback-checking').length);assert.equal(f.state.current.id,5);
  console.log('PASS: leaving PiP allows bounded fresh verification; all-marked alternatives cause no reset, fresh clean alternate becomes eligible, raw current media continues');
 }
 {
  const f=await setup();f.policy(false,false);f.tick();f.mark(102,4000);
  for(const d of choices)if(d.url!==anchor.url)f.body.set(d.url,media(102,4000,true));
  f.body.set(high.url,media(102,4000));
  // Delay the candidate in the network before returning to PiP.
  f.delay.set(high.url,80);
  // fixture only delays non-cache requests; force delay on all candidate fetches using its delay map in source below.
  const response=await f.scope.fetch(anchor.url);
  f.policy(false,true);assert.equal(await response.text(),media(102,4000,true));
  await pause(120);assert(!f.event('pass-recovery-ready').length);
  console.log('PASS: PiP re-entry invalidates in-flight optional recovery');
 }
 {
  const f=await setup();f.policy(false,true,{moving:false,preserve:false});f.tick();f.mark(102,4000);
  assert.equal((await f.scope.fetch(anchor.url)).status,409);assert(f.event('catalog-fallback-checking').length);
  console.log('PASS: stopped media no longer qualifies for pass-through; ordinary recovery remains available');
 }
 {
  const f=await setup(true,{forceSingle:true});f.policy(false,false);f.tick();f.mark(102,4000);
  for(const d of choices)if(d.url!==anchor.url)f.body.set(d.url,media(102,4000,true));f.body.set(high.url,media(102,4000));
  assert.equal(await f.read(anchor.url),media(102,4000,true));await pause(30);assert.equal(f.event('pass-recovery-ready').at(-1)?.candidate.variant,high.url);
  console.log('PASS: single-rendition pass may recover to a freshly clean compatible same-session alternate after PiP exit');
 }
 {
  const f=fixture();f.state.current=null;await f.read(ROOT);await f.read(anchor.url);
  const policy=(hidden,pip,pass)=>f.state.updateBackgroundPolicy({channel:'test',routeId:null,hidden,pip,preserve:true,moving:true,pass,at:start});
  policy(true,true,false);f.body.set(anchor.url,media(101,2000,true));assert.equal(await f.read(anchor.url),media(101,2000,true));assert(f.events.some(e=>e.backgroundPass===true));
  policy(false,true,true);f.body.set(anchor.url,media(102,4000,true));assert.equal(await f.read(anchor.url),media(102,4000,true));assert(!f.events.some(e=>e.routeCandidate));
  console.log('PASS: ordinary native pass retains existing player across Background PiP → Foreground PiP');
 }
})().catch(e=>{console.error(e);process.exitCode=1});
{
 const guard=code.slice(findAnchor(code, 'function createBackgroundRestartGuard('),findAnchor(code, '\nfunction requestDelayed('));
 const commit=code.slice(findAnchor(code, 'function canCommitPassRecovery('),findAnchor(code, '\nfunction handleRouteEvent('));
 vm.runInNewContext(`(()=>{
 let now=0,hidden=true,pip=true,expected=true,resets=0;const channel='test';
 const v={currentTime:0,readyState:4,paused:false,seeking:false,ended:false};
 const currentChannel=()=>channel,mainVideo=()=>v,playbackContext=()=>({hidden,pip,visual:!hidden||pip,context:(hidden?'background':'foreground')+(pip?'-pip':'-no-pip')});
 const performance={now:()=>now},performanceTotals={backgroundPolicyMessages:0},playbackState=new Map([['test',{kind:'native-continuity'}]]),routeState={current:{id:5,channel,playing:true,backgroundPass:true}},routeRenderWatchdog={wantsPlayback:()=>expected},debug=()=>{},messages=[],AUTO_RECOVERY=true;
 const routedWorkers=new Set([{deref:()=>({postMessage:data=>messages.push(data.__continuityBackgroundPolicy)})}]);
 const endRoute=()=>{resets++;routeState.current.backgroundPass=false};
 ${guard}
 ${commit}
 const tick=(dt=250,advance=true)=>{now+=dt;if(advance)v.currentTime+=dt/1000;backgroundGate.sample(v,channel,routeState.current,now,playbackContext(),Math.round(v.currentTime*32));};
 for(let i=0;i<8;i++)tick();
 assert(messages.at(-1).preserve);
 hidden=false;backgroundGate.foreground();
 assert(messages.at(-1).preserve);assert(messages.at(-1).pass);assert(messages.at(-1).moving);
 for(let i=0;i<16;i++)tick();
 assert(messages.at(-1).preserve,'foreground PiP renews preservation evidence');
 pip=false;backgroundGate.broadcast(true);assert(!messages.at(-1).preserve&&messages.at(-1).moving);
 assert(canCommitPassRecovery(routeState.current,{verifiedAt:Date.now()}));
 assert(!canCommitPassRecovery(routeState.current,{verifiedAt:Date.now()-3000}));
 pip=true;assert(!canCommitPassRecovery(routeState.current,{verifiedAt:Date.now()}));
 expected=false;v.paused=true;for(let i=0;i<50;i++)tick(250,false);assert.equal(resets,0);assert(messages.at(-1).intentionalPause);
 expected=true;v.paused=false;for(let i=0;i<52;i++)tick(250,false);assert.equal(resets,1,'real sustained stall still reaches ordinary recovery');
 })()`,{assert,Date});
 console.log('PASS: page bridge refreshes foreground PiP evidence; optional commit validates age/context/progress; manual pause stays untouched; sustained stall recovers');
}
{
 const shielding=code.slice(findAnchor(code, 'function restoreVisual('),findAnchor(code, '\nfunction manualRestore('));
 vm.runInNewContext(`(()=>{
 let now=0,pip=false,hidden=false,shielded=null,audioSnapshot=null,shieldStarted=0,quietTotalMs=0,quietLastMs=0,quietCount=0,releaseAt=0,releaseCheck=null,quietChannel='',manualBypass=false,restoring=false,returningChannel='';
 const v={muted:false,volume:.65,readyState:4,currentTime:0,paused:false,seeking:false,style:{value:'.75',priority:'',writes:0,getPropertyValue(){return this.value},getPropertyPriority(){return this.priority},setProperty(name,val,p){this.value=val;this.priority=p;this.writes++},removeProperty(){this.value='';this.priority='';this.writes++}}};
 const navigator={userActivation:{hasBeenActive:true}},savedMutePreference=()=>false;
 const performance={now:()=>now},performanceTotals={styleWritesAvoided:0},events=[],debug=(name,data)=>events.push({name,data}),debugLog={alias:()=> 'test'},document={hidden:false,addEventListener:()=>{}},playbackContext=()=>({hidden,pip,visual:!hidden||pip}),captureAudio=v=>({muted:v.muted,volume:v.volume}),QUIET_CONTINUITY_EVENTS=true,routeState={current:null},playbackState=new Map([['test',{kind:'native-continuity',at:Date.now()}]]);
 const actualDocumentHidden=()=>hidden;
 ${shielding}
 protect(v,'test',now);assert(v.muted);assert.equal(v.style.value,'0');assert.equal(shieldMode(),'hidden-and-muted-inline');
 pip=true;now=1000;protect(v,'test',now);assert(v.muted);assert.equal(v.style.value,'.75');assert.equal(shieldMode(),'muted-only-pip');
 const writes=v.style.writes;now=2000;protect(v,'test',now);assert.equal(v.style.writes,writes);assert.equal(quietStats().quietTotalSeconds,2);assert.equal(quietCount,1);
 pip=false;now=3000;protect(v,'test',now);assert.equal(v.style.value,'0');assert.equal(shieldMode(),'hidden-and-muted-inline');
 now=4000;restore(v);assert.equal(v.style.value,'.75');assert.equal(v.style.priority,'');assert(!v.muted);assert.equal(v.volume,.65);assert.equal(quietStats().quietTotalSeconds,4);assert.equal(quietCount,1);
 pip=true;now=5000;protect(v,'test',now);assert(v.muted);assert.equal(v.style.value,'.75');assert.equal(v.style.writes,writes+2);assert.equal(events.at(-1).data.shieldMode,'muted-only-pip');assert.equal(events.at(-1).data.visualShieldApplied,false);
 restore(v);assert(!v.muted);
 })()`,{assert,Date});
 console.log('PASS: quiet suppression keeps native PiP visible, restores inline opacity and original audio, and counts one uninterrupted audio-suppression episode across transitions');
}
