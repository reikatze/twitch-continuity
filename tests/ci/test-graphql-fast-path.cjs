const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync('twitch-continuity.user.js','utf8');
const engine=code.slice(findAnchor(code, 'function install('),findAnchor(code, '\nlet status='));
const expose=names=>engine.slice(0,engine.lastIndexOf('\n}'))+'\nreturn {'+names+'};\n}';
const endpoint='https://gql.twitch.tv/gql';
function fixture(strict=false){
 const requests=[],events=[],handlers=new Map(),state={current:null},logState={mode:'verbose'};
 let timer=0;
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async(input,init)=>{
  requests.push({input,init});const url=typeof input==='string'?input:input.url||String(input);
  if(handlers.has(url))return handlers.get(url)(input,init);
  return new Response('{"data":{}}',{headers:{'content-type':'application/json'}});
 }};
 const install=vm.runInNewContext('('+expose('perfDelta,timed,markedSegments,deniedSegments,newQuietTimeline,observeQuietPlaylist,inspect')+')',{URL,Response,AbortController,Date,Promise,setTimeout:()=>++timer,clearTimeout:()=>{}});
 const api=install(scope,e=>events.push(e),144,null,strict,true,state,true,logState);
 return {api,scope,requests,events,handlers,state,logState};
}
function reply(body,url=endpoint,mime='application/json',status=200,redirected=false){
 const r=new Response(body,{status,headers:{'content-type':mime}});
 Object.defineProperty(r,'url',{value:url});Object.defineProperty(r,'redirected',{value:redirected});
 return r;
}
(async()=>{
 {
  const {scope,api,requests,events,handlers,logState}=fixture();
  const response=reply('{"data":{"sendSpadeEvents":{"statusCode":200}}}');
  response.clone=()=>{throw Error('must not clone normal GQL responses')};
  handlers.set(endpoint,()=>response);
  const init={method:'POST',headers:{authorization:'OAuth TEST_PRIVATE_TOKEN'},body:'{"query":"mutation SendEvents { sendSpadeEvents { statusCode }}"}'};
  const result=await scope.fetch(endpoint,init);
  assert.equal(result,response);assert.equal(result.bodyUsed,false);
  assert.equal(requests.length,1);assert.equal(requests[0].init,init);assert.equal(requests[0].input,endpoint);
  assert.equal(api.perfDelta.graphqlFetchFastPaths,1);assert.equal(api.perfDelta.playbackRequests,undefined);assert.equal(api.perfDelta.networkRequests,undefined);
  assert.equal(events.length,0,'no detailed telemetry or token logging');
  // Request objects (including a fetch init override) are forwarded untouched.
  const req=new Request(endpoint+'?batch=1',{method:'POST',body:'PRIVATE_REQUEST_BODY'});
  const override={credentials:'include'};
  const reqResponse=reply('{"data":{}}',req.url);
  handlers.set(req.url,()=>reqResponse);
  assert.equal(await scope.fetch(req,override),reqResponse);
  assert.equal(requests.at(-1).input,req);assert.equal(requests.at(-1).init,override);assert.equal(req.bodyUsed,false);
  // Other GraphQL operations and HTTP error responses also pass through intact.
  const httpError=reply('{"error":"rate limited"}',endpoint,'application/json',429);
  handlers.set(endpoint,()=>httpError);assert.equal(await scope.fetch(endpoint),httpError);
  const failure=new Error('TEST_PRIVATE_NETWORK_ERROR');
  handlers.set(endpoint,()=>{throw failure;});
  await assert.rejects(scope.fetch(endpoint),e=>e===failure);
  assert.equal(api.perfDelta.graphqlFetchFastPaths,3);
  logState.flushPerformance();
  assert.equal(events.length,2);assert.equal(events[0].kind,'player-graphql');assert.equal(events[0].result,'Network error');assert.equal(events[0].cdnGroup,'gql');assert.equal(events[1].counters.graphqlFetchFastPaths,3);
  assert(!JSON.stringify(events).includes('PRIVATE'));
  console.log('PASS: exact GraphQL endpoint bypasses playback processing; original request/response identities, body streams, HTTP status and rejection preserved; successes use only aggregate telemetry; rejection recorded safely');
 }
 {
  const {scope,api,handlers,requests}=fixture();
  // Host suffix, protocol, and other paths do not match the exact endpoint.
  for(const url of ['https://gql.twitch.tv.evil.example/gql','https://gql.twitch.tv/gql/media.ts','http://gql.twitch.tv/gql','https://gql.twitch.tv/gql-other','https://gql.twitch.tv:8443/gql']){
   handlers.set(url,()=>reply('abc',url,'application/octet-stream'));
   await scope.fetch(url);
  }
  assert.equal(api.perfDelta.graphqlFetchFastPaths,undefined);
  assert.equal(api.perfDelta.playbackRequests,1,'media path not bypassed');
  // An exact endpoint returning a media response or redirect stays on old path.
  // Use a TS endpoint rather than an HLS manifest for byte/accounting test.
  const ts='https://video.ttvnw.net/live/segment.ts';
  const redirectedTs=reply('video',ts,'video/mp4',200,true);
  handlers.set(endpoint,()=>redirectedTs);
  let n=requests.length;assert.equal(await scope.fetch(endpoint),redirectedTs);assert.equal(requests.length,n+1,'not fetched twice');
  assert.equal(api.perfDelta.playbackRequests,2);
  const mime=reply('audio',endpoint,'audio/aac');
  handlers.set(endpoint,()=>mime);n=requests.length;assert.equal(await scope.fetch(endpoint),mime);assert.equal(requests.length,n+1);
  assert.equal(api.perfDelta.playbackRequests,3);assert.equal(api.perfDelta.graphqlFetchFastPaths,undefined);
  console.log('PASS: exact protocol, host, port and path matching; redirected media and unusual media MIME responses retain existing accounting without a second request');
 }
 {
  const {scope,api,events,requests,handlers}=fixture(true);
  api.deniedSegments.set(endpoint,Date.now());
  const denied=await scope.fetch(endpoint,{method:'POST'});
  assert.equal(denied.status,410);assert.equal(requests.length,0);
  assert(events.some(e=>e.strictDenied===1));assert.equal(api.perfDelta.graphqlFetchFastPaths,undefined);
  api.deniedSegments.delete(endpoint);api.markedSegments.set(endpoint,Date.now());
  handlers.set(endpoint,()=>reply('{"data":{}}'));
  await scope.fetch(endpoint);assert.equal(requests.length,1);assert.equal(api.perfDelta.playbackRequests,1);
  assert.equal(api.perfDelta.graphqlFetchFastPaths,undefined);
  console.log('PASS: explicit denied or marked media identities take precedence even on the exact API URL');
 }
 {
  const {scope,api,events,handlers,state}=fixture();
  const one={id:1,channel:'test',tokenRef:'t1',variant:'https://video.ttvnw.net/720.m3u8'},two={...one,id:2},three={...one,id:3};
  state.current=one;api.newQuietTimeline(one);
  let resolve;
  handlers.set(endpoint,()=>new Promise(r=>resolve=r));
  const ordinary=scope.fetch(endpoint);
  state.current=two;api.newQuietTimeline(two);resolve(reply('{"data":{}}'));
  await ordinary;
  assert(!events.some(e=>e.quietTimeline&&e.kind==='invalid'),'ordinary GraphQL never disturbs a newly bound route');
  const odd=scope.fetch(endpoint);
  state.current=three;api.newQuietTimeline(three);resolve(reply('media',endpoint,'video/mp4'));
  await odd;
  assert(events.some(e=>e.quietTimeline&&e.kind==='invalid'&&/prior playback generation/.test(e.reason)));
  console.log('PASS: ordinary in-flight GraphQL requests do not affect route changes; unexpected media retains conservative timeline validation');
 }
 {
  const {scope,events,requests,handlers,logState}=fixture();
  logState.mode='minimal';
  const auxiliary='https://unrelated.example/private/PATH_VALUE?secret=QUERY_VALUE';
  const twitchAux='https://www.twitch.tv/private/PATH_VALUE?secret=QUERY_VALUE';
  const failure=new TypeError('PRIVATE_NETWORK_ERROR');
  handlers.set(auxiliary,()=>{throw failure;});
  handlers.set(twitchAux,()=>{throw failure;});
  handlers.set(endpoint,()=>{throw failure;});
  for(let i=0;i<10;i++)await assert.rejects(scope.fetch(auxiliary),e=>e===failure);
  await assert.rejects(scope.fetch(twitchAux),e=>e===failure);
  await assert.rejects(scope.fetch(endpoint),e=>e===failure);
  const abort=new Error('PRIVATE_ABORT');abort.name='AbortError';
  handlers.set(auxiliary,()=>{throw abort;});
  await assert.rejects(scope.fetch(auxiliary),e=>e===abort);
  assert.equal(requests.length,13,'failures never retry or fabricate success');
  const failures=events.filter(e=>e.requestMetric);
  assert.equal(failures.length,4,'rate limit is scoped by broad group and failure category');
  assert(failures.some(e=>e.kind==='player-auxiliary'&&e.cdnGroup==='other'&&e.result==='Network error'));
  assert(failures.some(e=>e.kind==='player-auxiliary'&&e.cdnGroup==='twitch'&&e.result==='Network error'));
  assert(failures.some(e=>e.kind==='player-graphql'&&e.result==='Network error'));
  assert(failures.some(e=>e.kind==='player-auxiliary'&&e.result==='Aborted'));
  assert(!/PRIVATE|PATH_VALUE|QUERY_VALUE|https:\/\//.test(JSON.stringify(failures)));
  console.log('PASS: auxiliary and exact GraphQL failures retain original error identity, bounded privacy-safe diagnostics in minimal mode and no retries');
 }
 {
  const {scope,api,events,requests,handlers}=fixture();
  const body='{"query":"query PlaybackAccessToken { streamPlaybackAccessToken { value signature } }"}';
  handlers.set(endpoint,()=>reply('{"data":{"streamPlaybackAccessToken":{"value":"TEST_TOKEN","signature":"TEST_SIGNATURE"}}}'));
  const result=await api.timed(endpoint,{method:'POST',body},{type:'embed',channel:'test'});
  assert.equal(JSON.parse(result).data.streamPlaybackAccessToken.value,'TEST_TOKEN');
  assert.equal(requests.length,1);assert.equal(requests[0].init.body,body);assert.equal(requests[0].init.cache,'no-store');
  assert.equal(api.perfDelta.networkRequests,1);assert.equal(api.perfDelta.continuityResponses,1);assert.equal(api.perfDelta.graphqlFetchFastPaths,undefined);
  assert(events.some(e=>e.requestMetric&&e.kind==='token'));
  assert(!JSON.stringify(events).includes('TEST_SIGNATURE'));
  // Verify page aggregation accepts the new worker metric.
  const counters=code.slice(findAnchor(code, 'const performanceTotals='),findAnchor(code, 'function createWorkerCategoryCounter('));
  const p=vm.runInNewContext(counters+'\nreceivePerformance({counters:{graphqlFetchFastPaths:7}});performanceTotals');
  assert.equal(p.graphqlFetchFastPaths,7);
  console.log('PASS: script-generated playback token requests continue through original timed telemetry path; new aggregate metric is accepted by page');
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
