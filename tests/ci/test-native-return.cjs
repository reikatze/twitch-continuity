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
  if(delay.has(u)&&opts?.cache)await new Promise(r=>setTimeout(r,delay.get(u)));
  return new Response(v);
 }};
 install(scope,e=>events.push(e),144,null,strict,true,state);
 return {scope,state,events,requests,route,body,delay,now:()=>now,advance:x=>{now+=x;},read:async u=>await(await scope.fetch(u)).text(),event:(name)=>events.filter(e=>e.routeEvent===name)};
}

const wait=(ms=15)=>new Promise(r=>setTimeout(r,ms));
const original0=d(720,30,'native-token');
const original={...original0,url:BASE+'original.m3u8',singleMaster:original0.singleMaster.replace(original0.url,BASE+'original.m3u8')};
const nativeCount=f=>f.events.filter(e=>e.requestMetric&&e.type==='native').length;
function policy(f,extra={}){f.state.updateBackgroundPolicy({channel:'test',routeId:f.state.current.id,hidden:true,pip:false,preserve:true,moving:true,spent:false,held:false,pass:false,at:f.now(),...extra});}
async function tick(f,dt=4000,p={},update=true,opts={}){
 f.advance(dt);const offset=f.now()-start;const seq=100+Math.floor(offset/2000);
 for(const q of [anchor,high,low,original]){
   if(opts.stale&&q===anchor)continue;
   f.body.set(q.url,media(seq,offset,opts.bad&&q!==anchor));
 }
 if(update)policy(f,p);await f.read(anchor.url);await wait();
}
async function ready(extra={},context={}){
 const f=fixture(false,{nativeOriginal:original,forceSingle:true,...extra});f.body.set(original.url,media());
 policy(f,context);await f.read(ROOT);await f.read(anchor.url);await wait();
 await tick(f,4000,context);
 assert.equal(f.event('native-monitor-throttled').length,1,JSON.stringify(f.events.filter(e=>e.nativeMonitor||e.routeEvent)));
 assert.equal(f.event('live-ready').length,1);return f;
}
(async()=>{
 {
  const f=await ready();const n=nativeCount(f);
  for(let i=0;i<7;i++)await tick(f);
  assert.equal(nativeCount(f),n,'no redundant requests for 28s');
  await tick(f);
  assert.equal(nativeCount(f),n+1,'one maintenance candidate');
  assert.equal(f.event('live-ready').length,1,'maintenance does not deliver repeated optional return');
  assert.equal(f.event('native-monitor-throttled').length,1);
  assert.equal(f.event('native-monitor-resumed').length,0);
  policy(f,{hidden:false});
  assert.equal(f.event('native-monitor-resumed').at(-1).reason,'Foreground restored');
  await tick(f,1000,{hidden:false});
  assert(nativeCount(f)>n+1,'foreground bypasses old cooldown');
  assert.equal(f.event('live-ready').length,1,'first foreground poll cannot use old verification');
  await tick(f,4000,{hidden:false});
  assert.equal(f.event('live-ready').length,2,'second advancing foreground poll eligible');
  console.log('PASS: repeated healthy background scans replaced with one 30s maintenance check; foreground resumes full fresh verification');
 }
 {
  const f=await ready();const n=nativeCount(f);
  await tick(f,1000,{moving:false,preserve:false});
  assert(nativeCount(f)>n);assert.equal(f.event('native-monitor-resumed').length,1);
  assert.equal(f.event('live-ready').length,1);
  await tick(f,4000,{moving:false,preserve:false});
  assert.equal(f.event('live-ready').length,2);
  assert.equal(f.event('native-monitor-throttled').length,1);
  console.log('PASS: actual loss of media clock progress cancels throttling, even in a hidden tab');
 }
 {
  const f=await ready();const n=nativeCount(f);
  await tick(f,11000,{},false);
  assert(nativeCount(f)>n);assert.equal(f.event('native-monitor-resumed').at(-1).reason,'Playback evidence expired');
  console.log('PASS: expired background evidence cannot sustain throttling');
 }
 {
  const f=await ready();const n=nativeCount(f);
  await tick(f,4000,{},true,{stale:true});await tick(f,4000,{},true,{stale:true});
  assert(f.event('playlist-stagnant').length);assert(nativeCount(f)>n);
  assert.equal(f.event('native-monitor-resumed').at(-1).reason,'Routed playlist no longer advancing');
  assert.equal(f.event('native-monitor-throttled').length,1);
  console.log('PASS: stagnant playlist edge resumes verification even if browser clock evidence says moving');
 }
 {
  const f=await ready();const n=nativeCount(f);
  for(let i=0;i<7;i++)await tick(f);
  // The chosen native alternative may be original or reset; make only that
  // alternative invalid, keeping the actual independent media clean.
  const chosen=f.event('live-ready')[0].candidate.variant;
  assert.notEqual(chosen,anchor.url);
  await tick(f,4000,{},true,{bad:true});
  assert.equal(nativeCount(f),n+1);
  assert.equal(f.event('native-monitor-resumed').at(-1).reason,'Maintenance candidate no longer freshly verified');
  assert.equal(f.event('live-ready').length,1);
  await tick(f,1000);
  assert(nativeCount(f)>n+1);
  assert.equal(f.event('live-ready').length,1);
  console.log('PASS: maintenance failure drops cached evidence and resumes full verification');
 }
 {
  const f=await ready();for(let i=0;i<7;i++)await tick(f);
  const chosen=f.event('live-ready')[0].candidate.variant;
  f.delay.set(chosen,90);
  await tick(f,4000);
  policy(f,{hidden:false});f.delay.delete(chosen);
  await tick(f,1000,{hidden:false});
  await wait(100);
  assert.equal(f.event('live-ready').length,1);
  await tick(f,4000,{hidden:false});
  assert.equal(f.event('live-ready').length,2);
  assert.equal(f.event('native-monitor-resumed').length,1);
  console.log('PASS: foreground transition aborts in-flight maintenance and ignores obsolete responses');
 }
 {
  const f=await ready();const old=f.event('live-ready').length;
  policy(f,{hidden:true,pip:true,pass:true});
  assert.equal(f.event('native-monitor-resumed').length,1);
  f.advance(4000);f.body.set(anchor.url,media(104,8000,true));await f.read(anchor.url);
  assert.equal(f.event('background-pass').length,1);
  assert.equal(f.event('live-ready').length,old);
  console.log('PASS: background PiP pass-through is excluded from reduced monitoring');
 }
 {
  const f=await ready({},{pip:true});const n=nativeCount(f);
  await tick(f,4000,{pip:true});assert.equal(nativeCount(f),n);
  await tick(f,4000,{pip:true,hidden:false});
  assert(nativeCount(f)>n);assert.equal(f.event('native-monitor-resumed').at(-1).reason,'Foreground restored');
  assert.equal(f.event('live-ready').length,1);
  console.log('PASS: healthy background PiP uses the same throttle and foreground PiP restores full verification');
 }
 {
  const f=await ready();
  f.state.current={...f.route,id:6};policy(f);
  await f.read(ROOT);await f.read(anchor.url);await wait();
  assert.equal(f.event('live-ready').filter(e=>e.id===6).length,0);
  await tick(f);
  assert.equal(f.event('live-ready').filter(e=>e.id===6).length,1);
  assert.equal(f.event('native-monitor-throttled').filter(e=>e.id===6).length,1);
  console.log('PASS: a new route binds fresh monitor evidence and cannot inherit an old throttle');
 }

})().catch(e=>{console.error(e);process.exitCode=1;});
