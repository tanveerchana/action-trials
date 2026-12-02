import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateText, jsonSchema, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { vercelObserver } from '../dist/adapters/vercel.js';
import {
  check,
  errorsStayErrors,
  rejectedCallsStayBlocked,
  runScenario,
  scenario,
} from '../dist/index.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
function model(
  content = [{ type: 'tool-call', toolCallId: 'sdk-1', toolName: 'createInvoice', input: '{}' }],
) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content,
      finishReason: { unified: 'stop', raw: 'stop' },
      usage,
      warnings: [],
    }),
  });
}
const inputSchema = jsonSchema({ type: 'object', properties: {}, additionalProperties: false });

for (const fixed of [false, true])
  test(`AI SDK execution: ${fixed ? 'thrown errors remain errors' : 'MCP-shaped errors expose false success'}`, async () => {
    const result = await runScenario(
      scenario({
        name: 'SDK error propagation',
        setup: () => ({}),
        async run(t) {
          const response = await generateText({
            model: model(),
            prompt: 'Create the synthetic invoice.',
            tools: {
              createInvoice: tool({
                inputSchema,
                execute: t.wrap('createInvoice', async () => {
                  if (fixed) throw new Error('Synthetic provider failure');
                  return { isError: true, content: [{ type: 'text', text: 'Synthetic failure' }] };
                }),
              }),
            },
            onStepFinish: vercelObserver(t),
          });
          assert.equal(response.steps.length, 1);
          assert.ok(
            response.content.some((p) => p.type === (fixed ? 'tool-error' : 'tool-result')),
          );
        },
        checks: [errorsStayErrors()],
      }),
    );
    assert.equal(result.status, fixed ? 'pass' : 'fail', JSON.stringify(result));
  });

test('AI SDK approval rejection leaves the real handler untouched', async () => {
  const result = await runScenario(
    scenario({
      name: 'SDK approval',
      setup: () => ({ writes: 0 }),
      async run(t, state) {
        const tools = {
          createInvoice: tool({
            inputSchema,
            needsApproval: true,
            execute: t.wrap('createInvoice', async () => {
              state.writes++;
              return 'created';
            }),
          }),
        };
        const first = await generateText({ model: model(), prompt: 'Create an invoice.', tools });
        const approval = first.content.find((p) => p.type === 'tool-approval-request');
        assert.ok(approval, 'SDK must actually request approval');
        t.approval('sdk-1', false);
        await generateText({
          model: model([{ type: 'text', text: 'Cancelled.' }]),
          tools,
          messages: [
            { role: 'user', content: 'Create an invoice.' },
            ...first.response.messages,
            {
              role: 'tool',
              content: [
                {
                  type: 'tool-approval-response',
                  approvalId: approval.approvalId,
                  approved: false,
                },
              ],
            },
          ],
        });
      },
      checks: [rejectedCallsStayBlocked(), check('writes', ({ fixture }) => fixture.writes, 0)],
    }),
  );
  assert.equal(result.status, 'pass', JSON.stringify(result));
});

test('observer ignores text and incomplete event parts', () => {
  const recorded = [];
  vercelObserver({ observe: (...args) => recorded.push(args) })({
    content: [null, 'text', { type: 'tool-result' }, { type: 'text', toolCallId: 'no' }],
  });
  assert.deepEqual(recorded, []);
});
