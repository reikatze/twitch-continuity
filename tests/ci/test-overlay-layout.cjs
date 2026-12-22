const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const window={innerWidth:1200,innerHeight:800},document={documentElement:{clientWidth:1200,clientHeight:800}},storage=new Map();
let writes=0,refreshes=0,opened=false;
window.localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>{writes++;storage.set(k,v);}};
const src=code.slice(findAnchor(code, 'function createOverlayPreference('),findAnchor(code, 'function overlayWidth()'));
const {createOverlayPreference,createOverlayLayout}=vm.runInNewContext(src+'\n({createOverlayPreference,createOverlayLayout})',{window,document});
function element(){return {style:{},attrs:{},events:{},textContent:'',setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,f){this.events[k]=f;},setPointerCapture(id){this.captured=id;}}}
const panel=element(),body=element(),grip=element(),footer=element(),min=element(),reset=element(),left=element(),right=element();
const pref=createOverlayPreference(window.localStorage);
panel.getBoundingClientRect=()=>{const width=parseFloat(panel.style.width)||440,height=Math.min(panel.style.height==='auto'?(body.style.display==='none'?48:opened?540:200):parseFloat(panel.style.height),parseFloat(panel.style.maxHeight)||Infinity);return {left:parseFloat(panel.style.left)||0,top:parseFloat(panel.style.top)||0,width,height};};
const manager=createOverlayLayout(panel,body,grip,footer,min,reset,left,right,pref,()=>opened,()=>refreshes++);
const rect=()=>panel.getBoundingClientRect(),inside=()=>{const r=rect();assert(r.left>=0&&r.top>=0&&r.left+r.width<=window.innerWidth&&r.top+r.height<=window.innerHeight,JSON.stringify(r));return r;};
function fire(handle,event,data={}){handle.events[event]({button:0,isPrimary:true,pointerId:5,clientX:100,clientY:100,preventDefault(){},stopPropagation(){},...data});}
function drag(handle,dx,dy,commit=true){
 const before=writes;
 fire(handle,'pointerdown');fire(handle,'pointermove',{clientX:100+dx,clientY:100+dy});
 assert.equal(writes,before,'no storage writes while moving');
 fire(handle,commit?'pointerup':'pointercancel');assert.equal(writes,before+Number(commit));
}
manager.apply();let initial=inside();assert.equal(initial.width,440);assert.equal(initial.left,744);assert.equal(initial.top,80);assert(pref.visible&&pref.hint&&!pref.minimized);
opened=true;manager.apply();assert.equal(inside().width,540);
opened=false;manager.apply();assert.equal(inside().width,440);
drag(left,-175,155);let grown=inside();assert.equal(grown.width,615);assert.equal(grown.height,355);assert.equal(grown.left+grown.width,initial.left+initial.width);
drag(grip,-250,35);let moved=inside();assert.equal(moved.left,grown.left-250);assert.equal(moved.top,grown.top+35);
opened=true;manager.apply();assert.equal(inside().width,moved.width,'manual dimensions override auto expansion');
fire(min,'click');let compact=inside();assert(compact.height<moved.height&&compact.width<=440);assert.equal(body.style.display,'none');assert.equal(footer.style.display,'none');assert.equal(min.attrs['aria-expanded'],'false');assert(pref.minimized);
assert(createOverlayPreference(window.localStorage).minimized);
fire(min,'click');let restored=inside();assert.deepEqual(restored,moved);assert.equal(body.style.display,'block');assert.equal(min.attrs['aria-expanded'],'true');
let reloaded=createOverlayPreference(window.localStorage);assert.equal(reloaded.layout.size.width,615);assert.equal(reloaded.layout.position.x,moved.left);
pref.setVisible(false);pref.setVisible(true);assert(!pref.hint);assert.equal(pref.layout.size.width,615);
window.innerWidth=320;window.innerHeight=250;manager.apply();inside();window.innerWidth=1200;window.innerHeight=800;manager.apply();assert.deepEqual(inside(),restored);
drag(grip,50,50,false);assert.deepEqual(inside(),restored,'cancel restores previous position');
fire(grip,'pointerdown');fire(grip,'pointermove',{pointerId:99,clientX:600,clientY:500});fire(grip,'pointerup');assert.deepEqual(inside(),restored,'unrelated pointer ignored');
fire(reset,'click');let def=inside();assert.equal(def.width,540,'reset returns to natural width for open sections');assert.equal(def.left,644);assert.equal(def.top,80);assert.equal(pref.layout.size,null);assert.equal(pref.layout.position,null);
opened=false;manager.apply();assert.equal(inside().width,440);fire(grip,'keydown',{key:'ArrowLeft'});assert.equal(inside().left,732);
fire(right,'keydown',{key:'ArrowRight'});assert.equal(inside().width,452);
fire(reset,'click');assert.equal(inside().width,440);
storage.set('twitch-continuity-overlay-v1',JSON.stringify({visible:false,hint:false,position:{x:'bad',y:6},size:{width:0,height:300},minimized:'bad'}));
const bad=createOverlayPreference(window.localStorage);assert.equal(bad.layout.position,null);assert.equal(bad.layout.size,null);assert(!bad.minimized&&!bad.visible);
console.log('PASS: default auto sizing, both corners, drag, cancellation, one persistence write per gesture, minimize, restored size, saved layout, viewport clamping, hotkey visibility, reset and keyboard moves; corrupt values ignored');
