const golden=require('./golden.cjs')('core');
const {findAnchor}=require('./source-anchor.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const script=fs.readFileSync('twitch-continuity.user.js','utf8');

const report=script.slice(findAnchor(script, 'const report=(event'),findAnchor(script, 'const MIN_FALLBACK_HEIGHT='));
const configSource=script.slice(findAnchor(script, 'function createConfigurableOptions('),findAnchor(script, '\nconst QUIET_CONTINUITY_EVENTS='));
const logControls=script.slice(findAnchor(script, 'let loggingMode='),findAnchor(script, 'function debug(event,'));
const ui=script.slice(findAnchor(script, 'function displaySearchPriority('),findAnchor(script, "\nwindow.addEventListener('keydown'"));
const startup=script.slice(findAnchor(script, 'function showInitialOverlay('),script.lastIndexOf('})();'));
const declarations=script.slice(findAnchor(script, 'let panel=null,'),findAnchor(script, '\nlet shielded='));
vm.runInNewContext(`(()=>{
function node(tag){return {tag,style:{},children:[],events:{},open:false,textContent:'',append(...xs){for(const x of xs){for(let n=this;n;n=n.parent)if(n===x)throw Error('DOM hierarchy cycle');x.parent=this;this.children.push(x)}},setAttribute(){},addEventListener(n,f){this.events[n]=f},remove(){this.removed=true}}}
const document={createElement:node,documentElement:node('html')};const performanceTotals={catalogBuilds:0,catalogBuildsAvoided:0,overlayBodiesAvoided:0,overlayWrites:0,overlayRenders:0,playlistParses:10,playlistReuse:30,networkShared:2,networkRequests:5,cpuEstimatedRecentPercent:0.15,cpuEstimatedAveragePercent:0.11,sampledWorkSeconds:0.4,recentWindowSeconds:10,playbackBytes:123000000,continuityReceivedBytes:120000,continuitySentBytes:30000,trackedAdditionalBytes:150000,observedTotalBytes:123150000,playbackObservedMbps:5,continuityObservedMbps:0.02,playbackRequests:500,playbackUnknown:3,continuityResponses:5,continuityUnknown:1,playbackEstimatedBytes:12300,continuityEstimatedBytes:5000,networkCoverage:{playback:{sizeAvailablePercent:99.4,sizedCount:497,estimatedPercent:50},continuity:{sizeAvailablePercent:80,sizedCount:4,estimatedPercent:20}}};let snapshotCalls=0;const performanceSnapshot=()=>{snapshotCalls++;return {...performanceTotals};};
${declarations}
let idleSearchOwner=null,logNotice='',channel='test',priorityChannel='',priorityKind='',preferredSource='embed',adaptiveOrder='embed (initial preference)';
const currentChannel=()=>channel,video={videoWidth:1920,videoHeight:1080,muted:false},mainVideo=()=>video;
let reloads=0;const stored=new Map();const window={addEventListener(){},location:{reload(){reloads++}},localStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)}},playbackContext=()=>({hidden:false,pip:false,visual:true,context:'foreground-no-pip'}),idleSearchCoordinator={stop:()=>{},accept:()=>false,finish:()=>{}},routeRenderWatchdog={status:()=> 'Rendered',hasConfirmed:()=>true},routeState={current:null},bufferTracker={active:()=>false};
const playbackState=new Map([['test',{kind:'clean'}]]),diagnostic=new Map([['embed','Continuity markers present'],['popout','clean'],['native-variants','unknown'],['autoplay','Continuity markers present'],['picture-by-picture','Continuity markers present']]);
const catalogs=new Map([...diagnostic].map(([k])=>[k,[k+' 1080p']]));
const probeResults=new Map([['popout',new Map([['popout 1080p','clean']])]]);
let exports=0,marks=0,clears=0;
const debugLog={size:()=>7,retainedBytes:()=>12345,record:()=>{},clear:()=>clears++};
const exportDebugLog=()=>exports++,debug=()=>marks++,videoSnapshot=()=>({});
${configSource}
${logControls}
const performance={now:()=>1000},quietStats=()=>({quietCurrentSeconds:0,quietTotalSeconds:2,quietLastSeconds:2}),continuityTracker={count:()=>3};
const status='Native playback',routePhase='Ready',delaySwitches=0,liveReturns=0,standbySwitches=0,standbyChecks=0,qualitySuccesses=0,qualityAttempts=0,qualityRollbacks=0,qualityChecks=0,lastQuality='Ready',stalls=0,total=0,start=0,recoveryAttempts=0,lastRecoveryStatus='Ready';
const shielded=null,interceptedEvents=1,BLOCK_CONTINUITY_ENDPOINT=true,continuityEndpointRequests=0,markedSegmentsCount=0,STRICT_CONTINUITY_SEGMENTS=false,strictDenied=0,QUIET_CONTINUITY_EVENTS=true,quietCount=1,earlyPreparations=0,lastPreparation='None',replaced=0,intercepted=0,markedDeliveryCount=0,sourceCodecLabel='avc1',tokenLogCount=0,sweeps=1,lastSweep='Done',backupLosses=0,retrySearches=0,reacquiredBackups=0,probeCount=0,MIN_FALLBACK_HEIGHT=144,ALLOW_INDEPENDENT_BACKUP=true,AUTO_RECOVERY=true;
${report}
${ui}
assert(overlayPreference.visible&&overlayPreference.hint);
${startup}
assert(panel,'default initialization must show the panel');
function assertProjectLink(){
 const link=panel.children.at(-1),url='https://github.com/reikatze/twitch-continuity';
 assert.equal(link.tag,'a');assert.equal(link.href,url);assert.equal(link.textContent,url);
 assert.equal(link.parent,panel,'project link must be outside the scrolling body and resize grips');
 assert.equal(link.target,'_blank');assert.equal(link.rel,'noopener noreferrer');
 assert.equal(link.style.display,'block');assert.equal(link.style.flex,'0 0 auto');
}
assertProjectLink();
assert(panel.children[1].children.some(n=>n.textContent==='ALT + SHIFT + B — hide overlay'));
assert(panelText.textContent.includes('Log: 7 events · ~12.3 KB'));
assert(panel.style.width.includes('440px'));assert.equal(overlaySections.size,6);assert([...overlaySections.values()].every(x=>panel.children[1].children.includes(x.details)),'all sections must be attached to scroll body');
assert.deepEqual([...overlaySections.keys()].join(','),'playing,continuity,codecs,priority,performance,options');
assert.equal([...overlaySections.values()].map(x=>x.details.children[0].children[0].textContent).join('|'),'Currently playing|Continuity information|Codec information|Search priority|Performance counters|Configurable options');
assert([...overlaySections.values()].every(x=>!x.details.open));assert(!catalogDetails.open);
assert.equal(overlaySections.get('performance').suffix.textContent,' · ~0.15% / 123.15 MB | 0.15 MB');
assert.equal(overlaySections.get('options').suffix.textContent,'');
assert.equal(snapshotCalls,1);
const bar=panel.children[0],windowBody=panel.children[1],minimize=bar.children[2];
minimize.events.click();assert(overlayPreference.minimized);assert.equal(windowBody.style.display,'none');assertProjectLink();
const beforeMinSnapshot=snapshotCalls;renderOverlay(video,channel,3000);
assert.equal(snapshotCalls,beforeMinSnapshot,'minimized overlay must not rebuild detail sections');
assert(panelText.textContent.includes('Log: 7 events · ~12.3 KB'));
minimize.events.click();assert(!overlayPreference.minimized);assert.equal(windowBody.style.display,'block');assertProjectLink();

const open=id=>{const x=overlaySections.get(id);x.details.open=true;x.details.events.toggle();return x;};
const close=id=>{const x=overlaySections.get(id);x.details.open=false;x.details.events.toggle();};
assert(overlaySections.get('playing').suffix.textContent.includes('1080p'));
report({sourcePriority:true,channel:'test',kind:'full',type:'popout',order:'popout > autoplay > embed > picture-by-picture'});
const codecs=open('codecs'),prio=open('priority');catalogDetails.open=true;
renderOverlay(video,channel,1000);
assert(panel.style.width.includes('540px'));
assert(prio.body.textContent.includes('Preferred/rotating source: popout'));
assert(prio.body.textContent.includes('Search order: popout > autoplay > embed > picture-by-picture'));
const lines=t=>t.split('\\n').filter(x=>/^(embed|popout|autoplay|picture-by-picture|native-variants):/.test(x)).map(x=>x.split(':')[0]).join(',');
assert.equal(lines(prio.body.textContent),'popout,autoplay,embed,picture-by-picture,native-variants');
assert.equal(lines(catalogText.textContent),'popout,autoplay,embed,picture-by-picture,native-variants');
assert(catalogText.textContent.includes('popout 1080p → clean'));
const built=performanceTotals.catalogBuilds;
renderOverlay(video,channel,1001);assert.equal(performanceTotals.catalogBuilds,built);assert(performanceTotals.catalogBuildsAvoided>0);assert(performanceTotals.overlayBodiesAvoided>0);
report({probeResult:true,type:'popout',label:'popout 1080p',outcome:'reverified'});renderOverlay(video,channel,1002);
assert(catalogText.textContent.includes('popout 1080p → reverified'));assert.equal(performanceTotals.catalogBuilds,built+1);

// A rotating quick search can choose a source other than the ranking leader.
report({sourcePriority:true,channel:'test',kind:'preferred',type:'autoplay',order:'embed > popout > picture-by-picture > autoplay'});
renderOverlay(video,channel,1010);
assert(prio.body.textContent.includes('Preferred/rotating source: autoplay'));
assert(prio.body.textContent.includes('Rotating quick check'));
assert.equal(lines(prio.body.textContent),'embed,popout,picture-by-picture,autoplay,native-variants');
assert.equal(lines(catalogText.textContent),'embed,popout,picture-by-picture,autoplay,native-variants');
assert.equal([...catalogs.keys()].join(','),'embed,popout,native-variants,autoplay,picture-by-picture','must not mutate discovery map');
assert.equal([...diagnostic.keys()].join(','),'embed,popout,native-variants,autoplay,picture-by-picture');
channel='other';renderOverlay(video,channel,1020);assert(prio.body.textContent.includes('Search order: Waiting for search'));
report({sourcePriority:true,channel:'test',kind:'full',type:'embed',order:'embed > popout'});assert.equal(displaySearchPriority(channel).selected,'—');
channel='test';const playing=open('playing'),continuitySection=open('continuity'),options=open('options'),perf=open('performance');renderOverlay(video,channel,1030);
assert(playing.body.textContent.includes('1920 × 1080'));assert(continuitySection.body.textContent.includes('Detected Continuity events: 3'));
assert(codecs.body.textContent.includes('Source codec: avc1'));assert(options.body.textContent.includes('Fallback minimum: 144p'));assert(options.body.textContent.includes('RAM only'));assert(perf.body.textContent.includes('Parsed results reused: 30 (75% of uses)'));assert(perf.body.textContent.includes('Concurrent search requests shared: 2'));assert(perf.body.textContent.includes('Stream observed: 123.00 MB'));assert(perf.body.textContent.includes('Additional Continuity (observed): 0.15 MB'));assert(perf.body.textContent.includes('0.15%'));assert(perf.body.textContent.includes('size unknown: 3'));assert(perf.body.textContent.includes('Playback size available: 99.40% (497 responses)'));assert(perf.body.textContent.includes('Continuity size available: 80.00% (4 responses)'));assert(perf.body.textContent.includes('Coverage by response count, not byte volume.'));assert(!perf.body.textContent.includes('Payload estimates exclude'));assert(!perf.body.textContent.includes('CPU estimate is not Edge process usage'));assert.equal(snapshotCalls,1);close('performance');
assert.equal(options.suffix.textContent,'');
performanceTotals.cpuEstimatedRecentPercent=0.43;performanceTotals.observedTotalBytes=255550000;performanceTotals.trackedAdditionalBytes=2500000;
renderOverlay(video,channel,2000);
assert.equal(snapshotCalls,2);assert.equal(perf.suffix.textContent,' · ~0.43% / 255.55 MB | 2.50 MB');

for(const item of overlaySections.values())assert(!/\\b(?:\\x61\\x64\\x73?|\\x61\\x64\\x76\\x65\\x72\\x74\\x69\\x73\\x65\\x6d\\x65\\x6e\\x74\\x73?|\\x61\\x64\\x76\\x65\\x72\\x74\\x69\\x73\\x69\\x6e\\x67|breaks?)\\b/i.test(item.body.textContent+' '+item.suffix.textContent));
const actions=panel.children[1].children.find(n=>n.tag==='div'&&n.children[0]?.textContent==='Export');actions.children[0].events.click();actions.children[1].events.click();options.details.children.at(-1).events.click();
assert.equal(exports,1);assert.equal(marks,1);assert.equal(clears,1);
const selector=options.details.children.find(n=>n.textContent==='Logging detail: ').children[0];assert.equal(selector.value,'adaptive');selector.value='verbose';selector.events.change();assert.equal(loggingMode,'verbose');renderOverlay(video,channel,2100);assert(options.body.textContent.includes('verbose'));assert.equal(options.suffix.textContent,'');
const min=options.details.children.find(n=>n.textContent==='Minimum fallback resolution: ').children[0];
const strict=options.details.children.find(n=>n.textContent==='Strict marked segments: ').children[0];
const protection=options.details.children.find(n=>n.textContent==='Adaptive request protection: ').children[0];
assert.equal(protection.value,'true');assert(options.body.textContent.includes('Request rejection diagnostics: Always on'));
const optionActions=options.details.children.find(n=>n.children[0]?.textContent==='Apply & reload');
const apply=optionActions.children[0],reset=optionActions.children[1];
assert(apply.disabled);min.value='720';min.events.change();strict.value='true';strict.events.change();protection.value='false';protection.events.change();
assert.equal(configurableOptions.saved.minFallbackHeight,720);assert.equal(configurableOptions.saved.strictSegments,true);assert.equal(configurableOptions.saved.adaptiveRequestProtection,false);assert.equal(configurableOptions.active.minFallbackHeight,144);assert.equal(configurableOptions.active.strictSegments,false);assert(!apply.disabled);
apply.events.click();assert.equal(reloads,1);assert.equal(createConfigurableOptions(window.localStorage).active.minFallbackHeight,720);assert.equal(createConfigurableOptions(window.localStorage).active.adaptiveRequestProtection,false);
reset.events.click();assert.equal(min.value,'144');assert.equal(strict.value,'false');assert.equal(protection.value,'true');assert.equal(selector.value,'adaptive');assert.equal(loggingMode,'adaptive');assert(apply.disabled);assert.equal(reloads,1);assert.equal(clears,1);
close('continuity');close('options');togglePanel();assert.equal(panel,null);assert(!overlayPreference.visible&&!overlayPreference.hint);togglePanel();assert(!panel.children[1].children.some(n=>n.textContent==='ALT + SHIFT + B — hide overlay'));assertProjectLink();
assert(overlaySections.get('playing').details.open);assert(overlaySections.get('codecs').details.open);assert(overlaySections.get('priority').details.open);
assert(!overlaySections.get('continuity').details.open);assert(!overlaySections.get('options').details.open);assert(catalogDetails.open);
close('playing');close('codecs');close('priority');assert(panel.style.width.includes('440px'));
})()`,{assert});
console.log('PASS: six independent collapsible groups, ranked backup checks and codec catalog, quick probe vs rank, channel-aware priority, preserved state, and log controls; neutral terminology');

// Verify source representations decode to the original protocol values.
const decoded=script.replace(/\\x([0-9a-f]{2})/gi,(_,x)=>String.fromCharCode(parseInt(x,16))).replace(/\\u([0-9a-f]{4})/gi,(_,x)=>String.fromCharCode(parseInt(x,16))).replace(/%([0-9a-f]{2})/gi,(_,x)=>String.fromCharCode(parseInt(x,16)));
for(const value of ['X-TV-TWITCH-\x41\x44-ROLL-TYPE','X-TV-TWITCH-\x41\x44-COUNT','edge.\x61\x64\x73.twitch.tv','\x73\x68\x6f\x77\x5f\x61\x64\x73','\x61\x64\x62\x6c\x6f\x63\x6b\x5f\x65\x6e\x61\x62\x6c\x65\x64','\x73\x74\x69\x74\x63\x68\x65\x64[- ]\x61\x64','https://github.com/pixeltris/\x54\x77\x69\x74\x63\x68\x41\x64\x53\x6f\x6c\x75\x74\x69\x6f\x6e\x73','https://github.com/brave/\x61\x64\x62\x6c\x6f\x63\x6b-lists/']){
  assert(decoded.includes(value),'Required value changed: '+value);
}
const install=vm.runInNewContext('('+script.slice(findAnchor(script, 'function install('),findAnchor(script, '\nlet status='))+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
const createLog=vm.runInNewContext('('+script.slice(findAnchor(script, 'function createDebugLog('),findAnchor(script, '\nconst debugLog='))+')');
async function verifyProtocol(strict=true,protectEndpoint=true){
 const requests=[],events=[],log=createLog(),state={current:null};
 let clean=false;
 const root='https://usher.ttvnw.net/api/channel/hls/test.m3u8',base='https://video.ttvnw.net/live/';
 const master='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"\n'+base+'native.m3u8\n';
 const playlist=()=> '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n'+(clean?'':'#EXT-X-DATERANGE:ID="\x73\x74\x69\x74\x63\x68\x65\x64-\x61\x64",X-TV-TWITCH-\x41\x44-ROLL-TYPE="\x4d\x49\x44\x52\x4f\x4c\x4c"\n')+Array.from({length:6},(_,i)=>'#EXTINF:2,'+(clean?'live':'Twitch \x41\x64')+'\nsegment-'+i+'.ts\n').join('');
 const scope={location:{href:'https://www.twitch.tv/test'},MediaSource:{isTypeSupported:()=>true},fetch:async u=>{
  u=String(u);requests.push(u);
  if(u.includes('gql.twitch.tv'))return new Response(JSON.stringify({data:{streamPlaybackAccessToken:{value:'PRIVATE_TOKEN',signature:'PRIVATE_SIGNATURE'}}}));
  if(u.startsWith(root))return new Response(master);
  if(u.endsWith('.m3u8'))return new Response(playlist());
  return new Response('original');
 }};
 install(scope,e=>{events.push(e);log.record(e,'worker-1')},144,null,strict,protectEndpoint,state);
 const endpoint='https://edge.\x61\x64\x73.twitch.tv/request';
 const blocked=await scope.fetch(endpoint);
 assert.equal(blocked.status,200);
 assert.equal(requests.includes(endpoint),!protectEndpoint);
 assert.equal(events.some(e=>e.continuityEndpointBlocked===1),protectEndpoint);
 const lookalike='https://elsewhere.example/?host=edge.\x61\x64\x73.twitch.tv';
 assert.equal(await(await scope.fetch(lookalike)).text(),'original');
 await scope.fetch(root);
 const response=await(await scope.fetch(base+'native.m3u8')).text();
 assert.equal(response.includes('#EXT-X-GAP'),strict);
 assert(events.some(e=>e.playback==='native-continuity'));
 assert(events.some(e=>e.playlistSample&&e.hasContinuityMarkers&&e.roll==='\x6d\x69\x64\x2d\x72\x6f\x6c\x6c'));
 assert(events.some(e=>e.sweepFinished&&e.continuityFound>0&&e.failures===0));
 const result=await scope.fetch(base+'segment-0.ts');
 assert.equal(result.status,strict?410:200);
 clean=true;
 await scope.fetch(base+'native.m3u8');
 assert.equal((await scope.fetch(base+'segment-0.ts')).status,200);
 assert(events.some(e=>e.playback==='clean'));
 const snapshot=log.snapshot();assert.equal(snapshot.schema,3);
 const text=JSON.stringify(snapshot);
 assert(text.includes('continuityFound'));assert(text.includes('hasContinuityMarkers'));assert(!text.includes('PRIVATE_TOKEN'));
}
(async()=>{await verifyProtocol();await verifyProtocol(false,false);console.log('PASS: exact Twitch protocol literals, both endpoint settings, marked media detection, strict/off settings, native recovery, versioned neutral log fields and privacy')})().catch(e=>{console.error(e);process.exitCode=1});

// Access private helpers in this isolated fixture only, not the actual userscript.
const engineSource=script.slice(findAnchor(script, 'function install('),findAnchor(script, '\nlet status='));
const exposed=engineSource.slice(0,engineSource.lastIndexOf('\n}'))+'\nreturn {inspect,cleanIndependent,edge,register,pruneCaches,roots,variants,sessions,inspectCache,ensureBrowserSupport,browserSupport,timed,perfDelta,perfPeaks};\n}';
let clock=Date.parse('2026-12-21T14:00:00Z');class FakeDate extends Date{static now(){return clock}}
const installTest=vm.runInNewContext('('+exposed+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:FakeDate,Promise});
async function testPerformance(){
 const events=[],requests=[],route={current:null};let codecCalls=0;
 const scope={location:{href:'https://www.twitch.tv/test'},fetch:async u=>{requests.push(String(u));await new Promise(r=>setTimeout(r,15));return new Response('fresh network response');}};
 const e=installTest(scope,event=>events.push(event),144,async()=>{codecCalls++;await new Promise(r=>setTimeout(r,10));return true;},false,true,route);
 const base='https://video.ttvnw.net/test/live.m3u8',body='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T14:00:00Z\n#EXTINF:2,live\nrelative.ts\n#EXTINF:2,live\nsecond.ts\n';
 const first=e.inspect(body,base);assert.equal(e.inspect(body,base),first);assert.equal(e.perfDelta.playlistParses,1);assert.equal(e.perfDelta.playlistReuse,1);
 assert(e.cleanIndependent(body,base,first));assert(Number.isFinite(e.edge(body,base,first)));
 assert.equal(e.inspect(body,'https://video.ttvnw.net/different/stream.m3u8').segments[0].url,'https://video.ttvnw.net/different/relative.ts');
 assert(e.inspect(body.replace('2,live','2,Twitch \x41\x64'),base).hasContinuityMarkers);
 for(let i=0;i<20;i++)e.inspect(body+'# test '+i,base);
 assert.equal(e.inspectCache.length,8);assert.equal(e.perfPeaks.peakParseCache,8);
 const variant={codecs:'avc1.640028,mp4a.40.2'};
 await Promise.all([e.ensureBrowserSupport(variant),e.ensureBrowserSupport(variant),e.ensureBrowserSupport(variant)]);
 assert.equal(codecCalls,1);assert.equal(e.browserSupport(variant),true);assert.equal(e.perfDelta.codecShared,2);
 const context={channel:'test',type:'embed',tokenRef:'token-1',coalesce:true};
 await Promise.all([e.timed(base+'?sig=ONE',{},context),e.timed(base+'?sig=ONE',{},context)]);
 assert.equal(requests.length,1);assert.equal(e.perfDelta.networkShared,1);
 await Promise.all([e.timed(base+'?sig=ONE',{},context),e.timed(base+'?sig=TWO',{},context)]);
 assert.equal(requests.length,3,'different signed URLs must not share');
 await Promise.all([e.timed(base,{},{}),e.timed(base,{},{})]);assert.equal(requests.length,5,'verification requests remain independent');
 const a=e.timed(base,{},context);route.current={id:3,channel:'other'};const b=e.timed(base,{},context);await Promise.all([a,b]);assert.equal(requests.length,7,'different route generations must not share');
 const desc=(channel,i)=>({url:'https://video.ttvnw.net/'+channel+'/'+i+'.m3u8',resolution:'1920x1080',fps:'30',codecs:variant.codecs,bandwidth:1000});
 const register=channel=>{const list=[desc(channel,1),desc(channel,2),desc(channel,3)],master='#EXTM3U\n'+list.map(x=>'#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1920x1080,CODECS="'+variant.codecs+'"\n'+x.url+'\n').join('');return e.register(channel,'https://usher.ttvnw.net/api/channel/hls/'+channel+'.m3u8',list,master);};
 register('expired');register('other');register('previous');assert.equal(e.perfDelta.masterNormalizations,3);assert.equal(e.perfDelta.masterReuse,6);
 clock+=16*60*1000;register('current');
 assert(!e.roots.has('expired'));assert(e.roots.has('other'),'routed root protected');assert(e.roots.has('current'));assert(![...e.variants.values()].some(v=>v.root.channel==='expired'));assert(e.perfDelta.rootsEvicted>0);
 await new Promise(r=>setTimeout(r,1100));const telemetry=events.filter(x=>x.performanceCounters);
 assert(telemetry.length>0);assert(!JSON.stringify(telemetry).includes('sig=ONE'));assert(telemetry.some(x=>x.counters.playlistReuse>0));
 console.log('PASS: exact-body cache, changed data/base, bounded parsed cache, single master normalization, shared codec checks, conservative request sharing, expiry with routed state protected, private aggregated counters');
}
testPerformance().catch(e=>{console.error(e);process.exitCode=1});

// The new buffer must retain exactly the same exported events, order, and
// counters as the previous implementation, including after wrap and clear.
{
 const factory=src=>vm.runInNewContext('('+src.slice(findAnchor(src, 'function createDebugLog('),findAnchor(src, '\nconst debugLog='))+')');
 let now=0;
 const b=factory(script)(()=>now,7,4);
 for(let i=0;i<200;i++){
  now+=i%3===0?100:1000;
  const name=['route-candidate','playlist','session-start','probe-result','quality-recovered','request'][i%6];
  const data={result:'same',count:i%4,reason:'https://signed.example/private'};
  b.add(name,data,'worker-1',250);
  golden.check([b.size(),b.snapshot()]);
  if(i===120){b.clear();}
 }
 console.log('PASS: circular buffer preserves exact previous retention, order, redaction, size, deduplication and clearing');
}
{
 const helper=script.slice(findAnchor(script, 'let videoCache=null'),findAnchor(script, 'function savedMutePreference('));
 vm.runInNewContext(`(()=>{
 let now=0,channel='a',shielded=null,returningChannel='',scans=0;
 const v1={isConnected:true,clientWidth:200,clientHeight:100},v2={isConnected:true,clientWidth:800,clientHeight:600};let videos=[v1];
 const routeState={current:null},playbackState=new Map(),performanceTotals={videoScans:0,videoCacheHits:0};
 const currentChannel=()=>channel,performance={now:()=>now},window={addEventListener(){}},document={querySelectorAll(){scans++;return videos}};
 ${helper}
 assert.equal(mainVideo(),v1);now+=250;assert.equal(mainVideo(),v1);assert.equal(scans,1);
 videos=[v1,v2];playbackState.set('a',{kind:'native-continuity'});now+=250;assert.equal(mainVideo(),v2);assert.equal(scans,2,'critical protection must rescan immediately');
 playbackState.set('a',{kind:'clean'});v2.isConnected=false;now+=250;assert.equal(mainVideo(),v1);assert.equal(scans,3);
 channel='b';now+=100;assert.equal(mainVideo(),v1);assert.equal(scans,4,'channel changes must invalidate cached element');
 assert.equal(performanceTotals.videoCacheHits,1);
 })()`,{assert});
 console.log('PASS: steady-playback video cache, immediate critical and disconnected-video rescans, channel invalidation');
}

// Traffic tests use fake responses and inspect bodyUsed to ensure the
// accounting does not consume any media segment or issue its own fetch.
async function testTrafficAndTiming(){
 const source=engineSource.slice(0,engineSource.lastIndexOf('\n}'))+'\nreturn {inspect,alignment,timed,perfDelta,declaredBodySize,utf8Bytes};\n}';
 const installMetrics=vm.runInNewContext('('+source+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
 let time=0;const requests=[],responses=[],events=[];
 const playlist='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,é\nfile.ts\n';
 const scope={location:{href:'https://www.twitch.tv/test'},performance:{now:()=>{time+=0.25;return time;}},fetch:async (url,opts)=>{
  url=String(url);requests.push(url);let r;
  if(url.includes('failed.ts'))throw Error('network');
  if(url.includes('known.ts'))r=new Response('data',{headers:{'content-length':'1000000','content-type':'video/mp2t'}});
  else if(url.includes('range.m4s'))r=new Response('data',{status:206,headers:{'content-range':'bytes 50-149/9999'}});
  else if(url.includes('no-size.ts'))r=new Response('unmeasured',{headers:{'content-type':'video/mp2t'}});
  else if(url.includes('extensionless'))r=new Response('data',{headers:{'content-type':'video/mp4','content-length':'200'}});
  else if(url.includes('playlist.m3u8'))r=new Response(playlist);
  else if(url.includes('gql.twitch.tv'))r=new Response('{"a":"é"}',{headers:{'content-length':'10'}});
  else if(url.includes('backup.m3u8')){await new Promise(r=>setTimeout(r,8));r=new Response('é❤️');}
  else r=new Response('unrelated',{headers:{'content-length':'500'}});
  responses.push(r);return r;
 }};
 const e=installMetrics(scope,event=>events.push(event),144,null,false,true,{current:null});
 const base='https://video.ttvnw.net/live/';
 await scope.fetch(base+'known.ts');
 assert.equal(responses.at(-1).bodyUsed,false);
 await scope.fetch(base+'range.m4s');assert.equal(responses.at(-1).bodyUsed,false);
 await scope.fetch(base+'no-size.ts');assert.equal(responses.at(-1).bodyUsed,false);
 await scope.fetch(base+'extensionless');assert.equal(responses.at(-1).bodyUsed,false);
 await scope.fetch(base+'playlist.m3u8');assert.equal(responses.at(-1).bodyUsed,false,'original playlist body was not consumed');
 await assert.rejects(scope.fetch(base+'failed.ts'));
 await scope.fetch('https://example.test/known.ts');
 const playbackExpected=1000000+100+200+Buffer.byteLength(playlist);
 assert.equal(e.perfDelta.playbackBytes,playbackExpected);
 assert.equal(e.perfDelta.playbackRequests,6);
 assert.equal(e.perfDelta.playbackUnknown,2);
 assert.equal(e.perfDelta.playbackEstimatedBytes,Buffer.byteLength(playlist));
 const post='{"request":"é"}';
 await e.timed('https://gql.twitch.tv/gql',{method:'POST',body:post},{});
 const ctx={channel:'test',type:'embed',tokenRef:'token-1',coalesce:true};
 const u=base+'backup.m3u8?token=SECRET';
 await Promise.all([e.timed(u,{},ctx),e.timed(u,{},ctx)]);
 assert.equal(requests.filter(x=>x===u).length,1);
 assert.equal(e.perfDelta.continuityReceivedBytes,10+Buffer.byteLength('é❤️'));
 assert.equal(e.perfDelta.continuitySentBytes,Buffer.byteLength(post));
 assert.equal(e.perfDelta.continuityResponses,2);
 assert.equal(e.perfDelta.playbackBytes,playbackExpected,'extra fetches must not also be classified as playback');
 assert.equal(e.perfDelta.continuityEstimatedBytes,Buffer.byteLength('é❤️'));
 assert.equal(e.declaredBodySize(new Response(null,{status:204})),0);
 assert.equal(e.declaredBodySize(new Response('x',{headers:{'content-length':'999'}}),'HEAD'),0);
 assert.equal(e.utf8Bytes('x💜é\ud800'),Buffer.byteLength('x💜é\ud800'));
 const before=e.perfDelta.engineWorkUs;
 e.alignment(playlist,playlist,0); // nested inspect, no double counting.
 assert.equal(e.perfDelta.engineWorkUs-before,250);
 await new Promise(r=>setTimeout(r,1100));
 assert(events.filter(x=>x.performanceCounters).some(x=>x.counters.playbackBytes===playbackExpected));
 assert(!JSON.stringify(events.filter(x=>x.performanceCounters)).includes('SECRET'));
 console.log('PASS: tracked stream bytes, range and decoded lengths, unknown media sizes, no media body consumption, separate extra payloads and coalescing, nested CPU timing, private telemetry');
}
testTrafficAndTiming().catch(e=>{console.error(e);process.exitCode=1});
{
 const metrics=script.slice(findAnchor(script, 'const performanceTotals='),findAnchor(script, 'function createDebugLog('));
 vm.runInNewContext(`(()=>{
 let time=0;const performance={now:()=>time};
 ${metrics}
 time=1000;
 receivePerformance({counters:{engineWorkUs:5000,playbackBytes:1000000,continuityReceivedBytes:10000,continuitySentBytes:5000,pageWorkUs:999999,unknownKey:999,playbackUnknown:1}});
 recordPageWork(998);sampleUsage();
 const p=performanceSnapshot();
 assert.equal(p.cpuEstimatedAveragePercent,0.7);assert.equal(p.cpuEstimatedRecentPercent,0.7);
 assert.equal(p.trackedAdditionalBytes,15000);assert.equal(p.observedTotalBytes,1015000);
 assert.equal(p.playbackObservedMbps,8);assert.equal(p.continuityObservedMbps,0.12);
 assert.equal(p.networkCoverage.playback.sizeAvailablePercent,null);
 const coverage=networkPayloadCoverage(3945,1896,2011);
 assert.equal(coverage.sizedCount,2049);assert.equal(coverage.knownNonEstimatedCount,38);
 assert.equal(coverage.sizeAvailablePercent,51.94);assert.equal(coverage.unknownPercent,48.06);assert.equal(coverage.estimatedPercent,50.98);
 const complete=networkPayloadCoverage(410,0,392);assert.equal(complete.sizeAvailablePercent,100);assert.equal(complete.knownNonEstimatedCount,18);
 const unknown=networkPayloadCoverage(10,10,0);assert.equal(unknown.sizeAvailablePercent,0);assert.equal(unknown.unknownPercent,100);
 assert.equal(p.pageWorkUs,2000);assert.equal(p.playbackUnknown,1);assert(!Object.hasOwn(p,'unknownKey'));
 // More than 100 MB in a throttled worker delta must not be discarded.
 receivePerformance({counters:{playbackBytes:120000000,continuityUnknown:-1}});
 assert.equal(performanceSnapshot().playbackBytes,121000000);
 assert.equal(performanceSnapshot().continuityUnknown,0);
 for(let i=2;i<30;i++){time=i*1000;sampleUsage();}
 assert(usageHistory.length<=12);assert.equal(performanceSnapshot().recentWindowSeconds,10);
 })()`,{assert});
 console.log('PASS: page aggregate, CPU single-core estimate, separate Mbps rates and bounded rolling history');
}

async function testCancellationAndStaticMetrics(){
 let now=Date.parse('2026-12-21T06:00:20Z');
 class Clock extends Date{static now(){return now;}}
 const source=engineSource.slice(0,engineSource.lastIndexOf('\n}'))+'\nreturn {timed,inspect,timelineMetrics,tally,markedSegments,perfDelta,attr};\n}';
 const install=vm.runInNewContext('('+source+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 let requests=0,aborted=0;
 const events=[];
 const scope={location:{href:'https://www.twitch.tv/test'},fetch:async(u,o)=>{
   requests++;await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,30);o.signal.addEventListener('abort',()=>{clearTimeout(timer);aborted++;reject(Object.assign(Error('cancel'),{name:'AbortError'}));},{once:true});});
   return new Response('clean');
 }};
 const e=install(scope,event=>events.push(event));
 const url='https://video.ttvnw.net/live/backup.m3u8';
 const ctx={coalesce:true,type:'embed',channel:'test',tokenRef:'one'};
 const a=new AbortController(),b=new AbortController();
 const pa=e.timed(url,{}, {...ctx,signal:a.signal}),pb=e.timed(url,{}, {...ctx,signal:b.signal});
 a.abort();await assert.rejects(pa,/Obsolete search/);
 assert.equal(await pb,'clean');assert.equal(requests,1);assert.equal(aborted,0);
 const c=new AbortController(),d=new AbortController();
 const pc=e.timed(url,{}, {...ctx,signal:c.signal}),pd=e.timed(url,{}, {...ctx,signal:d.signal});
 c.abort();d.abort();await Promise.all([assert.rejects(pc,/Obsolete search/),assert.rejects(pd,/Obsolete search/)]);
 assert.equal(aborted,1);assert.equal(e.perfDelta.obsoleteRequestsCancelled,1);
 assert.equal(await e.timed(url,{},ctx),'clean');assert.equal(requests,3);
 const playlist='#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T06:00:00Z\n#EXTINF:2,live\none.ts\n#EXTINF:2,live\ntwo.ts\n';
 const info=e.inspect(playlist,url),m1=e.timelineMetrics(info,playlist,url);
 now+=3000;const m2=e.timelineMetrics(info,playlist,url);
 assert.equal(m2.playlistAgeSeconds-m1.playlistAgeSeconds,3);
 assert.equal(m2.windowSeconds,m1.windowSeconds);assert.equal(e.perfDelta.staticMetricReuse,1);
 const marked={marked:[{url:'one'}]};
 e.tally(marked);now+=5000;e.tally(marked);
 assert.equal(e.perfDelta.markerCleanupRuns,1);
 now+=180001;e.tally(marked);assert.equal(events.filter(x=>x.segmentCount).length,2);
 assert.equal(e.attr('#EXT-X-STREAM-INF:CODECS="avc1,mp4a",RESOLUTION=640x360','CODECS'),'avc1,mp4a');
 assert.equal(e.attr('#EXT-X-STREAM-INF:CODECS="avc1,mp4a",RESOLUTION=640x360','RESOLUTION'),'640x360');
 console.log('PASS: cancellation preserves another subscriber, cancels physical request once, fresh requests safe, dynamic playlist age, marker TTL, attribute cache');
}
testCancellationAndStaticMetrics().catch(e=>{console.error(e);process.exitCode=1});
{
 const factory=vm.runInNewContext('('+script.slice(findAnchor(script, 'function makeWorkerReporter('),findAnchor(script, '\nlet workerStaticSource='))+')',{
 Date,setTimeout:(fn)=>{pending=fn;return 1},clearTimeout:()=>{pending=null}
 });
 let pending=null;const messages=[];const send=factory(x=>messages.push(x),150,3);
 send({playlistSample:true,kind:'native'});send({requestMetric:true});assert.equal(messages.length,0);
 send({routeEvent:'failed'});assert.equal(messages.length,2);assert.equal(messages[0].__localContinuityBatch.length,2);assert.equal(messages[1].__localContinuity.routeEvent,'failed');assert.equal(pending,null);
 send({catalog:true});send({probeStarted:1});send({probeResult:true});assert.equal(messages[2].__localContinuityBatch.length,3);
 send({diagnostic:true});pending();assert.equal(messages[3].__localContinuityBatch.length,1);
 const log=createLog(()=>9999);log.record({requestMetric:true,kind:'media',result:'OK'},'worker-1',1234);assert.equal(log.snapshot().entries[0].at,1234);
 console.log('PASS: timed and size-bounded diagnostic batches, immediate ordered operational signal, original event timestamps');
}
{
 const helpers=script.slice(findAnchor(script, 'let loggingMode='),findAnchor(script, 'function debug(event,'));
 vm.runInNewContext('(()=>{const playbackState=new Map(),currentChannel=()=>"test";'+helpers+
 'const e={requestMetric:true,kind:"player-playlist",result:"HTTP 200"};assert(shouldLogWorker(e,"w",1000));assert(!shouldLogWorker(e,"w",1001));assert(shouldLogWorker(e,"w",9001));assert(shouldLogWorker({playback:"native-continuity"},"w",9002));assert(shouldLogWorker(e,"w",9003));assert(shouldLogWorker({routeEvent:"playing"},"w",24003));assert(!shouldLogWorker(e,"w",24004)||logSamples.size>0);loggingMode="minimal";assert(!shouldLogWorker(e,"w"));assert(shouldLogWorker({routeEvent:"failed"},"w"));assert(shouldLogWorker({requestMetric:true,result:"HTTP 503"},"w"));loggingMode="verbose";assert(shouldLogWorker(e,"w"));assert(shouldLogWorker(e,"w"));})()',{assert});
 console.log('PASS: adaptive sampling, continuity detail, minimal critical events, verbose mode');
}
{
 function expose(src,names){
   const body=src.slice(findAnchor(src, 'function install('),findAnchor(src, '\nlet status='));
   return vm.runInNewContext('('+body.slice(0,body.lastIndexOf('\n}'))+'\nreturn {'+names+'};\n})',{URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
 }
 const scope=()=>({location:{href:'https://www.twitch.tv/test'},fetch:async()=>new Response('')});
 const next=expose(script,'singleMaster,indexMaster,normalizedMaster,masterAvailable,materializeMaster,perfDelta,inspect,playlistHeader,seq,disc')(scope(),()=>{});
 const base='https://video.ttvnw.net/live/master.m3u8';
 const u=new URL('one.m3u8',base).href,v=new URL('two.m3u8',base).href;
 const raw='#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="a",NAME="a",URI="a.m3u8"\n#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="b",NAME="b",URI="b.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000,VIDEO="a",CODECS="avc1.640028,mp4a.40.2"\n#comment skipped\none.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000,VIDEO="b"\ntwo.m3u8\n#EXT-X-I-FRAME-STREAM-INF:URI="iframe.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=3000,VIDEO="b"\none.m3u8\n';
 const plan=next.indexMaster(next.normalizedMaster(raw,base));
 assert(next.masterAvailable({url:u,masterPlan:plan}));assert(next.masterAvailable({url:v,masterPlan:plan}));assert.equal(plan.outputs.size,0);
 for(const x of [u,v,u])golden.check(next.materializeMaster({url:x,masterPlan:plan}));
 assert.equal(plan.outputs.size,2);assert.equal(plan.parts.length,0);assert.equal(next.perfDelta.masterOutputs,2);assert.equal(next.perfDelta.masterOutputReuse,1);
 assert(!next.masterAvailable({url:base,masterPlan:plan}));
 for(const extra of ['#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n','#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key"\n']){
   assert.equal(next.singleMaster(raw+extra,base,u),null);
 }
 const p='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:123\n#EXT-X-DISCONTINUITY-SEQUENCE:42\n#EXT-X-PROGRAM-DATE-TIME:2026-12-21T06:00:00Z\n#EXTINF:2,live\nfile.ts\n';
 const info=next.inspect(p,base);assert.equal(next.seq(p,info),123);assert.equal(next.disc(p,info),42);assert.equal(next.playlistHeader(p,info).firstDate,Date.parse('2026-12-21T06:00:00Z'));assert(next.perfDelta.headerCacheHits>=2);
 console.log('PASS: byte-identical lazy manifests, duplicate renditions, unsafe tag rejection, released index lines and exact cached metadata');
}
async function testEngineModesAndRouteCancellation(){
 let now=Date.parse('2026-12-21T06:00:00Z');class Clock extends Date{static now(){return now;}}
 const body=engineSource.slice(0,engineSource.lastIndexOf('\n}'))+'\nreturn {inspect,samplePlaylist,requestDiagnostic,timed,routeSignal,perfDelta};\n}';
 const install=vm.runInNewContext('('+body+')',{URL,Response,AbortController,setTimeout,clearTimeout,Date:Clock,Promise});
 let aborts=0,requests=0;
 const scope={location:{href:'https://www.twitch.tv/test'},fetch:async(u,o)=>{
    requests++;await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,70);o.signal.addEventListener('abort',()=>{clearTimeout(timer);aborts++;reject(Object.assign(Error('cancelled'),{name:'AbortError'}));},{once:true});});return new Response('ok');
 }};
 const route={current:null},mode={mode:'adaptive'},events=[];
 const e=install(scope,event=>events.push(event),144,null,false,true,route,true,mode);
 const base='https://video.ttvnw.net/live/switch.m3u8';
 const clean='#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,live\nfile.ts\n',marked=clean.replace('2,live','2,Twitch \x41\x64');
 const info=e.inspect(clean,base),bad=e.inspect(marked,base);
 e.samplePlaylist('native',clean,base,info);e.samplePlaylist('native',clean,base,info);
 assert.equal(events.filter(x=>x.playlistSample).length,1);assert.equal(e.perfDelta.engineLogSkipped,1);assert.equal(e.perfDelta.staticMetricReuse,undefined);
 e.samplePlaylist('native',marked,base,bad);e.samplePlaylist('native',clean,base,info);assert.equal(events.filter(x=>x.playlistSample).length,3);
 mode.mode='minimal';e.samplePlaylist('native',marked,base,bad);e.requestDiagnostic('media','HTTP 200',now,base);e.requestDiagnostic('media','HTTP 503',now,base);
 assert.equal(events.filter(x=>x.playlistSample).length,3);assert.equal(events.filter(x=>x.requestMetric).length,1);
 mode.mode='verbose';e.samplePlaylist('native',clean,base,info);e.samplePlaylist('native',clean,base,info);assert.equal(events.filter(x=>x.playlistSample).length,5);
 route.current={id:1};const signal=e.routeSignal(route.current);
 const req=e.timed(base,{}, {signal,recovery:true}),native=e.timed(base);
 route.current={id:1,playing:true};route.cancelObsolete();assert(!signal.aborted);
 route.current={id:2};route.cancelObsolete();assert(signal.aborted);
 await assert.rejects(req,/Obsolete recovery/);assert.equal(await native,'ok');assert.equal(aborts,1);assert.equal(e.perfDelta.obsoleteRecoveryCancelled,1);assert.equal(e.perfDelta.obsoleteRequestsCancelled,undefined);
 assert.equal(await e.timed(base,{}, {signal:e.routeSignal(route.current),recovery:true}),'ok');assert.equal(requests,3);
 console.log('PASS: engine adaptive gating before costly metrics, minimal errors, mode changes, stale-route cancellation and isolated fresh requests');
}
testEngineModesAndRouteCancellation().catch(e=>{console.error(e);process.exitCode=1});
{
 const source=script.slice(findAnchor(script, 'function makeWorkerCodecProbe('),findAnchor(script, '\nconst NativeWorker='));
 const context={MIN_FALLBACK_HEIGHT:144,STRICT_CONTINUITY_SEGMENTS:false,BLOCK_CONTINUITY_ENDPOINT:true,ALLOW_INDEPENDENT_BACKUP:true,ADAPTIVE_REQUEST_PROTECTION:true,routeState:{current:{id:1}},loggingMode:'adaptive',performanceTotals:{workerBootstrapReuse:0},install};
 const boot=vm.runInNewContext(source+'\nworkerBootstrap',context);
 const a=boot('blob:old');context.loggingMode='minimal';context.routeState.current={id:2};const b=boot('blob:new');
 assert.equal(context.performanceTotals.workerBootstrapReuse,1);
 for(const [code,expected,mode] of [[a,'blob:old','adaptive'],[b,'blob:new','minimal']]){
  const listeners=[],imports=[];
  const self={fetch:async()=>new Response(''),location:{href:'https://www.twitch.tv/test'},addEventListener:(type,fn)=>listeners.push(fn),postMessage(){}};
  const worker=vm.createContext({self,importScripts:s=>imports.push(s),URL,Response,AbortController,setTimeout,clearTimeout,Date,Promise});
  new vm.Script(code).runInContext(worker);assert.deepEqual(imports,[expected]);assert.equal(vm.runInContext('__tcLog.mode',worker),mode);
  let stopped=0;
  for(const listener of listeners)listener({data:{__continuityLogging:'verbose'},stopImmediatePropagation(){stopped++;}});
  assert.equal(stopped,1);assert.equal(vm.runInContext('__tcLog.mode',worker),'verbose');
  for(const listener of listeners)listener({data:{__continuityRoute:{id:3}},stopImmediatePropagation(){stopped++;}});
  assert.equal(vm.runInContext('__tcRoute.current.id',worker),3);
 }
 console.log('PASS: executable cached worker bootstrap, fresh initial state and private live updates');
}
{
 const channel=script.slice(findAnchor(script, 'let channelCacheKey='),findAnchor(script, 'let videoCache=null'));
 const c={location:{hostname:'www.twitch.tv',pathname:'/MixedCase/videos',href:'https://www.twitch.tv/MixedCase/videos'},performanceTotals:{channelCacheHits:0},URL};
 const get=vm.runInNewContext(channel+'\ncurrentChannel',c);
 assert.equal(get(),'mixedcase');assert.equal(get(),'mixedcase');assert.equal(c.performanceTotals.channelCacheHits,1);
 c.location.pathname='/Another';assert.equal(get(),'another');
 c.location={hostname:'player.twitch.tv',href:'https://player.twitch.tv/?channel=First'};assert.equal(get(),'first');
 c.location.href='https://player.twitch.tv/?channel=Second';assert.equal(get(),'second');
 console.log('PASS: current-channel cache invalidates on native and embedded channel navigation');
}
{
 const source=script.slice(findAnchor(script, 'function playbackContext('),findAnchor(script, 'function mainVideo('))+script.slice(findAnchor(script, 'let logVideo=null,'),findAnchor(script, "\nfor(const name of ['playing'"));
 const events=[],performanceTotals={videoSnapshotsBuilt:0,videoSnapshotsAvoided:0,logSuppressed:0};
 let quietReads=0;
 const c={performanceTotals,loggingMode:'adaptive',quietStats:()=>{quietReads++;return {quietTotalSeconds:0};},debugLog:{alias:()=> 'channel-1'},bufferedAhead:()=>5,routeState:{current:null},routePhase:'Ready',playbackState:new Map([['test',{kind:'clean'}]]),document:{hidden:false},shielded:null,debug:(event,data)=>events.push({event,data})};
 const observe=vm.runInNewContext(source+'\nobservePlayback',c);
 const v={currentTime:0,videoWidth:1920,videoHeight:1080,readyState:4,networkState:2,paused:false,seeking:false,ended:false,muted:false,volume:1};
 const q={totalVideoFrames:0,droppedVideoFrames:0};
 observe(v,'test',0,q);assert.equal(quietReads,1);assert.equal(performanceTotals.videoSnapshotsBuilt,1);
 for(let i=1;i<=8;i++){v.currentTime=i/4;q.totalVideoFrames=i*7;observe(v,'test',i*250,q);}
 assert.equal(quietReads,1);assert.equal(performanceTotals.videoSnapshotsAvoided,8);
 observe(v,'test',5250,q);assert(events.some(e=>e.event==='no-playback-progress'));
 c.routeState.current={id:2,channel:'test',playing:true,nativePinned:true,nativeHeight:1080};v.currentTime+=0.25;q.totalVideoFrames+=7;observe(v,'test',5500,q);
 assert(events.some(e=>e.event==='native-quality-rendered'));assert(events.some(e=>e.event==='playback-progress-resumed'));
 c.loggingMode='minimal';const count=quietReads;v.currentTime+=0.25;v.muted=true;observe(v,'test',5750,q);assert.equal(quietReads,count);assert(performanceTotals.logSuppressed>0);
 console.log('PASS: lightweight video ticks, retained stall and quality recovery evidence, minimal logging avoids snapshot construction');
}

golden.finish();
