# API and execution contract

## Scenario lifecycle

`scenario({ name, setup, run, checks, faults?, teardown? })` defines a trial. `runScenario(definition)` validates it, creates fresh execution state, awaits `setup`, awaits `run`, runs checks in declaration order, checks fault coverage, and awaits `teardown`.

Checks and teardown still run after an unhandled workflow exception. If setup fails, the runner cannot safely call teardown with a partially constructed fixture: setup owns cleanup of partial initialization. An unfinished wrapped call is recorded as an error immediately when `run` returns, even if it later completes during checks or cleanup.

`runScenario` does not throw for workflow, setup, check, or cleanup exceptions; these produce an `error` result with stable diagnostics. Invalid scenario configuration throws before execution. Original handler errors are rethrown to the workflow unchanged, but their messages and stacks do not enter the report.

| Status  | Meaning                                                                  | CLI `run` exit |
| ------- | ------------------------------------------------------------------------ | -------------- |
| `pass`  | All checks passed; all faults exercised; no execution error              | `0`            |
| `fail`  | At least one assertion or fault-coverage check failed                    | `1`            |
| `error` | Setup, workflow, check, cleanup, or harness could not complete correctly | `2`            |

For multiple scenarios, errors take precedence over failures. The CLI runs scenarios sequentially in one child process and reports only after it exits successfully. A deadline, import error, oversized output, or nonzero worker exit produces exit `2` without a passing report. A timeout applies to the entire suite, including imports and teardown. Default: 10 seconds; override with `--timeout-ms` up to 600,000 milliseconds.

`demo` has separate exit semantics: its three negative controls must fail, and all three corrected cases must pass, for exit `0`.

## Wrapping handlers and selecting faults

`t.wrap(name, handler)` returns an async function that forwards the original arguments, retains resolved result identity, records execution metadata, and injects configured faults. Synchronous handlers become async. Bind methods that rely on `this` before wrapping them.

Faults select a tool by exact name and its one-based **physical invocation** within that scenario. Counts include failed attempts and are reserved before execution, including for concurrent calls. Distinct wrapped functions with the same tool name share the count. Concurrent completion order may differ from invocation order.

- `before-call` records a call attempt and raises `InjectedFault` without invoking the handler.
- `lose-response` waits for a successful handler return, then raises `InjectedFault`. A handler that throws naturally does not exercise this fault.

Catch anticipated faults in the workflow under test. An unhandled fault is a workflow error. A fault must apply exactly once or its mandatory check fails. Duplicate fault IDs or duplicate tool/call positions are rejected. The harness does not retry, reverse effects, enforce approval, or add idempotency.

A `lose-response` fault models a lost handler response after completion. It does not simulate partial database commits, actual network packet loss, or streaming responses.

## Call IDs and observations

For SDK-style handlers, the second argument's `toolCallId` is copied to the trace. Otherwise, the harness generates an ID. Arguments and results are never copied into the trace.

`t.approval(callId, false)` records a rejected decision. `rejectedCallsStayBlocked()` requires at least one rejection and checks that none of its call IDs reached a wrapped handler. A pre-execution fault still counts as a call attempt; assert fixture state separately as well. Record the real application decision, not an invented rejection merely to satisfy the check.

`t.observe(callId, 'success' | 'error')` records how the client classified a result. `errorsStayErrors()` requires at least one failed call, an observation for each failed call, and no success observation for any of them. Thrown errors, injected faults, and returned objects with `isError: true` are failures for this check.

Each physical call involved in the error-propagation check needs a unique call ID. Reusing one ID across multiple attempts makes correlation ambiguous, so that check fails. State-only retry trials can still reuse application IDs; a stable business operation key is distinct from an execution's call ID.

`vercelObserver(t)` observes `onStepFinish` content: `tool-result` becomes success and `tool-error` becomes error. It does not automatically record approval decisions, wrap tools, or alter SDK behavior. It checks the SDK's classification, not a rendered UI or the model's final prose.

## Evidence and reports

`check(name, selector, expected)` compares the selected value with the expected value using strict deep equality. Evidence must be finite, acyclic JSON made of primitive values, arrays, and plain objects. Undefined values, dates, non-finite numbers, and cycles produce a check execution error. Expected values are snapshotted at check creation; actual values and custom check results are snapshotted before cleanup.

A custom `Check<Fixture>` provides `name` and `evaluate({ fixture, trace })`, returning `{ name, pass, actual?, expected? }`. Select the smallest useful evidence. Traces are returned as copies so readers cannot change recorded execution metadata.

`report(name, results)` creates schema version `1`. `renderText(report)` and `renderHtml(report)` produce local output. `--json` writes JSON to stdout; `--report path.html` writes HTML plus `path.json`. The report contains runtime version/platform, scenario outcomes, selected check evidence, fault application counts, stable errors, and ordered events. No clock timestamps or model costs are inferred.

Reports are useful evidence about one execution, not cryptographic attestations. Names, IDs, and check evidence may contain sensitive data if you supply it. Newly created output files request owner-only permissions on platforms that support them; existing permissions are retained by the filesystem.

## Architecture

The core runner owns fault scheduling, event recording, check evaluation, and lifecycle cleanup. SDK adapters translate client observations into that event vocabulary. They do not import provider SDK code into the core. The CLI forks an ESM loader to bound a suite's process lifetime, then renders the completed report. This keeps application correctness checks independent of any one model provider.

The current package is ESM-only. The package requires Node 22.18+ (22.x) or 24.11+ for its source-inspection dependencies and TypeScript stripping. The optional Vercel peer dependency is needed only when running an application or example that imports `ai`.
