export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Status = 'pass' | 'fail' | 'error';
export type ToolOutcome =
  | 'returned'
  | 'reported-error'
  | 'threw'
  | 'response-lost'
  | 'not-executed';

export interface Event {
  seq: number;
  kind: 'call' | 'settled' | 'fault' | 'approval' | 'observation';
  tool?: string;
  callId?: string;
  outcome?: ToolOutcome | 'success' | 'error';
  approved?: boolean;
  faultId?: string;
}

export interface Fault {
  id: string;
  tool: string;
  /** One-based physical invocation, including calls that fail before execution. */
  call: number;
  kind: 'before-call' | 'lose-response';
}

export interface CheckResult {
  name: string;
  pass: boolean;
  expected?: Json;
  actual?: Json;
}

export interface TrialContext {
  /** Wrap the real handler; arguments/results are never copied into the trace. */
  wrap<Args extends unknown[], Result>(
    name: string,
    execute: (...args: Args) => Result,
  ): (...args: Args) => Promise<Awaited<Result>>;
  /** Use the same toolCallId the framework supplies to the handler. */
  approval(callId: string, approved: boolean): void;
  observe(callId: string, outcome: 'success' | 'error'): void;
  readonly trace: readonly Event[];
}

export interface CheckContext<Fixture> {
  fixture: Fixture;
  trace: readonly Event[];
}

export interface Check<Fixture> {
  name: string;
  evaluate(context: CheckContext<Fixture>): CheckResult | Promise<CheckResult>;
}

export interface Scenario<Fixture> {
  name: string;
  setup(): Fixture | Promise<Fixture>;
  run(context: TrialContext, fixture: NoInfer<Fixture>): unknown | Promise<unknown>;
  checks: readonly Check<NoInfer<Fixture>>[];
  faults?: readonly Fault[];
  teardown?(fixture: Fixture): unknown | Promise<unknown>;
}

export interface TrialResult {
  name: string;
  status: Status;
  checks: CheckResult[];
  faults: Array<Fault & { applied: number }>;
  trace: Event[];
  /** Stable diagnostics only. Raw exception messages are deliberately omitted. */
  errors: string[];
}

export interface Report {
  schemaVersion: 1;
  name: string;
  runtime: { node: string; platform: string };
  results: TrialResult[];
  summary: { pass: number; fail: number; error: number };
}
