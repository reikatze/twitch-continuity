const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');
const helpers=script.slice(findAnchor(script, 'function createRouteRenderWatchdog('),findAnchor(script, 'const recoveryCounterFields='));
const {createRouteRenderWatchdog,createBufferedStallTracker,recoveryErrorName}=vm.runInNewContext(helpers+'\n({createRouteRenderWatchdog,createBufferedStallTracker,recoveryErrorName})');
function fixture(expected=true){
 const events=[],actions=[],v={currentTime:10,readyState:4,paused:!expected,seeking:false,ended:false};
 const w=createRouteRenderWatchdog((kind,route,data)=>events.push({kind,id:route.id,data}),(kind,route)=>actions.push({kind,id:route.id}));
 w.sample(v,'test',null,0,{frames:300});
 const route={channel:'test',id:1,playing:true};
 const step=(at,options={},r=route)=>w.sample(v,'test',r,at,{frames:0,...options});
 v.currentTime=0;v.readyState=0;v.paused=true;
 return {v,w,route,step,events,actions};
}
{
 const f=fixture();
 f.step(1000,{hidden:true,shield:true});f.step(4000,{hidden:true,shield:false});
 f.step(6000,{hidden:true});assert.equal(f.actions.length,1);assert.equal(f.events[0].kind,'pending');
 f.step(8999,{hidden:true});assert.equal(f.actions.length,1);assert.equal(f.actions[0].kind,'play');f.step(11000,{hidden:true});assert.deepEqual(f.actions.map(x=>x.kind),['play','reset']);
 f.step(80000,{hidden:true});assert.equal(f.actions.length,2);
 console.log('PASS: background startup stall uses the same grace and bounded fallback');
}
{
 const f=fixture();f.step(1000);f.v.readyState=4;f.step(3000);f.step(6000);
 assert.deepEqual(f.actions.map(x=>x.kind),['play']);
 f.step(10000);assert.equal(f.actions.length,1,'grant resume promise time to settle');
 f.v.paused=false;f.v.currentTime=0.5;f.step(10500,{frames:15});
 assert.equal(f.events.at(-1).kind,'rendered');assert.equal(f.w.status(),'Rendered');
 f.step(16000);assert.equal(f.actions.length,1);
 console.log('PASS: pending paused verified route requests play once, actual time and presented frames cancel fallback');
}
{
 const f=fixture(false);f.step(1000);f.v.readyState=4;f.step(30000);
 assert.equal(f.actions.length,0,'no auto-start of intentionally paused video');
 const x=fixture();x.step(1000);x.w.manual('test',2000);x.v.readyState=4;x.step(20000);
 assert.equal(x.actions.length,0,'trusted manual control cancels startup recovery');
 const y=fixture();y.step(1000);y.v.readyState=4;y.v.paused=false;
 for(let i=1;i<16;i++){y.v.currentTime=i;y.step(1000+i*1000,{frames:0});}
 assert.equal(y.actions.length,0,'clock advances but no frames: diagnose; do not reset a moving player');
 assert.equal(y.events[0].kind,'pending');assert(!y.events.some(e=>e.kind==='rendered'));
 console.log('PASS: deliberate pause, manual controls, and moving clock with no presented frames do not authorize a reset');
}
{
 const f=fixture();f.step(1000,{shield:true});f.v.paused=false;f.v.readyState=4;f.v.currentTime=0.5;f.step(2000,{shield:true,frames:12});
 assert(!f.events.some(e=>e.kind==='rendered'));f.v.currentTime=1;f.step(2500,{frames:25});assert.equal(f.events.at(-1).kind,'rendered');
 const g=fixture();g.v.readyState=4;g.v.paused=false;g.step(1000,{frames:null});g.v.currentTime=0.5;g.step(1500,{frames:null});
 assert.equal(g.events[0].kind,'clock-advanced');assert(g.w.status().includes('unavailable'));
 console.log('PASS: frame confirmation requires unshielded actual presentation; unavailable counters are clock evidence only');
}
{
 const f=fixture();f.step(1000);f.step(4000);f.step(9000);assert.equal(f.actions.length,1);assert.equal(f.actions[0].kind,'play');
 f.w.sample(f.v,'other',null,10000,{frames:0});
 f.w.sample(f.v,'other',{channel:'other',id:2,playing:true},11000,{frames:0});
 f.w.sample(f.v,'other',{channel:'other',id:2,playing:true},50000,{frames:0});assert.equal(f.actions.length,1);
 console.log('PASS: changed channel cannot inherit autoplay intent or stale recovery permission');
}
{
 const events=[],actions=[],v={currentTime:535.01,readyState:2},t=createBufferedStallTracker((kind,data)=>events.push({kind,data}),()=>actions.push('play'));
 const step=(at,ahead=3,eligible=true,frames=15048)=>t.sample(v,'test',at,{eligible,ahead,frames});
 // The production freeze had 3.00→4.92 s ahead, then naturally recovered at ~4.9s.
 step(0);step(1000,4);step(2000,4.92);assert.equal(events[0].kind,'start');
 step(4895,6.22);v.currentTime+=0.1;step(4900,6.22,true,15052);
 assert.equal(actions.length,0);assert.equal(events.at(-1).kind,'end');
 v.currentTime+=5.1;step(10000,4);step(14999,4);assert.equal(actions.length,0);
 step(15000,4);step(20000,4);assert.equal(actions.length,1);
 t.manual(20001);step(21000,4);step(22000,4);assert.equal(actions.length,1);
 t.rebase(23000);step(24000,0.06,false);assert.equal(actions.length,1);
 assert.equal(recoveryErrorName({name:'AbortError',message:'PRIVATE_URL'}),'AbortError');
 assert.equal(recoveryErrorName({name:'PRIVATE_URL'}),'OtherError');
 console.log('PASS: buffered stall is distinct from underflow, natural recovery wins, one nudge per sustained freeze, sanitized error names');
}
{
 const create=vm.runInNewContext(script.slice(findAnchor(script, 'function createOverlayPreference('),findAnchor(script, '\nlet overlayStorage='))+'\ncreateOverlayPreference');
 const m=new Map(),store={getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v)};
 const first=create(store);assert(first.visible&&first.hint);
 first.setVisible(true);const reload=create(store);assert(reload.visible&&reload.hint);
 reload.setVisible(false);const hidden=create(store);assert(!hidden.visible&&!hidden.hint);
 hidden.setVisible(true);const shown=create(store);assert(shown.visible&&!shown.hint);
 const bad=create({getItem:()=>{throw Error('disabled')},setItem:()=>{throw Error('disabled')}});assert(bad.visible&&bad.hint);bad.setVisible(false);assert(!bad.visible&&!bad.hint);
 console.log('PASS: visible by default with shortcut hint, dismissal and visibility persist, safe fallback without storage');
}
async function verifyNudge(){
 const body=script.slice(findAnchor(script, 'function createNudgeTracker('),findAnchor(script, 'function recoveryErrorName('))+script.slice(findAnchor(script, 'function recoveryErrorName('),findAnchor(script, 'const routeRenderWatchdog='));
 const events=[],totals={playbackNudges:0,playbackNudgeResolved:0,playbackNudgeRejected:0};let calls=0;
 const video={play(){calls++;return Promise.reject({name:'AbortError',message:'https://example.test/PRIVATE_TOKEN'});},pause(){throw Error('must not pause');}};
 const doc={hidden:true};const ctx={performance:{now:()=>0},document:doc,playbackContext:()=>({hidden:doc.hidden,pip:false}),performanceTotals:totals,recoveryAttempts:0,lastRecoveryStatus:'',currentChannel:()=> 'test',mainVideo:()=>video,routeState:{current:{id:4}},debugLog:{alias:()=> 'channel-1'},debug:(event,data)=>events.push({event,data})};
 const {nudgePlayback:nudge,recoveryVisibilityStats:stats}=vm.runInNewContext(body+'\n({nudgePlayback,recoveryVisibilityStats})',ctx);
 nudge(video,'buffered-stall','test',4);await Promise.resolve();await new Promise(r=>setImmediate(r));
 assert.equal(calls,1);assert.equal(totals.playbackNudgeRejected,1);assert(events.some(e=>e.event==='recovery-failed'&&e.data.reason==='AbortError'));assert(!JSON.stringify(events).includes('PRIVATE_TOKEN'));
 video.play=()=>{calls++;return Promise.resolve();};doc.hidden=false;nudge(video,'route-start','test',4,false);await new Promise(r=>setImmediate(r));
 assert.equal(totals.playbackNudgeResolved,1);assert.equal(totals.playbackNudges,2);assert(events.some(e=>e.event==='recovery-play-accepted'));
 assert(!events.some(e=>e.event==='route-render-confirmed'),'play() resolution is not render confirmation');
 assert.equal(stats.background.nudges,1);assert.equal(stats.background.rejected,1);assert.equal(stats.foreground.nudges,1);assert.equal(stats.foreground.accepted,1);assert(events.some(e=>e.event==='recovery-failed'&&e.data.hidden===true));
 console.log('PASS: actual nudge path never pauses, rejected promise name is sanitized, accepted play stays separate from render evidence');
}
verifyNudge().catch(e=>{console.error(e);process.exitCode=1});
