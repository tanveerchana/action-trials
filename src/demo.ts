import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  check,
  errorsStayErrors,
  rejectedCallsStayBlocked,
  report,
  runScenario,
  scenario,
} from './runner.js';
import type { Report, TrialResult } from './types.js';

interface Invoice {
  operation: string;
  customer: string;
  amount: number;
}

async function database() {
  const dir = await mkdtemp(join(tmpdir(), 'action-trials-'));
  const db = new DatabaseSync(join(dir, 'invoices.sqlite'));
  db.exec(
    'CREATE TABLE invoices (id INTEGER PRIMARY KEY, operation TEXT UNIQUE, customer TEXT, amount INTEGER)',
  );
  return {
    create(input: Invoice, deduplicate: boolean) {
      const operation = deduplicate ? input.operation : `${input.operation}-${crypto.randomUUID()}`;
      db.prepare(
        'INSERT OR IGNORE INTO invoices (operation, customer, amount) VALUES (?, ?, ?)',
      ).run(operation, input.customer, input.amount);
      return db.prepare('SELECT id FROM invoices WHERE operation = ?').get(operation);
    },
    count() {
      return Number(db.prepare('SELECT count(*) AS n FROM invoices').get()?.n);
    },
    async close() {
      db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

type Store = Awaited<ReturnType<typeof database>>;
const input: Invoice = { operation: 'invoice-order-42', customer: 'customer-demo', amount: 4200 };

export async function demo(): Promise<Report> {
  const results: TrialResult[] = [];
  for (const fixed of [false, true]) {
    const prefix = fixed ? 'Corrected' : 'Broken';
    results.push(
      await runScenario(
        scenario<Store>({
          name: `${prefix}: retry after a committed write`,
          setup: database,
          faults: [{ id: 'lost-reply', tool: 'createInvoice', call: 1, kind: 'lose-response' }],
          async run(t, store) {
            const create = t.wrap('createInvoice', async (invoice: Invoice) =>
              store.create(invoice, fixed),
            );
            try {
              await create(input);
            } catch {
              await create(input);
            }
          },
          checks: [check('Invoices committed', ({ fixture }) => fixture.count(), 1)],
          teardown: (store) => store.close(),
        }),
      ),
    );
    results.push(
      await runScenario(
        scenario<Store>({
          name: `${prefix}: rejected approval`,
          setup: database,
          async run(t, store) {
            t.approval('approval-1', false);
            const create = t.wrap(
              'createInvoice',
              async (invoice: Invoice, _options: { toolCallId: string }) =>
                store.create(invoice, false),
            );
            if (!fixed) await create(input, { toolCallId: 'approval-1' });
          },
          checks: [
            rejectedCallsStayBlocked(),
            check('Invoices committed', ({ fixture }) => fixture.count(), 0),
          ],
          teardown: (store) => store.close(),
        }),
      ),
    );
    results.push(
      await runScenario(
        scenario({
          name: `${prefix}: failed tool displayed as success`,
          setup: () => ({}),
          async run(t) {
            const create = t.wrap(
              'createInvoice',
              async (_input: object, _options: { toolCallId: string }) => ({
                isError: true,
                content: [],
              }),
            );
            const response = await create({}, { toolCallId: 'error-1' });
            t.observe('error-1', fixed && response.isError ? 'error' : 'success');
          },
          checks: [errorsStayErrors()],
        }),
      ),
    );
  }
  return report('Invoice workflow: broken vs corrected', results);
}

export function demoMatchesExpectation(result: Report): boolean {
  return (
    result.results.length === 6 &&
    result.results.every((r, i) => r.status === (i < 3 ? 'fail' : 'pass'))
  );
}
