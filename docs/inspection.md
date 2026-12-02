# Automatic inspection

`action-trials inspect [directory]` discovers supported SDK integration points without a configuration file. `--json` emits its report, and `--report path.html` saves standalone HTML plus adjacent JSON. The default directory is the current working directory. The existing `--timeout-ms` option bounds the entire CLI worker, including parsing and SDK loading.

## Current rule

`returned-tool-error` identifies a locally resolved `tool()` handler that contains a return of an object whose effective literal `isError` property is `true`. A later spread or computed property that could overwrite that value prevents a finding. Returns in nested functions are excluded. Conditional returns are evidence of source structure, not proof of reachability.

For an independently executable constant-return function, the inspector extracts that handler, strips TypeScript types, and executes it through the installed AI SDK with its deterministic test model. The probe records whether the SDK produces `tool-result`. The model selects one synthetic tool call and never contacts a provider.

The handler must have identifier-only parameters and either an expression body or a block containing exactly one literal return. The return may contain finite primitive values, plain literal objects, and arrays up to a nesting limit. Getters, calls, references, computed properties, spreads, default arguments, generators, and other statements disqualify the handler from automatic execution. The original application module is never imported.

The isolated function receives synthetic input, not captured customer input. A reproduced mismatch establishes that this handler's literal failure shape enters the installed SDK's success channel. It does not establish production reachability, downstream UI behavior, or database effects. Suggested remedies require application context; the tool does not automatically rewrite source.

Only installed `ai` 7.x SDKs are probed; integration tests pin `7.0.187`. Missing SDK dependencies, unsupported versions, and effectful handlers remain visible as source findings or coverage gaps. The inspector does not install target-project dependencies. Installed SDK packages execute as local dependencies, so use a trusted checkout and trusted dependencies.

## Discovery

Supported source: `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, and `.cts`; declaration files are skipped. Discovery follows direct named or namespace imports from `ai`, including renamed imports and immutable local aliases. It resolves local object options and local function bindings while respecting lexical shadowing.

Imported application handlers, cross-file re-exports, `require('ai')`, object-only tool definitions without `tool()`, and dynamic factories are outside this version's resolution coverage. The report lists unresolved discovered handlers; it cannot enumerate every construct it does not recognize. A project with zero discovered tools receives an explicit coverage warning.

Git-backed discovery uses tracked and untracked, non-ignored paths within the chosen directory. Without a usable Git index, filesystem discovery excludes common dependency, generated, test, fixture, and example directories; it does not interpret custom ignore files in that fallback. Passing an example application's directory explicitly makes it the inspection root.

Symbolic links are excluded. Limits: 3,000 source files; 20,000 entries during fallback walking; 512 KiB per source file; 20 MiB total source. Hitting a size or discovery limit is incomplete inspection, not a clean result. Parser diagnostics omit raw source and exception messages.

## Reports and exit codes

Inspection has its own versioned JSON format: `kind: "inspection"`, `schemaVersion: 1`. It lists files analyzed, tool and request locations, findings, coverage gaps, stable errors, and summary counts. It does not persist source fragments, returned payloads, or credentials. File names, tool names, and other selected metadata are still supplied by the project, so review a report before sharing it.

| Exit | Meaning                                                                                      |
| ---- | -------------------------------------------------------------------------------------------- |
| `0`  | Analysis completed with no reproduced mismatch; source findings and coverage gaps may remain |
| `1`  | At least one SDK mismatch was reproduced, with no inspection execution error                 |
| `2`  | Inspection was incomplete or failed, including parsing, loading, size limits, or deadline    |

An exit code is suitable for a focused CI check. It is not a certification that the application is reliable. Use runtime trials for side effects, idempotency, approval policy, and invariants that source inspection cannot establish.
