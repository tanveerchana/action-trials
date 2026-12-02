import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { probeHandler } from './probe.js';
import { inspectSource } from './source.js';
import type { InspectionReport } from './types.js';

const exec = promisify(execFile);
const excluded = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'test',
  'tests',
  '__tests__',
  '__fixtures__',
  'fixtures',
  'examples',
]);
function supported(file: string): boolean {
  const parts = file.split(/[\\/]/);
  return (
    !parts.some((p) => excluded.has(p)) &&
    /\.[cm]?[jt]sx?$/.test(file) &&
    !/\.d\.[cm]?ts$|\.(test|spec)\.[cm]?[jt]sx?$/.test(file)
  );
}

async function filesIn(root: string): Promise<{ files: string[]; incomplete: boolean }> {
  try {
    // Disable executable fsmonitor hooks. The command reads the file index only.
    const { stdout } = await exec(
      'git',
      [
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        '.',
      ],
      {
        cwd: root,
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const files = [...new Set(stdout.split('\0').filter((f) => f && supported(f)))].sort();
    return { files: files.slice(0, 3000), incomplete: files.length > 3000 };
  } catch {
    const files: string[] = [];
    let visited = 0;
    let incomplete = false;
    async function visit(directory: string): Promise<void> {
      for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (++visited > 20000 || files.length >= 3000) {
          incomplete = true;
          return;
        }
        if (entry.isSymbolicLink() || excluded.has(entry.name)) continue;
        const full = join(directory, entry.name);
        if (entry.isDirectory()) await visit(full);
        else if (entry.isFile() && supported(relative(root, full)))
          files.push(relative(root, full));
      }
    }
    await visit(root);
    return { files, incomplete };
  }
}

export async function inspectProject(directory: string): Promise<InspectionReport> {
  const root = await realpath(resolve(directory));
  if (!(await lstat(root)).isDirectory()) throw new TypeError('Expected a project directory');
  const report: InspectionReport = {
    kind: 'inspection',
    schemaVersion: 1,
    files: 0,
    tools: [],
    requests: [],
    findings: [],
    gaps: [],
    errors: [],
    summary: { reproduced: 0, sourceOnly: 0, gaps: 0, errors: 0 },
  };
  const listing = await filesIn(root);
  if (listing.incomplete)
    report.errors.push({
      file: '.',
      message: 'File discovery reached its limit; inspection is incomplete.',
    });
  let bytes = 0;
  for (const file of listing.files) {
    const full = resolve(root, file);
    const inside = relative(root, full);
    if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) continue;
    const label = inside.split(sep).join('/');
    try {
      if ((await realpath(full)) !== full) {
        report.gaps.push({
          file: label,
          line: 1,
          column: 1,
          reason: 'Symbolic links are excluded from inspection.',
        });
        continue;
      }
      const stat = await lstat(full);
      if (!stat.isFile()) continue;
      if (stat.size > 512 * 1024) {
        report.errors.push({
          file: label,
          message: 'Source file exceeds 512 KiB; inspection is incomplete.',
        });
        continue;
      }
      bytes += stat.size;
      if (bytes > 20 * 1024 * 1024) {
        report.errors.push({ file: '.', message: 'Source exceeds the 20 MiB inspection budget.' });
        break;
      }
      const source = await readFile(full, 'utf8');
      const found = inspectSource(source, label);
      report.files++;
      report.tools.push(...found.tools);
      report.requests.push(...found.requests);
      report.gaps.push(...found.gaps);
      for (const candidate of found.candidates) {
        const finding = candidate.finding;
        if (candidate.pureHandler) {
          const probe = await probeHandler(full, candidate.pureHandler);
          if (probe.version) finding.sdkVersion = probe.version;
          if (probe.status === 'reproduced') {
            finding.verification = 'sdk-reproduced';
            finding.message =
              'The isolated constant-return handler produced a successful tool-result through this project’s installed SDK despite returning isError: true.';
          } else {
            report.gaps.push({
              file: label,
              line: finding.line,
              column: finding.column,
              reason:
                probe.status === 'unsupported'
                  ? 'SDK probe supports installed ai 7.x only.'
                  : probe.status === 'unavailable'
                    ? 'The project’s ai SDK or test model is not installed; source analysis is still available.'
                    : 'The isolated handler did not reproduce the SDK mismatch; review this return path in context.',
            });
          }
        }
        report.findings.push(finding);
      }
    } catch {
      report.errors.push({
        file: label,
        message: 'Source could not be read, parsed, or verified; inspection is incomplete.',
      });
    }
  }
  if (report.tools.length === 0)
    report.gaps.push({
      file: '.',
      line: 1,
      column: 1,
      reason:
        'No supported AI SDK tool() definitions were discovered. Object-only tools, re-exports, CommonJS require, and dynamic factories are outside current discovery coverage.',
    });
  report.summary = {
    reproduced: report.findings.filter((f) => f.verification === 'sdk-reproduced').length,
    sourceOnly: report.findings.filter((f) => f.verification === 'source-only').length,
    gaps: report.gaps.length,
    errors: report.errors.length,
  };
  return report;
}
