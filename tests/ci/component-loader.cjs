'use strict';

// Test-only access to source declarations and runtime fragments. No production
// exports, generated-script slicing, browser initialization, or dependencies.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {parse} = require('./parse.cjs');
const root = path.resolve(__dirname, '../../src');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const allowed = new Set(['entry.js', ...manifest.engine, ...manifest.page]);
const sources = new Map();
const declarations = new Map();
const identifier = /^[A-Za-z_$][\w$]*$/;

function readSource(file) {
  assert(allowed.has(file), 'Unknown source component: ' + file);
  if (!sources.has(file)) sources.set(file, fs.readFileSync(path.join(root, file), 'utf8').replaceAll('__TC_VERSION__', manifest.version));
  return sources.get(file);
}

function declarationSource(file, names) {
  assert(names.length && names.every(name => identifier.test(name)), 'Expected declaration names');
  const source = readSource(file);
  if (!declarations.has(file)) {
    let body = parse(source).ast.body;
    if (file === 'entry.js') {
      const wrapper = body.find(node => node.type === 'ExpressionStatement' &&
        node.expression.type === 'CallExpression' && node.expression.callee.type === 'FunctionExpression');
      assert(wrapper, 'Missing entry wrapper');
      body = wrapper.expression.callee.body.body;
    }
    const index = new Map();
    for (const node of body) {
      const ids = node.type === 'FunctionDeclaration' ? [node.id] :
        node.type === 'VariableDeclaration' ? node.declarations.map(item => item.id) : [];
      for (const id of ids) if (id?.type === 'Identifier') {
        assert(!index.has(id.name), 'Duplicate declaration: ' + id.name);
        index.set(id.name, node);
      }
    }
    declarations.set(file, index);
  }
  const index = declarations.get(file);
  const nodes = names.map(name => {
    assert(index.has(name), 'Missing declaration ' + name + ' in ' + file);
    return index.get(name);
  });
  return [...new Set(nodes)].sort((a,b) => a.start - b.start).map(node => source.slice(node.start,node.end)).join('\n');
}

function evaluate(parts, expose, globals) {
  assert(expose.length && expose.every(name => identifier.test(name)), 'Expected export names');
  const context = vm.createContext({...globals});
  for (const {file, source} of parts) {
    new vm.Script("'use strict';\n" + source, {filename: file}).runInContext(context);
  }
  return new vm.Script('({' + expose.join(',') + '})').runInContext(context);
}

function loadComponents(components, expose, globals = {}) {
  return evaluate(components.map(({file, names}) => ({file, source: declarationSource(file, names)})), expose, globals);
}

function loadDeclarations(file, names, globals = {}) {
  return loadComponents([{file, names}], names, globals);
}

function loadRuntimeComponents(files, expose, globals = {}) {
  assert(files.length && new Set(files).size === files.length && files.every(file => manifest.engine.includes(file)), 'Expected distinct runtime component paths');
  return evaluate(manifest.engine.filter(file => files.includes(file)).map(file => ({file, source: readSource(file)})), expose, globals);
}

module.exports = {declarationSource, loadDeclarations, loadComponents, loadRuntimeComponents};
