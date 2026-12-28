'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { keys, sha, verifiedBuild, storeBuild, testPassed, storePass } = require('../../.github/scripts/validation-cache.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (relative, text) => {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  for (const name of ['src/manifest.json','src/entry.js','tools/build-userscript.cjs','.node-version',
    'tests/ci/checks.cjs','tests/ci/parse.cjs','tests/ci/test-existing.cjs',
    '.github/actions/setup-node/action.yml','.github/actions/validate-source/action.yml',
    '.github/scripts/validation-cache.cjs','.github/scripts/node-tool-cache.sh','.github/scripts/validation-scope.sh','.github/workflows/ci.yml']) put(name, name);
  return { dir, put };
}
test('validation identities ignore publication and documentation bytes but track source, tools and Node', t => {
  const { dir, put } = fixture(t);
  const original = keys(dir, 'node-one');
  put('README.md', 'new documentation');
  put('twitch-continuity.user.js', 'new published distribution');
  assert.deepEqual(keys(dir, 'node-one'), original);
  const nextNode = keys(dir, 'node-two');
  assert.notEqual(nextNode.build, original.build);
  assert.notEqual(nextNode.tests, original.tests);
  put('src/entry.js', 'new source');
  const source = keys(dir, 'node-one');
  assert.notEqual(source.build, original.build);
  assert.notEqual(source.tests, original.tests);
  put('tools/build-userscript.cjs', 'new compiler');
  assert.notEqual(keys(dir, 'node-one').build, source.build);
});
test('pinned Node version and installation tooling invalidate both validation identities', t => {
  const { dir, put } = fixture(t);
  const original = keys(dir, 'node');
  put('.node-version', '24.25.0');
  const pin = keys(dir, 'node');
  assert.notEqual(pin.build, original.build);
  assert.notEqual(pin.tests, original.tests);
  put('.github/scripts/node-tool-cache.sh', 'changed installation helper');
  const helper = keys(dir, 'node');
  assert.notEqual(helper.build, pin.build);
  assert.notEqual(helper.tests, pin.tests);
});
test('test and workflow changes invalidate regression results without discarding the build', t => {
  const { dir, put } = fixture(t);
  const original = keys(dir, 'node');
  put('tests/ci/test-existing.cjs', 'changed test');
  const testChange = keys(dir, 'node');
  assert.equal(testChange.build, original.build);
  assert.notEqual(testChange.tests, original.tests);
  put('.github/workflows/ci.yml', 'changed workflow');
  const workflow = keys(dir, 'node');
  assert.equal(workflow.build, testChange.build);
  assert.notEqual(workflow.tests, testChange.tests);
  put('tests/ci/checks.cjs', 'changed validation');
  assert.notEqual(keys(dir, 'node').build, workflow.build);
});
test('renamed, added and deleted source paths invalidate exact identities', t => {
  const { dir, put } = fixture(t);
  const original = keys(dir, 'node');
  fs.renameSync(path.join(dir, 'src/entry.js'), path.join(dir, 'src/renamed.js'));
  const renamed = keys(dir, 'node');
  assert.notEqual(renamed.build, original.build);
  put('src/extra.js', 'extra');
  const added = keys(dir, 'node');
  assert.notEqual(added.build, renamed.build);
  fs.unlinkSync(path.join(dir, 'src/extra.js'));
  assert.deepEqual(keys(dir, 'node'), renamed);
});
test('verified build and successful test records require exact identity and candidate digest', t => {
  const { dir } = fixture(t);
  const build = path.join(dir, 'build'), tests = path.join(dir, 'tests');
  const bytes = Buffer.from('validated bytes');
  assert.equal(verifiedBuild(build, 'key'), null);
  storeBuild(build, 'key', bytes);
  assert.deepEqual(verifiedBuild(build, 'key'), bytes);
  assert.equal(verifiedBuild(build, 'different'), null);
  fs.writeFileSync(path.join(build, 'twitch-continuity.user.js'), 'corruption');
  assert.equal(verifiedBuild(build, 'key'), null);
  assert.equal(testPassed(tests, 'tests-key', sha(bytes)), false);
  storePass(tests, 'tests-key', sha(bytes));
  assert.equal(testPassed(tests, 'tests-key', sha(bytes)), true);
  assert.equal(testPassed(tests, 'different', sha(bytes)), false);
  assert.equal(testPassed(tests, 'tests-key', sha('different')), false);
  fs.writeFileSync(path.join(tests, 'passed.json'), '{}');
  assert.equal(testPassed(tests, 'tests-key', sha(bytes)), false);
});
