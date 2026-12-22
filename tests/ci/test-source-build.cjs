'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compile } = require('../../tools/build-userscript.cjs');
const { checkPublication, compareVersions } = require('../../tools/check-publication.cjs');
const { validate } = require('./checks.cjs');

const root = path.resolve(__dirname, '../..');

test('source build is deterministic and the candidate passes distribution validation', () => {
  const first = compile(root);
  const second = compile(root);
  assert.deepEqual(second, first);
  assert.equal(validate(first.output), first.version);
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  // Check the candidate without requiring it to have been published yet.
  assert(!first.output.includes('__TC_VERSION__'));
  assert(!first.output.includes('/* @tc:'));
});

function inCopy(fn) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-source-'));
  try {
    fs.cpSync(path.join(root, 'src'), path.join(copy, 'src'), { recursive: true });
    const manifestFile = path.join(copy, 'src', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    fn(copy, manifest, () => fs.writeFileSync(manifestFile, JSON.stringify(manifest)));
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

test('one version setting updates every release surface', () => {
  inCopy((copy, manifest, save) => {
    manifest.version = '999.2.3';
    save();
    const candidate = compile(copy);
    assert.equal(validate(candidate.output), '999.2.3');
  });
});

test('manifest rejects omitted, duplicate, and unsafe source paths', () => {
  inCopy((copy, manifest, save) => {
    const initial = [...manifest.engine];
    manifest.engine.pop(); save();
    assert.throws(() => compile(copy), /Source files must appear exactly once/);
    manifest.engine = [...initial, initial[0]]; save();
    assert.throws(() => compile(copy), /Duplicate source file/);
    manifest.engine = ['runtime/../entry.js', ...initial]; save();
    assert.throws(() => compile(copy), /Invalid source path/);
  });
});

test('builder rejects invalid JavaScript and unresolved template markers', () => {
  inCopy((copy, manifest) => {
    const file = path.join(copy, 'src', manifest.engine[0]);
    const original = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, original + '\nfunction {\n');
    assert.throws(() => compile(copy), SyntaxError);
    fs.writeFileSync(file, original + '\n/* @tc:unexpected */\n');
    assert.throws(() => compile(copy), /Unexpected unresolved source marker/);
  });
});

test('publication policy permits newer versions and exact no-ops only', () => {
  const candidate = v => Buffer.from('// ==UserScript==\n// @version ' + v + '\n// ==/UserScript==\n');
  const before = candidate('1.0.4');
  assert.deepEqual(checkPublication(before, before), { version: '1.0.4', changed: false });
  assert.deepEqual(checkPublication(before, candidate('1.1.0')), { version: '1.1.0', changed: true });
  assert.throws(() => checkPublication(before, candidate('1.0.3')), /requires a newer version/);
  assert.throws(() => checkPublication(before, Buffer.concat([before, Buffer.from('// changed\n')])), /requires a newer version/);
  assert.equal(compareVersions('1.10.0', '1.9.99'), 1);
});
