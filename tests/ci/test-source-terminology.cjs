const golden=require('./golden.cjs')('source-terminology');
const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const updated=fs.readFileSync('twitch-continuity.user.js','utf8');
for(const url of ['https://github.com/pixeltris/TwitchAdSolutions','https://github.com/brave/adblock-lists/blob/master/brave-lists/experimental.txt']){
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
for(const line of ['#EXT-X-DATERANGE:ID="stitched-ad"','#EXT-X-DATERANGE:X-TV-TWITCH-AD-COUNT=2','#EXT-X-DATERANGE:ID="normal"','#EXT-X-DATERANGE:ID="STITCHED"','#EXTINF:2,Twitch Ad','#EXTINF:2,Amazon AD','#EXTINF:2,advertisement','#EXTINF:2,ad','#EXTINF:2,stitched-ad','#EXTINF:2,stitched ad','#EXTINF:2,Adventure','#EXTINF:2,ordinary live content','https://video.test/stitched-ad.ts']){
  for(const key of ['continuityTag','continuityTitle'])golden.check(after.engine[key](line));
}
const normalize=x=>JSON.parse(JSON.stringify(x));
const token={value:JSON.stringify({adblock:true,ad_block:false,show_ads:true,hide_ads:false,ad_free:true,is_ad_free:false,adblock_enabled:true,adblock_detection:false,disable_ads:true,ads_enabled:false,adblock_exempt:true,ad:{enabled:true,disabled:false,show_ads:true,hide_ads:false,ad_free:true,adblock:false,adblock_enabled:true},ads:{enabled:false},advertising:{enabled:true},player_type:'site',platform:'web'}),signature:'TEST'};
for(const f of [after])f.engine.tokenMetadata(token,'site','web','test','test');
const claims=f=>f.events.find(e=>e.tokenMetadata);
golden.check(normalize(claims(after)));
assert(claims(after).continuityFlags.includes('adblock_enabled=true'));
assert(claims(after).continuityFlags.includes('advertising.enabled=true'));
for(const roll of ['PREROLL','MIDROLL']){
  const base='https://video.ttvnw.net/live/native.m3u8',body='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T14:00:00Z\n#EXT-X-DATERANGE:ID="stitched-ad",START-DATE="2026-12-21T14:00:00Z",DURATION=4,X-TV-TWITCH-AD-ROLL-TYPE="'+roll+'",X-TV-TWITCH-AD-COUNT=2,X-TV-TWITCH-AD-POD-LENGTH=4,X-TV-TWITCH-AD-POD-POSITION=1\n#EXTINF:2,Twitch Ad\nfirst.ts\n#EXTINF:2,Advertisement\nsecond.ts\n';
  const b=after.engine.inspect(body,base);
  golden.check(normalize(b));
  assert.equal(b.roll,roll==='PREROLL'?'pre-roll':'mid-roll');
  const m=after.engine.timelineMetrics(b,body,base);
  golden.check(normalize(m));
  assert(m.markerKeys.includes('X-TV-TWITCH-AD-POD-POSITION'));
}
console.log('PASS: credits, and actual marker, title, token-claim and timeline results match previous release');

golden.finish();
