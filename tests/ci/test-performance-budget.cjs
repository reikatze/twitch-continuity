'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const {performance}=require('node:perf_hooks');
const {findAnchor}=require('./source-anchor.cjs');
const source=fs.readFileSync('twitch-continuity.user.js','utf8');
// Generous limits for a shared one-core runner. Deterministic counters in the
// core/optimizations/efficiency/GraphQL tests are the primary regression guards.
assert(Buffer.byteLength(source)<=500000,'Distribution grew beyond 500 KB; review size budget');
const body=source.slice(findAnchor(source,'function install('),findAnchor(source,'\nlet status='));
const exposed=body.slice(0,body.lastIndexOf('\n}'))+'\nreturn {inspect,perfDelta};\n}';
const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
const e=install({location:{href:'https://www.twitch.tv/test'},fetch:async()=>{throw Error('Unexpected network');}},()=>{});
const fixture='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n'+Array.from({length:12},(_,i)=>'#EXTINF:2,live\nsegment-'+i+'.ts\n').join('');
const base='https://video.example.test/live/media.m3u8';
const first=e.inspect(fixture,base);
for(let i=0;i<1000;i++)e.inspect(fixture,base);
const before=e.perfDelta.playlistReuse||0, times=[];
for(let round=0;round<3;round++){
 const start=performance.now();
 for(let i=0;i<10000;i++)assert.equal(e.inspect(fixture,base),first);
 times.push(performance.now()-start);
}
assert((e.perfDelta.playlistReuse||0)-before>=30000,'Identical playlist inspections no longer use the cache');
times.sort((a,b)=>a-b);
assert(times[1]<8000,'Playlist inspection exceeded gross 8s/10k budget');
console.log('PASS: 30,000 cached inspections; median '+times[1].toFixed(1)+' ms/10k, distribution '+Buffer.byteLength(source)+' bytes');
