'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadDeclarations, loadRuntimeComponents} = require('./component-loader.cjs');
const {runtimeFixture, mediaPlaylist} = require('./component-fixtures.cjs');
const core = ['runtime/performance-diagnostics.js','runtime/network-cache.js','runtime/media-playlists.js'];

test('component loading selects named declarations and isolates runtime state', () => {
  const {updateInterval, installedUpdateVersion} = loadDeclarations('entry.js',['installedUpdateVersion','updateInterval']);
  assert.equal(updateInterval, 4*60*60*1000);
  assert.equal(installedUpdateVersion, require('../../src/manifest.json').version);
  assert.throws(()=>loadDeclarations('entry.js',['missingDeclaration']), /Missing declaration/);
  assert.throws(()=>loadDeclarations('../entry.js',['updateInterval']), /Unknown source/);
  assert.throws(()=>loadRuntimeComponents(['page/debug-log.js'],['createDebugLog']), /runtime component/);
  const a=runtimeFixture(core.slice().reverse(),['roots']).api;
  const b=runtimeFixture(core,['roots']).api;
  a.roots.set('test',{});
  assert.equal(b.roots.size,0);
});

test('playlist cache reuses exact input and distinguishes base URLs', () => {
  const {api}=runtimeFixture(core,['inspect','perfDelta']);
  const text=mediaPlaylist();
  const first=api.inspect(text,'https://video.ttvnw.net/a/');
  assert.equal(first.segments.length,6);
  assert.equal(first.hasContinuityMarkers,false);
  assert.equal(api.inspect(text,'https://video.ttvnw.net/a/'),first);
  const other=api.inspect(text,'https://video.ttvnw.net/b/');
  assert.notEqual(other,first);
  assert.notEqual(other.segments[0].url,first.segments[0].url);
  assert.equal(api.inspect(mediaPlaylist({marked:true})).hasContinuityMarkers,true);
  assert(api.perfDelta.playlistReuse>=1);
});

test('cache pruning preserves busy and routed roots while evicting stale state', () => {
  const {api,clock}=runtimeFixture(core,['roots','variants','sessions','pruneCaches','perfDelta'],{activeRoute:()=>({channel:'routed'})});
  const lastSeen=clock.now()-1000000;
  for(const channel of ['stale','busy','routed','pending']){
    const root={channel,lastSeen,...(channel==='pending'?{pending:true}:{})};
    api.roots.set(channel,root);
    api.variants.set(channel,{root,lastSeen});
    api.sessions.set(channel,{busy:channel==='busy'});
  }
  api.pruneCaches();
  assert(!api.roots.has('stale'));
  assert(!api.variants.has('stale'));
  assert(!api.sessions.has('stale'));
  for(const channel of ['busy','routed','pending']) assert(api.roots.has(channel));
  for(const channel of ['busy','routed']) assert(api.variants.has(channel)&&api.sessions.has(channel));
  assert.equal(api.perfDelta.rootsEvicted,1);
});

test('codec and timeline alignment reject incompatible candidates independently', () => {
  const {api,clock}=runtimeFixture([...core,'runtime/codec-and-alignment.js'],['compatible','lowerCompatible','alignment']);
  const a={resolution:'1280x720',fps:'30',codecs:'avc1.640028,mp4a.40.2'};
  assert(api.compatible(a,{...a,codecs:'MP4A.40.2, AVC1.640028'}));
  assert(api.lowerCompatible(a,{...a,resolution:'640x360'}));
  assert(!api.lowerCompatible(a,{...a,resolution:'640x100'}));
  assert(!api.compatible(a,{...a,codecs:'avc1.640028,opus'}));
  const original=mediaPlaylist({now:clock.now()});
  assert.equal(api.alignment(original,original,100).mode,'exact');
  const overlap=mediaPlaylist({now:clock.now()+2000,sequence:101});
  const result=api.alignment(overlap,original,100);
  assert.equal(result.mode,'overlap');
  assert.equal(result.count,5);
  assert.match(api.alignment(mediaPlaylist({now:null}),original,100).reason,/Missing timeline/);
  assert.match(api.alignment(mediaPlaylist({extra:'#EXT-X-DISCONTINUITY-SEQUENCE:1\n'}),original,100).reason,/Discontinuity/);
});

test('request cooldowns distinguish channel access and origin rate limits', () => {
  const {api,clock}=runtimeFixture([...core,'runtime/endpoint-diagnostics.js','runtime/request-protection.js'],
    ['recordRequestRejection','enforceRequestProtection','retryAfterDelay']);
  const url='https://usher.ttvnw.net/api/channel/hls/test.m3u8', context={channel:'test'};
  api.recordRequestRejection(url,'master',context,403);
  assert.throws(()=>api.enforceRequestProtection(url,'master',context),/HTTP 403/);
  assert.doesNotThrow(()=>api.enforceRequestProtection(url,'master',{channel:'other'}));
  clock.advance(60000);
  assert.doesNotThrow(()=>api.enforceRequestProtection(url,'master',context));
  api.recordRequestRejection(url,'master',context,429,'2');
  assert.throws(()=>api.enforceRequestProtection(url,'master',{channel:'other'}),/HTTP 429/);
  assert.doesNotThrow(()=>api.enforceRequestProtection('https://video.ttvnw.net/media.m3u8','media',context));
  clock.advance(2000);
  assert.doesNotThrow(()=>api.enforceRequestProtection(url,'master',context));
  assert.equal(api.retryAfterDelay(new Date(clock.now()+3000).toUTCString()),3000);
  assert.equal(api.retryAfterDelay('invalid'),null);
});

test('source learning bounds history and secondary probe cadence', () => {
  const {api,clock}=runtimeFixture([...core,'runtime/source-priority.js'],['learnSource','sourceHistory','sourceScore','nextSecondarySource']);
  const root={channel:'test'};
  api.learnSource(root,'embed',false);
  api.learnSource(root,'embed',false);
  assert.equal(api.sourceHistory(root,'embed').length,1);
  api.learnSource(root,'embed',true);
  assert.equal(api.sourceHistory(root,'embed')[0],true);
  for(let i=0;i<12;i++){clock.advance(1500);api.learnSource(root,'embed',false);}
  assert.equal(api.sourceHistory(root,'embed').length,8);
  assert(api.sourceScore(root,'embed')<0.5);
  assert.equal(api.nextSecondarySource(root,clock.now()),'mobile_web');
  assert.equal(api.nextSecondarySource(root,clock.now()),null);
  clock.advance(12000);
  assert.equal(api.nextSecondarySource(root,clock.now()),'frontpage');
});
