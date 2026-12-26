const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const guardSource=code.slice(findAnchor(code, 'function createBackgroundRestartGuard('),findAnchor(code, '\nconst backgroundRestartGuard='));
const create=vm.runInNewContext('('+guardSource+')');
const video=()=>({currentTime:0,readyState:4,paused:false,seeking:false,ended:false});
for(const visual of [true,false]){
 let now=0;const v=video(),events=[],g=create((e,d)=>events.push([e,d]),()=>now);
 g.context('test',true,visual);
 function tick(n,delta,frames=0,eligible=true,expected=true,id=2){now=n;v.currentTime+=delta;g.sample(v,id,n,visual?frames:null,visual,eligible,expected);}
 tick(0,0);tick(250,.25,8);assert(g.preserve(v,2,now));
 assert(g.allow('native'));v.readyState=0;v.currentTime=0;
 for(let i=2;i<90;i++){tick(i*250,0,0,true,true,3);if(i%12===0){assert(!g.allow('backup'));g.hold('still empty');}}
 assert(g.held&&g.used);assert(g.snapshot().startupSuspected);assert.equal(g.snapshot().attempts,1);
 v.readyState=4;for(let i=90;i<=130;i++)tick(i*250,.25,0,true,true,3);
 if(visual){assert(g.used,'clock-only movement must not rearm a PiP restart');for(let i=131;i<=166;i++)tick(i*250,.25,i*8,true,true,3);}
 assert(!g.used&&!g.held);assert.equal(g.snapshot().rearmedByProgress,1);
 assert(g.allow('native'));g.context('test',false,visual);assert(!g.used);assert(g.allow('native'));
 g.context('test',true,visual);assert(g.allow('native'));g.context('another',true,visual);assert(!g.used);
 console.log('PASS: '+(visual?'PiP':'ordinary hidden tab')+' restart allowance, empty startup, real progression only, foreground and channel rearming');
}
{
 let now=0;const g=create(()=>{},()=>now),v=video();
 g.context('test',true,true);g.allow('native');
 for(let i=0;i<4;i++){now=i*3000;v.currentTime=i*3;g.sample(v,3,now,i*90,true,true,true);}
 assert(g.used,'only three advancing observations cannot rearm');
 now=12000;v.currentTime=12;g.sample(v,3,now,360,true,true,true);assert(!g.used,'actual progress survives throttled sampling');
}
{
 const origin=0,entries=[];
 for(let i=0;i<6;i++)entries.push({at:301000+i*1000,event:'player-reset-request',data:{kind:'native'}});
 entries.push({at:310000,event:'visibility',data:{hidden:false,pip:true}},{at:311000,event:'visibility',data:{hidden:true,pip:true}});
 for(let i=0;i<5;i++)entries.push({at:312000+i*1000,event:'player-reset-request',data:{kind:'backup'}});
 const data={entries};
 let now=0,attempts=0,allowed=0,blocked=0;
 const g=create(()=>{},()=>now);g.context('test',true,true);
 for(const e of data.entries){now=e.at-origin;if(now<300000||now>447604)continue;
   if(e.event==='visibility')g.context('test',e.data.hidden,e.data.pip);
   if(e.event==='player-reset-request'&&g.hidden){attempts++;if(g.allow(e.data.kind))allowed++;else{blocked++;g.hold('replay');}}
 }
 assert.equal(attempts,11);assert.equal(allowed,2);assert.equal(blocked,9);assert.equal(g.snapshot().rearmedByProgress,0);
 console.log('PASS: synthetic background restart replay: 11 hidden restart requests become at most 2 across two separate hidden episodes; 9 suppressed, no false progress rearm');
}
{
 const end=code.slice(findAnchor(code, 'function createRouteTransition('),findAnchor(code, '\nfunction deferOptionalReset('));
 vm.runInNewContext(`(()=>{
 let routeId=1,now=0,resets=0,status='',routePhase='',routeSince=0,routeCooldown=0,returningChannel=null;
 const routeState={current:{id:1,channel:'test',nativePinned:true,playing:true}},g=create(()=>{},()=>now);
 g.context('test',true,true);g.allow('backup');
 const backgroundGate={preserve:()=>false,blocked:()=>g.used,allow:k=>g.allow(k),hold:r=>{g.hold('test');r.backgroundHeld=true;}};
 const findReset=()=>()=>resets++,currentChannel=()=> 'test',nativeReturnHold=new Map(),publishRoute=()=>{},shieldChannel=()=>{},protect=()=>{},mainVideo=()=>({}),performance={now:()=>now},debug=()=>{};
 ${end}
 endRoute('startup stalled',false);assert.equal(resets,0);assert.equal(routeState.current.id,1);assert(routeState.current.backgroundHeld);
 g.context('test',false,true);endRoute('foreground stalled',false);assert.equal(resets,1);assert.equal(routeState.current,null);
 })()`,{assert,Date,create});
 console.log('PASS: actual page endRoute preserves the held route, then permits one foreground recovery');
}
