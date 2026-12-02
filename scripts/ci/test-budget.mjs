import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const { scripts } = JSON.parse(read('package.json'));
const shards = JSON.parse(read('scripts/ci/shards.json'));
const budget = JSON.parse(read('test-budget.json'));

// Verify runs the test scripts reachable from verify:app and each command in
// the browser matrix. A Node test (including a subtest) counts individually.
// Standalone journey scripts count once per invocation, including viewport
// variants that were scheduled as separate commands.
function countNodeTests(path) {
  const tree = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let count = 0;
  function visit(node) {
    if (ts.isCallExpression(node) && /^(test|t\.test)(\.(skip|todo|only))?$/.test(node.expression.getText(tree))) {
      count++;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.ok(count > 0, `No Node tests found in ${path}`);
  return count;
}

function countScript(name) {
  assert.ok(scripts[name], `Missing package script ${name}`);
  let count = 0;
  for (const command of scripts[name].split('&&')) {
    const node = command.match(/\bnode\s+(--test\s+)?([^"]+)/);
    const script = command.match(/\bpnpm run (test:[\w:-]+)/);
    if (node?.[1]) {
      const paths = node[2].trim().split(/\s+/).filter(arg => !arg.startsWith('--'));
      assert.ok(paths.length && paths.every(path => path.startsWith('tests/')), `Unknown Node test command: ${command}`);
      count += paths.reduce((total, path) => total + countNodeTests(path), 0);
    } else if (node) {
      assert.match(node[2].trim(), /^tests\/\S+\.mjs(?:\s|$)/);
      count++;
    } else if (script) {
      count += countScript(script[1]);
    }
  }
  assert.ok(count > 0, `No tests found in ${name}`);
  return count;
}

const workflow = read('.github/workflows/verify.yml');
const matrix = Array.from(workflow.matchAll(/^\s*- group: (\d+)$/gm), ([, group]) => group);
assert.deepEqual(matrix, Object.keys(shards), 'Verify matrix must match scripts/ci/shards.json');
const rer = countScript('verify:app');
const browser = Object.values(shards).reduce((total, commands) => total + commands.length, 0);
const count = rer + browser;
console.log(`Purse test budget: ${count}/${budget.cap} (${rer} RER, ${browser} browser shard commands)`);
assert.equal(budget.count, count, 'Update test-budget.json to the current Verify count');
assert.ok(Number.isInteger(budget.cap) && budget.cap <= 200, 'The Purse test cap is at most 200');
assert.ok(count <= budget.cap, 'Purse exceeds its test cap');
