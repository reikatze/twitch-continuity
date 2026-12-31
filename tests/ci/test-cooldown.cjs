const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const engine=script.slice(findAnchor(script, 'function install('),findAnchor(script, '\nlet status='));
const queueSource=script.slice(findAnchor(script, 'function createCooldownCandidateQueue('),findAnchor(script, '\nfunction cooldownBlock('));
const makeQueue=vm.runInNewContext(queueSource+'\ncreateCooldownCandidateQueue',{AbortController});
const start=Date.parse('2026-12-21T10:35:00Z'),base='https://video.ttvnw.net/live/',url=base+'candidate.m3u8?sig=PRIVATE_SIGNATURE',root='https://usher.ttvnw.net/api/channel/hls/test.m3u8';
const master='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=640x360,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30\n'+url+'\n';
const media=(seq,edge,tag='')=>'#EXTM3U\n'+(seq===null?'':'#EXT-X-MEDIA-SEQUENCE:'+seq+'\n')+'#EXT-X-TARGETDURATION:6\n'+(Number.isFinite(edge)?'#EXT-X-PROGRAM-DATE-TIME:'+new Date(edge-12000).toISOString()+'\n':'')+tag+Array.from({length:6},(_,i)=>'#EXTINF:2,live\nseg-'+i+'.ts\n').join('');
const cand=(at=start,more={})=>({routeCandidate:true,channel:'test',variant:url,master,nativeHeight:1080,nativeUrl:base+'native.m3u8',label:'640x360',type:'autoplay',tokenRef:'token-1',verifiedAt:at,verifiedEdge:at-1000,verifiedSeq:100,candidateHeight:360,candidateFps:30,...more});
const settle=()=>new Promise(r=>setImmediate(r));
function clockFixture(){
 let time=start,counter=0;const timers=new Map();
 const schedule=(fn,ms)=>{const id=++counter;timers.set(id,{fn,when:time+ms});return id;};
 const cancel=id=>timers.delete(id);
 async function to(t){
   while(true){const entry=[...timers].sort((a,b)=>a[1].when-b[1].when)[0];if(!entry||entry[1].when>t)break;
     timers.delete(entry[0]);time=entry[1].when;entry[1].fn();await settle();}
   time=t;await settle();
 }
 return {schedule,cancel,to,now:()=>time,timers};
}
function harness({hold=false,verifyFailure=false,long=false,priority=()=>false}={}){
 const clock=clockFixture(),events=[],checks=[],ready=[],blocked={reason:''},deadline={at:start+(long?30000:12000)};
 let resolvePending;
 const queue=makeQueue({clock:clock.now,schedule:clock.schedule,cancelTimer:clock.cancel,deadline:c=>priority(c)?start+3000:deadline.at,priority,block:()=>blocked.reason,
   verify:(candidate,signal)=>{checks.push({candidate,signal,at:clock.now()});if(hold)return new Promise(r=>resolvePending=r);
     return verifyFailure?{reason:'Continuity markers returned'}:{candidate:{...candidate,verifiedAt:clock.now(),cooldownReverified:true}};},
   ready:x=>ready.push(x),emit:(kind,candidate,reason)=>events.push({kind,candidate,reason,at:clock.now()})});
 return {...clock,queue,events,checks,ready,blocked,deadline,resolve:x=>resolvePending(x)};
}
async function testQueue(){
 const h=harness();
 // Synthetic candidate timings;
 // use sanitized descriptors instead of recovering any signed URL from it.
 let first=8132,second=11535;
 await h.to(start+first);const one=cand(h.now());assert(h.queue.offer(one));
 assert.equal(h.timers.size,1);assert.equal(h.checks.length,0);
 await h.to(start+second);const two=cand(h.now(),{verifiedSeq:102,verifiedEdge:h.now()-1000});assert(h.queue.offer(two));assert.equal(h.timers.size,1);
 assert.equal(h.events.filter(e=>e.kind==='updated').length,1);
 await h.to(start+11999);assert.equal(h.checks.length,0);assert.equal(h.ready.length,0);
 await h.to(start+12000);assert.equal(h.checks.length,1);assert.equal(h.checks[0].at,start+12000);assert.equal(h.checks[0].candidate,two);
 assert.equal(h.ready.length,1);assert(h.ready[0].cooldownReverified);assert(!h.queue.pending());assert.equal(h.timers.size,0);
 assert.equal(start+12000-(start+second),12000-second);
 console.log('PASS: synthetic cooldown offsets replayed; newest verified descriptor rechecked exactly at expiry, not next sweep');
 const n=harness();
 await n.to(start+8100);assert(n.queue.offer(cand(n.now(),{candidateHeight:1080,verifiedEdge:start+8000})));
 await n.to(start+8200);assert(n.queue.offer(cand(n.now(),{candidateHeight:360,verifiedEdge:start+8000})));
 await n.to(start+12000);assert.equal(n.checks[0].candidate.candidateHeight,1080);
 const clean=harness();await clean.to(start+1000);clean.queue.offer(cand(clean.now()));
 clean.blocked.reason='Native playback no longer needs recovery';clean.queue.check();await clean.to(start+12000);
 assert.equal(clean.checks.length,0);assert(clean.events.some(e=>e.kind==='cancelled'));
 const nav=harness();await nav.to(start+1000);nav.queue.offer(cand(nav.now()));
 nav.blocked.reason='Channel changed';await nav.to(start+12000);assert.equal(nav.checks.length,0);assert.equal(nav.ready.length,0);
 const race=harness({hold:true});await race.to(start+1000);race.queue.offer(cand(race.now()));await race.to(start+12000);
 assert.equal(race.checks.length,1);race.blocked.reason='Route already active';race.queue.check();assert(race.checks[0].signal.aborted);
 race.resolve({candidate:{...race.checks[0].candidate,verifiedAt:race.now(),cooldownReverified:true}});await settle();assert.equal(race.ready.length,0);
 const expired=harness({long:true});expired.queue.offer(cand(expired.now()));await expired.to(start+30000);assert.equal(expired.checks.length,0);
 const rejected=harness({verifyFailure:true});await rejected.to(start+11000);rejected.queue.offer(cand(rejected.now()));await rejected.to(start+12000);assert(!rejected.ready.length);assert(rejected.events.some(x=>x.kind==='rejected'));assert(!rejected.queue.pending());
 console.log('PASS: bounded candidate choice, native recovery/channel cancellation, in-flight route race, expiry and failed verification');
 const alt=harness({priority:c=>c.type==='popout'});
 await alt.to(start+1000);alt.queue.offer(cand(alt.now(),{type:'embed',candidateHeight:1080}));
 await alt.to(start+2000);const distinct=cand(alt.now(),{type:'popout',tokenRef:'token-2',candidateHeight:360});assert(alt.queue.offer(distinct));
 await alt.to(start+2500);assert(alt.queue.offer(cand(alt.now(),{type:'embed',candidateHeight:1080})));
 await alt.to(start+3000);assert.equal(alt.checks[0].candidate,distinct);assert.equal(alt.ready.length,1);
 console.log('PASS: distinct comparable alternative replaces retained same-source candidate and rechecks at accelerated deadline');
}
async function testEngine(){
 let now=start+10000,body=media(102,start+9000),requests=[],events=[];
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {cooldownWindow,perfDelta};\n})',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const state={current:null},scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(input,opts)=>{
   requests.push({url:String(input),opts});
   if(String(input).startsWith(root))return new Response(master);
   return new Response(body);
 }};
 const e=install(scope,event=>events.push(event),144,null,false,true,state);
 const c=cand(start+8000,{verifiedEdge:start+7000,verifiedSeq:100});
 const controller=new AbortController();
 const checked=await state.reverifyCooldownCandidate(c,controller.signal);
 assert(checked.candidate?.cooldownReverified);assert.equal(checked.candidate.verifiedAt,now);assert.equal(checked.candidate.verifiedSeq,102);
 assert.equal(requests.length,1);assert.equal(requests[0].url,url);assert.equal(requests[0].opts.cache,'no-store');assert.equal(e.perfDelta.networkRequests,1);
 body=media(102,start+9000,'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-private"\n');
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Continuity markers returned');
 body=media(102,start+9000,'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64-private",START-DATE="'+new Date(start+9000).toISOString()+'",DURATION=8\n');
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Continuity marker imminent');
 body=media(99,start+6000);
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Media edge or sequence regressed');
 now=start+14000;body=media(100,start+7000);
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Retained media window did not advance');
 now=start+8500;assert((await state.reverifyCooldownCandidate(c,controller.signal)).candidate,'a very recent window may legitimately repeat');
 body=media(null,NaN);
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Fresh playlist timeline no longer comparable');
 assert.equal((await state.reverifyCooldownCandidate({...c,variant:'https://example.test/playlist.m3u8'},controller.signal)).reason,'Candidate endpoint is not eligible');
 assert.equal((await state.reverifyCooldownCandidate({...c,master:master+'#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n'},controller.signal)).reason,'Candidate master or codec is not verified');
 controller.abort();
 assert.equal((await state.reverifyCooldownCandidate(c,controller.signal)).reason,'Candidate no longer eligible');
 // Verify exact master on reset once more; a clean candidate with edge
 // regression between queued check and actual reset must not be routed.
 now=start+10500;body=media(101,start+8000);
 state.current={...checked.candidate,id:7,playing:false};
 events.length=0;await scope.fetch(root);assert(events.some(x=>x.routeEvent==='failed'&&x.id===7));assert(!events.some(x=>x.routeEvent==='master-routed'));
 body=media(102,start+9000);state.current={...checked.candidate,id:8,playing:false};
 events.length=0;assert.equal(await(await scope.fetch(root)).text(),master);assert(events.some(x=>x.routeEvent==='master-routed'&&x.id===8));
 console.log('PASS: actual no-store native refetch, token-associated master/codec validation, clean/advancing guard, expiry and second check before reset');
}
async function pageIntegration({early=false,hidden=false,sameSource=false,failedReset=false,reject=false}={}){
 const deps=script.slice(findAnchor(script, 'function createCooldownCandidateQueue('),findAnchor(script, '\nfunction publishRoute('));
 const body=script.slice(findAnchor(script, 'function requestDelayed('),findAnchor(script, '\nfunction endRoute('));
 const f=clockFixture(),events=[],resetCalls=[],verified=[];
 const routeState={current:null,recoverySearch:early?{id:5,channel:"test",at:start,until:start+12000,type:sameSource?"autoplay":"embed",tokenRef:sameSource?"token-1":"old",resetReturnedAt:failedReset?undefined:start+100}:null,reverifyCooldownCandidate:async(c,signal)=>{verified.push({c,at:f.now(),signal});return reject?{reason:"Continuity markers returned"}:{candidate:{...c,cooldownReverified:true,verifiedAt:f.now()}};}};
 const metrics={cooldownCandidatesQueued:0,cooldownCandidatesUpdated:0,cooldownCandidatesCancelled:0,cooldownRechecks:0,cooldownVerified:0,cooldownRejected:0,cooldownSwitches:0,cooldownRouted:0};
 const playbackState=new Map([['test',{kind:'native-continuity'}]]);
 const ctx={AbortController,Date:{now:f.now},setTimeout:f.schedule,clearTimeout:f.cancel,routeState,routeCooldown:start+12000,routeId:5,
  returningChannel:'',ALLOW_INDEPENDENT_BACKUP:true,currentChannel:()=> 'test',playbackState,performanceTotals:metrics,
  performance:{now:f.now},debugLog:{alias:()=> 'channel-1'},debug:(name,data)=>events.push({name,data,at:f.now()}),
  findReset:()=>()=>resetCalls.push(f.now()),protect:()=>{},mainVideo:()=>({readyState:3,paused:false}),shielded:true,playbackContext:()=>({hidden,pip:false}),nativeReturnHold:new Map(),shieldChannel:()=>{},publishRoute:()=>{},
  status:'',routePhase:'',routeSince:0};
 const api=vm.runInNewContext(deps+'\n'+body+'\n({requestDelayed,cooldownQueue})',ctx);
 if(early){
  await f.to(start+1000);api.requestDelayed(cand(f.now()));
  assert(routeState.recoverySearch.queuedUntil>f.now());
  const accelerated=!hidden&&!sameSource&&!failedReset;
  const target=start+(accelerated?3000:12000);
  await f.to(target-1);assert.equal(verified.length,0);
  await f.to(target);assert.equal(verified.length,1);
  if(reject){assert(!routeState.current);assert.equal(routeState.recoverySearch.queuedUntil,0);assert(!api.cooldownQueue.pending());return;}
  assert(routeState.current?.cooldownReverified);
  await f.to(target+100);assert.deepEqual(resetCalls,[target+100]);
  assert.equal(events.some(x=>x.name==='route-cooldown-accelerated'),accelerated);
  return;
 }
 await f.to(start+8132);api.requestDelayed(cand(f.now()));
 await f.to(start+11535);api.requestDelayed(cand(f.now(),{verifiedSeq:102}));
 assert(!routeState.current);assert.equal(resetCalls.length,0);
 await f.to(start+12000);assert.equal(verified.length,1);assert(routeState.current?.cooldownReverified);
 assert.equal(routeState.current.id,6);assert.equal(resetCalls.length,0);
 await f.to(start+12100);assert.deepEqual(resetCalls,[start+12100]);
 assert.equal(metrics.cooldownCandidatesQueued,1);assert.equal(metrics.cooldownCandidatesUpdated,1);assert.equal(metrics.cooldownRechecks,1);assert.equal(metrics.cooldownSwitches,1);
 assert(events.some(x=>x.name==='route-cooldown-switch'));
 assert(!events.some(x=>JSON.stringify(x).includes('PRIVATE_SIGNATURE')));
 console.log('PASS: actual page cooldown/requestDelayed integration starts reset 100 ms after verification, not before expiry, logs without signed URL');
}
Promise.all([testQueue(),testEngine(),pageIntegration(),pageIntegration({early:true}),pageIntegration({early:true,hidden:true}),pageIntegration({early:true,sameSource:true}),pageIntegration({early:true,failedReset:true}),pageIntegration({early:true,reject:true})]).catch(e=>{console.error(e);process.exitCode=1});
