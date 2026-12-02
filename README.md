# Action Trials

[![CI](https://github.com/tanveerchana/action-trials/actions/workflows/ci.yml/badge.svg)](https://github.com/tanveerchana/action-trials/actions/workflows/ci.yml)

**Test AI actions against the state they change.**

A tool can commit a write and lose its response. The agent retries. The conversation looks fine; your database now contains two invoices.

Action Trials discovers AI tool integrations in an existing project and checks supported error contracts automatically. It reports what it reproduced and what still needs runtime coverage. For stateful failures such as duplicate invoices, its trial runner can inject faults into real handlers and check the resulting application state.

## Inspect an existing project

No trial file, wrapped handlers, or API key is needed for inspection. From your application directory:

```sh
npm exec --yes --package=github:tanveerchana/action-trials -- action-trials inspect . --report artifacts/inspection.html
```

This installs the tool from GitHub and builds it automatically; the package is not on the npm registry yet. It requires Git, npm, and Node **22.18+ (22.x) or 24.11+**. It does not install dependencies into your application.

The inspector discovers Vercel AI SDK `tool()`, `generateText()`, and `streamText()` calls in JavaScript and TypeScript source. It understands named and namespace imports, renamed imports, immutable local aliases, and TypeScript wrappers, while respecting lexical shadowing.

It currently checks one concrete failure contract: **a tool returns an object with `isError: true`, but the SDK reports a successful `tool-result`.** Findings include exact source locations and a suggested next step.

| Result                         | What was established                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK mismatch reproduced        | A safe, constant-return handler was isolated from source and executed through the project's installed `ai` 7.x SDK with a deterministic test model |
| Source finding · review needed | An error-shaped return exists in the handler; its reachability or SDK behavior was not reproduced                                                  |
| Coverage gap                   | A handler, runtime dependency, or application invariant could not be checked automatically                                                         |

The inspector never imports application modules or runs application scripts, migrations, or test commands. Only handlers whose entire executable body is a constant literal return can enter an automatic probe; calls, variable references, accessors, spreads, default parameters, and other statements are excluded. Probes load the project's installed SDK and its test model. No provider API is called by the built-in probe.

Conditional or effectful handlers stay as source findings. A reproduced contract mismatch does not prove that the application's UI shows success or that a production incident occurred. Retry correctness, approval policies, and database invariants still need the runtime trials below. Inspection exit `0` means the supported analysis completed, **not** that the application is correct.

Inspection writes only reports you request. Git ignore rules are respected when Git discovery succeeds; otherwise it walks source files with common dependency, generated, test, and example directories excluded. Symbolic links are excluded. Unsupported syntax, unreadable or oversized files, and discovery limits appear as incomplete inspection. See [inspection details](docs/inspection.md).

To work from source instead:

```sh
git clone https://github.com/tanveerchana/action-trials.git
cd action-trials
npm ci --ignore-scripts
npm run build
npm run inspect -- /path/to/your-app --report artifacts/inspection.html
```

## See an automatic reproduction

This deliberately broken example needs no handwritten trial:

```sh
npm run inspect -- examples/inspection-app --report artifacts/inspection.html
```

Expected: one reproduced SDK mismatch and exit `1`. Fix the example handler to throw an error through the SDK's error channel, then inspect again. The finding disappears because inspection reads the changed source; the probe does not contain a hardcoded copy of the bug.

## See the failure in a minute

For the runtime trial demo, use the source checkout:

```sh
git clone https://github.com/tanveerchana/action-trials.git
cd action-trials
npm ci
npm run build
npm run demo -- --report artifacts/demo.html
```

Open `artifacts/demo.html` for the standalone report. The command also writes `artifacts/demo.json`. No API key, model download, database server, or account is needed. Node may print an experimental SQLite warning.

The demo runs a deliberately broken version and a corrected version of each workflow:

| Trial                                   | Broken behavior                               | Correction checked                                                            |
| --------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------- |
| Lost response after a committed invoice | Retry commits a second invoice                | A stable business operation key and database uniqueness keep the count at one |
| Rejected approval                       | Handler still executes and creates an invoice | The rejected call never reaches the handler; the database stays empty         |
| Tool reports an error                   | Client records success                        | Client records the tool failure as an error                                   |

**Expected result: three failures, three passes, zero harness errors.** The demo exits `0` only when all six outcomes match. These are scripted regression cases using disposable SQLite fixtures, not measurements of a model's reasoning.

## Write a trial

The runner accepts an ESM module with a nonempty default array of scenarios. This example uses the package's self-reference from inside the checkout:

```js
import { check, InjectedFault, scenario } from '@tanveerchana/action-trials';

export default [
  scenario({
    name: 'Retrying a committed write creates one invoice',
    setup: () => ({ invoices: new Set() }),
    faults: [{ id: 'lost-reply', tool: 'createInvoice', call: 1, kind: 'lose-response' }],
    async run(t, store) {
      // Replace this handler and fixture with your application code.
      const create = t.wrap('createInvoice', async ({ operation }) => {
        store.invoices.add(operation);
      });
      const input = { operation: 'order-42' };
      try {
        await create(input);
      } catch (error) {
        if (!(error instanceof InjectedFault)) throw error;
        await create(input);
      }
    },
    checks: [check('Invoices committed', ({ fixture }) => fixture.invoices.size, 1)],
  }),
];
```

Save it as `invoice.trials.mjs`, then run:

```sh
node dist/cli.js run ./invoice.trials.mjs --report artifacts/invoice.html
```

The fault is raised **after** the handler returns, preserving its side effect. Every configured fault adds a mandatory check that it was actually exercised. A passing assertion cannot hide an unused fault.

For a copyable version, see [examples/invoice.trials.mjs](examples/invoice.trials.mjs). In TypeScript, use `check<YourFixture>(...)` when a standalone check needs an explicit fixture type.

## Vercel AI SDK

Use the same wrapped handler as the SDK's `execute` function, and record the SDK's result classification:

```js
import { vercelObserver } from '@tanveerchana/action-trials/vercel';

// Inside a scenario's run(t, fixture):
const response = await generateText({
  model,
  prompt: 'Create the invoice.',
  tools: {
    createInvoice: tool({
      inputSchema,
      execute: t.wrap('createInvoice', fixture.createInvoice),
    }),
  },
  onStepFinish: vercelObserver(t),
});
```

Add `errorsStayErrors()` to the scenario's checks. It compares wrapped handler failures with the SDK's `tool-result` or `tool-error` observation. A returned object with `isError: true` counts as a reported tool failure; if the SDK classifies it as a successful result, the check fails. The adapter observes this mismatch; your integration must decide how to handle it.

The credential-free [Vercel example](examples/vercel.trials.mjs) runs the real SDK with its scripted test model:

```sh
node dist/cli.js run examples/vercel.trials.mjs
```

Integration tests cover `ai@7.0.187`, including a rejected `needsApproval` request resumed through the SDK. The optional peer range allows later 7.x releases, which should be verified in your application. The core runner uses Node built-ins; automatic source inspection uses Babel parser and traversal dependencies.

## What it covers

- `before-call`: fail before the selected handler is invoked.
- `lose-response`: let the handler finish, then throw instead of returning its result.
- Explicit checks against your fixture, database, or application state.
- Rejected approval and error-propagation checks with call-level evidence.
- Text, JSON, and standalone HTML reports, with stable exit codes for CI.
- A deadline for the CLI's suite process and a 1 MiB limit on captured child output.

See the [API and execution contract](docs/api.md) for ordering, IDs, evidence, and cleanup behavior.

## Boundaries

A trial passes only its declared checks over the calls and fixtures exercised. Tool handlers must be wrapped explicitly, and approval decisions must be recorded explicitly. This release does not intercept MCP transport, validate MCP conformance, inspect a browser UI, evaluate natural-language answers, or provide a Laravel adapter.

Use disposable test fixtures. Suite modules execute trusted local code with your process permissions. The CLI's child process is **not a security sandbox**; its deadline does not undo writes, guarantee cleanup, or terminate processes a suite starts. The in-process API has no forced timeout. Await every wrapped call before returning from `run`.

Traces omit arguments, return payloads, and raw exception messages. Check evidence, scenario names, tool names, fault IDs, and call IDs are persisted as supplied. Select small, non-sensitive evidence; this is not a secret scanner. HTML escapes report content and loads no external assets or scripts.

## Development

```sh
npm ci
npm run check
npm run demo -- --report artifacts/demo.html
node dist/cli.js inspect .
node dist/cli.js run examples/invoice.trials.mjs
node dist/cli.js run examples/vercel.trials.mjs
```

`npm run check` runs formatting/lint checks, strict type checking, compilation, and the test suite. Tests cover fault timing, real state changes, error identity, cleanup, evidence snapshots, CLI deadlines, report escaping, and the real AI SDK. See [CONTRIBUTING.md](CONTRIBUTING.md).

For an installable local tarball, run `npm pack`, then install the resulting `.tgz` in a separate Node project. The optional SDK adapter requires your application to install `ai`; the core and built-in demo do not.

## Related tools and direction

General evaluation tools such as [Promptfoo](https://github.com/promptfoo/promptfoo) and [Inspect](https://github.com/UKGovernmentBEIS/inspect_ai) cover broader evaluation workflows. Action Trials starts with a smaller problem: reproducing a tool integration failure and checking the state it leaves behind. It can run alongside an existing unit, integration, or evaluation suite.

Next priorities are additional SDK integrations driven by reproducible failures, then a Laravel example using the same report contract. There is no hosted service or telemetry.

MIT · [Tanveer Singh](https://github.com/tanveerchana)
