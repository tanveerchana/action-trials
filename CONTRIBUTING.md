# Contributing

Useful contributions begin with a reproducible integration failure: what the tool attempted, how the client interpreted it, and what application state changed. Include a small disposable fixture and the outcome you expected.

For larger features or new adapters, open an issue describing the failure and proposed API before implementation. Focused bug fixes are welcome directly as pull requests. Please check existing issues and pull requests first.

## Local checks

Use Node 22.18+ (22.x) or 24.11+ and npm:

```sh
npm ci
npm run check
npm run demo
node dist/cli.js run examples/invoice.trials.mjs
node dist/cli.js run examples/vercel.trials.mjs
```

Keep changes narrow. Add regression coverage for the actual failure, including a negative control where practical. For adapters, test against the real SDK with its deterministic test model; avoid live API calls and credentials in the default suite. Keep parser and SDK imports out of the core runner. For inspection rules, distinguish syntax evidence from a reproduced runtime failure. Include shadowed imports, unsupported handlers, and false-positive cases in regression coverage.

TypeScript is strict, imports use `.js` extensions, and Biome owns formatting. Use `npm run format` before submission. Do not commit generated `dist`, local databases, credentials, or customer payloads. Update documentation when an API or execution guarantee changes.

Describe the problem, resulting behavior, and commands you actually ran in your pull request. Follow project and GitHub policies, and answer authorship or development-tool questions honestly. Contributions are provided under the MIT license.
