'use strict';

// Cache only validated build bytes and successful regression records. Neither
// the published file nor transient checkout metadata determines source identity.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const filename = 'twitch-continuity.user.js';
const schema = 'tc-validation-v1';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const platform = () => [process.platform, process.arch, process.version, process.env.ImageOS || 'local'].join('-');

function fingerprint(base, paths, identity) {
  const hash = crypto.createHash('sha256');
  function field(value) {
    const bytes = Buffer.from(value);
    hash.update(String(bytes.length) + ':');
    hash.update(bytes);
  }
  function visit(relative) {
    const file = path.join(base, relative), stat = fs.lstatSync(file);
    assert(!stat.isSymbolicLink(), 'Unexpected symbolic link: ' + relative);
    field(relative);
    if (stat.isDirectory()) {
      field('directory');
      for (const name of fs.readdirSync(file).sort()) visit(relative + '/' + name);
    } else {
      assert(stat.isFile(), 'Unexpected input type: ' + relative);
      field('file');
      field(fs.readFileSync(file));
    }
  }
  field(schema);
  field(identity);
  for (const relative of [...paths].sort()) visit(relative);
  return hash.digest('hex');
}

function keys(base = root, identity = platform()) {
  const build = fingerprint(base, [
    'src', 'tools', '.node-version', 'tests/ci/checks.cjs', 'tests/ci/parse.cjs',
    '.github/actions/setup-node/action.yml', '.github/actions/validate-source/action.yml',
    '.github/scripts/validation-cache.cjs', '.github/scripts/node-tool-cache.sh'
  ], identity);
  const tests = fingerprint(base, ['tests/ci', '.github/scripts', '.github/actions', '.github/workflows'], identity + ':' + build);
  return { build: schema + '-build-' + build, tests: schema + '-tests-' + tests };
}

function readRecord(dir, name) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); }
  catch { return null; }
}
function writeRecord(dir, name, record) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(record) + '\n');
}
function verifiedBuild(dir, key) {
  try {
    const record = readRecord(dir, 'verified.json');
    if (record?.schema !== schema || record.key !== key || !/^[a-f0-9]{64}$/.test(record.sha256)) return null;
    const bytes = fs.readFileSync(path.join(dir, filename));
    return sha(bytes) === record.sha256 ? bytes : null;
  } catch { return null; }
}
function storeBuild(dir, key, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), bytes);
  writeRecord(dir, 'verified.json', { schema, key, sha256: sha(bytes) });
}
function testPassed(dir, key, digest) {
  const record = readRecord(dir, 'passed.json');
  return record?.schema === schema && record.key === key && record.sha256 === digest && record.status === 'passed';
}
function storePass(dir, key, digest) {
  writeRecord(dir, 'passed.json', { schema, key, sha256: digest, status: 'passed' });
}
function output(values) {
  const lines = Object.entries(values).map(([key, value]) => key + '=' + value).join('\n') + '\n';
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines);
  else process.stdout.write(lines);
}
function runNode(args) {
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
}
function requireKey(key, kind) {
  assert(new RegExp('^' + schema + '-' + kind + '-[a-f0-9]{64}$').test(key || ''), 'Missing or invalid ' + kind + ' cache key');
  return key;
}

function prepare() {
  const key = requireKey(process.env.TC_BUILD_KEY, 'build');
  const dir = path.join(process.env.TC_CACHE_DIR, 'build');
  const destination = path.join(root, filename);
  const published = fs.readFileSync(destination);
  let candidate = process.env.TC_CACHE_HIT === 'true' ? verifiedBuild(dir, key) : null;
  const reused = !!candidate;
  if (reused) console.log('Verified build cache hit: ' + sha(candidate));
  else {
    console.log('No valid build cache; compile, check reproducibility and validate current source.');
    fs.rmSync(dir, { recursive: true, force: true });
    runNode(['tools/build-userscript.cjs']);
    // The independent deterministic rebuild is performed only for new build inputs.
    runNode(['tools/build-userscript.cjs', '--check']);
    runNode(['tests/ci/checks.cjs']);
    candidate = fs.readFileSync(destination);
    storeBuild(dir, key, candidate);
  }
  if (process.env.TC_REQUIRE_PUBLISHED === 'true') {
    assert(candidate.equals(published), 'Release userscript must exactly match the verified source. Publish the source before tagging.');
  } else if (!candidate.equals(published)) {
    // Still validate the distinct checked-in distribution; identical bytes
    // already passed validation and need no redundant syntax/metadata scan.
    const { validate } = require('../../tests/ci/checks.cjs');
    console.log('Checked-in distribution validated: v' + validate(published.toString('utf8')));
  }
  if (!candidate.equals(fs.readFileSync(destination))) fs.writeFileSync(destination, candidate);
  output({ sha256: sha(candidate), reused });
}

function regressions() {
  const key = requireKey(process.env.TC_TEST_KEY, 'tests');
  const digest = process.env.TC_DIGEST;
  assert(/^[a-f0-9]{64}$/.test(digest || ''), 'Missing validated candidate digest');
  assert.equal(sha(fs.readFileSync(path.join(root, filename))), digest, 'Candidate changed before regressions');
  const dir = path.join(process.env.TC_CACHE_DIR, 'tests');
  const reused = process.env.TC_CACHE_HIT === 'true' && testPassed(dir, key, digest);
  if (reused) console.log('Exact successful regression cache hit; no synthetic tests repeated.');
  else {
    fs.rmSync(dir, { recursive: true, force: true });
    const files = fs.readdirSync(path.join(root, 'tests/ci')).filter(name => /^test-.*\.cjs$/.test(name)).sort();
    assert(files.length > 0, 'No tests found');
    runNode(['--test', '--test-concurrency=1', ...files.map(name => 'tests/ci/' + name)]);
    assert.equal(sha(fs.readFileSync(path.join(root, filename))), digest, 'Candidate changed during regressions');
    storePass(dir, key, digest);
  }
  output({ reused });
}
if (require.main === module) {
  switch (process.argv[2]) {
    case 'keys': output(keys()); break;
    case 'prepare': prepare(); break;
    case 'regressions': regressions(); break;
    default: throw Error('Expected keys, prepare, or regressions');
  }
}
module.exports = { keys, fingerprint, sha, verifiedBuild, storeBuild, testPassed, storePass };
