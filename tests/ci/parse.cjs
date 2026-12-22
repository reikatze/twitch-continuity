// Development-only source formatter. No dependency is added to the userscript.
// The token stream and full parsed structure must remain identical.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { Module } = require('node:module');
const acornModule = new Module('acorn');
acornModule._compile(process.binding('natives')['internal/deps/acorn/acorn/dist/acorn'], 'acorn.js');
const acorn = acornModule.exports;

function parse(source) {
  const tokens = [], comments = [];
  const ast = acorn.parse(source, { ecmaVersion: 'latest', onToken: tokens, onComment: comments });
  return { ast, tokens: tokens.filter(t => t.type.label !== 'eof'), comments };
}
function structure(ast) {
  return JSON.stringify(ast, (key, value) => ['start', 'end', 'loc', 'range'].includes(key) ? undefined : typeof value === 'bigint' ? String(value) : value);
}
module.exports={parse,structure};
