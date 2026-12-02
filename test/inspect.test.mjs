import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { inspectProject } from '../dist/inspect/project.js';
import { renderInspectionHtml } from '../dist/inspect/reporters.js';
import { inspectSource } from '../dist/inspect/source.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const prefix = "import { tool, generateText } from 'ai';\n";
const badTool = `${prefix}export const invoice = tool({ execute: async () => ({ isError: true, content: [] }) });`;
async function project(files, task, installed = false) {
  const root = await mkdtemp(join(tmpdir(), 'action-trials-inspection-'));
  try {
    for (const [name, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), source);
    }
    if (installed) await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
    await task(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('discovers renamed SDK imports, immutable aliases, requests, and source locations', () => {
  const found = inspectSource(
    `import { tool as define, generateText as generate } from 'ai';
const handler = async () => ({ isError: true });
const options = { execute: handler };
const alias = define;
export const invoice = alias(options);
generate({ tools: { invoice } });`,
    'src/invoice.ts',
  );
  assert.equal(found.tools[0].name, 'invoice');
  assert.equal(found.tools[0].line, 5);
  assert.equal(found.requests[0].api, 'generateText');
  assert.equal(found.candidates.length, 1);
  assert.ok(found.candidates[0].pureHandler);
});

test('namespace imports and TypeScript satisfies wrappers are supported', () => {
  const found = inspectSource(
    `import * as sdk from 'ai';
const opts = { execute: async (input: unknown) => ({ isError: true }) } satisfies object;
const invoice = sdk.tool(opts);
sdk.streamText({ tools: { invoice } });`,
    'src/invoice.ts',
  );
  assert.equal(found.tools.length, 1);
  assert.equal(found.requests[0].api, 'streamText');
  assert.equal(found.candidates.length, 1);
});

test('shadowed imports, unrelated tool functions, strings, and comments are ignored', () => {
  const found = inspectSource(
    `import { tool } from 'ai';
function shadow(tool) { return tool({ execute: () => ({ isError: true }) }); }
const text = "tool({ execute: () => ({ isError: true }) })";
// tool({ execute: () => ({ isError: true }) });
`,
    'src/file.ts',
  );
  assert.equal(found.tools.length, 0);
});

test('mutable aliases and overwritten isError properties do not become findings', () => {
  for (const source of [
    `${prefix}let define = tool; define = other; define({ execute: () => ({ isError: true }) });`,
    `${prefix}tool({ execute: () => ({ isError: true, isError: false }) });`,
    `${prefix}tool({ execute: () => ({ isError: true, ...dynamic }) });`,
    `${prefix}tool({ execute: () => ({ isError: true, [dynamic]: false }) });`,
  ])
    assert.equal(inspectSource(source, 'src/file.ts').candidates.length, 0);
});

test('returns inside nested functions are not attributed to the tool handler', () => {
  const found = inspectSource(
    `${prefix}tool({ execute: () => {
    const helper = () => { return { isError: true }; }; return { ok: true };
  } });`,
    'src/file.ts',
  );
  assert.equal(found.candidates.length, 0);
});

test('effectful branches are source findings, never automatically executed', () => {
  const found = inspectSource(
    `${prefix}tool({ execute: async () => {
    await fetch('https://invalid.example'); return { isError: true };
  } });`,
    'src/file.ts',
  );
  assert.equal(found.candidates.length, 1);
  assert.equal(found.candidates[0].pureHandler, undefined);
});

test('default arguments, getters, calls, and interpolated strings cannot enter a probe', () => {
  for (const execute of [
    'async (value = dangerous()) => ({ isError: true })',
    'async () => ({ isError: true, get content() { return dangerous(); } })',
    'async () => ({ isError: true, content: dangerous() })',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Deliberately inspect source containing interpolation.
    'async () => ({ isError: true, content: `${dangerous()}` })',
  ]) {
    const found = inspectSource(`${prefix}tool({ execute: ${execute} });`, 'src/file.ts');
    assert.equal(found.candidates.length, 1);
    assert.equal(found.candidates[0].pureHandler, undefined);
  }
});

test('an unresolved imported handler produces a coverage gap', () => {
  const found = inspectSource(
    `${prefix}import { create } from './service'; tool({ execute: create });`,
    'src/file.ts',
  );
  assert.equal(found.tools[0].execute, 'unresolved');
  assert.ok(found.gaps.some((g) => g.reason.includes('could not be resolved')));
});

test('project scan finds source-only evidence without installing dependencies', async () => {
  await project({ 'src/tool.ts': badTool }, async (root) => {
    const result = await inspectProject(root);
    assert.equal(result.tools.length, 1);
    assert.equal(result.summary.reproduced, 0);
    assert.equal(result.summary.sourceOnly, 1);
    assert.ok(result.gaps.some((g) => g.reason.includes('not installed')));
  });
});

test('automatic SDK probe uses the actual isolated typed handler without importing the app', async () => {
  const source = `${prefix}
throw new Error('Application startup must not run');
export const invoice = tool({ async execute(input: unknown) {
  return { isError: true, content: [{ type: 'text', text: 'private-fixture-payload' }] };
} });`;
  await project(
    { 'src/tool.ts': source },
    async (root) => {
      const result = await inspectProject(root);
      assert.equal(result.summary.reproduced, 1, JSON.stringify(result));
      assert.equal(result.findings[0].sdkVersion, '7.0.187');
      assert.ok(!JSON.stringify(result).includes('private-fixture-payload'));
      assert.equal(result.summary.errors, 0);
    },
    true,
  );
});

test('parse failures and oversized files cannot look like complete inspection', async () => {
  await project(
    { 'broken.ts': 'export const = ;', 'large.ts': ' '.repeat(513 * 1024) },
    async (root) => {
      const result = await inspectProject(root);
      assert.equal(result.summary.errors, 2);
      assert.equal(result.files, 0);
    },
  );
});

test('Git ignores, generated files, test fixtures, and symlinks are excluded', async () => {
  await project(
    {
      'src/tool.ts': badTool,
      'ignored.ts': badTool,
      '.gitignore': 'ignored.ts\n',
      'test/fixture.ts': badTool,
      'dist/generated.ts': badTool,
    },
    async (root) => {
      await exec('git', ['init', '-q'], { cwd: root });
      await symlink(join(root, 'src'), join(root, 'linked'), 'junction');
      const result = await inspectProject(root);
      assert.equal(result.tools.length, 1);
      assert.equal(result.tools[0].file, 'src/tool.ts');
    },
  );
});

test('inspect CLI produces HTML and JSON with no trial file or instrumentation', async () => {
  await project(
    { 'src/tool.ts': badTool },
    async (root) => {
      let output;
      try {
        await exec(process.execPath, [
          cli,
          'inspect',
          root,
          '--json',
          '--report',
          join(root, 'report.html'),
        ]);
        assert.fail('Reproduced SDK mismatch must return exit 1');
      } catch (error) {
        assert.equal(error.code, 1, error.stderr);
        output = JSON.parse(error.stdout);
      }
      assert.equal(output.summary.reproduced, 1);
      assert.equal(
        JSON.parse(await readFile(join(root, 'report.json'), 'utf8')).kind,
        'inspection',
      );
      const html = await readFile(join(root, 'report.html'), 'utf8');
      assert.ok(html.includes('SDK mismatch reproduced'));
      assert.ok(!html.includes('<script'));
    },
    true,
  );
});

test('an unsupported project reports a coverage gap instead of a safety pass', async () => {
  await project({ 'app.ts': 'export const value = 1;' }, async (root) => {
    const { stdout } = await exec(process.execPath, [cli, 'inspect', root, '--json']);
    const result = JSON.parse(stdout);
    assert.equal(result.tools.length, 0);
    assert.ok(result.gaps.some((g) => g.reason.includes('No supported')));
  });
});

test('inspection CLI returns exit 2 for incomplete parsing', async () => {
  await project({ 'app.ts': 'const = invalid;' }, async (root) => {
    await assert.rejects(
      exec(process.execPath, [cli, 'inspect', root, '--json']),
      (error) => error.code === 2,
    );
  });
});

test('inspection HTML escapes filenames and tool names', () => {
  const found = inspectSource(badTool, '<script>fixture</script>.ts');
  const html = renderInspectionHtml({
    kind: 'inspection',
    schemaVersion: 1,
    files: 1,
    tools: found.tools,
    requests: found.requests,
    findings: found.candidates.map((c) => c.finding),
    gaps: found.gaps,
    errors: [],
    summary: { reproduced: 0, sourceOnly: 1, gaps: 1, errors: 0 },
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;fixture'));
});

test('changing the discovered handler clears the finding on the next inspection', async () => {
  await project(
    { 'src/tool.ts': badTool },
    async (root) => {
      assert.equal((await inspectProject(root)).summary.reproduced, 1);
      await writeFile(
        join(root, 'src/tool.ts'),
        `${prefix}export const invoice = tool({ execute: async () => { throw new Error('Synthetic failure'); } });`,
      );
      const corrected = await inspectProject(root);
      assert.equal(corrected.findings.length, 0);
      assert.equal(corrected.summary.errors, 0);
    },
    true,
  );
});

test('unsupported SDK versions are reported without importing that dependency', async () => {
  await project(
    {
      'src/tool.ts': badTool,
      'node_modules/ai/package.json': JSON.stringify({
        name: 'ai',
        version: '6.0.0',
        main: 'index.js',
        type: 'module',
      }),
      'node_modules/ai/index.js': "throw new Error('This SDK must not be imported');",
    },
    async (root) => {
      const result = await inspectProject(root);
      assert.equal(result.summary.sourceOnly, 1);
      assert.equal(result.summary.errors, 0);
      assert.ok(result.gaps.some((g) => g.reason.includes('7.x only')));
    },
  );
});
