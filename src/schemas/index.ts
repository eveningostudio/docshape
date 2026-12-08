import type * as z from 'zod';
import { deliveryNoteSchema } from './delivery-note.js';
import { invoiceSchema } from './invoice.js';
import { italianInvoiceSchema } from './italian-invoice.js';
import { quoteSchema } from './quote.js';
import { receiptSchema } from './receipt.js';

export { checkTotals, isValidIban, type TotalsShape } from './common.js';
export { deliveryNoteSchema, type DeliveryNote } from './delivery-note.js';
export { invoiceObject, invoiceSchema, type Invoice } from './invoice.js';
export {
  isValidPartitaIva,
  italianInvoiceObject,
  italianInvoiceSchema,
  type ItalianInvoice,
} from './italian-invoice.js';
export { quoteSchema, type Quote } from './quote.js';
export { receiptSchema, type Receipt } from './receipt.js';

interface BundledSchema {
  readonly schema: z.ZodType;
  readonly description: string;
}

/** Bundled schemas by name, as used by the CLI (`--schema italian-invoice`). */
export const bundledSchemas = {
  invoice: {
    schema: invoiceSchema,
    description: 'Generic European invoice or credit note',
  },
  'italian-invoice': {
    schema: italianInvoiceSchema,
    description:
      'Italian invoice (fattura): SDI code, codice fiscale, ritenuta, bollo, split payment',
  },
  'delivery-note': {
    schema: deliveryNoteSchema,
    description: 'Delivery note / transport document (DDT)',
  },
  receipt: { schema: receiptSchema, description: 'Till receipt (scontrino)' },
  quote: { schema: quoteSchema, description: 'Quote / estimate (preventivo)' },
} as const satisfies Record<string, BundledSchema>;

export type BundledSchemaName = keyof typeof bundledSchemas;
