import * as z from 'zod';
import { isCap, isCodiceFiscale, isIban, isPartitaIva } from 'zod-italia';
import {
  checkTotals,
  isValidIban,
  partySchema,
  round2,
  tolerance,
} from './common.js';
import { invoiceObject } from './invoice.js';

// zod-italia expects the canonical form (uppercase, no spaces). The model is
// asked for that already; normalizing here means a stray space or a lowercase
// letter doesn't cost a repair turn.
const canonical = (value: string): string =>
  value.replace(/\s/g, '').toUpperCase();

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

/**
 * Italian invoice (fattura): the generic invoice plus fields required by Italian
 * e-invoicing. Partita IVA, codice fiscale, Italian IBAN and CAP are checked
 * with zod-italia; the amount due is checked against withholding tax, split
 * payment and stamp duty.
 */
export const italianInvoiceSchema = italianInvoiceObject.superRefine(
  (invoice, ctx) => {
    checkTotals(invoice, ctx);

    for (const role of ['seller', 'buyer'] as const) {
      const { vatId, taxCode, address } = invoice[role];
      const vat = vatId === null ? null : canonical(vatId);
      const italian =
        address?.country === 'IT' || vat?.startsWith('IT') === true;

      if (italian && vat !== null && !isPartitaIva(vat.replace(/^IT/, ''))) {
        ctx.addIssue({
          code: 'custom',
          path: [role, 'vatId'],
          message: `${vatId} is not a valid partita IVA (wrong check digit or length). Re-read each digit.`,
        });
      }
      if (
        taxCode !== null &&
        !isCodiceFiscale(canonical(taxCode), { allowNumeric: true })
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [role, 'taxCode'],
          message: `${taxCode} is not a valid codice fiscale (16 characters with a matching check letter, or 11 digits). Re-read each character.`,
        });
      }
      if (
        address?.country === 'IT' &&
        address.postalCode !== null &&
        !isCap(address.postalCode.trim())
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [role, 'address', 'postalCode'],
          message: `${address.postalCode} is not an Italian CAP: it must be 5 digits.`,
        });
      }
    }

    // invoiceObject already checks the IBAN check digits for every country.
    // An Italian IBAN also has a fixed length and a CIN check letter, which
    // catch misreads the check digits let through. Only report it when the
    // check digits pass, so one misread doesn't produce two issues.
    const iban = invoice.payment?.iban;
    if (
      iban != null &&
      isValidIban(iban) &&
      canonical(iban).startsWith('IT') &&
      !isIban(canonical(iban))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['payment', 'iban'],
        message: `${iban} is not a valid Italian IBAN (27 characters, and the CIN letter after the check digits must match the rest). Re-read every character.`,
      });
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
