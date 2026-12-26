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
(async()=>{
 for(const pinned of [true,false]){
  const f=fixture(pinned),result=await f.read(ROOT);
  assert.equal((result.match(/^#EXT-X-STREAM-INF:/gm)||[]).length,3,result);
  assert(result.includes(anchor.url)&&result.includes(high.url)&&result.includes(low.url));assert(!result.includes(marked.url)&&!result.includes(other.url)&&!result.includes(drift.url)&&!result.includes(alt.url));
  assert(result.includes('GROUP-ID="v1080"'));assert.equal(f.event('catalog-ready').at(-1).count,3);
  assert(!f.requests.some(([u])=>u===other.url||u===alt.url));assert(f.requests.some(([u,o])=>u===high.url&&o.cache==='no-store'));
  assert.equal(await f.read(anchor.url),media());assert.equal(await f.read(high.url),media());assert.equal(f.event('rendition-requested').at(-1).qualityHeight,1080);
  assert.equal(f.state.current.id,5);assert(!f.event('quality-ready').length&&!f.event('failed').length);
  f.advance(2000);f.body.set(low.url,media(101,2000));assert.equal(await f.read(low.url),media(101,2000));assert.equal(f.event('rendition-requested').at(-1).qualityHeight,160);
  assert(!f.event('playlist-stagnant').length);assert.equal(f.state.current.variant,anchor.url,'anchor remains immutable');
  console.log('PASS: '+(pinned?'native':'backup')+' catalog preserves exact per-rendition headers, adds only compatible freshly aligned same-session renditions, and tracks player requests without source reset');
 }
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  f.delay.set(low.url,75);const late=f.read(low.url);await new Promise(r=>setTimeout(r,5));await f.read(high.url);await late;
  assert.equal(f.event('rendition-requested').at(-1).qualityHeight,1080,'late earlier poll cannot revert active requested rendition');
  console.log('PASS: concurrent and out-of-order media responses cannot reverse newer rendition evidence');
 }
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  f.body.set(high.url,media(100,0,true));const response=await f.scope.fetch(high.url);
  assert.equal(response.status,409);assert(!String(await response.text()).includes('PRIVATE_MARKER'));
  assert(f.event('catalog-fallback-checking').length);const ready=f.event('catalog-fallback-ready').at(-1);assert(ready);assert.equal(ready.candidate.forceSingle,true);assert.notEqual(ready.candidate.variant,high.url);
  f.state.current={...f.route,...ready.candidate,id:6,catalogFallback:true,playing:false};const result=await f.read(ROOT);
  assert.equal((result.match(/^#EXT-X-STREAM-INF:/gm)||[]).length,1);assert(f.event('master-routed').some(e=>e.id===6));
  console.log('PASS: unsafe catalog rendition is not delivered; fresh verified single-rendition recovery is bounded and rechecked at reset');
 }
 {
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);
  f.body.set(high.url,media(100,1800));const response=await f.scope.fetch(high.url);assert.equal(response.status,409);assert(f.event('catalog-fallback-ready').length);
  const g=fixture();await g.read(ROOT);const mismatched=high.url.replace('PRIVATE_SESSION','DIFFERENT_SESSION');assert.equal((await g.scope.fetch(mismatched)).status,409);
  assert(g.event('catalog-fallback-ready').length);
  console.log('PASS: fresh but now-divergent timeline or changed signed rendition URI cannot be treated as a verified adaptive switch');
 }
 {
  const f=fixture(true,{forceSingle:true});assert.equal(await f.read(ROOT),anchor.singleMaster);assert.equal(f.event('catalog-ready').at(-1).count,1);assert(!f.requests.some(([u])=>u===high.url));
  const g=fixture();g.body.set(high.url,media(100,0,true));g.body.set(low.url,media(100,2000));assert.equal(await g.read(ROOT),anchor.singleMaster);
  const h=fixture();h.state.current=null;assert.equal(await h.read(ROOT),master,'ordinary native master must pass through byte-for-byte');
  console.log('PASS: forced fallback, insufficient verification, and ordinary native playback retain original behavior');
 }
 for(const pinned of [true,false]){
  const f=fixture(pinned);const catalog=await f.read(ROOT);await f.read(anchor.url);
  f.state.updateBackgroundPolicy({channel:'test',hidden:true,pip:true,routeId:5,preserve:true,spent:false,at:start});
  const markedMedia=media(101,2000,true);
  f.advance(2000);f.body.set(anchor.url,markedMedia);
  const response=await f.scope.fetch(anchor.url);
  assert.equal(response.status,200);assert.equal(await response.text(),markedMedia);
  assert.equal(f.event('background-pass').at(-1).kind,'started');
  assert(!f.event('catalog-fallback-checking').length&&!f.event('failed').length);
  f.advance(2000);f.body.set(anchor.url,media(102,4000,true));assert.equal(await f.read(anchor.url),media(102,4000,true));
  f.advance(2000);f.body.set(anchor.url,media(103,6000));assert.equal(await f.read(anchor.url),media(103,6000));
  assert.equal(f.event('background-pass-ended').length,1);assert.equal(f.state.current.id,5);
  f.body.set(high.url,media(103,6000));assert.equal(await f.read(high.url),media(103,6000));assert(catalog.includes(high.url));
  console.log('PASS: '+(pinned?'native':'backup')+' healthy background route retains its exact media through a marked interruption, then retains adaptive quality choices');
 }
 {
  for(const options of [{hidden:false,preserve:true,at:start},{hidden:true,preserve:true,at:start-10001},{hidden:true,preserve:false,at:start},{hidden:true,preserve:true,at:start,routeId:99}]){
   const f=fixture();await f.read(ROOT);await f.read(anchor.url);
   f.state.updateBackgroundPolicy({channel:'test',pip:true,routeId:5,spent:false,...options});
   f.body.set(anchor.url,media(100,0,true));assert.equal((await f.scope.fetch(anchor.url)).status,409);assert(!f.event('background-pass').length);
  }
  const f=fixture();await f.read(ROOT);await f.read(anchor.url);f.state.current.backgroundHeld=true;
  f.state.updateBackgroundPolicy({channel:'test',hidden:true,pip:true,routeId:5,preserve:false,spent:true,held:true,at:start});
  f.body.set(anchor.url,media(100,0,true));assert.equal(await f.read(anchor.url),media(100,0,true));
  assert.equal((await f.scope.fetch(high.url.replace('PRIVATE_SESSION','DIFFERENT_SESSION'))).status,409);
  assert(!f.event('catalog-fallback-checking').length);
  f.body.set(anchor.url,media(100,0,true,'#EXT-X-GAP\n'));assert.equal((await f.scope.fetch(anchor.url)).status,409);
  const h=fixture(true,{},true);await h.read(ROOT);await h.read(anchor.url);h.state.current.backgroundHeld=true;
  h.state.updateBackgroundPolicy({channel:'test',hidden:true,pip:true,routeId:5,preserve:true,spent:true,held:true,at:start});
  h.body.set(anchor.url,media(100,0,true));assert.equal((await h.scope.fetch(anchor.url)).status,409);assert(!h.event('background-pass').length);
  console.log('PASS: fresh channel/route evidence required; held player retains valid media only, strict mode and session checks unchanged');
 }
 {
  const f=fixture();f.state.current=null;await f.read(ROOT);await f.read(anchor.url);
  f.state.updateBackgroundPolicy({channel:'test',hidden:true,pip:true,routeId:null,preserve:true,spent:false,at:start});
  f.body.set(anchor.url,media(100,0,true));assert.equal(await f.read(anchor.url),media(100,0,true));
  assert(!f.events.some(e=>e.routeCandidate));
  console.log('PASS: ordinary native background playback retains original media without issuing a backup candidate');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
const trackerCode=code.slice(findAnchor(code, 'function createRenditionPlaybackTracker('),findAnchor(code, '\nconst renditionPlaybackTracker='));
const tracker=vm.runInNewContext('('+trackerCode.trim()+')');
{
 const events=[],t=tracker((route,data)=>events.push(data)),route={id:1,catalogSize:2,catalogHeights:['360p','1080p'],playing:true};
 const video={videoHeight:360,videoWidth:640,currentTime:0,readyState:4,paused:false,seeking:false,ended:false},ctx={context:'background-pip',visual:true,hidden:true,pip:true};
 function tick(n,h,f){video.videoHeight=h;video.currentTime=n/1000;t.sample(video,route,n,ctx,f);}
 tick(0,360,0);tick(300,360,0);tick(600,360,0);assert.equal(events.length,0);
 tick(900,360,10);assert.equal(events.at(-1).qualityHeight,360);assert.equal(events.at(-1).result,'rendered');
 tick(1200,1080,11);tick(1500,1080,15);assert.equal(events.length,1);
 tick(1800,1080,20);assert.equal(events.at(-1).qualityHeight,1080);assert.equal(events.at(-1).currentHeight,360);
 assert.equal(events.at(-1).context,'background-pip');assert.equal(route.id,1);
 console.log('PASS: actual output dimensions, clock and frame progression separately confirm background-PiP rendition change');
}
for(const mode of ['foreground-no-pip','foreground-pip','background-no-pip','background-pip']){
 const events=[],t=tracker((route,data)=>events.push(data)),route={id:3,catalogSize:2,catalogHeights:['360p','1080p'],playing:true};
 const v={videoHeight:1080,videoWidth:1920,readyState:4,currentTime:0,paused:false,seeking:false,ended:false};
 const c={context:mode,hidden:mode.startsWith('background'),pip:!mode.endsWith('no-pip'),visual:mode!=='background-no-pip'};
 for(let i=0;i<4;i++){v.currentTime=i*.3;t.sample(v,route,i*300,c,c.visual?i*9:null);}
 assert.equal(events.length,1);assert.equal(events[0].result,c.visual?'rendered':'clock-advanced');assert.equal(events[0].context,mode);
}
console.log('PASS: actual rendition confirmation in all four playback contexts, without requiring visual evidence in an ordinary hidden tab');
{
 const handler=code.slice(findAnchor(code, 'function createRouteTransition('),findAnchor(code, '\nfunction endRoute('))+'\n'+code.slice(findAnchor(code, 'function handleRouteEvent('),findAnchor(code, '\ninstall(window,report'));
 vm.runInNewContext(`(()=>{
 let routeId=2,status='',routePhase='',routeSince=0,lastQuality='',resets=0,commits=0;
 const routeState={current:{id:2,channel:'test',nativePinned:true,playing:true,tokenRef:'t',catalogSize:2,catalogHeights:['360p','1080p']}};
 const currentChannel=()=> 'test',mainVideo=()=>({}),performance={now:()=>0},findReset=()=>()=>resets++,protect=()=>{},shieldChannel=()=>{},publishRoute=()=>commits++,debug=()=>{},endRoute=()=>{throw Error('unexpected fallback');};
 ${handler}
 handleRouteEvent({id:2,channel:'test',routeEvent:'rendition-requested',qualityHeight:1080,fps:60});
 assert.equal(routeState.current.activeRenditionHeight,1080);assert.equal(resets,0);
 handleRouteEvent({id:2,channel:'test',routeEvent:'quality-ready'});assert.equal(resets,0);
 handleRouteEvent({id:2,channel:'test',routeEvent:'catalog-fallback-checking'});assert(routeState.current.recovering);
 handleRouteEvent({id:2,channel:'test',routeEvent:'catalog-fallback-ready',qualityHeight:360,candidate:{tokenRef:'other',variant:'v',master:'m',checkedEdge:1}});assert.equal(resets,0);
 const good={id:2,channel:'test',routeEvent:'catalog-fallback-ready',qualityHeight:360,candidate:{tokenRef:'t',variant:'v',master:'m',checkedEdge:1}};
 handleRouteEvent(good);assert.equal(resets,1);assert.equal(routeState.current.id,3);assert(routeState.current.forceSingle&&routeState.current.catalogFallback);
 handleRouteEvent(good);assert.equal(resets,1);
 })()`,{assert,Date});
 console.log('PASS: page suppresses obsolete script-driven quality reset when catalog contains options and only accepts same-session emergency fallback once');
}
{
 const create=vm.runInNewContext('('+code.slice(findAnchor(code, 'function createDebugLog('),findAnchor(code, '\nconst debugLog='))+')');
 const log=create();log.record({routeEvent:'catalog-ready',channel:'PRIVATE_CHANNEL',count:2,variants:['1080p','360p'],master:high.singleMaster,renditionChoices:choices},'worker-1');
 log.record({routeEvent:'catalog-fallback-ready',channel:'PRIVATE_CHANNEL',candidate:{variant:high.url,master:high.singleMaster,tokenRef:'token-A'}},'worker-1');
 const text=JSON.stringify(log.snapshot());assert(!text.includes('PRIVATE_SESSION')&&!text.includes('PRIVATE_CHANNEL')&&!text.includes(BASE));assert(text.includes('1080p'));
 console.log('PASS: catalog diagnostics retain resolutions and fallback evidence without exposing signed URLs, raw master or actual channel');
}
