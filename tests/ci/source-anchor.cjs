// Extract the actual source under test without depending on its whitespace.
// Literal text and punctuation are retained; only inter-token spacing may vary.
function findAnchor(source, anchor, from = 0) {
  const exact = String(source).indexOf(anchor, from);
  if (exact >= 0) return exact;
  const tokens = anchor.match(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[\w$]+|[^\s]/g) || [];
  const escape = s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const pattern = new RegExp((anchor.startsWith('\n') ? '\\n[ \\t]*' : '') + tokens.map(escape).join('\\s*'), 'g');
  pattern.lastIndex = from;
  const match = pattern.exec(source);
  if (!match) throw Error('Source anchor not found: '+anchor);
  return match.index;
}
module.exports = { findAnchor };
