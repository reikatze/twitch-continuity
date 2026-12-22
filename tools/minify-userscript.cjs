'use strict';

// Compact executable text without changing identifiers, raw literal spelling,
// or the syntax tree. This is intentionally not an optimizing compiler:
// the runtime engine is serialized into workers and CI extracts named helpers.
const assert = require('node:assert/strict');
const { parse, structure } = require('../tests/ci/parse.cjs');

const word = /[\w$\u0080-\uffff\\]/;
const lineTerminator = /[\n\r\u2028\u2029]/;
const legalNotice = /(?:^!|@license\b|@preserve\b|copyright\b|SPDX-License-Identifier:)/i;

function compact(source) {
  const { ast, tokens, comments } = parse(source);
  assert(tokens.length > 0, 'Cannot compact empty executable source');
  const root = ast.body[0]?.expression?.callee?.body;
  assert(root?.type === 'BlockStatement', 'Missing userscript private scope');
  const engine = root.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'install');
  assert(engine, 'Missing serializable runtime engine');

  // Preserve the small number of source boundaries used by existing
  // extraction fixtures. The engine itself is compacted without indentation.
  const boundaries = new Set(root.body.map(n => n.start));
  boundaries.add(engine.body.end - 1);
  const raw = token => source.slice(token.start, token.end);
  const originalTokens = tokens.map(raw);
  const originalTree = structure(ast);
  const leading = source.slice(0, tokens[0].start); // Metadata and attribution.
  assert(leading.startsWith('// ==UserScript==\n') && leading.includes('// ==/UserScript=='),
    'Missing userscript metadata prefix');

  // Keep legal notices anywhere in the executable body as well.
  const notices = comments.filter(c => c.start >= tokens[0].start && legalNotice.test(c.value));

  function generate(preserveLines, preserveGaps = false) {
    let out = leading;
    let prev = null;
    let noticeIndex = 0;
    for (const t of tokens) {
      if (prev) {
        const gap = source.slice(prev.end, t.start);
        let hadNotice = false;
        while (noticeIndex < notices.length && notices[noticeIndex].end <= t.start) {
          const notice = notices[noticeIndex++];
          if (notice.start < prev.end) continue;
          out += '\n' + source.slice(notice.start, notice.end) + '\n';
          hadNotice = true;
        }
        if (!hadNotice) {
          if (boundaries.has(t.start) || (preserveLines && lineTerminator.test(gap))) {
            out += '\n';
          } else if (gap) {
            const a = raw(prev), b = raw(t);
            if (a && b) {
              const x = a.at(-1), y = b[0];
              const needsSpace = (word.test(x) && word.test(y)) ||
                (prev.type.label === 'regexp' && word.test(y)) ||
                (prev.type.label === 'num' && y === '.') ||
                (x === '+' && y === '+') || (x === '-' && y === '-') ||
                (x === '/' && (y === '/' || y === '*')) ||
                (x === '?' && y === '.') || (x === '<' && y === '!');
              if (needsSpace || preserveGaps) out += ' ';
            } else if (preserveGaps) out += ' ';
          }
        }
      }
      out += raw(t);
      prev = t;
    }
    while (noticeIndex < notices.length) {
      const notice = notices[noticeIndex++];
      out += '\n' + source.slice(notice.start, notice.end);
    }
    return out + '\n';
  }

  function verify(output) {
    const after = parse(output);
    const actual = after.tokens.map(t => output.slice(t.start, t.end));
    assert.deepEqual(actual, originalTokens, 'Executable token stream changed');
    assert.equal(structure(after.ast), originalTree, 'Executable syntax tree changed');
    assert(output.startsWith(leading), 'Metadata or source credits changed');
    for (const notice of notices) {
      assert(output.includes(source.slice(notice.start, notice.end)), 'Legal notice changed');
    }
    return output;
  }

  // Prefer the smallest candidate. If future code relies on automatic
  // semicolon insertion or another original gap, retain only more whitespace.
  // Never accept a candidate with changed tokens or parsed structure.
  let error;
  for (const mode of [[false, false], [true, false], [true, true]]) {
    try {
      return verify(generate(...mode));
    } catch (err) {
      error = err;
    }
  }
  throw new Error('Unable to produce an equivalent compact userscript', { cause: error });
}

module.exports = { compact };
