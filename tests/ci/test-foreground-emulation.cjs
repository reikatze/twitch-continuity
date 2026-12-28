'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadDeclarations, loadComponents} = require('./component-loader.cjs');
const {createForegroundVisibility} = loadDeclarations('entry.js',['createForegroundVisibility']);
const {createConfigurableOptions} = loadDeclarations('page/settings-and-state.js',['createConfigurableOptions']);

function page(host = 'www.twitch.tv', protocol = 'https:', topLevel = true, vendor = false) {
  let hidden = false;
  class Document {
    get hidden() { return hidden; }
    get visibilityState() { return hidden ? 'hidden' : 'visible'; }
    hasFocus() { return !hidden; }
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type,new Set());
      documentListeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { documentListeners.get(type)?.delete(listener); }
  }
  if (vendor) {
    Object.defineProperties(Document.prototype,{
      webkitHidden:{get(){return hidden;},configurable:true},
      webkitVisibilityState:{get(){return hidden?'hidden':'visible';},configurable:true}
    });
  }
  const windowListeners = new Map(), documentListeners = new Map();
  const doc = new Document(), view = {
    location:{hostname:host,protocol},
    addEventListener(type,listener,capture) {
      assert.equal(capture,true);
      if (!windowListeners.has(type)) windowListeners.set(type,new Set());
      windowListeners.get(type).add(listener);
    },
    removeEventListener(type,listener) { windowListeners.get(type)?.delete(listener); }
  };
  view.top = topLevel ? view : {};
  function emit(type, trusted = true, target = doc) {
    let stopped = false;
    const event = {target,isTrusted:trusted, stopImmediatePropagation(){stopped=true;}};
    for(const listener of windowListeners.get(type)||[]) {
      listener(event);
      if(stopped) return true;
    }
    for(const listener of documentListeners.get(type)||[]) {
      listener(event);
      if(stopped) break;
    }
    return stopped;
  }
  return {doc,view,prototype:Document.prototype,other:new Document(),emit,setHidden(value){hidden=value;}};
}

test('foreground emulation defaults on and persists changes for the next page', () => {
  const storage = new Map();
  const api = {getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)};
  const original = createConfigurableOptions(api);
  assert.equal(original.active.foregroundEmulation,true);
  assert.equal(original.set('foregroundEmulation','false'),false);
  assert(original.set('foregroundEmulation',false));
  assert(original.pending);
  assert.equal(original.active.foregroundEmulation,true);
  const subsequent = createConfigurableOptions(api);
  assert.equal(subsequent.active.foregroundEmulation,false);
  assert(subsequent.reset());
  assert.equal(createConfigurableOptions(api).active.foregroundEmulation,true);
});

test('Twitch document sees foreground while continuity and PiP read genuine visibility', () => {
  const p=page('www.twitch.tv','https:',true,true);
  const original=Object.getOwnPropertyDescriptor(p.prototype,'hidden');
  const bridge=createForegroundVisibility(p.doc,p.view,true);
  const {actualDocumentHidden,playbackContext}=loadComponents([
    {file:'entry.js',names:['actualDocumentHidden']},
    {file:'page/player-state.js',names:['playbackContext']}
  ],['actualDocumentHidden','playbackContext'],{document:p.doc,foregroundVisibility:bridge});
  const video={};
  p.setHidden(true);
  assert.equal(p.doc.hidden,false);
  assert.equal(p.doc.visibilityState,'visible');
  assert.equal(p.doc.webkitHidden,false);
  assert.equal(p.doc.webkitVisibilityState,'visible');
  assert.equal(p.doc.hasFocus(),false,'focus remains truthful');
  assert.equal(p.other.hidden,true,'other documents are untouched');
  assert.deepEqual(Object.getOwnPropertyDescriptor(p.prototype,'hidden'),original,'prototype is untouched');
  assert.equal(actualDocumentHidden(),true);
  assert.equal(playbackContext(video).context,'background-no-pip');
  p.doc.pictureInPictureElement=video;
  assert.equal(playbackContext(video).context,'background-pip');
  assert.equal(playbackContext(video).visual,true);
  assert.equal(bridge.snapshot().active,true);
  assert.equal(bridge.snapshot().hidden,true);
  p.setHidden(false);
  assert.equal(playbackContext(video).context,'foreground-pip');
});

test('genuine visibility subscriptions survive suppression, while other events remain native', () => {
  const p=page('player.twitch.tv','https:',true,true);
  const bridge=createForegroundVisibility(p.doc,p.view,true);
  const native=[],publicEvents=[];
  const unsubscribe=bridge.subscribe(()=>native.push(bridge.hidden()));
  for(const event of ['visibilitychange','webkitvisibilitychange','focus','blur','freeze','resume']) p.doc.addEventListener(event,()=>publicEvents.push(event));
  p.setHidden(true);
  assert(p.emit('visibilitychange'));
  assert(p.emit('webkitvisibilitychange'));
  assert(p.emit('visibilitychange',false));
  assert.deepEqual(native,[true]);
  assert.deepEqual(publicEvents,[]);
  for(const event of ['focus','blur','freeze','resume']) assert(!p.emit(event));
  assert.deepEqual(publicEvents,['focus','blur','freeze','resume']);
  p.setHidden(false);p.emit('visibilitychange');
  assert.deepEqual(native,[true,false]);
  unsubscribe();p.emit('visibilitychange');
  assert.deepEqual(native,[true,false]);
});

test('disabled, other origins, insecure and framed documents retain native behavior', () => {
  for(const [host,protocol,top,enabled] of [
    ['www.twitch.tv','https:',true,false], ['example.test','https:',true,true],
    ['www.twitch.tv.example.test','https:',true,true], ['player.twitch.tv','http:',true,true],
    ['player.twitch.tv','https:',false,true]
  ]){
    const p=page(host,protocol,top);
    const bridge=createForegroundVisibility(p.doc,p.view,enabled);
    let native=0,publicEvents=0;
    bridge.subscribe(()=>native++);
    p.doc.addEventListener('visibilitychange',()=>publicEvents++);
    p.setHidden(true);
    assert.equal(bridge.snapshot().active,false);
    assert.equal(p.doc.hidden,true);
    assert.equal(p.doc.visibilityState,'hidden');
    assert(!Object.hasOwn(p.doc,'hidden'));
    assert(!p.emit('visibilitychange'));
    assert.equal(native,1);assert.equal(publicEvents,1);
  }
});

test('unsupported or partially failing visibility installation leaves native getters intact', () => {
  for(const mode of ['locked','listener-failure']){
    const p=page();
    if(mode==='locked') Object.defineProperty(p.doc,'visibilityState',{configurable:false,get:()=>p.other.visibilityState});
    else p.view.addEventListener=()=>{throw Error('unavailable');};
    const bridge=createForegroundVisibility(p.doc,p.view,true);
    p.setHidden(true);
    assert.equal(bridge.snapshot().active,false);
    assert.equal(p.doc.hidden,true);
    assert.equal(p.doc.visibilityState,'hidden');
    assert(!Object.hasOwn(p.doc,'hidden'));
  }
});
