'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadDeclarations} = require('./component-loader.cjs');
const {createMonitorScheduler} = loadDeclarations('page/monitoring.js',['createMonitorScheduler']);
const {createBufferTracker} = loadDeclarations('page/buffer-health.js',['createBufferTracker']);
const {createBackgroundRestartGuard} = loadDeclarations('page/background-restart.js',['createBackgroundRestartGuard']);
const {createPlaybackHealthTracker} = loadDeclarations('page/playback-health.js',['createPlaybackHealthTracker']);

function schedulerFixture() {
  let now=0,wall=100000,id=0;
  const timers=new Map(),queued=[],calls=[];
  const scheduler=createMonitorScheduler((cadence,source,gap)=>{
    calls.push({cadence,source,gap});
    return 500;
  },()=>now,(fn,ms)=>{
    timers.set(++id,{fn,at:now+ms});
    return id;
  },key=>timers.delete(key),fn=>queued.push(fn),()=>wall);
  function advance(ms,wallMs=ms) {now+=ms;wall+=wallMs;}
  function fire(ms) {
    assert.equal(timers.size,1);
    const [key,timer]=timers.entries().next().value;
    timers.delete(key);
    advance(ms);
    timer.fn();
  }
  function drain(){while(queued.length) queued.shift()();}
  return {scheduler,timers,calls,advance,fire,drain};
}

test('normal hidden scheduling preserves cadence, delayed timer requires fresh observations', () => {
  const f=schedulerFixture();
  f.scheduler.start();
  f.fire(250);
  f.fire(1000);
  assert.equal(f.calls[1].gap,null);
  assert(!f.scheduler.requiresRebase());
  f.advance(3200);
  assert(f.scheduler.requiresRebase());
  f.fire(100);
  assert.equal(f.calls.at(-1).gap.reason,'Delayed monitor callback');
  assert.equal(f.calls.at(-1).gap.elapsed,3300);
  assert.equal(f.timers.size,1);
  assert(!f.scheduler.requiresRebase());
  f.fire(250);
  assert.equal(f.calls.at(-1).cadence,250);
  assert.equal(f.calls.at(-1).gap,null);
});

test('event-driven monitoring observes gaps even if timer delivery is delayed', () => {
  const f=schedulerFixture();
  f.scheduler.start();f.fire(250);
  f.advance(12000);
  f.scheduler.signal(false);f.scheduler.signal(true);
  f.drain();
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].source,'event');
  assert.equal(f.calls[1].gap.elapsed,12000);
  assert.equal(f.timers.size,1,'no duplicated timer');
});

test('wall clock suspension is detected when the monotonic clock barely advances', () => {
  const f=schedulerFixture();
  f.scheduler.start();f.fire(250);
  f.advance(0,60000);
  assert(f.scheduler.requiresRebase());
  f.fire(500);
  assert.equal(f.calls.at(-1).gap.elapsed,60500);
  assert(!f.scheduler.requiresRebase());
});

test('freeze cancels timers and stale callbacks, resumption forces a fresh fast sample', () => {
  const f=schedulerFixture();
  f.scheduler.start();f.fire(250);
  const stale=f.timers.values().next().value.fn;
  assert(f.scheduler.suspend());
  assert(!f.scheduler.suspend());
  assert.equal(f.timers.size,0);
  f.scheduler.signal(true);f.scheduler.wake();f.drain();
  stale();
  assert.equal(f.calls.length,1);
  f.advance(100);
  f.scheduler.resume('Page restored from history');
  f.drain();
  stale();
  assert.equal(f.timers.size,1);
  f.fire(250);
  assert.equal(f.calls.at(-1).gap.reason,'Page restored from history');
  assert.equal(f.calls.at(-1).gap.elapsed,350);
  assert.equal(f.timers.size,1);
});

test('a stale buffering episode cannot authorize recovery before observation resumes', () => {
  const f=schedulerFixture();
  const v={paused:false,readyState:2};
  const tracker=createBufferTracker(()=>{},()=>!f.scheduler.requiresRebase());
  f.scheduler.start();f.fire(250);
  tracker.event('waiting',v,'test',250,true,0.05);
  v.paused=true;tracker.event('pause',v,'test',251,true,0.05);
  for(let i=0;i<7;i++) f.fire(500);
  assert(tracker.canSwitch(v,'test',3750,0.05));
  f.advance(10000);
  assert(!tracker.canSwitch(v,'test',13750,0.05));
  tracker.finish(3750,'Playback observation gap');
  f.fire(0);
  assert(!tracker.canSwitch(v,'test',13750,0.05),'stale underflow is not retained');
  v.paused=false;
  tracker.event('waiting',v,'test',13750,true,0.05);
  v.paused=true;tracker.event('pause',v,'test',13751,true,0.05);
  for(let i=0;i<7;i++) f.fire(500);
  assert(tracker.canSwitch(v,'test',17250,0.05),'fresh observed underflow remains recoverable');
});

test('rebasing background observations preserves the spent restart allowance', () => {
  const events=[];
  const guard=createBackgroundRestartGuard((kind,data)=>events.push(kind),()=>0);
  const video={currentTime:0,readyState:4,paused:false,seeking:false,ended:false};
  guard.context('test',true,false);
  assert(guard.allow('native'));
  guard.sample(video,1,0,null,false,true,true);
  video.currentTime=1;guard.sample(video,1,1000,null,false,true,true);
  assert(guard.recent(video,1,1000));
  guard.rebase(60000);
  assert(guard.used);
  assert(!guard.recent(video,1,60000));
  assert(!guard.allow('backup'));
  video.currentTime=60;
  guard.sample(video,1,60000,null,false,true,true);
  assert(guard.used);
  for(let i=1;i<=9;i++) {
    video.currentTime=60+i;
    guard.sample(video,1,60000+i*1000,null,false,true,true);
  }
  assert(!guard.used,'only fresh sustained playback replenishes allowance');
  assert(events.includes('rearmed-progress'));
});

test('unobserved time is unknown rather than a stall or restart failure', () => {
  const health=createPlaybackHealthTracker(), mode='background-no-pip';
  const video={currentTime:0,readyState:4,paused:false,seeking:false,ended:false};
  const options={expected:true,verified:true,routeId:null};
  health.sample(0,mode,video,'test',options);
  health.reset(250,mode,'native',null,'test');
  health.sample(500,mode,video,'test',options);
  health.rebase(60500,mode,true);
  health.sample(60500,mode,video,'test',options);
  const gap=health.snapshot()[mode];
  assert(gap.unknownSeconds>=60);
  assert.equal(gap.stalledSeconds,0);
  assert.equal(gap.restartsTimedOut,0);
  assert.equal(gap.restartPlayback.pending,1);
  for(let i=1;i<=4;i++){
    video.currentTime+=0.25;
    health.sample(60500+i*250,mode,video,'test',options);
  }
  assert.equal(health.snapshot()[mode].restartPlayback.resumed,1);
  assert.equal(health.snapshot()[mode].verifiedViewingRecovery.succeeded,1);
});

test('a confirmed route needs actual post-gap clock progression for recent evidence', () => {
  const {createRouteRenderWatchdog}=loadDeclarations('page/playback-health.js',['createRouteRenderWatchdog']);
  const watchdog=createRouteRenderWatchdog(()=>{},()=>{throw Error('Unexpected restart');});
  const route={id:1,channel:'test',playing:true};
  const video={currentTime:0,paused:false,readyState:4,seeking:false,ended:false};
  const sample=now=>watchdog.sample(video,'test',route,now,{hidden:true});
  watchdog.sample(video,'test',null,0,{hidden:true});
  sample(250);video.currentTime=1;sample(1250);
  assert(watchdog.hasConfirmed(route));
  assert(watchdog.hasRecentClock(route,1250));
  watchdog.rebase();
  sample(65000);
  assert(watchdog.hasConfirmed(route),'historical confirmation is retained');
  assert(!watchdog.hasRecentClock(route,65000),'a fresh baseline is not progress');
  video.currentTime+=0.25;sample(65250);
  assert(watchdog.hasRecentClock(route,65250));
});
