'use strict';

// Publication is permitted only for a newer version, or identical bytes.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const filename = 'twitch-continuity.user.js';

function versionOf(bytes) {
  const header = bytes.toString('utf8').match(/^\/\/ ==UserScript==\r?\n([\s\S]*?)^\/\/ ==\/UserScript==\s*$/m);
  assert(header, 'Missing userscript metadata');
  const versions = [...header[1].matchAll(/^\/\/\s+@version\s+((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\s*$/gm)];
  assert.equal(versions.length, 1, 'Expected one numeric release version');
  return versions[0][1];
}

function compareVersions(left, right) {
  const a = left.split('.').map(BigInt), b = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function checkPublication(previous, candidate) {
  const before = versionOf(previous), after = versionOf(candidate);
  if (previous.equals(candidate)) return { version: after, changed: false };
  assert(compareVersions(after, before) > 0,
    'Changed userscript requires a newer version (published ' + before + ', candidate ' + after + ')');
  return { version: after, changed: true };
}

if (require.main === module) {
  const cwd = path.resolve(__dirname, '..');
  const previous = execFileSync('git', ['show', 'HEAD:' + filename], { cwd, maxBuffer: 4 * 1024 * 1024 });
  const candidate = fs.readFileSync(path.join(cwd, filename));
  const result = checkPublication(previous, candidate);
  console.log(result.changed ? 'Ready to publish v' + result.version : 'Already published v' + result.version);
}
module.exports = { checkPublication, versionOf, compareVersions };
