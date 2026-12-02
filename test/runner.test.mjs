import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  check,
  errorsStayErrors,
  InjectedFault,
  rejectedCallsStayBlocked,
  report,
  runScenario,
  scenario,
} from '../dist/index.js';

const countCheck = check('writes', ({ fixture }) => fixture.writes, 1);
const base = (overrides = {}) => ({
  name: 'write once',
  setup: () => ({ writes: 0 }),
  async run(t, fixture) {
    await t.wrap('write', () => {
      fixture.writes++;
    })();
  },
  checks: [countCheck],
  ...overrides,
});

test('a real state change satisfies an explicit check', async () => {
  const result = await runScenario(base());
  assert.equal(result.status, 'pass');
  assert.deepEqual(
    result.trace.map((e) => [e.seq, e.kind]),
    [
      [1, 'call'],
      [2, 'settled'],
    ],
  );
});

test('lose-response executes the handler before raising, and exposes a duplicate', async () => {
  const result = await runScenario(
    base({
      faults: [{ id: 'lost', tool: 'write', call: 1, kind: 'lose-response' }],
      async run(t, fixture) {
        const write = t.wrap('write', () => {
          fixture.writes++;
        });
        await assert.rejects(write(), InjectedFault);
        await write();
      },
    }),
  );
  assert.equal(result.status, 'fail');
  assert.equal(result.checks[0].actual, 2);
  assert.equal(result.faults[0].applied, 1);
  assert.deepEqual(
    result.trace.filter((e) => e.kind === 'settled').map((e) => e.outcome),
    ['response-lost', 'returned'],
  );
});

test('before-call fault does not execute the handler', async () => {
  const result = await runScenario(
    base({
      faults: [{ id: 'before', tool: 'write', call: 1, kind: 'before-call' }],
      async run(t, fixture) {
        await assert.rejects(
          t.wrap('write', () => {
            fixture.writes++;
          })(),
          InjectedFault,
        );
      },
      checks: [check('writes', ({ fixture }) => fixture.writes, 0)],
    }),
  );
  assert.equal(result.status, 'pass');
  assert.equal(result.trace.at(-1).outcome, 'not-executed');
});

test('unused fault fails even when the user assertion passes', async () => {
  const result = await runScenario(
    base({ faults: [{ id: 'unused', tool: 'other', call: 1, kind: 'lose-response' }] }),
  );
  assert.equal(result.status, 'fail');
  assert.equal(result.checks.at(-1).actual, 0);
});

test('fault call ordinals are per tool, not global', async () => {
  const result = await runScenario(
    base({
      faults: [{ id: 'second', tool: 'write', call: 2, kind: 'before-call' }],
      async run(t, fixture) {
        await t.wrap('read', () => 1)();
        const write = t.wrap('write', () => {
          fixture.writes++;
        });
        await write();
        await assert.rejects(write(), InjectedFault);
      },
    }),
  );
  assert.equal(result.status, 'pass');
});

test('concurrent physical calls reserve distinct fault ordinals', async () => {
  const result = await runScenario(
    base({
      faults: [{ id: 'first', tool: 'write', call: 1, kind: 'lose-response' }],
      async run(t, fixture) {
        const write = t.wrap('write', async () => {
          await Promise.resolve();
          fixture.writes++;
        });
        const outcomes = await Promise.allSettled([write(), write()]);
        assert.equal(outcomes.filter((r) => r.status === 'rejected').length, 1);
      },
      checks: [check('writes', ({ fixture }) => fixture.writes, 2)],
    }),
  );
  assert.equal(result.status, 'pass');
});

test('wrap preserves argument identity, options and successful return value', async () => {
  const options = { toolCallId: 'sdk-1', extra: { signal: 1 } };
  const result = await runScenario(
    base({
      async run(t, fixture) {
        const response = { value: 7 };
        const input = { customer: 'synthetic' };
        const actual = await t.wrap('write', (a, b) => {
          assert.equal(a, input);
          assert.equal(b, options);
          fixture.writes++;
          return response;
        })(input, options);
        assert.equal(actual, response);
      },
    }),
  );
  assert.equal(result.trace[0].callId, 'sdk-1');
  assert.equal(result.status, 'pass');
});

test('handler errors retain their identity without entering the report', async () => {
  const secret = 'private-error-fixture';
  const original = new Error(secret);
  const result = await runScenario(
    base({
      async run(t, fixture) {
        try {
          await t.wrap('write', () => {
            throw original;
          })();
        } catch (error) {
          assert.equal(error, original);
        }
        fixture.writes = 1;
      },
    }),
  );
  assert.equal(result.trace.at(-1).outcome, 'threw');
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('arguments and result payloads are absent from traces', async () => {
  const secret = 'private-payload-fixture';
  const result = await runScenario(
    base({
      async run(t, fixture) {
        await t.wrap('write', (input) => {
          fixture.writes++;
          return input;
        })({ secret });
      },
    }),
  );
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('setup failure produces an error rather than a pass', async () => {
  let ran = false;
  const result = await runScenario(
    base({
      setup() {
        throw new Error('secret');
      },
      run() {
        ran = true;
      },
    }),
  );
  assert.equal(ran, false);
  assert.equal(result.status, 'error');
  assert.deepEqual(result.errors, ['Scenario setup failed']);
});

test('checks and teardown still run after an unhandled workflow error', async () => {
  let cleaned = false;
  const result = await runScenario(
    base({
      run() {
        throw new Error('private-error');
      },
      teardown() {
        cleaned = true;
      },
    }),
  );
  assert.equal(cleaned, true);
  assert.equal(result.status, 'error');
  assert.equal(result.checks.length, 1);
  assert.ok(!JSON.stringify(result).includes('private-error'));
});

test('a throwing assertion does not suppress later checks or cleanup', async () => {
  let cleaned = false;
  const result = await runScenario(
    base({
      checks: [
        check(
          'throwing',
          () => {
            throw new Error();
          },
          0,
        ),
        countCheck,
      ],
      teardown() {
        cleaned = true;
      },
    }),
  );
  assert.equal(result.status, 'error');
  assert.equal(cleaned, true);
  assert.equal(result.checks[0].pass, true);
});

test('cleanup failure is an error', async () => {
  const result = await runScenario(
    base({
      teardown() {
        throw new Error();
      },
    }),
  );
  assert.equal(result.status, 'error');
});

test('trace readers cannot mutate recorded evidence', async () => {
  const result = await runScenario(
    base({
      async run(t, fixture) {
        await t.wrap('write', () => {
          fixture.writes++;
        })();
        t.trace[0].tool = 'changed';
      },
    }),
  );
  assert.equal(result.trace[0].tool, 'write');
});

test('unfinished tool calls cannot pass an in-process trial', async () => {
  const result = await runScenario(
    base({
      run(t) {
        void t.wrap('write', () => new Promise(() => {}))();
      },
      checks: [check('unrelated', () => true, true)],
    }),
  );
  assert.equal(result.status, 'error');
});

test('an empty test cannot pass the error propagation check', async () => {
  const result = await runScenario(base({ run() {}, checks: [errorsStayErrors()] }));
  assert.equal(result.status, 'fail');
});

test('missing client observations fail the error propagation check', async () => {
  const result = await runScenario(
    base({
      async run(t) {
        await t.wrap('write', () => ({ isError: true }))();
      },
      checks: [errorsStayErrors()],
    }),
  );
  assert.equal(result.status, 'fail');
});

for (const observed of ['success', 'error'])
  test(`explicit tool error with ${observed} client observation`, async () => {
    const result = await runScenario(
      base({
        async run(t) {
          await t.wrap('write', (_input, _options) => ({ isError: true }))(
            {},
            { toolCallId: 'one' },
          );
          t.observe('one', observed);
        },
        checks: [errorsStayErrors()],
      }),
    );
    assert.equal(result.status, observed === 'error' ? 'pass' : 'fail');
  });

test('approval checks require an exercised rejection', async () => {
  const result = await runScenario(base({ checks: [rejectedCallsStayBlocked()] }));
  assert.equal(result.status, 'fail');
});

test('observation of a different call cannot cover a failed call', async () => {
  const result = await runScenario(
    base({
      async run(t) {
        await t.wrap('write', (_input, _options) => ({ isError: true }))({}, { toolCallId: 'one' });
        t.observe('two', 'error');
      },
      checks: [errorsStayErrors()],
    }),
  );
  assert.equal(result.status, 'fail');
});

test('scenario configuration refuses empty checks and ambiguous faults', () => {
  assert.throws(() => scenario(base({ checks: [] })));
  const fault = { id: 'same', tool: 'write', call: 1, kind: 'lose-response' };
  assert.throws(() => scenario(base({ faults: [fault, fault] })));
  for (const call of [0, -1, 1.5, Infinity])
    assert.throws(() => scenario(base({ faults: [{ ...fault, call }] })));
  assert.throws(() => report('empty', []));
});

test('cleanup cannot mutate previously captured evidence', async () => {
  const state = { writes: [1] };
  const result = await runScenario(
    base({
      setup: () => state,
      run() {},
      checks: [check('stored writes', ({ fixture }) => fixture.writes, [1])],
      teardown(fixture) {
        fixture.writes.push(2);
      },
    }),
  );
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.checks[0].actual, [1]);
});

test('non-JSON evidence produces a check error instead of misleading output', async () => {
  for (const actual of [NaN, Infinity, undefined, new Date(), { nested: undefined }]) {
    const result = await runScenario(base({ checks: [check('evidence', () => actual, null)] }));
    assert.equal(result.status, 'error');
  }
  const cyclic = {};
  cyclic.self = cyclic;
  const result = await runScenario(base({ checks: [check('cycle', () => cyclic, null)] }));
  assert.equal(result.status, 'error');
});

test('completion during cleanup cannot hide an unawaited tool call', async () => {
  let release;
  let pending;
  const result = await runScenario(
    base({
      run(t) {
        pending = t.wrap(
          'write',
          () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        )();
      },
      checks: [check('unrelated', () => true, true)],
      async teardown() {
        release();
        await pending;
      },
    }),
  );
  assert.equal(result.status, 'error');
  assert.match(result.errors.join(), /unfinished/);
});

test('reused physical call ids cannot hide a missing error observation', async () => {
  const result = await runScenario(
    base({
      async run(t) {
        const write = t.wrap('write', (_input, _options) => ({ isError: true }));
        await write({}, { toolCallId: 'same' });
        await write({}, { toolCallId: 'same' });
        t.observe('same', 'error');
      },
      checks: [errorsStayErrors()],
    }),
  );
  assert.equal(result.status, 'fail');
  assert.match(result.checks[0].actual, /unique toolCallIds/);
});

test('invalid JavaScript observations cannot turn a tool failure into a pass', async () => {
  const result = await runScenario(
    base({
      async run(t) {
        await t.wrap('write', (_input, _options) => ({ isError: true }))({}, { toolCallId: 'one' });
        t.observe('one', 'typo');
      },
      checks: [errorsStayErrors()],
    }),
  );
  assert.equal(result.status, 'error');
  assert.equal(result.checks[0].pass, false);
});
