import { isDeepStrictEqual } from 'node:util';
import type {
  Check,
  CheckContext,
  CheckResult,
  Event,
  Fault,
  Json,
  Report,
  Scenario,
  TrialContext,
  TrialResult,
} from './types.js';

export class InjectedFault extends Error {
  constructor(readonly fault: Fault) {
    super(`Injected ${fault.kind} fault`);
    this.name = 'InjectedFault';
  }
}

function validateName(value: string, label: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new TypeError(`${label} must be a nonempty string of at most 200 characters`);
  }
}

export function scenario<Fixture>(definition: Scenario<Fixture>): Scenario<Fixture> {
  validateName(definition.name, 'Scenario name');
  if (definition.checks.length === 0) throw new TypeError('A scenario needs at least one check');
  const ids = new Set<string>();
  const positions = new Set<string>();
  for (const fault of definition.faults ?? []) {
    validateName(fault.id, 'Fault id');
    validateName(fault.tool, 'Fault tool');
    if (!Number.isSafeInteger(fault.call) || fault.call < 1)
      throw new TypeError('Fault call must be a positive integer');
    if (!['before-call', 'lose-response'].includes(fault.kind))
      throw new TypeError('Unknown fault kind');
    const position = `${fault.tool}\0${fault.call}`;
    if (ids.has(fault.id) || positions.has(position))
      throw new TypeError('Duplicate fault id or call position');
    ids.add(fault.id);
    positions.add(position);
  }
  return definition;
}

function snapshot(value: Json): Json {
  const seen = new Set<object>();
  function validate(item: unknown): void {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || item === null || seen.has(item))
      throw new TypeError('Check evidence must be finite, acyclic JSON');
    if (
      !Array.isArray(item) &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      throw new TypeError('Check evidence must use plain JSON objects');
    seen.add(item);
    for (const entry of Array.isArray(item) ? item : Object.values(item)) validate(entry);
    seen.delete(item);
  }
  validate(value);
  return structuredClone(value);
}

function snapshotCheck(value: CheckResult): CheckResult {
  validateName(value.name, 'Check name');
  if (typeof value.pass !== 'boolean') throw new TypeError('Check pass must be a boolean');
  return {
    name: value.name,
    pass: value.pass,
    ...('actual' in value ? { actual: snapshot(value.actual as Json) } : {}),
    ...('expected' in value ? { expected: snapshot(value.expected as Json) } : {}),
  };
}

/** Explicit state selectors keep reports small. Only return evidence safe to persist. */
export function check<Fixture>(
  name: string,
  read: (context: CheckContext<Fixture>) => Json | Promise<Json>,
  expected: Json,
): Check<Fixture> {
  validateName(name, 'Check name');
  const target = snapshot(expected);
  return {
    name,
    async evaluate(context) {
      const actual = snapshot(await read(context));
      return { name, pass: isDeepStrictEqual(actual, target), actual, expected: snapshot(target) };
    },
  };
}

export function rejectedCallsStayBlocked<Fixture>(): Check<Fixture> {
  return check(
    'Rejected calls do not reach the tool',
    ({ trace }) => {
      const rejected = trace.filter((e) => e.kind === 'approval' && e.approved === false);
      if (rejected.length === 0) return 'No rejected approval was observed';
      return trace.filter((e) => e.kind === 'call' && rejected.some((r) => r.callId === e.callId))
        .length;
    },
    0,
  );
}

export function errorsStayErrors<Fixture>(): Check<Fixture> {
  return check(
    'Tool failures are not reported as success',
    ({ trace }) => {
      const failures = trace.filter((e) => e.kind === 'settled' && e.outcome !== 'returned');
      if (failures.length === 0) return 'No tool failure was exercised';
      if (
        failures.some(
          (f) => trace.filter((e) => e.kind === 'call' && e.callId === f.callId).length !== 1,
        )
      )
        return 'Failed calls need unique toolCallIds';
      const missing = failures.some(
        (f) => !trace.some((e) => e.kind === 'observation' && e.callId === f.callId),
      );
      if (missing) return 'A failed call has no client observation';
      return failures.filter((f) =>
        trace.some(
          (e) => e.kind === 'observation' && e.callId === f.callId && e.outcome === 'success',
        ),
      ).length;
    },
    0,
  );
}

function toolCallId(options: unknown): string | undefined {
  if (
    options &&
    typeof options === 'object' &&
    'toolCallId' in options &&
    typeof options.toolCallId === 'string'
  ) {
    validateName(options.toolCallId, 'Tool call id');
    return options.toolCallId;
  }
  return undefined;
}

function contextFor(faults: Array<Fault & { applied: number }>): TrialContext {
  const events: Event[] = [];
  const counts = new Map<string, number>();
  const add = (event: Omit<Event, 'seq'>) => events.push({ seq: events.length + 1, ...event });
  return {
    get trace() {
      return structuredClone(events);
    },
    approval(callId, approved) {
      validateName(callId, 'Tool call id');
      if (typeof approved !== 'boolean') throw new TypeError('Approval must be a boolean');
      add({ kind: 'approval', callId, approved });
    },
    observe(callId, outcome) {
      validateName(callId, 'Tool call id');
      if (outcome !== 'success' && outcome !== 'error')
        throw new TypeError('Observation must be success or error');
      add({ kind: 'observation', callId, outcome });
    },
    wrap<Args extends unknown[], Result>(name: string, execute: (...args: Args) => Result) {
      validateName(name, 'Tool name');
      return async (...args: Args): Promise<Awaited<Result>> => {
        const ordinal = (counts.get(name) ?? 0) + 1;
        counts.set(name, ordinal);
        const callId = toolCallId(args[1]) ?? `call-${events.length + 1}`;
        add({ kind: 'call', tool: name, callId });
        const fault = faults.find((f) => f.tool === name && f.call === ordinal);
        const inject = () => {
          if (!fault) return;
          fault.applied++;
          add({ kind: 'fault', tool: name, callId, faultId: fault.id });
          add({
            kind: 'settled',
            tool: name,
            callId,
            outcome: fault.kind === 'before-call' ? 'not-executed' : 'response-lost',
          });
          throw new InjectedFault(fault);
        };
        if (fault?.kind === 'before-call') inject();
        let result: Awaited<Result>;
        try {
          result = await execute(...args);
        } catch (error) {
          add({ kind: 'settled', tool: name, callId, outcome: 'threw' });
          throw error;
        }
        if (fault?.kind === 'lose-response') inject();
        const reportedError =
          result !== null &&
          typeof result === 'object' &&
          'isError' in result &&
          result.isError === true;
        add({
          kind: 'settled',
          tool: name,
          callId,
          outcome: reportedError ? 'reported-error' : 'returned',
        });
        return result;
      };
    },
  };
}

export async function runScenario<Fixture>(definition: Scenario<Fixture>): Promise<TrialResult> {
  scenario(definition);
  const faults = (definition.faults ?? []).map((f) => ({ ...f, applied: 0 }));
  const context = contextFor(faults);
  const result: TrialResult = {
    name: definition.name,
    status: 'pass',
    checks: [],
    faults,
    trace: [],
    errors: [],
  };
  let fixture: Fixture;
  try {
    fixture = await definition.setup();
  } catch {
    return { ...result, status: 'error', errors: ['Scenario setup failed'] };
  }
  try {
    try {
      await definition.run(context, fixture);
    } catch {
      result.errors.push('Workflow threw an unhandled exception');
    }
    const completed = context.trace;
    if (
      completed.filter((e) => e.kind === 'call').length !==
      completed.filter((e) => e.kind === 'settled').length
    ) {
      result.errors.push('Workflow returned with unfinished tool calls');
    }
    for (const assertion of definition.checks) {
      try {
        result.checks.push(
          snapshotCheck(await assertion.evaluate({ fixture, trace: context.trace })),
        );
      } catch {
        result.errors.push(`Check failed to execute: ${assertion.name}`);
      }
    }
    for (const fault of faults) {
      result.checks.push({
        name: `Fault exercised: ${fault.id}`,
        pass: fault.applied === 1,
        expected: 1,
        actual: fault.applied,
      });
    }
  } finally {
    try {
      await definition.teardown?.(fixture);
    } catch {
      result.errors.push('Scenario teardown failed');
    }
  }
  result.trace = [...context.trace];
  result.status = result.errors.length
    ? 'error'
    : result.checks.some((c) => !c.pass)
      ? 'fail'
      : 'pass';
  return result;
}

export function report(name: string, results: TrialResult[]): Report {
  validateName(name, 'Report name');
  if (results.length === 0) throw new TypeError('A report needs at least one result');
  return {
    schemaVersion: 1,
    name,
    runtime: { node: process.version, platform: process.platform },
    results,
    summary: {
      pass: results.filter((r) => r.status === 'pass').length,
      fail: results.filter((r) => r.status === 'fail').length,
      error: results.filter((r) => r.status === 'error').length,
    },
  };
}
