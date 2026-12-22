const golden=require('./golden.cjs')('log-size');
const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const create=(src,ctx={})=>vm.runInNewContext('('+src.slice(findAnchor(src, 'function createDebugLog('),findAnchor(src, '\nconst debugLog='))+')',ctx);
const base=Buffer.byteLength(JSON.stringify({entries:[]},null,2));
function expected(snapshot){
 const entries=snapshot.entries;if(!entries.length)return 0;
 // Pretty-printed event content, including entry indentation/separators
 // but excluding the fixed array framing (and unrelated export metadata).
 return Buffer.byteLength(JSON.stringify({entries},null,2))-base-2;
}
for(const context of [{},{TextEncoder}]){
 for(const [recent,priority] of [[7,4],[0,4],[7,0],[0,0],[1,1],[4,9]]){
  let now=0;const latest=create(code,context)(()=>now,recent,priority);
  for(let i=0;i<250;i++){
   now+=i%7===0?0:500;
   const name=['route-candidate','playlist','session-start','probe-result','quality-recovered','request'][i%6];
   const data={count:i%3,reason:'é 中文 🦉 https://private.example/signed-URL',result:'unchanged',variants:['720p','1080p 🎬']};
   latest.add(name,data,'worker-1',1000);
   const snapshot=latest.snapshot();golden.check(snapshot);
   assert.equal(latest.retainedBytes(),expected(snapshot));assert(latest.retainedBytes()>=0);
   if(i%23===0){const retained=latest.retainedBytes(),size=latest.size();latest.add(name,data,'worker-1',1000);assert.equal(latest.retainedBytes(),retained);assert.equal(latest.size(),size);}
   if(i===140){latest.clear();assert.equal(latest.retainedBytes(),0);assert.equal(latest.size(),0);}
  }
 }
}
console.log('PASS: incremental UTF-8 retained-log byte count matches independently serialized pretty JSON across Unicode, duplicate priority entries, zero capacity, eviction, deduplication, clearing, and both encoder paths');

golden.finish();
