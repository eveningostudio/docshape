/**
 * Your own schema: extend a bundled one, keep its business rules, add yours,
 * and handle every failure without try/catch.
 *
 *   node examples/custom-schema.ts eval/documents/invoice-it-basic.pdf
 */
import * as z from 'zod';
import {
  checkTotals,
  invoiceObject,
  safeExtract,
} from '@eveningostudio/docshape';

const purchaseInvoice = invoiceObject
  .extend({
    purchaseOrder: z
      .string()
      .nullable()
      .describe('Our purchase order number (PO), if referenced'),
    costCenter: z
      .enum(['IT', 'MARKETING', 'OPERATIONS', 'OTHER'])
      .describe('Best matching cost center for the invoiced goods or services'),
  })
  .superRefine(checkTotals)
  .refine((invoice) => invoice.currency === 'EUR', {
    message: 'Only EUR invoices are accepted by this workflow.',
    path: ['currency'],
  });

const result = await safeExtract(
  process.argv[2] ?? 'eval/documents/invoice-it-basic.pdf',
  purchaseInvoice,
  {
    instructions: 'Classify the cost center from the line descriptions.',
  },
);

if (result.ok) {
  const { data } = result.value;
  console.log(
    `${data.number}: ${data.totals.gross} EUR, cost center ${data.costCenter}, PO ${data.purchaseOrder ?? '-'}`,
  );
} else {
  // `error` is a discriminated union: TypeScript checks that every code is handled.
  const { error } = result;
  switch (error.code) {
    case 'VALIDATION_FAILED':
      console.error(
        'Needs a human check:',
        error.issues.map((issue) => issue.message).join('; '),
      );
      console.error('Best effort output:', error.lastOutput);
      break;
    case 'REFUSED':
      console.error(`Refused (${error.category ?? 'no category'})`);
      break;
    case 'TRUNCATED':
      console.error('Output cut off: raise maxTokens or split the document.');
      break;
    case 'PROVIDER_ERROR':
      console.error(
        error.retryable ? 'Temporary API problem, retry later.' : error.message,
      );
      break;
    case 'UNSUPPORTED_INPUT':
    case 'ABORTED':
      console.error(error.message);
      break;
  }
  process.exitCode = 1;
}
