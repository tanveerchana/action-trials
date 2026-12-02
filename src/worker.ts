import { pathToFileURL } from 'node:url';
import { demo } from './demo.js';
import { report, runScenario } from './runner.js';
import type { Scenario, TrialResult } from './types.js';

try {
  const target = process.argv[2];
  if (!target) throw new Error('Missing target');
  if (target === '--demo') process.send?.(await demo());
  else {
    const module = await import(pathToFileURL(target).href);
    const suite: unknown = module.default;
    if (!Array.isArray(suite) || suite.length === 0)
      throw new Error('Expected a nonempty default array');
    const results: TrialResult[] = [];
    for (const definition of suite)
      results.push(await runScenario(definition as Scenario<unknown>));
    process.send?.(report('Action trials', results));
  }
  process.disconnect?.();
} catch {
  process.send?.({
    error:
      'Suite could not be loaded or executed. Export a nonempty default array of scenarios from an ESM module.',
  });
  process.disconnect?.();
  process.exitCode = 2;
}
