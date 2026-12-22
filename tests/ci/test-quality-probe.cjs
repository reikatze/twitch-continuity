const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const s=fs.readFileSync('twitch-continuity.user.js','utf8');
const source=s.slice(findAnchor(s,'function qualityProbeData('),findAnchor(s,'const qualityCapabilityProbe='));
const {locate,inspect,make,desc}=vm.runInNewContext(source+'\n({locate:locateQualityController,inspect:inspectQualityController,make:createQualityCapabilityProbe,desc:safeQualityDescriptor})');
const v={readyState:4,paused:false,seeking:false,ended:false,videoHeight:360,videoWidth:640},other={...v};
let calls=0,reads=0,unrelated=0,accessorReads=0;
const qualityList=[{name:'360p30',width:640,height:360,bitrate:700000,secret:'PRIVATE_SIGNED_URL'},{name:'chunked',width:1920,height:1080,bitrate:6000000,private:'PRIVATE_TOKEN'},'https://example.test/PRIVATE_URL'];
class Player{
 constructor(video){this.bound=video;}
 getHTMLVideoElement(){return this.bound;}
 getQualities(){reads++;return qualityList;}
 getQuality(){return qualityList[0];}
 getVersion(){return '1.40.0';}
 isAutoQualityMode(){return true;}
 setAutoQualityMode(){calls++;}
 setAutoMaxQuality(){calls++;}
 setQuality(q,adaptive){calls++;}
}
const player=new Player(v),wrong=new Player(other);wrong.getQualities=()=>{unrelated++;return qualityList;};
const state={setSrc(){calls++;},setInitialPlaybackSettings(){calls++;},mediaPlayerInstance:wrong,props:{playerRef:{current:player}}};
Object.defineProperty(state,'mediaPlayer',{get(){accessorReads++;throw Error('forbidden getter');}});
v.__reactFiber$test={stateNode:v,return:{stateNode:state,return:null}};
const doc={querySelector:()=>null};
let r=locate(v,doc);
assert.equal(r.controller.binding,'verified');assert.equal(r.controller.catalogCount,3);assert.equal(r.controller.catalog.length,2);assert.equal(r.controller.catalog[1].height,1080);
assert.equal(r.controller.declaredSetQualityArity,2);assert.equal(r.controller.autoMode,true);assert.equal(r.controller.version,'1.40.0');
assert.equal(calls,0);assert.equal(unrelated,0);assert.equal(accessorReads,0);assert(!JSON.stringify(r).includes('PRIVATE'));
const unbound={getQualities(){unrelated++;return qualityList;},getQuality(){unrelated++;return qualityList[0];},setQuality(){calls++;}};
assert.equal(inspect(unbound,v).binding,'unconfirmed');assert.equal(unrelated,0);
assert.equal(inspect(wrong,v).binding,'different-video');assert.equal(unrelated,0);
assert.equal(desc('https://bad.test/SECRET'),null);
assert.equal(desc('720p60').height,720);
console.log('PASS: actual bounded React ancestry, SDK method presence, exact video binding, safe numeric catalog, no accessors or mutators or private fields');
{
 const target={...v};delete target.__reactFiber$test;const p=new Player(target);
 const host={__reactContainer$abc:{stateNode:{current:{child:{stateNode:{setSrc(){calls++},setInitialPlaybackSettings(){calls++},mediaPlayerInstance:{core:p}}}}}}};
 const hit=locate(target,{querySelector:()=>host});assert.equal(hit.controller.binding,'verified');assert(hit.result.includes('bounded player tree'));
 assert.equal(locate({},doc).controller,null);
 assert.equal(calls,0);
 console.log('PASS: bounded root fallback detects nested controller without touching player mutators');
}
{
 let now=0,events=[];const probe=make(()=>locate(v,doc),x=>events.push(x),()=>now);
 const route={id:2,nativePinned:true,master:'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=700000\nhttps://private.test/PRIVATE_URL',nativeQualityVariants:[{resolution:'640x360',url:'PRIVATE_TOKEN'},{resolution:'1920x1080',url:'PRIVATE_SIG'}]};
 const foreground={context:'foreground-no-pip'},bg={context:'background-pip'};
 const a=probe.sample(v,'private-channel',foreground,route);
 assert.equal(a['\x61\x64\x76\x65\x72\x74\x69\x73\x65\x64\x4d\x61\x73\x74\x65\x72\x56\x61\x72\x69\x61\x6e\x74\x73'],1);assert.deepEqual(Array.from(a.knownNativeHeights),[360,1080]);
 now=200;assert.equal(probe.sample(v,'private-channel',bg,route,'deferred quality upgrade',1080),null);
 now=3200;const next=probe.sample(v,'private-channel',bg,route);assert.equal(next.targetHeight,1080);assert.equal(next.targetInPlayerCatalog,true);assert.equal(next.context,'background-pip');assert.equal(next.reason,'deferred quality follow-up');
 now=4000;assert.equal(probe.sample(v,'private-channel',bg,route),null);
 now=50000;assert(probe.sample(v,'private-channel',bg,route));
 for(let i=0;i<60;i++){now+=5000;probe.sample(v,'private-channel',i%2?bg:foreground,{...route,id:i+5});}
 const snapshot=probe.snapshot();assert.equal(snapshot.samples.length,48);assert(!JSON.stringify(snapshot).includes('PRIVATE'));assert(!JSON.stringify(snapshot).includes('private-channel'));assert.equal(calls,0);
 console.log('PASS: read-only per-context samples, deferred target retained across throttle, explicit single-rendition count, bounded private-safe export');
}
