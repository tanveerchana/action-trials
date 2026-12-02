import { jsonSchema, tool } from 'ai';

// Deliberately broken fixture for automatic inspection. No trial file or
// Action Trials imports are needed. The inspector does not start this module.
export const createInvoice = tool({
  inputSchema: jsonSchema<{ orderId: string }>({
    type: 'object',
    properties: { orderId: { type: 'string' } },
    required: ['orderId'],
    additionalProperties: false,
  }),
  execute: async (_input: { orderId: string }) => ({
    isError: true,
    content: [{ type: 'text', text: 'Synthetic invoice service failure' }],
  }),
});
