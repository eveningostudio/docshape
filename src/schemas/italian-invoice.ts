import * as z from 'zod';
import { checkTotals, partySchema, round2, tolerance } from './common.js';
import { invoiceObject } from './invoice.js';

/** Partita IVA check digit (Luhn-like algorithm on 11 digits). */
export function isValidPartitaIva(value: string): boolean {
  const digits = value.replace(/^IT/i, '');
  if (!/^\d{11}$/.test(digits)) return false;
  let total = 0;
  for (let i = 0; i < 10; i++) {
    const digit = Number(digits[i]);
    if (i % 2 === 0) total += digit;
    else total += digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
  }
  return (10 - (total % 10)) % 10 === Number(digits[10]);
}

const italianPartySchema = partySchema.extend({
  taxCode: z
    .string()
    .nullable()
    .describe(
      'Codice fiscale: 16 characters for people, 11 digits for companies. When one number is printed for both, as in "P.IVA e C.F." or "P.IVA / C.F.", it is also the codice fiscale: the 11 digits without the country prefix.',
    ),
});

export const italianInvoiceObject = invoiceObject.extend({
  seller: italianPartySchema.describe('Cedente / prestatore'),
  buyer: italianPartySchema.describe('Cessionario / committente'),
  documentTypeCode: z
    .string()
    .regex(/^TD\d{2}$/)
    .nullable()
    .describe(
      'FatturaPA document type (TD01 invoice, TD04 credit note...) if printed',
    ),
  sdiRecipientCode: z
    .string()
    .regex(/^[A-Z0-9]{6,7}$/)
    .nullable()
    .describe(
      'Codice destinatario SDI (7 characters, 6 for public administration); 0000000 if printed so',
    ),
  pec: z
    .string()
    .nullable()
    .describe('Certified email (PEC) of the buyer, if printed'),
  withholdingTax: z
    .object({
      rate: z.number().describe("Ritenuta d'acconto rate in percent, e.g. 20"),
      amount: z.number().describe('Withholding amount, positive'),
    })
    .nullable()
    .describe("Ritenuta d'acconto, null if absent"),
  stampDuty: z
    .number()
    .nullable()
    .describe('Imposta di bollo amount (usually 2.00), null if absent'),
  splitPayment: z
    .boolean()
    .describe(
      'True if the invoice states "scissione dei pagamenti" / split payment (art. 17-ter)',
    ),
});

const TAX_CODE = /^([A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]|\d{11})$/;

/**
 * Italian invoice (fattura): the generic invoice plus fields required by Italian
 * e-invoicing, and checks on partita IVA, codice fiscale and amount due.
 */
export const italianInvoiceSchema = italianInvoiceObject.superRefine(
  (invoice, ctx) => {
    checkTotals(invoice, ctx);

    for (const role of ['seller', 'buyer'] as const) {
      const { vatId, taxCode, address } = invoice[role];
      const italian =
        address?.country === 'IT' ||
        vatId?.toUpperCase().startsWith('IT') === true;
      if (italian && vatId !== null && !isValidPartitaIva(vatId)) {
        ctx.addIssue({
          code: 'custom',
          path: [role, 'vatId'],
          message: `${vatId} is not a valid partita IVA (wrong check digit or length). Re-read each digit.`,
        });
      }
      if (taxCode !== null && !TAX_CODE.test(taxCode.toUpperCase())) {
        ctx.addIssue({
          code: 'custom',
          path: [role, 'taxCode'],
          message: `${taxCode} is not a valid codice fiscale format.`,
        });
      }
    }

    const { totals, withholdingTax, stampDuty, splitPayment } = invoice;
    if (totals.amountDue !== null) {
      const expected = round2(
        totals.gross -
          (withholdingTax?.amount ?? 0) -
          (splitPayment ? totals.vat : 0) +
          (stampDuty ?? 0),
      );
      const withoutStamp = round2(expected - (stampDuty ?? 0));
      const close = (a: number, b: number): boolean =>
        Math.abs(a - b) <= tolerance(3);
      if (
        !close(totals.amountDue, expected) &&
        !close(totals.amountDue, withoutStamp)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['totals', 'amountDue'],
          message: `amountDue ${totals.amountDue} does not match gross ${totals.gross} minus withholding tax${splitPayment ? ' minus split-payment VAT' : ''} (expected ${expected}${stampDuty ? ` or ${withoutStamp}` : ''}).`,
        });
      }
    }
    if (withholdingTax !== null && withholdingTax.amount < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['withholdingTax', 'amount'],
        message: 'Withholding amount must be positive.',
      });
    }
  },
);

export type ItalianInvoice = z.infer<typeof italianInvoiceSchema>;
