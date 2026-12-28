const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const factory=script.slice(findAnchor(script, 'function createDiagnosticPauseGate('),findAnchor(script, '\nconst diagnosticPauseGate='));
const {loadDeclarations}=require('./component-loader.cjs');
const {createDiagnosticPauseGate:make}=loadDeclarations('page/diagnostic-policy.js',['createDiagnosticPauseGate']);
const video=()=>({currentTime:0,paused:false,readyState:4,seeking:false,ended:false,error:null});
for(const context of ['foreground-no-pip','foreground-pip','background-no-pip','background-pip']){
 const events=[],g=make((kind,data)=>events.push({kind,...data})),v=video();
 const tick=(now,opts={safe:true})=>g.sample(v,'test',2,now,opts);
 tick(0);v.currentTime=.5;tick(500);v.paused=true;tick(1000);tick(1500);assert(!g.paused);
 tick(1750);assert(g.paused);assert.equal(events[0].kind,'paused');
 for(let i=0;i<500;i++)assert(!g.permits('worker'));
 assert(!g.permits('video-state'));assert(!g.permits('visibility'));assert(!g.permits('log-export-request'));
 assert(g.permits('diagnostic-recording-paused'));
 v.readyState=1;tick(2400,{safe:false});assert(g.paused,'confirmed pause survives idle buffer level changes');
 v.readyState=4;v.paused=false;tick(5000);assert(!g.paused);assert(g.permits('worker'));assert.equal(events[1].kind,'resumed');assert.equal(g.snapshot(5000).pausedSeconds,3.25);assert.equal(g.snapshot(5000).suppressed,503);
 console.log('PASS: '+context+' recording freezes on a stable pause and automatically resumes on Play');
}
{
 const events=[],g=make((kind,data)=>events.push(kind)),v=video();
 const tick=(now,opts={safe:true})=>g.sample(v,'test',2,now,opts);
 tick(0);v.currentTime=.5;tick(500);v.paused=true;tick(1000);v.paused=false;tick(1050);assert.equal(events.length,0,'short quality-transition pause must be logged');
 v.readyState=1;v.paused=true;tick(2000,{safe:true,underflow:true});tick(5000,{safe:true,underflow:true});assert(!g.paused);assert(g.permits('worker'),'auto buffering pause remains logged');
 const h=make(()=>{}),empty=video();empty.paused=true;empty.readyState=2;
 h.manual(empty,'test',4,0);h.sample(empty,'test',4,0,{safe:false});h.sample(empty,'test',4,1000,{safe:false});assert(!h.paused,'clicking Play on a pending startup must not suppress diagnostics');
 v.readyState=4;v.paused=false;tick(5500);v.currentTime+=.5;tick(6000);g.manual(v,'test',2,6010);v.paused=true;v.readyState=2;tick(6050,{safe:true});tick(6800,{safe:true});assert(g.paused,'explicit pause at ready state 2 can be identified');
 g.sample(v,'other',null,7000,{safe:false});assert(!g.paused,'channel change restores recording');
 console.log('PASS: transient and buffering pauses, empty startup, explicit low-readiness pause, and channel navigation');
}
{
 const entries=[{at:1000,event:'video-state',data:{time:10}},{at:2000,event:'media-pause'},
 ...Array.from({length:63},(_,i)=>({at:3000+i*250,event:'worker'})),{at:19000,event:'diagnostic-recording-paused'}];
 const pause=entries.filter(e=>e.event==='media-pause').at(-1).at,pre=entries.filter(e=>e.event==='video-state'&&e.at<pause).at(-1);
 const v=video();v.currentTime=pre.data.time;
 const markers=[],g=make((kind,data)=>markers.push(kind));g.sample(v,'test',3,pre.at,{safe:true});v.currentTime+=.5;g.sample(v,'test',3,pre.at+500,{safe:true});v.paused=true;g.sample(v,'test',3,pause,{safe:true});
 const pausedEntries=entries.filter(e=>e.at>pause);
 let kept=0,suppressed=0,next=pause+250;
 for(const e of pausedEntries){
  for(;next<=e.at;next+=250)g.sample(v,'test',3,next,{safe:true});
  if(g.permits(e.event))kept++;else suppressed++;
 }
 assert.equal(pausedEntries.length,64);assert.equal(suppressed,63);assert.equal(kept,1);assert(g.paused);assert.deepEqual(markers,['paused']);
 v.paused=false;g.sample(v,'test',3,next,{safe:true});assert(g.permits('worker'));assert.deepEqual(markers,['paused','resumed']);
 console.log('PASS: synthetic intentional pause (64 subsequent entries): 63 suppressed after confirmation, pause/resume boundary retained');
}
{
 // Exercise both production recording entry points against the real log
 // retention ring, while checking that independent state tracking still runs.
 const logFactory=script.slice(findAnchor(script, 'function createDebugLog('),findAnchor(script, '\nconst debugLog='));
 const controls=script.slice(findAnchor(script, 'let loggingMode='),findAnchor(script, "debug('session-start'"));
 vm.runInNewContext(`(()=>{
  let now=0,tracked=0;const performance={now:()=>now},performanceTotals={logSuppressed:0},currentChannel=()=> 'test',playbackState=new Map(),quietChannel='test',trackContinuity=()=>{tracked++},continuityTracker={observe:()=>tracked++},recordRestartDiagnostic=()=>tracked++;
  ${logFactory}
  const debugLog=createDebugLog(()=>now);
  ${factory}
  const diagnosticPauseGate=createDiagnosticPauseGate((kind,data)=>debug('diagnostic-recording-'+kind,{reason:data.reason}));
  ${controls}
  const v={paused:false,readyState:4,currentTime:0,seeking:false,ended:false};
  const tick=()=>diagnosticPauseGate.sample(v,'test',1,now,{safe:true});
  tick();now=500;v.currentTime=.5;tick();v.paused=true;now=750;tick();now=1500;tick();assert(diagnosticPauseGate.paused);
  const count=debugLog.size(),bytes=debugLog.retainedBytes();
  for(const mode of ['minimal','adaptive','verbose']){
    loggingMode=mode;
    debug('video-state',{time:5});
    logWorker({requestMetric:true,result:'HTTP 200'},'worker-1',now);
    logWorker({routeEvent:'playing',id:1},'worker-1',now);
    debug('quiet-fallback-start',{channel:'channel-1'});
    debug('visibility',{hidden:true});
    assert.equal(debugLog.size(),count);assert.equal(debugLog.retainedBytes(),bytes);
  }
  assert.equal(tracked,3,'diagnostic pause does not disable continuity bookkeeping');
  assert.equal(performanceTotals.logSuppressed,15);
  v.paused=false;now=2000;tick();debug('media-play',{paused:false});
  assert.equal(debugLog.size(),count+2);
  assert(debugLog.snapshot().entries.some(e=>e.event==='diagnostic-recording-paused'&&e.priority));
  assert(debugLog.snapshot().entries.some(e=>e.event==='diagnostic-recording-resumed'&&e.priority));
  v.currentTime=1;now=2500;tick();v.currentTime=1.5;now=3000;tick();v.paused=true;now=3250;tick();now=4000;tick();assert(diagnosticPauseGate.paused);
  debug('player-reset-request',{id:2});assert(!diagnosticPauseGate.paused);assert(debugLog.snapshot().entries.some(e=>e.event==='player-reset-request'));
 })()`,{assert,Date,TextEncoder});
 assert(!/violentmonkey/i.test(script));assert(script.includes('Playback settings apply after reloading Twitch'));
 console.log('PASS: actual page and worker logging in all modes, exact retained bytes unchanged, critical recording boundaries and reset evidence, neutral manager wording');
}
