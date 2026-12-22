'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const scopeScript = path.resolve(__dirname, '../../.github/scripts/validation-scope.sh');

function fixture(t, change) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-ci-scope-'));
  t.after(() => fs.rmSync(repo, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  function put(name, content) {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content);
  }
  git('init', '--initial-branch=main', '-q');
  git('config', 'user.name', 'Continuity CI fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  put('README.md', 'Initial documentation\n');
  put('src/runtime.js', 'const initial = true;\n');
  git('add', '-A');
  git('commit', '-qm', 'Base');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'topic');
  change({put, git});
  git('add', '-A');
  git('commit', '-qm', 'Topic', '--allow-empty');
  git('checkout', '-q', 'main');
  git('merge', '--no-ff', '--no-edit', '-q', 'topic');
  return {repo, base, git};
}

function scope(repo, base, event = 'pull_request') {
  return execFileSync('bash', [scopeScript], {
    cwd: repo,
    env: {...process.env, TC_EVENT_NAME: event, TC_PR_BASE_SHA: base},
    encoding: 'utf8'
  }).trim();
}

test('documentation-only PRs skip runtime tests and manual or push runs do not', t => {
  const {repo, base} = fixture(t, ({put}) => {
    put('README.md', 'Updated documentation\n');
    put('SOURCE-DEVELOPMENT.md', 'Development guide\n');
    put('docs/nested/guide.md', 'Nested documentation\n');
  });
  assert.equal(scope(repo, base), 'false');
  assert.equal(scope(repo, base, 'workflow_dispatch'), 'true');
  assert.equal(scope(repo, base, 'push'), 'true');
});

test('source, workflow, composite action and non-documentation changes run every test', async t => {
  for (const file of ['src/runtime.js', '.github/workflows/ci.yml', '.github/actions/setup-node/action.yml', 'docs/example.js', 'twitch-continuity.user.js']) {
    await t.test(file, sub => {
      const {repo, base} = fixture(sub, ({put}) => {
        put('README.md', 'Updated documentation\n');
        put(file, 'Changed\n');
      });
      assert.equal(scope(repo, base), 'true');
    });
  }
});

test('source-to-document renames cannot cause the source deletion to be skipped', t => {
  const {repo, base} = fixture(t, ({git, put}) => {
    put('docs/placeholder.md', 'Documentation\n');
    git('mv', 'src/runtime.js', 'docs/renamed.md');
  });
  assert.equal(scope(repo, base), 'true');
});

test('uncertain, invalid or empty comparisons fail open to full validation', t => {
  const {repo, base, git} = fixture(t, () => {});
  assert.equal(scope(repo, base), 'true');
  assert.equal(scope(repo, 'invalid'), 'true');
  assert.equal(scope(repo, git('rev-parse', 'HEAD')), 'true');
  assert.equal(scope(repo, '0'.repeat(40)), 'true');
});

test('the configured depth-two checkout can classify a merge, while missing history runs all tests', t => {
  const {repo, base} = fixture(t, ({put}) => put('README.md', 'Changed\n'));
  for (const [depth, expected] of [[1, 'true'], [2, 'false']]) {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-ci-shallow-'));
    t.after(() => fs.rmSync(clone, {recursive: true, force: true}));
    execFileSync('git', ['clone', '--quiet', '--depth=' + depth, 'file://' + repo, clone]);
    assert.equal(scope(clone, base), expected);
  }
});

test('unusual filename delimiters cannot hide a source change', t => {
  const {repo, base} = fixture(t, ({put}) => {
    put('README.md', 'Changed\n');
    put('docs/guide.md\nsource.js', 'Not a documentation file\n');
  });
  assert.equal(scope(repo, base), 'true');
});
