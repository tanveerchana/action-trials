import { type generateText, jsonSchema, tool } from 'ai';
import { vercelObserver } from '../src/adapters/vercel.js';
import { check, scenario } from '../src/index.js';

scenario({
  name: 'type contract',
  setup: () => ({ count: 0 }),
  async run(context, fixture) {
    const handler = context.wrap('increment', (input: { amount: number }) => {
      fixture.count += input.amount;
      return fixture.count;
    });
    const result: number = await handler({ amount: 1 });
    void result;
    // @ts-expect-error Inputs must retain their declared type through the wrapper.
    void handler({ amount: 'wrong' });
    const tools = {
      increment: tool({
        inputSchema: jsonSchema<{ amount: number }>({ type: 'object' }),
        execute: handler,
      }),
    };
    const observer: NonNullable<Parameters<typeof generateText>[0]['onStepFinish']> =
      vercelObserver(context);
    void tools;
    void observer;
  },
  checks: [check<{ count: number }>('count', ({ fixture }) => fixture.count, 1)],
});
