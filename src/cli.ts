#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { demoMatchesExpectation } from './demo.js';
import { renderInspectionHtml, renderInspectionText } from './inspect/reporters.js';
import type { InspectionReport } from './inspect/types.js';
import { executeWorker } from './process.js';
import { renderHtml, renderText } from './reporters.js';
import type { Report } from './types.js';

const usage = `Action Trials — test AI actions against the state they change.

  action-trials inspect [project-directory] [--json] [--report artifacts/inspection.html]
  action-trials demo [--json] [--report artifacts/demo.html]
  action-trials run ./trials.mjs [--json] [--report artifacts/report.html]

Options:
  --timeout-ms <n>  Stop the suite process after n milliseconds (default: 10000).
  --json            Write a versioned JSON report to stdout.
  --report <path>   Save standalone HTML and an adjacent .json report.
  --help            Show this help.

inspect needs no trial file. It discovers tools and checks supported SDK error contracts.
inspect exits 1 for reproduced mismatches, 2 for inspection errors, otherwise 0.
Exit 0 means inspection completed; it does not certify an application.

run exits 0 for passing checks, 1 for assertion failures, 2 for harness errors.
demo exits 0 only when all three broken cases fail and their corrections pass.
Suite modules are trusted local code, not sandboxed. Use disposable fixtures.
`;

async function saveReport(destination: string, html: string, serialized: string): Promise<void> {
  const htmlPath = resolve(destination);
  await mkdir(dirname(htmlPath), { recursive: true });
  await writeFile(htmlPath, html, { mode: 0o600 });
  await writeFile(`${htmlPath.slice(0, -5)}.json`, serialized, { mode: 0o600 });
}

async function main(args: string[]): Promise<number> {
  if (args.length === 0 || args[0] === '--help') {
    process.stdout.write(usage);
    return 0;
  }
  const command = args.shift();
  if (command !== 'run' && command !== 'demo' && command !== 'inspect')
    throw new Error('Expected inspect, run or demo');
  if (args.includes('--help')) {
    process.stdout.write(usage);
    return 0;
  }
  const target =
    command === 'inspect'
      ? args[0] && !args[0].startsWith('--')
        ? args.shift()
        : '.'
      : command === 'run'
        ? args.shift()
        : '--demo';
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
  if (command === 'inspect') {
    const inspection = await executeWorker<InspectionReport>(
      new URL('./inspect/worker.js', import.meta.url),
      [resolve(target)],
      timeoutMs,
      (message) =>
        message && typeof message === 'object' && 'kind' in message && message.kind === 'inspection'
          ? (message as InspectionReport)
          : undefined,
    );
    const serialized = `${JSON.stringify(inspection, null, 2)}\n`;
    if (destination) await saveReport(destination, renderInspectionHtml(inspection), serialized);
    process.stdout.write(json ? serialized : renderInspectionText(inspection));
    return inspection.summary.errors > 0 ? 2 : inspection.summary.reproduced > 0 ? 1 : 0;
  }
  const result = await executeWorker<Report>(
    new URL('./worker.js', import.meta.url),
    [target === '--demo' ? target : resolve(target)],
    timeoutMs,
    (message) =>
      message &&
      typeof message === 'object' &&
      'schemaVersion' in message &&
      message.schemaVersion === 1 &&
      'results' in message &&
      Array.isArray(message.results) &&
      'summary' in message
        ? (message as Report)
        : undefined,
  );
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (destination) await saveReport(destination, renderHtml(result), serialized);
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
