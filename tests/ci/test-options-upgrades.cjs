const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const cut=(a,b)=>code.slice(findAnchor(code, a),findAnchor(code, b,findAnchor(code, a)));
const factory=vm.runInNewContext('('+cut('function createConfigurableOptions(', '\nlet configStorage=')+')');
{
 const map=new Map(),store={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
 const key='twitch-continuity-options-v1';
 map.set(key,JSON.stringify({minFallbackHeight:480,strictSegments:'true',autoRecovery:false,loggingMode:'bogus',unknown:'private'}));
 const cfg=factory(store);
 assert.equal(cfg.active.persistentReserveSessions,true);assert.equal(cfg.active.reserveSessionCount,2);assert.equal(cfg.active.reserveRefreshSeconds,30);
 assert(!cfg.set('reserveSessionCount',3));assert(!cfg.set('reserveRefreshSeconds',15));assert(!cfg.set('persistentReserveSessions','false'));
 assert(cfg.set('persistentReserveSessions',false));assert(cfg.set('reserveSessionCount',1));assert(cfg.set('reserveRefreshSeconds',60));
 assert.equal(factory(store).active.persistentReserveSessions,false);assert.equal(factory(store).active.reserveSessionCount,1);assert.equal(factory(store).active.reserveRefreshSeconds,60);
 assert(cfg.set('persistentReserveSessions',true));assert(cfg.set('reserveSessionCount',2));assert(cfg.set('reserveRefreshSeconds',30));
 assert.equal(cfg.active.minFallbackHeight,480);assert.equal(cfg.active.strictSegments,false);assert.equal(cfg.active.autoRecovery,false);assert.equal(cfg.active.loggingMode,'adaptive');assert(!Object.hasOwn(cfg.active,'unknown'));
 assert.equal(cfg.set('minFallbackHeight',999),false);assert.equal(cfg.set('quietFallback','false'),false);assert.equal(cfg.set('__proto__',{}),false);
 assert(cfg.set('loggingMode','verbose'));assert(!cfg.pending);assert(cfg.set('quietFallback',false));assert(cfg.pending);assert.equal(cfg.active.quietFallback,true);
 assert.equal(factory(store).active.quietFallback,false);assert.equal(factory(store).active.loggingMode,'verbose');
 assert(cfg.reset());assert(cfg.pending);assert.equal(cfg.saved.minFallbackHeight,144);assert.equal(factory(store).active.autoRecovery,true);assert.equal(factory(store).active.loggingMode,'adaptive');
 const blocked=factory({getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}});
 assert.equal(blocked.active.minFallbackHeight,144);assert(!blocked.set('autoRecovery',false));assert(!blocked.reset());assert(!blocked.pending);
 console.log('PASS: persisted options, per-field validation, immutable active snapshot, reset, invalid inputs and unavailable storage');
}
const source=cut('function install(','\nlet status=');
const exposed=source.slice(0,source.lastIndexOf('\n}'))+`
 return {alignment,routeEvent,checkUpgrade,healthyOptionalBackup,getMaster,optionalMasterExpiry,perfDelta,
 bind:(route,target)=>{routeBound=route.id;routeNative=target;upgradeAt=Date.now();}};
}`;
const ROOT='https://usher.ttvnw.net/api/channel/hls/test.m3u8',BASE='https://video.ttvnw.net/';
const codec='avc1.640028,mp4a.40.2',variant=BASE+'alternate.m3u8';
const master='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="'+codec+'",FRAME-RATE=30\n'+variant+'\n';
const date=Date.parse('2026-12-21T16:00:00Z');
function media(seq,count,marked=false){return '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:'+seq+'\n#EXT-X-PROGRAM-DATE-TIME:'+new Date(date+seq*2000).toISOString()+'\n'+(marked?'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64"\n':'')+Array.from({length:count},(_,i)=>'#EXTINF:2,live\nsegment-'+(seq+i)+'.ts\n').join('');}
(async()=>{
 let now=date,tokenCalls=0,mediaCalls=0,masterCalls=0,playlist=media(100,6),fail=false,events=[];
 class Clock extends Date{static now(){return now;}}
 const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const route={id:1,channel:'test',variant:BASE+'backup.m3u8',type:'embed',label:'720p',tokenRef:'token-route',playing:true,playbackConfirmed:true};
 const state={current:route},log={mode:'adaptive',channel:'test',routeId:1,steady:true};
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async u=>{
  u=String(u);
  if(u.includes('gql.twitch.tv')){tokenCalls++;return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:JSON.stringify({expires:(now+120000)/1000}),signature:'fake'}}}));}
  if(u.startsWith(ROOT)){masterCalls++;return new Response(master);}
  if(u===variant){mediaCalls++;if(fail){fail=false;return new Response('',{status:503});}return new Response(playlist);}
  throw Error('Unexpected request');
 }};
 const e=install(scope,x=>events.push(x),144,null,false,true,state,true,log);
 const root={channel:'test',url:ROOT,warmed:now,pending:null};
 const cached=await e.getMaster(root,'popout');
 assert.equal(cached.length,1);
 root.candidates=[{type:'popout',p:Promise.resolve(cached)}];
 const target={url:BASE+'native.m3u8',root,resolution:'1280x720',fps:'30',codecs:codec};
 e.bind(route,target);
 const policy=(extra={})=>{state.backgroundPolicy={channel:'test',routeId:route.id,hidden:false,moving:true,at:now,...extra};};
 const advance=n=>{now+=n;policy();};
 // Metadata-only alignment keeps the actual overlap and unsafe-tag validation.
 const earlier=media(98,8),native=media(100,6),backup=media(100,4);
 const lean=e.alignment(earlier,native,0);
 assert.equal(lean.mode,'overlap');assert.equal(lean.count,6);assert.equal(lean.text,undefined);
 const unsafe=earlier.replace('#EXTINF:2,live','#EXT-X-KEY:METHOD=NONE\n#EXTINF:2,live');
 assert.match(e.alignment(unsafe,native,0).reason,/stateful HLS tags/);
 assert(e.perfDelta.unusedPlaylistBuildsAvoided>0);assert.equal(e.perfDelta.independentAlignmentChecks,2);assert.equal(e.perfDelta.independentAlignmentRejected,1);
 // Healthy 30-second cadence, freshly checked media and no cached token/master request.
 advance(15000);assert(e.healthyOptionalBackup(route));await e.checkUpgrade(route,native,backup);assert.equal(mediaCalls,0);assert.equal(tokenCalls,1);
 advance(15000);await e.checkUpgrade(route,native,backup);assert.equal(tokenCalls,1);assert.equal(masterCalls,1);assert.equal(mediaCalls,1);assert(events.some(x=>x.routeEvent==='upgrade'));
 // Same cached catalog, fresh media can be marked; must not emit a candidate.
 advance(30000);playlist=media(100,6,true);let count=events.filter(x=>x.routeEvent==='upgrade').length;
 await e.checkUpgrade(route,native,backup);assert.equal(mediaCalls,2);assert.equal(events.filter(x=>x.routeEvent==='upgrade').length,count);
 // An expired cached token forces another token/master fetch before media.
 root.warmed=now;advance(30000);e.optionalMasterExpiry.set(cached,now-1);playlist=media(100,6);
 await e.checkUpgrade(route,native,backup);assert.equal(tokenCalls,2);assert.equal(masterCalls,2);assert.equal(mediaCalls,3);
 // Request failure from a recent valid catalog triggers one fresh source refresh.
 e.optionalMasterExpiry.set(cached,now+120000);root.warmed=now;advance(30000);fail=true;
 await e.checkUpgrade(route,native,backup);assert.equal(tokenCalls,3);assert.equal(mediaCalls,5);
 // Urgent checks retain 15 second pacing; their catalog path is not extended.
 advance(15000);await e.checkUpgrade(route,native,backup,true);assert(tokenCalls>3);assert(mediaCalls>5);
 assert(e.perfDelta.optionalUpgradeChecksSkipped>0);assert(e.perfDelta.optionalUpgradeMasterReuses>0);assert(e.perfDelta.optionalUpgradeMasterRefreshes>0);assert.equal(e.perfDelta.optionalUpgradeChecksConsidered,6);assert.equal(e.perfDelta.optionalUpgradeHealthyChecks,5);assert.equal(e.perfDelta.optionalUpgradeUrgentChecks,1);assert(e.perfDelta.optionalUpgradeMasterTokenUnavailable>0);
 // A full event after transition/interval/verbose; every heartbeat still delivered immediately.
 events=[];policy();e.routeEvent(route,'playing');now+=1000;policy();e.routeEvent(route,'playing');assert.equal(events.length,1);assert.equal(e.perfDelta.routeHeartbeatsSkipped,1);now+=2000;policy();e.routeEvent(route,'playing');
 assert.equal(events.length,2);assert.equal(events[0].compactHeartbeat,undefined);assert.equal(events[1].compactHeartbeat,true);assert.equal(events[1].label,route.label);
 now+=15000;policy();e.routeEvent(route,'playing');assert.equal(events.at(-1).compactHeartbeat,undefined);
 e.routeEvent(route,'rendition-requested',{qualityHeight:720});e.routeEvent(route,'playing');assert.equal(events.at(-1).compactHeartbeat,undefined);
 log.mode='verbose';e.routeEvent(route,'playing');assert.equal(events.at(-1).compactHeartbeat,undefined);
 log.flushPerformance();
 console.log('PASS: healthy upgrade pacing, valid/expired/failed catalogs, fresh media verification, urgent cadence, alignment validation, compact heartbeat transitions');
 const reporter=vm.runInNewContext('('+cut('function makeWorkerReporter(', '\nlet workerStaticSource=')+')',{Date,setTimeout,clearTimeout});
 const posts=[],send=reporter(x=>posts.push(x),1000);
 send({performanceCounters:true,periodic:true,counters:{a:1}});assert.equal(posts.length,0);
 send({routeEvent:'playing',compactHeartbeat:true});assert.equal(posts.length,2);assert.equal(posts[0].__localContinuityBatch[0].event.periodic,true);assert.equal(posts[1].__localContinuity.routeEvent,'playing');
 send({performanceCounters:true,periodic:false,counters:{a:2}});assert.equal(posts.length,3);assert.equal(posts[2].__localContinuity.performanceCounters,true);
 console.log('PASS: periodic telemetry batching, operational heartbeats and explicit performance flush immediate');
})().catch(e=>{console.error(e);process.exitCode=1});
