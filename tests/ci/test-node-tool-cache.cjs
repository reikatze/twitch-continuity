'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '../..');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-node-cache-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const script = path.join(dir, '.github/scripts/node-tool-cache.sh');
  fs.mkdirSync(path.dirname(script), {recursive:true});
  fs.copyFileSync(path.join(root, '.github/scripts/node-tool-cache.sh'), script);
  const versionFile = path.join(dir, '.node-version');
  const version = fs.readFileSync(path.join(root, '.node-version'), 'utf8').trim();
  fs.writeFileSync(versionFile, version+'\n');
  const output = path.join(dir, 'step-output');
  const env = {...process.env, RUNNER_OS:'Linux', RUNNER_ARCH:'X64', RUNNER_TOOL_CACHE:path.join(dir,'tool cache'), GITHUB_OUTPUT:output};
  const run = (mode, extra = {}) => spawnSync('bash', [script,mode], {env:{...env,...extra}, encoding:'utf8'});
  function identity(extra = {}) {
    fs.writeFileSync(output,'');
    const result = run('identity',extra);
    assert.equal(result.status,0,result.stderr);
    return Object.fromEntries(fs.readFileSync(output,'utf8').trim().split('\n').map(line => {
      const split = line.indexOf('=');
      return [line.slice(0,split),line.slice(split+1)];
    }));
  }
  function install(info, reported = version, complete = true, code = 0) {
    const bin = path.join(info.directory,'bin');
    fs.mkdirSync(bin,{recursive:true});
    fs.writeFileSync(path.join(bin,'node'), '#!/bin/sh\nprintf "%s\\n" "v'+reported+'"\nexit '+code+'\n', {mode:0o755});
    if(complete) fs.writeFileSync(info.marker,'');
  }
  return {env, run, identity, install, version, versionFile};
}

test('empty runner has an exact version and architecture cache identity', t => {
  const f = fixture(t);
  const id = f.identity();
  assert.equal(id.present,'false');
  assert.equal(id.version,f.version);
  assert.equal(id.key,'tc-node-tool-v1-Linux-x64-'+f.version);
  assert.equal(id.directory,path.join(f.env.RUNNER_TOOL_CACHE,'node',f.version,'x64'));
  assert.equal(id.marker,id.directory+'.complete');
  assert.equal(f.run('repair').status,0);
  assert(!fs.existsSync(id.directory));
  assert.notEqual(f.run('verify').status,0);
});

test('complete installation with expected version is reused and verified on PATH', t => {
  const f = fixture(t);
  const id = f.identity();
  f.install(id);
  assert.equal(f.identity().present,'true');
  assert.equal(f.run('repair').status,0);
  assert(fs.existsSync(id.marker));
  assert.equal(f.run('verify',{PATH:path.join(id.directory,'bin')+':'+f.env.PATH}).status,0);
  const wrong = path.join(f.env.RUNNER_TOOL_CACHE,'wrong');
  fs.mkdirSync(wrong,{recursive:true});
  fs.writeFileSync(path.join(wrong,'node'),'#!/bin/sh\necho v0.0.0\n',{mode:0o755});
  assert.notEqual(f.run('verify',{PATH:wrong+':'+f.env.PATH}).status,0);
});

test('incomplete, incorrect or nonworking restored installations fall back to setup-node', t => {
  const f = fixture(t);
  const id = f.identity();
  const unrelated = path.join(path.dirname(id.directory),'arm64');
  fs.mkdirSync(unrelated,{recursive:true});
  fs.writeFileSync(path.join(unrelated,'keep'),'other architecture');
  const cases = [
    () => f.install(id,f.version,false),
    () => f.install(id,'0.0.0'),
    () => f.install(id,f.version,true,1),
    () => {fs.mkdirSync(id.directory,{recursive:true});fs.writeFileSync(id.marker,'');}
  ];
  for(const create of cases){
    create();
    assert.equal(f.identity().present,'false');
    const repair = f.run('repair');
    assert.equal(repair.status,0,repair.stderr);
    assert.match(repair.stdout,/install a fresh copy/);
    assert(!fs.existsSync(id.directory));
    assert(!fs.existsSync(id.marker));
    assert(fs.existsSync(path.join(unrelated,'keep')));
  }
  f.install(id);
  assert.equal(f.identity().present,'true');
});

test('patch and architecture changes select independent exact cache entries', t => {
  const f = fixture(t);
  const first = f.identity();
  const arm = f.identity({RUNNER_ARCH:'ARM64'});
  assert.notEqual(arm.key,first.key);
  assert.equal(arm.architecture,'arm64');
  f.install(first);
  fs.writeFileSync(f.versionFile,'24.999.0\n');
  const next = f.identity();
  assert.notEqual(next.key,first.key);
  assert.notEqual(next.directory,first.directory);
  assert.equal(next.present,'false');
  assert.equal(f.run('repair').status,0);
  assert(fs.existsSync(first.marker));
});

test('invalid version and unexpected runner inputs fail before cache access', t => {
  const f = fixture(t);
  assert.notEqual(f.run('identity',{RUNNER_OS:'Windows'}).status,0);
  assert.notEqual(f.run('identity',{RUNNER_ARCH:'other'}).status,0);
  assert.notEqual(f.run('identity',{RUNNER_TOOL_CACHE:'/'}).status,0);
  for(const pin of ['24','25.0.0','24.00.0','24.1.0-rc.1','../../outside','24.1.0\nextra']){
    fs.writeFileSync(f.versionFile,pin+'\n');
    assert.notEqual(f.run('identity').status,0,pin);
  }
});
