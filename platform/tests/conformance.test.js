// The shared conformance cases (docs/spec/conformance/cases.json): the server's validator must report exactly the
// paths the contract names. tests/unit/test_conformance.py runs the same file against the Python checker, so the
// two cannot drift apart.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validatePackage } from '../server/insightforge-package.js';

const { base, cases } = JSON.parse(await readFile(
  new URL('../../docs/spec/conformance/cases.json', import.meta.url), 'utf8'));

function apply(document, operations) {
  const result = structuredClone(document);
  for (const operation of operations) {
    const keys = operation.path.replace(/^\//, '').split('/');
    const last = keys.pop();
    let target = result;
    for (const key of keys) target = target[Array.isArray(target) ? Number(key) : key];
    if (operation.op === 'remove') {
      if (Array.isArray(target)) target.splice(Number(last), 1);
      else delete target[last];
      continue;
    }
    const value = 'repeat' in operation ? operation.repeat[0].repeat(operation.repeat[1]) : operation.value;
    target[Array.isArray(target) ? Number(last) : last] = value;
  }
  return result;
}

for (const { name, patch, expect } of cases) {
  test('package contract: ' + name, () => {
    const { lesson, quiz } = apply(base, patch);
    const body = { lesson_id: 'conformance', package: lesson, ...(quiz === undefined ? {} : { quiz }) };
    let paths = [];
    try {
      validatePackage(body, 0);
    } catch (error) {
      if (!Array.isArray(error.body?.problems)) throw error;
      paths = [...new Set(error.body.problems.map((problem) => problem.path))];
    }
    assert.deepEqual(paths.sort(), [...expect].sort());
  });
}
