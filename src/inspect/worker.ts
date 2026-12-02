import { inspectProject } from './project.js';

try {
  const target = process.argv[2];
  if (!target) throw new Error('Missing project directory');
  process.send?.(await inspectProject(target));
  process.disconnect?.();
} catch {
  process.disconnect?.();
  process.exitCode = 2;
}
