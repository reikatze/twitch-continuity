const golden=require('./golden.cjs')('source-terminology');
const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const updated=fs.readFileSync('twitch-continuity.user.js','utf8');
for(const url of ['https://github.com/pixeltris/\x54\x77\x69\x74\x63\x68\x41\x64\x53\x6f\x6c\x75\x74\x69\x6f\x6e\x73','https://github.com/brave/\x61\x64\x62\x6c\x6f\x63\x6b-lists/blob/master/brave-lists/experimental.txt']){
  assert(decodeURIComponent(updated.match(/https:\/\/github\.com\/(?:pixeltris|brave)\/[^\s]+/g).find(x=>decodeURIComponent(x)===url))===url);
}
class FixedDate extends Date{static now(){return Date.parse('2026-12-21T14:00:00Z')}}
function fixture(source){
  const engine=source.slice(findAnchor(source, 'function install('),findAnchor(source, '\nlet status='));
  const exposed=engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {continuityTag,continuityTitle,inspect,tokenMetadata,timelineMetrics};\n}';
  const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:FixedDate,Promise});
  const events=[];
  const scope={location:{href:'https://www.twitch.tv/test'},fetch:async()=>new Response('native')};
  return {engine:install(scope,e=>events.push(e)),events};
}
const after=fixture(updated);
for(const line of ['#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64"','#EXT-X-DATERANGE:X-TV-TWITCH-\x41\x44-COUNT=2','#EXT-X-DATERANGE:ID="normal"','#EXT-X-DATERANGE:ID="\x53\x54\x49\x54\x43\x48\x45\x44"','#EXTINF:2,Twitch \x41\x64','#EXTINF:2,Amazon \x41\x44','#EXTINF:2,\x61\x64\x76\x65\x72\x74\x69\x73\x65\x6d\x65\x6e\x74','#EXTINF:2,\x61\x64','#EXTINF:2,\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64','#EXTINF:2,\x73\x74\x69\x74\x63\x68\x65\x64 \x61\x64','#EXTINF:2,Adventure','#EXTINF:2,ordinary live content','https://video.test/\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64.ts']){
  for(const key of ['continuityTag','continuityTitle'])golden.check(after.engine[key](line));
}
const normalize=x=>JSON.parse(JSON.stringify(x));
const token={value:JSON.stringify({'\x61\x64\x62\x6c\x6f\x63\x6b':true,'\x61\x64\x5f\x62\x6c\x6f\x63\x6b':false,'\x73\x68\x6f\x77\x5f\x61\x64\x73':true,'\x68\x69\x64\x65\x5f\x61\x64\x73':false,'\x61\x64\x5f\x66\x72\x65\x65':true,'\x69\x73\x5f\x61\x64\x5f\x66\x72\x65\x65':false,'\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64':true,'\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x64\x65\x74\x65\x63\x74\x69\x6f\x6e':false,'\x64\x69\x73\x61\x62\x6c\x65\x5f\x61\x64\x73':true,'\x61\x64\x73\x5f\x65\x6e\x61\x62\x6c\x65\x64':false,'\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x78\x65\x6d\x70\x74':true,'\x61\x64':{enabled:true,disabled:false,'\x73\x68\x6f\x77\x5f\x61\x64\x73':true,'\x68\x69\x64\x65\x5f\x61\x64\x73':false,'\x61\x64\x5f\x66\x72\x65\x65':true,'\x61\x64\x62\x6c\x6f\x63\x6b':false,'\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64':true},'\x61\x64\x73':{enabled:false},'\x61\x64\x76\x65\x72\x74\x69\x73\x69\x6e\x67':{enabled:true},player_type:'site',platform:'web'}),signature:'TEST'};
for(const f of [after])f.engine.tokenMetadata(token,'site','web','test','test');
const claims=f=>f.events.find(e=>e.tokenMetadata);
golden.check(normalize(claims(after)));
assert(claims(after).continuityFlags.includes('\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64=true'));
assert(claims(after).continuityFlags.includes('\x61\x64\x76\x65\x72\x74\x69\x73\x69\x6e\x67.enabled=true'));
for(const roll of ['\x50\x52\x45\x52\x4f\x4c\x4c','\x4d\x49\x44\x52\x4f\x4c\x4c']){
  const base='https://video.ttvnw.net/live/native.m3u8',body='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T14:00:00Z\n#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64",START-DATE="2026-12-21T14:00:00Z",DURATION=4,X-TV-TWITCH-\x41\x44-ROLL-TYPE="'+roll+'",X-TV-TWITCH-\x41\x44-COUNT=2,X-TV-TWITCH-\x41\x44-POD-LENGTH=4,X-TV-TWITCH-\x41\x44-POD-POSITION=1\n#EXTINF:2,Twitch \x41\x64\nfirst.ts\n#EXTINF:2,\x41\x64\x76\x65\x72\x74\x69\x73\x65\x6d\x65\x6e\x74\nsecond.ts\n';
  const b=after.engine.inspect(body,base);
  golden.check(normalize(b));
  assert.equal(b.roll,roll==='\x50\x52\x45\x52\x4f\x4c\x4c'?'\x70\x72\x65\x2d\x72\x6f\x6c\x6c':'\x6d\x69\x64\x2d\x72\x6f\x6c\x6c');
  const m=after.engine.timelineMetrics(b,body,base);
  golden.check(normalize(m));
  assert(m.markerKeys.includes('X-TV-TWITCH-\x41\x44-POD-POSITION'));
}
console.log('PASS: credits, and actual marker, title, token-claim and timeline results match previous release');

golden.finish();
