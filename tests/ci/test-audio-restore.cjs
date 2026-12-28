'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {findAnchor}=require('./source-anchor.cjs');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const shield=code.slice(findAnchor(code,'function restoreVisual('),findAnchor(code,'function readVideoQuality('));
const protection=code.slice(findAnchor(code,'function protect('),findAnchor(code,"window.addEventListener('pagehide'"));
function fixture(){
 return vm.runInNewContext(`(()=>{
  let now=0,pref=false,channel='test',policy,video,tail=false;
  const events=[],navigator={userActivation:{isActive:false,hasBeenActive:false}},document={hidden:false,addEventListener(){}};
  const actualDocumentHidden=()=>document.hidden;
  const performance={now:()=>now},performanceTotals={styleWritesAvoided:0},debug=(name,data)=>events.push({name,data}),debugLog={alias:()=> 'channel-1'};
  const savedMutePreference=()=>pref,captureAudio=v=>({muted:pref??v.muted,volume:v.volume}),playbackContext=()=>({visual:true,pip:false}),currentChannel=()=>channel,mainVideo=()=>video,presentedFrames=()=>100;
  const QUIET_CONTINUITY_EVENTS=true,routeState={current:null},playbackState=new Map(),quietTailGate={allow:()=>tail};
  let shielded=null,audioSnapshot=null,shieldStarted=0,quietTotalMs=0,quietLastMs=0,quietCount=0,releaseAt=0,releaseCheck=null,quietChannel='',manualBypass=false,restoring=false,returningChannel='';
  function make(){
   let muted=false;
   return {get muted(){return muted},set muted(value){if(!value&&muted){this.unmutes++;if(this.refuse&&!this.paused)this.paused=true;}muted=value},volume:.65,paused:false,seeking:false,ended:false,isConnected:true,readyState:4,currentTime:10,unmutes:0,playCalls:0,refuse:false,play(){this.playCalls++;this.paused=false;return Promise.resolve()},style:{opacity:'.75',priority:'',getPropertyValue(){return this.opacity},getPropertyPriority(){return this.priority},setProperty(_,value,priority){this.opacity=value;this.priority=priority},removeProperty(){this.opacity='';this.priority=''}}};
  }
  ${shield}
  ${protection}
  video=make();
  return {events,navigator,get video(){return video},make,replace(){video=make();return video},channel(x){channel=x},pref(x){pref=x},policy(x){if(x===undefined)delete navigator.getAutoplayPolicy;else navigator.getAutoplayPolicy=()=>x},tick({kind='native-continuity',advance=250,clear=false}={}){now+=advance;tail=clear;playbackState.set(channel,{kind,at:Date.now()});protect(video,channel,now)},restore:()=>restore(video),manual:()=>manualRestore(true),gate:audioRestoreGate,mode:shieldMode};
 })()`,{Date});
}
{
 const f=fixture(),v=f.video;f.tick();assert.equal(v.muted,true);assert.equal(v.style.opacity,'0');
 v.refuse=true;f.tick({clear:true});assert.equal(f.mode(),'inactive');assert.equal(v.style.opacity,'.75');
 assert.equal(v.muted,true);assert.equal(v.paused,false);assert.equal(v.unmutes,0);assert.equal(v.playCalls,0);
 assert(f.events.some(e=>e.name==='audio-restore-deferred'));
 for(let i=0;i<12;i++)f.tick({kind:'clean'});assert.equal(v.unmutes,0);
 f.navigator.userActivation.hasBeenActive=true;v.refuse=false;f.tick({kind:'clean'});
 assert.equal(v.muted,false);assert.equal(v.volume,.65);assert.equal(v.unmutes,1);assert.equal(v.playCalls,0);assert(f.events.some(e=>e.name==='audio-restore-completed'));
 console.log('PASS: verified clean tail releases visual shield, retains muted playback with no gesture, and restores audio once activation permits');
}
{
 const f=fixture(),v=f.video;f.policy('allowed');f.tick();f.tick({clear:true});assert(!v.muted);assert.equal(v.unmutes,1);
 const g=fixture();g.navigator.userActivation.hasBeenActive=true;g.policy('allowed-muted');g.tick();g.tick({clear:true});assert(g.video.muted);assert.equal(g.video.unmutes,0);
 const h=fixture();delete h.navigator.userActivation;h.tick();h.tick({clear:true});assert(h.video.muted);h.manual();assert(!h.video.muted);
 console.log('PASS: positive element policy, explicit negative policy, missing activation API and trusted manual restoration');
}
{
 const f=fixture(),v=f.video;f.tick();f.tick({clear:true});f.navigator.userActivation.hasBeenActive=true;v.paused=true;
 f.tick({kind:'clean'});assert(v.muted);assert.equal(v.playCalls,0);assert.equal(v.unmutes,0);
 v.paused=false;f.tick({kind:'clean'});assert(!v.muted);assert.equal(v.playCalls,0);
 const g=fixture();g.tick();g.tick({clear:true});g.pref(true);g.navigator.userActivation.hasBeenActive=true;g.tick({kind:'clean'});assert(g.video.muted);assert.equal(g.video.unmutes,0);
 const h=fixture();h.pref(true);h.video.muted=true;h.tick();h.tick({clear:true});assert(h.video.muted);assert(!h.events.some(e=>e.name==='audio-restore-deferred'));
 console.log('PASS: pauses are respected, changed mute preference cancels pending restoration, and originally muted viewers are not unmuted');
}
{
 const f=fixture(),old=f.video;f.tick();f.tick({clear:true});f.channel('other');f.navigator.userActivation.hasBeenActive=true;
 f.tick({kind:'clean'});assert(old.muted);assert.equal(old.unmutes,0);
 const g=fixture(),previous=g.video;g.tick();g.tick({clear:true});const replacement=g.replace();replacement.muted=true;g.navigator.userActivation.hasBeenActive=true;g.tick({kind:'clean'});assert(previous.muted&&replacement.muted);assert.equal(previous.unmutes+replacement.unmutes,0);
 const h=fixture();h.tick();h.tick({clear:true});h.tick();h.navigator.userActivation.hasBeenActive=true;h.tick({clear:true});assert(!h.video.muted,'new quiet event retains original preference');
 console.log('PASS: navigation and replacement cancel old restoration; re-engagement retains same-player original preference');
}
{
 const f=fixture(),v=f.video;f.navigator.userActivation.hasBeenActive=true;f.tick();v.refuse=true;f.tick({clear:true});assert(v.muted);assert(!v.paused);assert.equal(v.playCalls,1);assert.equal(v.unmutes,1);
 for(let i=0;i<12;i++)f.tick({kind:'clean'});assert.equal(v.unmutes,1);assert.equal(v.playCalls,1);
 assert(f.events.some(e=>e.name==='audio-restore-blocked'));v.refuse=false;f.manual();assert(!v.muted);assert.equal(v.playCalls,1);
 console.log('PASS: an advisory policy false positive gets one muted recovery and no repeated auto-unmute attempts; manual restore still works');
}
