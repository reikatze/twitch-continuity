const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('twitch-continuity.user.js','utf8');
function extract(a,b,n){return vm.runInNewContext(src.slice(findAnchor(src, a),findAnchor(src, b))+'\n'+n,{actualDocumentHidden:doc=>!!doc.hidden});}
const makeRoute=extract('function createRouteRenderWatchdog(','function createBufferedStallTracker(','createRouteRenderWatchdog');
const makeStall=extract('function createBufferedStallTracker(','function recoveryErrorName(','createBufferedStallTracker');
const makeBuffer=extract('function createBufferTracker(','const bufferTracker=','createBufferTracker');
const makeScheduler=extract('function createMonitorScheduler(','function createStableMonitorPolicy(','createMonitorScheduler');
const makeTransport=extract('function createTransportTimeoutPolicy(','const transportTimedOut=','createTransportTimeoutPolicy');
function routeFixture(hidden){
 const events=[],actions=[],route={channel:'test',id:10,playing:true},v={currentTime:100,readyState:4,paused:false,seeking:false,ended:false,videoWidth:1920,videoHeight:1080};
 const w=makeRoute((kind,route,data)=>events.push({kind,data}),(kind,route,v,hidden)=>actions.push({kind,hidden}));
 w.sample(v,'test',null,0,{hidden,frames:3000});
 v.currentTime=0;v.paused=true;v.readyState=0;
 const tick=(now,opts={})=>w.sample(v,'test',route,now,{hidden,frames:0,...opts});
 return {v,w,tick,events,actions,route};
}
{
 const f=routeFixture(true);f.v.paused=false;f.v.readyState=4;
 f.tick(1000);f.v.currentTime=1;f.tick(2000);
 assert(f.w.hasConfirmed(f.route));assert.equal(f.events[0].kind,'background-clock');assert.equal(f.events[0].data.hidden,true);
 assert.equal(f.w.status(),'Playback confirmed (background clock)');assert(!f.events.some(e=>e.kind==='rendered'));
 for(let i=3;i<=20;i++){f.v.currentTime=i;f.tick(i*1000);}
 assert.equal(f.actions.length,0);assert.equal(f.events.length,1);
 f.w.rebase();f.tick(21000,{hidden:false,frames:0});f.v.currentTime+=0.5;f.tick(21500,{hidden:false,frames:15});
 assert.equal(f.events.at(-1).kind,'rendered');assert.equal(f.events.at(-1).data.hidden,false);
 console.log('PASS: healthy hidden clock confirms playback without frames, no false stall/reset, real foreground presentation is confirmed separately');
}
{
 for(const hidden of [false,true]){
  const f=routeFixture(hidden);f.tick(1000);f.v.readyState=4;f.tick(3000);f.tick(5999);assert.equal(f.actions.length,0);
  f.tick(6000);assert.equal(f.actions[0].kind,'play');assert.equal(f.actions[0].hidden,hidden);
  f.tick(10999);assert.equal(f.actions.length,1);f.tick(11000);assert.equal(f.actions[1].kind,'reset');f.tick(50000);assert.equal(f.actions.length,2);
 }
 const f=routeFixture(true);f.tick(1000);f.tick(61000);assert.equal(f.actions.length,0,'single delayed timer cannot authorize destructive reset');
 f.tick(62000);assert.equal(f.actions[0].kind,'play');
 console.log('PASS: identical 5-second resume and bounded fallback eligibility in both modes; delayed timers need repeated fresh observations');
}
{
 const f=routeFixture(true);f.v.readyState=4;f.tick(1000);f.w.manual('test',1500);f.tick(4000);f.tick(6000);f.tick(11000);
 assert.equal(f.actions.length,0);
 const p=routeFixture(true);p.v.readyState=4;p.v.paused=false;p.tick(1000);p.v.currentTime=0.5;p.tick(1500);assert(p.w.hasConfirmed(p.route));
 p.v.paused=true;p.tick(2000);p.w.sample(p.v,'test',{...p.route,id:11},2500,{hidden:true,frames:0});
 for(const at of [5000,8000,13000,20000])p.w.sample(p.v,'test',{...p.route,id:11},at,{hidden:true,frames:0});
 assert.equal(p.actions.length,0,'established viewer pause must not authorize startup recovery after route change');
 console.log('PASS: hidden manual/preexisting pauses never authorize recovery or reset');
}
{
 for(const hidden of [false,true]){
  const events=[],actions=[],v={currentTime:30,readyState:2},t=makeStall((kind,data)=>events.push({kind,data}),(v,mode)=>actions.push({mode}));
  const tick=(now,frames=50)=>t.sample(v,'test',now,{eligible:true,frames,ahead:4,hidden});
  tick(0);tick(1000);tick(2000);
  assert.equal(events[0].kind,'start');assert.equal(events[0].data.hidden,hidden);
  tick(4999);assert.equal(actions.length,0);tick(5000);assert.equal(actions.length,1);assert.equal(actions[0].mode,hidden);tick(15000);assert.equal(actions.length,1);
  v.currentTime+=1;tick(16000);assert.equal(events.at(-1).kind,'end');
 }
 const events=[],actions=[],v={currentTime:0,readyState:4},t=makeStall((kind,data)=>events.push({kind,data}),()=>actions.push(1));
 for(let i=0;i<20;i++){v.currentTime=i;t.sample(v,'test',i*1000,{eligible:true,frames:0,ahead:4,hidden:true});}
 assert.equal(events.length,0);assert.equal(actions.length,0);
 // Background frame counters by themselves must not disguise a stalled media clock.
 for(let i=20;i<28;i++)t.sample(v,'test',i*1000,{eligible:true,frames:i,ahead:4,hidden:true});
 assert.equal(actions.length,1);
 t.rebase(28000);t.sample(v,'test',100000,{eligible:true,frames:30,ahead:4,hidden:true});assert.equal(actions.length,1);
 console.log('PASS: buffered clock stalls recover equally in both modes, frame-only changes cannot mask hidden stalls, lifecycle rebasing prevents false recovery');
}
{
 const events=[],v={paused:false,readyState:2},t=makeBuffer((kind,data)=>events.push({kind,data}));
 t.event('waiting',v,'test',0,true,0.06);v.paused=true;t.event('pause',v,'test',1,true,0.06);
 assert(t.sample(v,'test',3100,true,false,0.06));assert(t.canSwitch(v,'test',3100,0.06));
 v.paused=false;v.readyState=4;assert(!t.sample(v,'test',8000,true,true,4));assert.equal(t.snapshot(8000).episodes,1);
 assert.equal(events.at(-1).kind,'buffer-underflow-end');
 console.log('PASS: genuine low-buffer pause remains eligible across tab visibility and ends on clock/refill recovery without frame progression');
}
{
 let now=0,id=0;const timers=new Map(),micro=[],calls=[];
 const sched=makeScheduler((cadence,source)=>{calls.push({at:now,cadence,source});return 500;},()=>now,(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},k=>timers.delete(k),fn=>micro.push(fn));
 function flush(){while(micro.length)micro.shift()();assert.equal(timers.size,1);}
 sched.start();sched.signal();sched.signal(true);flush();assert.equal(calls.length,1);assert.equal(calls[0].source,'event');
 // Simulate a timer that the browser has not delivered despite progressing media.
 now=100;sched.signal();flush();assert.equal(calls.length,1);now=250;sched.signal();flush();assert.equal(calls.length,1);
 now=500;sched.signal();sched.signal();flush();assert.equal(calls.length,2);assert.equal(calls[1].source,'event');
 now=751;sched.signal(true);flush();assert.equal(calls.length,3);
 now=800;sched.signal(true);flush();assert.equal(calls.length,3);
 const [key,{fn,at}]=timers.entries().next().value;timers.delete(key);now=at;fn();assert.equal(timers.size,1);assert.equal(calls.at(-1).source,'timer');
 console.log('PASS: media/playlist event scheduler progresses despite delayed timers, coalesces bursts, stays within cadence, and retains exactly one fallback timer');
}
{
 const check=makeTransport(),r={id:1,playing:true},v={currentTime:50,paused:false,seeking:false,ended:false};
 assert(!check(r,v,60000,1,60000,false));assert(!check(r,v,61000,1,61000,false));
 v.currentTime=52;assert(!check(r,v,62000,1,62000,false),'advancing clock prevents unnecessary transport reset');
 assert(!check(r,v,63000,1,63000,false));assert(check(r,v,64000,1,64000,false));
 check.rebase();assert(!check(r,v,120000,1,120000,false),'resume after suspension starts fresh evidence');
 v.paused=true;assert(!check(r,v,140000,1,140000,false));assert(!check(r,v,150000,1,150000,false));
 console.log('PASS: transport timeouts require repeated recent no-progress samples, respect deliberate pauses, and rebase after suspension');
 const early=makeTransport(),native={id:7,playing:true,nativePinned:true,transportFailureAt:5000},video={currentTime:50,paused:true,seeking:false,ended:false};
 assert(!early(native,video,5000,1000,5000,true,true));
 assert(!early(native,video,6000,1000,6000,true,true));
 assert(early(native,video,7000,1000,7000,true,true));
 early.rebase();assert(!early(native,video,8000,1000,8000,true,false),'background or PiP uses existing timeout');
 assert(!early(native,video,8000,1000,8000,false,true),'deliberate pause cannot trigger early recovery');
 assert(!early({...native,transportFailureAt:500},video,8000,1000,8000,true,true),'obsolete failure cannot trigger recovery');
 const transition=makeTransport(),later={...native,transportFailureAt:14500};
 assert(!transition(later,video,14500,0,14500,true,true));
 assert(!transition(later,video,15000,0,15000,true,true));
 assert(!transition(later,video,16500,0,16500,true,false),'foreground early evidence cannot carry into background timeout');
 assert(!transition(later,video,17500,0,17500,true,false));
 assert(transition(later,video,18500,0,18500,true,false));
 const ordinary=makeTransport();
 assert(!ordinary(later,video,16000,0,16000,true,false));
 assert(!ordinary(later,video,17000,0,17000,true,true));
 assert(ordinary(later,video,18000,0,18000,true,true),'late failure must not restart normal timeout evidence');
 assert(!ordinary.accelerated());
 early.rebase();assert(!early(native,video,8000,1000,8000,true,true));
 video.currentTime+=1;assert(!early(native,video,9000,1000,9000,true,true));
 console.log('PASS: confirmed native transport failure accelerates only fresh foreground underflow observations');
}
{
 // Replay the recorded 0.9.902 background startup stall. Earlier routed
 // video was playing, then the new Embed backup was routed without frames.
 const f=routeFixture(true);
 const historical=[[924061,0,0,true],[929169,0,0,true],[932214,0,0,true],[937305,0,0,true]];
 for(const [ms,time,ready,paused] of historical){
  Object.assign(f.v,{currentTime:time,readyState:ready,paused});f.tick(ms-923000,{hidden:true,frames:0,shield:ms<932214});
 }
 assert.equal(f.events[0].kind,'pending');assert.equal(f.actions[0].kind,'play');assert.equal(f.actions[0].hidden,true);
 console.log('PASS: historical background Embed startup stall replay now requests bounded recovery without waiting for foreground');
}
{
 const context=extract('function playbackContext(','function mainVideo(','playbackContext');
 for(const hidden of [false,true])for(const pip of [false,true]){
  const f=routeFixture(hidden),mode=(hidden?'background':'foreground')+(pip?'-pip':'-no-pip');
  const doc={hidden,pictureInPictureElement:pip?f.v:null};assert.equal(context(f.v,doc).context,mode);assert.equal(context(f.v,doc).visual,!hidden||pip);
  assert.equal(context({...f.v,webkitPresentationMode:pip?'picture-in-picture':'inline'},{hidden}).pip,pip);
  f.tick(1000,{pip});f.tick(3000,{pip});f.tick(6000,{pip});
  assert.equal(f.actions[0].kind,'play','ready-state zero must be eligible in '+mode);
  f.tick(10999,{pip});assert.equal(f.actions.length,1);f.tick(11000,{pip});assert.equal(f.actions[1].kind,'reset');
  assert.equal(f.events[0].data.context,mode);
  const g=routeFixture(hidden);g.v.paused=false;g.v.readyState=4;
  g.tick(1000,{pip,frames:0});g.v.currentTime=1;g.tick(2000,{pip,frames:0});
  assert.equal(g.w.hasConfirmed(g.route),hidden&&!pip);
  g.v.currentTime=2;g.tick(3000,{pip,frames:30});
  assert(g.w.hasConfirmed(g.route));assert.equal(g.events[0].kind,hidden&&!pip?'background-clock':'rendered');assert(g.w.hasRecentClock(g.route,3500));assert(!g.w.hasRecentClock(g.route,6000));
 }
 console.log('PASS: four contexts, standard/Safari PiP detection, frame evidence in all visible modes, ready-state-zero startup grace and recent-clock verification');
}
{
 const create=extract('function createIdleSearchCoordinator(','function sendIdleJob(','createIdleSearchCoordinator');
 const sent=[],cancelled=[],events=[],c=create(j=>{sent.push(j);return true;},j=>cancelled.push(j),(...e)=>events.push(e));
 const tick=(now,opts={})=>c.sample({channel:'test',owner:'worker-1',now,keep:true,eligible:true,context:{hidden:true,pip:true},...opts});
 tick(0);tick(1000);assert.equal(sent.length,1);assert(!c.accept(1,'other','worker-1'));assert(!c.accept(1,'test','worker-2'));assert(c.accept(1,'test','worker-1'));
 tick(13000);assert.equal(cancelled[0].id,1);assert.equal(sent[1].id,2);assert(!c.accept(1,'test','worker-1'));
 c.finish(2,'test','worker-1','No candidate');
 for(const t of [21000,29000,37000,45000,53000,61000]){tick(t);const j=sent.at(-1);c.finish(j.id,j.channel,j.owner,'No candidate');}
 assert.equal(sent.length,6);
 tick(62000,{keep:false});tick(63000,{channel:'new'});assert.equal(sent.length,7);
 tick(64000,{channel:'new',eligible:false});assert.equal(cancelled.at(-1).id,7);assert(!c.accept(7,'new','worker-1'));
 console.log('PASS: idle search coordinator bounds rounds, enforces owner/id/channel, cancels deadlines and resumed playback; restarts only for new episode');
}
{
 // Reported v0.9.904 verified-native startup freeze, user-confirmed background PiP.
 const f=routeFixture(true),base=1797862188586-3089;
 for(const at of [base,base+1000,base+2000,1797862188586,base+5000,base+8085,base+9999,base+10000]){
  f.tick(at-base,{pip:true,shield:false,frames:0});
 }
 assert.deepEqual(f.actions.map(a=>a.kind),['play','reset']);
 assert.equal(f.events[0].data.context,'background-pip');
 console.log('PASS: v0.9.904 recorded empty native startup timing replay attempts play first and waits for the full grace period');
}
{
 const defer=extract('function deferOptionalReset(','function deferRouteReset(','deferOptionalReset');
 for(const hidden of [false,true])for(const pip of [false,true])assert.equal(defer({hidden,pip}),hidden);
 console.log('PASS: all optional resets deferred while background, foreground PiP remains eligible');
}
