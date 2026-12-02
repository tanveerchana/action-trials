#!/usr/bin/env node
import { fork } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoMatchesExpectation } from './demo.js';
import { renderHtml, renderText } from './reporters.js';
import type { Report } from './types.js';

const usage = `Action Trials — test AI actions against the state they change.

  action-trials demo [--json] [--report artifacts/demo.html]
  action-trials run ./trials.mjs [--json] [--report artifacts/report.html]

Options:
  --timeout-ms <n>  Stop the suite process after n milliseconds (default: 10000).
  --json            Write a versioned JSON report to stdout.
  --report <path>   Save standalone HTML and an adjacent .json report.
  --help            Show this help.

run exits 0 for passing checks, 1 for assertion failures, 2 for harness errors.
demo exits 0 only when all three broken cases fail and their corrections pass.
Suite modules are trusted local code, not sandboxed. Use disposable fixtures.
`;

async function main(args: string[]): Promise<number> {
  if (args.length === 0 || args[0] === '--help') {
    process.stdout.write(usage);
    return 0;
  }
  const command = args.shift();
  if (command !== 'run' && command !== 'demo') throw new Error('Expected run or demo');
  const target = command === 'run' ? args.shift() : '--demo';
  if (!target || (target.startsWith('--') && target !== '--demo'))
    throw new Error('Expected a suite path');
  let timeoutMs = 10000;
  let json = false;
  let destination: string | undefined;
  while (args.length) {
    const arg = args.shift();
    if (arg === '--json') json = true;
    else if (arg === '--report') {
      destination = args.shift();
      if (!destination || destination.startsWith('--') || !destination.endsWith('.html'))
        throw new Error('--report needs an .html path');
    } else if (arg === '--timeout-ms') {
      const raw = args.shift() ?? '';
      timeoutMs = /^\d+$/.test(raw) ? Number(raw) : 0;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000)
        throw new Error('Timeout must be between 1 and 600000 milliseconds');
    } else throw new Error('Unknown option');
  }
  const result = await new Promise<Report>((fulfill, reject) => {
    const child = fork(
      fileURLToPath(new URL('./worker.js', import.meta.url)),
      [target === '--demo' ? target : resolve(target)],
      { silent: true },
    );
    let report: Report | undefined;
    let outputBytes = 0;
    let failed = false;
    const stop = (message: string) => {
      failed = true;
      child.kill('SIGKILL');
      reject(new Error(message));
    };
    const timer = setTimeout(
      () => stop('Suite exceeded its deadline; no passing report was produced'),
      timeoutMs,
    );
    const interrupt = () => stop('Suite interrupted; no passing report was produced');
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    for (const stream of [child.stdout, child.stderr])
      stream?.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > 1024 * 1024) stop('Suite output exceeded 1 MiB');
      });
    child.on('message', (message: unknown) => {
      if (
        message &&
        typeof message === 'object' &&
        'schemaVersion' in message &&
        message.schemaVersion === 1 &&
        'results' in message &&
        Array.isArray(message.results) &&
        'summary' in message
      )
        report = message as Report;
    });
    child.on('error', () => stop('Could not start suite process'));
    child.on('close', (code) => {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
      if (failed) return;
      if (code !== 0 || !report)
        reject(
          new Error(
            'Suite could not complete. Check the module, dependencies and scenario definitions.',
          ),
        );
      else fulfill(report);
    });
  });
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (destination) {
    const htmlPath = resolve(destination);
    await mkdir(dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, renderHtml(result), { mode: 0o600 });
    await writeFile(`${htmlPath.slice(0, -5)}.json`, serialized, { mode: 0o600 });
  }
  process.stdout.write(json ? serialized : renderText(result));
  if (command === 'demo') return demoMatchesExpectation(result) ? 0 : 2;
  return result.summary.error > 0 ? 2 : result.summary.fail > 0 ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // Do not echo an arbitrary module's stack, output, or exception text.
  const message = error instanceof Error ? error.message : 'Execution failed';
  process.stderr.write(`action-trials: ${message}\n`);
  process.exitCode = 2;
}
