'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assemble, compile } = require('../../tools/build-userscript.cjs');
const { compact } = require('../../tools/minify-userscript.cjs');
const { parse, structure } = require('./parse.cjs');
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

test('compact distribution preserves every raw executable token, syntax node and metadata line', () => {
  const readable = assemble(root).output;
  const { output, bytes, readableBytes } = compile(root);
  const before = parse(readable), after = parse(output);
  assert.deepEqual(after.tokens.map(t => output.slice(t.start, t.end)),
    before.tokens.map(t => readable.slice(t.start, t.end)));
  assert.equal(structure(after.ast), structure(before.ast));
  assert.equal(output.slice(0, after.tokens[0].start), readable.slice(0, before.tokens[0].start));
  assert.equal(bytes, Buffer.byteLength(output));
  assert.equal(readableBytes, Buffer.byteLength(readable));
  assert(bytes < readableBytes, 'Production build should be smaller than the readable assembly');
});

test('compact builder safely handles line-sensitive JavaScript and preserves legal notices', () => {
  const source = [
    '// ==UserScript==',
    '// @version 1.1.1',
    '// ==/UserScript==',
    '(function() {',
    "  'use strict';",
    '  function install() {',
    '    /*! retained legal notice */',
    '    const escaped = "\\x61";',
    '    // development-only note',
    '    return',
    '    { value: escaped };',
    '  }',
    '  const noOp = + +1;',
    '})();',
    ''
  ].join('\n');
  const result = compact(source);
  const before = parse(source), after = parse(result);
  assert.equal(structure(after.ast), structure(before.ast));
  assert.deepEqual(after.tokens.map(t => result.slice(t.start, t.end)),
    before.tokens.map(t => source.slice(t.start, t.end)));
  assert(result.includes('/*! retained legal notice */'));
  assert(result.includes('"\\x61"'));
  assert(!result.includes('development-only note'));
  assert(!result.includes('  function install'));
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
