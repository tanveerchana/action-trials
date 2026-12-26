import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderHtml } from '../dist/index.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
async function fixture(source, task) {
  const dir = await mkdtemp(join(tmpdir(), 'action-trials-cli-'));
  try {
    const path = join(dir, 'suite.mjs');
    await writeFile(path, source);
    await task(path, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const core = new URL('../dist/index.js', import.meta.url).href;

test('demo verifies every broken and corrected case using real SQLite', async () => {
  const result = await run(['demo', '--json']);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.summary, { pass: 3, fail: 3, error: 0 });
  assert.deepEqual(
    report.results.map((r) => r.status),
    ['fail', 'fail', 'fail', 'pass', 'pass', 'pass'],
  );
  assert.equal(report.results[0].checks[0].actual, 2);
  const html = renderHtml(report);
  assert.ok(html.includes('<!doctype html>'));
  assert.ok(!html.includes('<script'));
});

for (const expected of [1, 2])
  test(`CLI suite exits ${expected === 1 ? '0 for a pass' : '1 for a failure'}`, async () => {
    await fixture(
      `import { scenario, check } from ${JSON.stringify(core)};
export default [scenario({name:'example', setup:()=>1, run(){}, checks:[check('value',({fixture})=>fixture,${expected})]})];`,
      async (path, dir) => {
        const result = await run(['run', path, '--report', join(dir, 'report.html'), '--json']);
        assert.equal(result.code, expected === 1 ? 0 : 1, result.stderr);
        assert.equal(JSON.parse(result.stdout).results[0].status, expected === 1 ? 'pass' : 'fail');
        assert.ok((await readFile(join(dir, 'report.html'), 'utf8')).includes('example'));
        assert.equal(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')).schemaVersion, 1);
      },
    );
  });

test('an import failure cannot pass or leak a module exception', async () => {
  await fixture(`throw new Error('synthetic-secret');`, async (path) => {
    const result = await run(['run', path]);
    assert.equal(result.code, 2);
    assert.ok(!result.stderr.includes('synthetic-secret'));
  });
});

test('a hanging suite process is terminated without a passing report', async () => {
  await fixture('await new Promise(() => { setInterval(() => {}, 1000); });', async (path) => {
    const result = await run(['run', path, '--timeout-ms', '300']);
    assert.equal(result.code, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /deadline/);
  });
});

test('help works for each command without running it', async () => {
  for (const args of [
    ['--help'],
    ['inspect', '--help'],
    ['demo', '--help'],
    ['run', '--help'],
    ['run', 'missing.mjs', '--help'],
  ]) {
    const result = await run(args);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /action-trials inspect/);
    assert.doesNotMatch(result.stderr, /^action-trials:/m);
  }
});

test('CLI refuses invalid options and empty suites', async () => {
  for (const args of [
    ['demo', '--timeout-ms', 'NaN'],
    ['demo', '--report', 'x.json'],
    ['run'],
    ['demo', '--typo'],
    ['unknown', '--help'],
  ]) {
    assert.equal((await run(args)).code, 2);
  }
  await fixture('export default [];', async (path) =>
    assert.equal((await run(['run', path])).code, 2),
  );
});

test('HTML escapes hostile evidence and names', () => {
  const evil = '<script>alert("x")</script>';
  const html = renderHtml({
    schemaVersion: 1,
    name: evil,
    runtime: { node: 'x', platform: 'x' },
    summary: { pass: 0, fail: 1, error: 0 },
    results: [
      {
        name: evil,
        status: 'fail',
        checks: [{ name: evil, pass: false, actual: evil }],
        faults: [],
        trace: [],
        errors: [],
      },
    ],
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});
