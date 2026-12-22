const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const cut=(a,b)=>code.slice(findAnchor(code, a),findAnchor(code, b,findAnchor(code, a)));
const source=cut('function install(','\nlet status=');
const exposed=source.slice(0,source.lastIndexOf('\n}'))+`
return {timed,getMaster,requestCooldowns,perfDelta,retryAfterDelay,recordRequestRejection,enforceRequestProtection,explicitGraphQLRejection};
}`;
const createLog=vm.runInNewContext('('+cut('function createDebugLog(','\nconst debugLog=')+')',{TextEncoder});
const base='https://video.ttvnw.net/',url=base+'live.m3u8?token=PRIVATE_VALUE&sig=PRIVATE_SIG',other=base+'other.m3u8',foreign='https://another.ttvnw.net/live.m3u8',gql='https://gql.twitch.tv/gql',rootUrl='https://usher.ttvnw.net/api/channel/hls/test.m3u8';
const c={channel:'test',type:'embed'};
const master='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2"\n'+base+'clean.m3u8\n';
function fixture(enabled=true,mode='adaptive'){
 let now=Date.parse('2026-12-21T16:00:00Z');
 class Clock extends Date{static now(){return now;}}
 const requests=[],events=[],log=createLog(()=>now),responses=new Map(),logState={mode,channel:'test',routeId:null,steady:false};
 const install=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 const native=async(u,opts)=>{
  u=String(u);requests.push([u,opts]);
  const response=responses.get(u);if(typeof response==='function')return response(opts);if(response)return response.clone();
  if(u.startsWith(rootUrl))return new Response(master);
  return new Response('native bytes');
 };
 const scope={fetch:native,location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true}};
 const e=install(scope,x=>{events.push(x);log.record(x,'worker-1');},144,null,false,true,{current:null},true,logState,enabled);
 return {e,scope,events,requests,responses,log,logState,advance:n=>now+=n,now:()=>now,close:()=>logState.flushPerformance()};
}
async function reject(f,u,status,headers={},context=c,opts={}){
 f.responses.set(u,new Response('PRIVATE_RESPONSE_BODY',{status,headers}));
 await assert.rejects(f.e.timed(u,opts,context),new RegExp('^Error: HTTP '+status+'$'));
}
const deferred=(f,u,status,context=c,opts={})=>assert.rejects(f.e.timed(u,opts,context),new RegExp('Request deferred: HTTP '+status));
(async()=>{
 {
  const f=fixture(),start=f.now();
  await reject(f,url,429,{'Retry-After':'120'});
  assert.equal(f.events.at(-1).requestRejection,true);
  assert.equal(f.events.at(-1).retryAfterMs,120000);assert.equal(f.events.at(-1).intervalMs,120000);
  assert.equal(f.events.at(-1).backoffScope,'origin');
  const before=f.requests.length,network=f.e.perfDelta.networkRequests;
  await deferred(f,url,429);await deferred(f,other,429);
  assert.equal(f.requests.length,before);assert.equal(f.e.perfDelta.networkRequests,network);
  assert.equal(f.e.perfDelta.requestProtectionDeferred,2);assert.equal(f.events.filter(e=>e.requestProtectionDeferred).length,1);
  assert.equal(await f.e.timed(foreign,{},c),'native bytes');
  // Twitch's actual media request is not held by the source rejection map,
  // and the response object/body/status are preserved with no extra fetch.
  const player=await f.scope.fetch(url);assert.equal(player.status,429);assert.equal(await player.text(),'PRIVATE_RESPONSE_BODY');
  const segment=await f.scope.fetch(base+'actual.ts');assert.equal(await segment.text(),'native bytes');
  f.advance(119999);await deferred(f,other,429);
  f.advance(1);f.responses.delete(url);assert.equal(await f.e.timed(url,{},c),'native bytes');
  assert.equal(f.now(),start+120000);
  const snapshot=f.log.snapshot(),entry=snapshot.entries.find(e=>e.event==='request-rejection');
  assert(entry&&entry.priority);assert.equal(entry.data.code,429);assert.equal(entry.data.retryAfterMs,120000);
  assert.equal(entry.data.protectionEnabled,true);assert.equal(entry.data.channel,'channel-1');
  assert(snapshot.entries.some(e=>e.event==='request-protection-deferred'));
  assert(!/PRIVATE_VALUE|PRIVATE_SIG|PRIVATE_RESPONSE_BODY|https:\/\/video/.test(JSON.stringify(snapshot)));
  f.close();
 }
 {
  const f=fixture();
  await reject(f,url,429,{'Retry-After':new Date(f.now()+45000).toUTCString()});
  assert.equal(f.events.at(-1).retryAfterMs,45000);
  f.advance(45000);await reject(f,url,429); // repeated without a header: 60 s
  assert.equal(f.events.at(-1).intervalMs,60000);
  f.advance(59999);await deferred(f,url,429);f.advance(1);
  await reject(f,url,429,{'Retry-After':'not a retry date'});
  assert.equal(f.events.at(-1).intervalMs,120000);
  assert.equal(f.e.retryAfterDelay('0'),0);
  assert.equal(f.e.retryAfterDelay('17.5'),null);assert.equal(f.e.retryAfterDelay('garbage'),null);
  assert.equal(f.e.retryAfterDelay('9999999999999999999999999'),Number.MAX_SAFE_INTEGER-f.now());
  f.close();
 }
 {
  const f=fixture();
  await reject(f,url,403);
  await deferred(f,url,403);
  assert.equal(await f.e.timed(other,{},c),'native bytes'); // another rendition is not denied
  f.advance(60000);f.responses.delete(url);assert.equal(await f.e.timed(url,{},c),'native bytes');
  await reject(f,gql,401,{},c,{method:'POST'});
  await deferred(f,gql,401,{channel:'test',type:'popout'},{method:'POST'});
  f.responses.delete(gql);assert.equal(await f.e.timed(gql,{method:'POST'},{channel:'different',type:'embed'}),'native bytes');
  assert.equal(f.e.perfDelta.requestForbidden,1);assert.equal(f.e.perfDelta.requestUnauthorized,1);f.close();
 }
 {
  const f=fixture(false,'minimal');
  await reject(f,url,429,{'Retry-After':'120'});
  await reject(f,url,429,{'Retry-After':'120'});
  assert.equal(f.requests.length,2);assert.equal(f.e.perfDelta.networkRequests,2);
  assert.equal(f.e.perfDelta.requestRateLimited,2);assert.equal(f.e.perfDelta.requestCooldownsApplied,undefined);
  assert.equal(f.events.filter(e=>e.requestRejection).length,1);assert.equal(f.e.perfDelta.requestRejectionLogsSkipped,1);
  assert.equal(f.log.snapshot().entries.find(e=>e.event==='request-rejection').data.protectionEnabled,false);
  assert.equal(f.log.snapshot().entries.find(e=>e.event==='request-rejection').data.retryAfterMs,120000);f.close();
 }
 {
  // A structured GraphQL access refusal is not evidence of a malformed
  // token query. When enabled, never send the persisted-query fallback.
  const f=fixture(),root={url:rootUrl,channel:'test'};
  f.responses.set(gql,new Response(JSON.stringify({errors:[{message:'PRIVATE_ERROR_DETAILS',extensions:{code:'FORBIDDEN',confidential:'PRIVATE_AUTH'}}]})));
  assert.equal((await f.e.getMaster(root,'embed')).length,0);
  assert.equal(f.requests.length,1);
  assert(f.events.some(e=>e.requestRejection&&e.result==='GraphQL 403'));
  await f.e.getMaster(root,'popout');assert.equal(f.requests.length,1);
  assert(!JSON.stringify(f.log.snapshot()).includes('PRIVATE_ERROR_DETAILS'));assert(!JSON.stringify(f.log.snapshot()).includes('PRIVATE_AUTH'));
  f.advance(60000);f.responses.set(gql,()=>new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIG'}}})));
  assert.equal((await f.e.getMaster(root,'embed')).length,1);assert.equal(f.requests.length,3);f.close();
  const off=fixture(false);
  let calls=0;off.responses.set(gql,()=>{calls++;return new Response(JSON.stringify(calls===1?{errors:[{extensions:{code:'FORBIDDEN'}}]}:{data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIG'}}}));});
  assert.equal((await off.e.getMaster(root,'embed')).length,1);assert.equal(calls,2);assert(off.events.some(e=>e.requestRejection));off.close();
  const unknown=fixture();let unknownCalls=0;
  unknown.responses.set(gql,()=>{unknownCalls++;return new Response(JSON.stringify(unknownCalls===1?{errors:[{message:'unrecognized'}]}:{data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIG'}}}));});
  assert.equal((await unknown.e.getMaster(root,'embed')).length,1);assert.equal(unknownCalls,2);assert(!unknown.events.some(e=>e.requestRejection));unknown.close();
 }
 {
  // Server errors other than explicit rejection are untouched.
  const f=fixture();await reject(f,url,503,{'Retry-After':'300'});f.responses.delete(url);
  assert.equal(await f.e.timed(url,{},c),'native bytes');assert(!f.events.some(e=>e.requestRejection));f.close();
 }
 {
  // The same immutable playback preference is serialized to each newly
  // wrapped worker, including the off setting.
  for(const enabled of [true,false]){
   const realm={MIN_FALLBACK_HEIGHT:144,STRICT_CONTINUITY_SEGMENTS:false,BLOCK_CONTINUITY_ENDPOINT:true,ALLOW_INDEPENDENT_BACKUP:true,ADAPTIVE_REQUEST_PROTECTION:enabled,routeState:{current:null},loggingMode:'adaptive',performanceTotals:{workerBootstrapReuse:0},
    install:function(scope,report,min,askMain,strict,block,route,fresh,logging,protection){scope.actualProtection=protection;}};
   const boot=vm.runInNewContext(cut('function makeWorkerCodecProbe(','\nlet performanceFlushId=')+'\nworkerBootstrap',realm);
   const self={addEventListener(){},postMessage(){}};
   const worker=vm.createContext({self,importScripts(){},setTimeout,clearTimeout,Date});
   new vm.Script(boot('blob:worker')).runInContext(worker);
   assert.equal(self.actualProtection,enabled);
  }
 }
 console.log('PASS: request protection on/off, delta/date Retry-After, exponential fallback, 401/403 scoping, native pass-through, GraphQL explicit/unknown errors, physical request accounting, bounded private diagnostics');
})().catch(e=>{console.error(e);process.exitCode=1});
