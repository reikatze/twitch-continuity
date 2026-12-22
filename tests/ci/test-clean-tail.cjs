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
  if(delay.has(u)&&!opts?.cache)await new Promise(r=>setTimeout(r,delay.get(u)));
  return new Response(v);
 }};
 install(scope,e=>events.push(e),144,null,strict,true,state);
 return {scope,state,events,requests,route,body,delay,advance:x=>{now+=x;},read:async u=>await(await scope.fetch(u)).text(),event:(name)=>events.filter(e=>e.routeEvent===name)};
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const timelineEvents=f=>f.events.filter(e=>e.quietTimeline);
(async()=>{
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  assert.equal(timelineEvents(f)[0].kind,'reset');
  await f.scope.fetch(BASE+'100.ts');
  assert.equal(timelineEvents(f).find(e=>e.kind==='anchor').firstPdt,start);
  f.advance(8000);
  f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden:true,pip:true,preserve:true,moving:true,at:start+8000});
  const markedRange='#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-test",START-DATE="'+new Date(start+10000).toISOString()+'",DURATION=4\n';
  // The actual served marked playlist has known timing and a clean suffix.
  const markedText=media(104,8000,false,markedRange);f.body.set(anchor.url,markedText);
  assert.equal(await f.read(anchor.url),markedText);
  const firstTail=timelineEvents(f).filter(e=>e.kind==='tail').at(-1);
  assert.equal(firstTail.markedEnd,start+14000);assert.equal(firstTail.tailCount,3);
  await f.scope.fetch(BASE+'105.ts');await f.scope.fetch(BASE+'106.ts');
  const lastMark=timelineEvents(f).filter(e=>e.kind==='delivery').at(-1);
  assert.equal(lastMark.markedDeliveredEnd,start+14000);
  // Out-of-order completion of adjacent clean media must not manufacture
  // a contiguous suffix until the missing segment arrives.
  await f.scope.fetch(BASE+'108.ts');assert.equal(timelineEvents(f).filter(e=>e.kind==='delivery').at(-1).cleanDeliveredCount,0);
  await f.scope.fetch(BASE+'107.ts');
  const got=timelineEvents(f).filter(e=>e.kind==='delivery').at(-1);
  assert.equal(got.cleanDeliveredCount,2);assert.equal(got.cleanDeliveredEnd,start+18000);
  await f.scope.fetch(BASE+'108.ts');assert.equal(timelineEvents(f).filter(e=>e.kind==='delivery').at(-1).cleanDeliveredCount,2);
  assert(!JSON.stringify(timelineEvents(f)).includes('PRIVATE_SESSION'));
  assert(!JSON.stringify(timelineEvents(f)).includes('https://'));
  f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden:false,pip:false,preserve:false,pass:true,moving:true,tailReleased:true,at:start+8000});
  await f.read(anchor.url);assert(!f.event('pass-recovery-checking').length,'no optional reset probe once clean tail verified');
  await f.scope.fetch(BASE+'106.ts');
  assert.equal(timelineEvents(f).filter(e=>e.kind==='marked-request').at(-1).markedInflight,1);
  assert.equal(timelineEvents(f).filter(e=>e.kind==='delivery').at(-1).cleanDeliveredCount,0);
  console.log('PASS: actual routed marked and clean media delivery is ordered by segment timestamps, duplicates are ignored, retries invalidate early release, operational evidence contains no URLs');
 }
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden:true,pip:true,preserve:true,moving:true,at:start});
  // Unlocated marker cannot establish a precise boundary.
  f.body.set(anchor.url,media(101,2000,true));assert.equal(await f.read(anchor.url),media(101,2000,true));
  assert(timelineEvents(f).some(e=>e.kind==='invalid'));
  console.log('PASS: ambiguous marked playlist retains existing pass-through but cannot authorize early release');
 }
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  let elapsed=0;f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden:true,pip:true,preserve:true,moving:true,at:start});
  f.body.set(anchor.url,media(100,0,true));await f.read(anchor.url);
  const rounds=[];
  for(let i=0;i<4;i++){
   elapsed+=4200;f.advance(4200);
   f.state.updateBackgroundPolicy({channel:'test',routeId:5,hidden:false,pip:false,preserve:false,pass:true,moving:true,at:start+elapsed});
   for(const d of choices)f.body.set(d.url,media(101+i,elapsed,true));
   const before=f.requests.length;assert.equal((await f.scope.fetch(anchor.url)).status,200);await wait(35);
   const requests=f.requests.slice(before);
   const probes=requests.filter(([url])=>url!==anchor.url&&choices.some(d=>d.url===url)).map(([url])=>url);
   const acquisitions=requests.filter(([, options])=>options?.method==='POST');
   assert(probes.length<=3,probes.join('\n'));
   assert(acquisitions.length<=((i===0||i===3)?4:0),'at most two sources, direct/persisted acquisition each, once per independent interval');rounds.push(probes);
  }
  assert.equal(f.event('pass-recovery-unavailable').length,4);assert.equal(f.event('direct-backup-checking').length,2);
  assert(rounds.flat().includes(low.url),'lowest eligible rendition is no longer perpetually skipped');
  assert(new Set(rounds.flat()).size>3);
  assert(!f.event('failed').length&&!f.event('pass-recovery-ready').length);
  console.log('PASS: repeated optional recovery rotates the eligible set without exceeding three probes per round or disturbing current media');
 }
})().catch(e=>{console.error(e);process.exitCode=1});
const gateSource=code.slice(findAnchor(code, 'function createQuietTailGate('),findAnchor(code, '\nconst quietTailGate='));
{
 const create=vm.runInNewContext('('+gateSource+')',{presentedFrames:v=>v.frames});
 function fixtureGate(){
  let now=0,wall=start,serial=0,bufferStart=0,bufferEnd=null;const events=[];
  const route={id:5,channel:'test',tokenRef:'token-A',playing:true,backgroundPass:false};
  const v={currentTime:0,readyState:0,frames:0,paused:false,seeking:false,ended:false,buffered:{get length(){return bufferEnd===null?0:1},start(){return bufferStart},end(){return bufferEnd}}};
  const gate=create((kind,data)=>events.push({kind,data}),()=>now,()=>wall);
  const send=(kind,data={},override={})=>gate.accept({kind,id:5,channel:'test',tokenRef:'token-A',epoch:1,serial:++serial,at:wall,...data,...override},route,v,'worker1');
  const step=(dt,time,end,advanced=true)=>{now+=dt;wall+=dt;v.currentTime=time;if(end!==undefined)bufferEnd=end;if(advanced)v.frames+=Math.round(dt*.03);return gate.allow(v,route,'test',now,true);};
  const tail=(cleanEnd,cleanCount,extra={})=>send('tail',{markedEnd:start+30000,markedDuration:2,tailEnd:start+40000,tailCount:5,markedInflight:0,markedDeliveredEnd:start+30000,cleanDeliveredEnd:start+cleanEnd*1000,cleanDeliveredCount:cleanCount,deliveredEnd:start+cleanEnd*1000,...extra});
  const delivery=end=>send('delivery',{markedInflight:0,markedDeliveredEnd:start+30000,cleanDeliveredEnd:start+end*1000,cleanDeliveredCount:(end-30)/2,deliveredEnd:start+end*1000});
  return {route,v,gate,send,step,tail,delivery,events,advanceWall:ms=>{wall+=ms;}};
 }
 function startupSeek(){
  const f=fixtureGate();f.send('reset');f.send('anchor',{firstPdt:start});
  f.v.readyState=1;f.send('delivery',{deliveredEnd:start+2000,markedInflight:0,cleanDeliveredCount:0});
  f.step(250,.02,2);
  f.v.seeking=true;f.gate.invalidate(f.v,'Media seeking',f.route);
  assert.equal(f.gate.snapshot().startupRecalibrations,1);assert.equal(f.gate.snapshot().rejected,0);
  assert(!f.step(20,.02,2));f.v.seeking=false;f.v.readyState=4;f.gate.seeked(f.v,f.route);
  return f;
 }
 {
  const f=startupSeek();f.step(250,.22,2);
  assert.equal(f.gate.snapshot().mappedRoutes,0,'pre-seek cached append cannot count');
  f.send('delivery',{deliveredEnd:start+4000,markedInflight:0,cleanDeliveredCount:0});f.step(250,.47,4);
  assert.equal(f.gate.snapshot().mappedRoutes,0);
  f.send('delivery',{deliveredEnd:start+6000,markedInflight:0,cleanDeliveredCount:0});f.step(250,.72,6);
  assert.equal(f.gate.snapshot().mappedRoutes,1,'two independent post-seek appends confirm same anchor');
  f.route.backgroundPass=true;f.tail(34,2);f.tail(34,2);
  assert(!f.step(250,28.25,34));f.delivery(36);assert(!f.step(250,30,36));
  f.step(250,32.6,36);assert(f.step(250,32.85,36));
  console.log('PASS: first-frame startup seek recalibrates using two new append edges; conservative clean-tail release remains gated');
 }
 {
  const f=startupSeek();f.v.readyState=1;f.v.seeking=true;f.gate.invalidate(f.v,'Media seeking',f.route);
  assert.equal(f.gate.snapshot().rejected,1,'second seek fails closed');
  const g=fixtureGate();g.send('reset');g.send('anchor',{firstPdt:start});g.v.readyState=1;g.send('delivery',{deliveredEnd:start+2000});g.step(250,1,2);
  g.v.seeking=true;g.gate.invalidate(g.v,'Media seeking',g.route);assert.equal(g.gate.snapshot().rejected,1,'non-first-frame seek rejected');
  console.log('PASS: repeated or substantive seeks cannot use the startup exception');
 }
 {
  const f=fixtureGate();f.send('reset');f.send('anchor',{firstPdt:start});f.v.readyState=1;f.send('delivery',{deliveredEnd:start+2000});f.step(250,.02,2);
  f.v.seeking=true;f.gate.invalidate(f.v,'Media seeking',f.route);f.v.seeking=false;f.v.currentTime=.7;f.gate.seeked(f.v,f.route);
  assert.equal(f.gate.snapshot().rejected,1);
  const g=startupSeek();g.step(8100,.02,2);assert.equal(g.gate.snapshot().rejected,1);
  console.log('PASS: shifted seek target or expired startup calibration fails closed');
 }
 function setup(){
  const f=fixtureGate();f.send('reset');f.send('anchor',{firstPdt:start});
  f.v.readyState=4;f.send('delivery',{deliveredEnd:start+4000,markedInflight:0,cleanDeliveredCount:0});f.step(250,0,4);
  f.send('delivery',{deliveredEnd:start+6000,markedInflight:0,cleanDeliveredCount:0});f.step(250,.25,6);
  assert.equal(f.gate.snapshot().mappedRoutes,1);f.route.backgroundPass=true;
  // Retained marker and clean suffix. Delivery alone cannot release.
  f.tail(34,2);f.tail(34,2);
  assert(!f.step(250,28,32),'incomplete append cannot release');
  assert(!f.step(250,28.25,34),'only first independent edge calibration');
  f.delivery(36);assert(!f.step(250,30,36),'still within marked boundary guard');
  return f;
 }
 {
  const f=setup();assert(!f.step(250,32.4,36));assert(!f.step(150,32.6,36));
  assert(f.step(250,32.85,36));assert.equal(f.gate.snapshot().earlyReleases,1);
  assert(f.step(250,33.1,36),'remain released while historical markers remain');
  f.send('marked-request',{markedInflight:1,markedEnd:start+30000});
  assert(!f.step(250,33.35,36));assert.equal(f.gate.snapshot().reengaged,1);
  console.log('PASS: calibrated advancing player crosses conservative marked boundary before old playlist markers disappear; late marked delivery reengages quiet fallback');
 }
 {
  const f=setup();f.step(250,32.6,36);assert(!f.step(250,32.85,36,false),'PiP requires actual frame progress');
  f.v.paused=true;assert(!f.step(250,33.1,36));
  console.log('PASS: playback clock alone in a visual context, or intentional pause, does not authorize early release');
 }
 {
  const f=setup();f.step(250,32.6,36);assert(f.step(250,32.85,36));
  f.v.seeking=true;assert(!f.step(250,34,36));assert.equal(f.gate.snapshot().rejected,1);
  const g=setup();g.step(250,32.6,36);g.advanceWall(11000);assert(!g.step(250,32.85,36));
  const h=setup();h.step(250,32.6,36);h.tail(36,3,{markedEnd:start+36000,tailEnd:start+40000});assert(!h.step(250,32.85,36));
  console.log('PASS: seek, stale playlist evidence and extended marked boundary all fail closed');
 }
 {
  const f=fixtureGate();f.send('reset');f.v.readyState=4;f.step(250,0,4);f.send('anchor',{firstPdt:start});
  assert.equal(f.gate.snapshot().rejected,1);
  f.route.backgroundPass=true;f.tail(34,2);f.tail(34,2);assert(!f.step(250,35,34));
  const g=setup();g.step(250,32.6,36);assert(!g.step(250,32.85,40),'mismapped append edge must fail closed');
  const h=setup();assert(!h.send('tail',{markedEnd:start+30000,tailCount:5},{tokenRef:'wrong'}));
  console.log('PASS: unknown or mismatched startup/media-time mapping and wrong session leave full-clean fallback intact');
 }
}
{
 const healthSource=code.slice(findAnchor(code, 'function createPlaybackHealthTracker('),findAnchor(code, '\nconst playbackHealth='));
 const h=vm.runInNewContext('('+healthSource+')')();
 const v={readyState:4,paused:false,seeking:false,ended:false};
 h.rebase(0,'background-pip');
 for(let t=0;t<=64000;t+=1000){v.currentTime=t/1000;h.sample(t,'background-pip',v,'test',{expected:true,shield:true,frames:t/1000*30,routeId:2,verified:true});}
 const b=Object.values(h.snapshot()),suppressed=b.reduce((n,x)=>n+x.suppressedPlayingSeconds,0);
 assert(suppressed>50,suppressed);assert.equal(b.reduce((n,x)=>n+x.stallEpisodes,0),0);
 for(const a of b)assert(Math.abs(a.timeSeconds-(a.playingSeconds+a.suppressedPlayingSeconds+a.waitingSeconds+a.stalledSeconds+a.pausedSeconds+a.unknownSeconds))<.05);
 console.log('PASS: synthetic shielded playback classifies '+suppressed.toFixed(2)+' seconds as suppressed-but-advancing, not waiting; time buckets reconcile');
}
