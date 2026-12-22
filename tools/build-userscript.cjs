'use strict';

// Ordered source assembly preserves the two original function scopes and
// keeps worker serialization, source literals, and initialization order intact.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { compact } = require('./minify-userscript.cjs');

const projectRoot = path.resolve(__dirname, '..');
const filename = 'twitch-continuity.user.js';
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const versionToken = '__TC_VERSION__';

function readText(file) {
  const bytes = fs.readFileSync(file);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  assert(!text.startsWith('\uFEFF'), 'Unexpected BOM: ' + file);
  return text.replace(/\r\n/g, '\n');
}

function sourceFiles(dir, prefix = '') {
  const paths = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    assert(!entry.isSymbolicLink(), 'Unexpected symbolic link: ' + relative);
    if (entry.isDirectory()) paths.push(...sourceFiles(path.join(dir, entry.name), relative + '/'));
    else if (entry.name.endsWith('.js')) paths.push(relative);
  }
  return paths.sort();
}

function replaceOnce(text, marker, content) {
  assert.equal(text.split(marker).length, 2, 'Expected exactly one marker: ' + marker);
  return text.replace(marker, () => content);
}

function assemble(root = projectRoot) {
  const src = path.join(root, 'src');
  const manifest = JSON.parse(readText(path.join(src, 'manifest.json')));
  const { version, engine, page } = manifest;
  assert(typeof version === 'string' && versionPattern.test(version), 'Expected numeric X.Y.Z version');
  for (const [list, directory] of [[engine, 'runtime'], [page, 'page']]) {
    assert(Array.isArray(list) && list.length, 'Missing ' + directory + ' source order');
    for (const item of list) {
      assert(typeof item === 'string' && new RegExp('^' + directory + '/[a-z][a-z0-9-]*\\.js$').test(item),
        'Invalid source path: ' + item);
    }
  }

  const files = ['metadata.js', 'entry.js', 'runtime/install.js', ...engine, ...page];
  assert.equal(new Set(files).size, files.length, 'Duplicate source file');
  assert.deepEqual([...files].sort(), sourceFiles(src), 'Source files must appear exactly once in the manifest or templates');

  const read = relative => {
    const text = readText(path.join(src, relative));
    assert(text.endsWith('\n'), 'Source file must end with a newline: ' + relative);
    new vm.Script(text, { filename: relative }); // Syntax only, never execute fragments.
    return text;
  };

  const metadata = read('metadata.js');
  const runtime = replaceOnce(read('runtime/install.js'), '/* @tc:engine */\n', engine.map(read).join(''));
  let output = read('entry.js');
  output = replaceOnce(output, '/* @tc:metadata */\n', metadata);
  output = replaceOnce(output, '/* @tc:runtime */\n', runtime);
  output = replaceOnce(output, '/* @tc:page */', page.map(read).join('').slice(0, -1));
  assert(!output.includes('/* @tc:'), 'Unexpected unresolved source marker');
  assert.equal(output.split(versionToken).length - 1, 4, 'Expected four release version markers');
  output = output.replaceAll(versionToken, version);

  assert(output.startsWith('// ==UserScript==\n'), 'Missing leading metadata');
  assert(output.includes('// @version         ' + version + '\n'), 'Version metadata not synchronized');
  new vm.Script(output, { filename }); // Validate the final lexical scopes.
  return { output, version };
}

function compile(root = projectRoot) {
  const { output: readable, version } = assemble(root);
  const output = compact(readable);
  new vm.Script(output, { filename });
  const bytes = Buffer.byteLength(output);
  const readableBytes = Buffer.byteLength(readable);
  assert(bytes <= readableBytes, 'Compact output exceeds readable source size');
  return { output, version, bytes, readableBytes,
    sha256: crypto.createHash('sha256').update(output, 'utf8').digest('hex') };
}

function main() {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && ['--check', '--stdout', '--readable'].includes(args[0])),
    'Usage: node tools/build-userscript.cjs [--check|--stdout|--readable]');
  if (args[0] === '--readable') {
    process.stdout.write(assemble().output);
    return;
  }
  const { output, version, sha256, bytes, readableBytes } = compile();
  const destination = path.join(projectRoot, filename);
  if (args[0] === '--stdout') {
    process.stdout.write(output);
    return;
  }
  if (args[0] === '--check') {
    assert(fs.readFileSync(destination).equals(Buffer.from(output)), 'Published userscript differs from the current source build');
  } else {
    const temp = destination + '.build-' + process.pid;
    try {
      fs.writeFileSync(temp, output, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temp, destination);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  console.log('Userscript v' + version + ' · ' + bytes + ' bytes (readable ' + readableBytes + ') · SHA-256 ' + sha256);
}
if (require.main === module) main();
module.exports = { assemble, compile };
