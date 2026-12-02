import { check, errorsStayErrors, scenario } from '@tanveerchana/action-trials';
import { vercelObserver } from '@tanveerchana/action-trials/vercel';
import { generateText, jsonSchema, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

// The model chooses a deterministic tool call. The real SDK executes the handler
// and reports its error; there is no provider call or API key.
export default [
  scenario({
    name: 'AI SDK preserves an invoice tool failure',
    setup: () => ({ writes: 0 }),
    async run(t) {
      const model = new MockLanguageModelV3({
        doGenerate: async () => ({
          content: [
            { type: 'tool-call', toolCallId: 'invoice-1', toolName: 'createInvoice', input: '{}' },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
        }),
      });
      await generateText({
        model,
        prompt: 'Create the synthetic invoice.',
        tools: {
          createInvoice: tool({
            inputSchema: jsonSchema({
              type: 'object',
              properties: {},
              additionalProperties: false,
            }),
            execute: t.wrap('createInvoice', async () => {
              // Convert an application's failure into the SDK's error channel.
              throw new Error('Synthetic invoice service failure');
            }),
          }),
        },
        onStepFinish: vercelObserver(t),
      });
    },
    checks: [
      errorsStayErrors(),
      check('No invoice was committed', ({ fixture }) => fixture.writes, 0),
    ],
  }),
];
