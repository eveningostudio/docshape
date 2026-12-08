import * as z from 'zod';
import {
  checkTotals,
  currency,
  isoDate,
  isValidIban,
  lineItemSchema,
  partySchema,
  totalsSchema,
  vatSummarySchema,
} from './common.js';

/** Invoice fields without the cross-field checks: extend it, then add `checkTotals` back. */
export const invoiceObject = z.object({
  documentType: z
    .enum(['invoice', 'credit_note', 'proforma'])
    .describe(
      'credit_note for credit notes (nota di credito, Gutschrift, avoir)',
    ),
  number: z.string().describe('Invoice number exactly as printed'),
  issueDate: isoDate('Issue date'),
  dueDate: isoDate('Payment due date').nullable(),
  currency,
  seller: partySchema.describe('Supplier issuing the invoice'),
  buyer: partySchema.describe('Customer receiving the invoice'),
  lines: z.array(lineItemSchema),
  vatBreakdown: z
    .array(vatSummarySchema)
    .describe('VAT summary table, one row per rate; [] if not printed'),
  totals: totalsSchema,
  payment: z
    .object({
      method: z
        .string()
        .nullable()
        .describe('Payment method as printed (bank transfer, card...)'),
      iban: z
        .string()
        .refine(isValidIban, {
          message:
            'IBAN check digits do not match: re-read every character from the document.',
        })
        .nullable()
        .describe('IBAN without spaces'),
      terms: z
        .string()
        .nullable()
        .describe('Payment terms as printed, e.g. "30 days end of month"'),
    })
    .nullable(),
  notes: z
    .string()
    .nullable()
    .describe(
      'Free-text notes printed on the invoice, including legal statements such as split payment or stamp duty notes; VAT exemption notes belong in vatBreakdown. null if none. Join several with a newline',
    ),
});

/** A generic European invoice or credit note, with totals consistency checks. */
export const invoiceSchema = invoiceObject.superRefine(checkTotals);

export type Invoice = z.infer<typeof invoiceSchema>;
