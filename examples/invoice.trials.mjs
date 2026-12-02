import { check, InjectedFault, scenario } from '@tanveerchana/action-trials';

export default [
  scenario({
    name: 'Retrying a committed write creates one invoice',
    setup: () => ({ invoices: new Set() }),
    faults: [{ id: 'lost-reply', tool: 'createInvoice', call: 1, kind: 'lose-response' }],
    async run(t, store) {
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
