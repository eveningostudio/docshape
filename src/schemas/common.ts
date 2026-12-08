import * as z from 'zod';

/**
 * Amounts are numbers in the document currency (major units, e.g. 12.5 = €12.50).
 * The model reads printed values; consistency checks below use a tolerance,
 * so binary floating point never causes a false failure. See docs/adr/0002.
 */
export const amount = (description: string): z.ZodNumber =>
  z.number().describe(description);

export const currency: z.ZodString = z
  .string()
  .length(3)
  .regex(/^[A-Z]{3}$/)
  .describe(
    'ISO 4217 currency code, e.g. EUR. Infer it from symbols (€ = EUR, £ = GBP, CHF...).',
  );

export const isoDate = (description: string): z.ZodISODate =>
  z.iso.date().describe(description);

export const addressSchema = z
  .object({
    street: z.string().nullable().describe('Street and number'),
    postalCode: z.string().nullable(),
    city: z.string().nullable(),
    province: z
      .string()
      .nullable()
      .describe('Province or region code, e.g. MI for Milano'),
    country: z
      .string()
      .length(2)
      .nullable()
      .describe(
        'ISO 3166-1 alpha-2 country code (IT, DE...), inferred from the address or VAT prefix',
      ),
  })
  .describe('Postal address');

export const partySchema = z.object({
  name: z.string().describe('Legal or trade name of the company or person'),
  vatId: z
    .string()
    .nullable()
    .describe(
      'VAT number exactly as printed, without spaces, including the country prefix if printed',
    ),
  address: addressSchema.nullable(),
  email: z.string().nullable(),
});

export const lineItemSchema = z.object({
  description: z.string(),
  quantity: z.number().nullable(),
  unit: z
    .string()
    .nullable()
    .describe('Unit of measure as printed (pz, kg, h...)'),
  unitPrice: z.number().nullable().describe('Net unit price'),
  discountPercent: z
    .number()
    .nullable()
    .describe(
      'Line discount in percent. null when the line shows no discount (an empty discount column is null, not 0)',
    ),
  vatRate: z
    .number()
    .nullable()
    .describe('VAT rate in percent, e.g. 22 for 22%'),
  amount: z
    .number()
    .describe(
      'Net line total as printed (after line discount, before VAT); negative for discount lines',
    ),
});

export const vatSummarySchema = z.object({
  rate: z
    .number()
    .describe('VAT rate in percent; 0 for exempt or reverse charge'),
  taxableAmount: z.number(),
  vatAmount: z.number(),
  exemptionNote: z
    .string()
    .nullable()
    .describe(
      'Legal reference printed for 0% rates, e.g. "Art. 15 DPR 633/72" or "reverse charge"',
    ),
});

export const totalsSchema = z.object({
  net: z.number().describe('Total taxable amount (imponibile), before VAT'),
  vat: z.number().describe('Total VAT'),
  gross: z.number().describe('Document total including VAT'),
  amountDue: z
    .number()
    .nullable()
    .describe(
      'Amount to pay, when printed and different from gross (after withholding tax, deposits...)',
    ),
});

export type Party = z.infer<typeof partySchema>;
export type LineItem = z.infer<typeof lineItemSchema>;

/** Maximum difference accepted between a printed total and the sum of its parts. */
export const tolerance = (parts: number): number =>
  0.01 * Math.max(1, parts) + 0.005;

export const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** ISO 13616 IBAN check (mod 97), ignoring spaces. */
export function isValidIban(value: string): boolean {
  const iban = value.replaceAll(' ', '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits)
      remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Shape needed by `checkTotals`: any schema with these fields can reuse the checks. */
export interface TotalsShape {
  lines: readonly { amount: number }[];
  vatBreakdown: readonly { taxableAmount: number; vatAmount: number }[];
  totals: { net: number; vat: number; gross: number };
}

/**
 * Business rules shared by invoices and quotes, written once for any object
 * that has the `TotalsShape` fields (generic over the concrete schema).
 */
export function checkTotals<T extends TotalsShape>(
  value: T,
  ctx: z.core.$RefinementCtx<T>,
): void {
  const { lines, vatBreakdown, totals } = value;
  if (lines.length > 0) {
    const linesNet = round2(sum(lines.map((line) => line.amount)));
    if (Math.abs(linesNet - totals.net) > tolerance(lines.length)) {
      ctx.addIssue({
        code: 'custom',
        path: ['totals', 'net'],
        message: `Line amounts add up to ${linesNet}, but totals.net is ${totals.net}. Check line amounts, discount lines and totals.net.`,
      });
    }
  }
  if (vatBreakdown.length > 0) {
    const breakdownVat = round2(sum(vatBreakdown.map((row) => row.vatAmount)));
    if (Math.abs(breakdownVat - totals.vat) > tolerance(vatBreakdown.length)) {
      ctx.addIssue({
        code: 'custom',
        path: ['totals', 'vat'],
        message: `VAT breakdown adds up to ${breakdownVat}, but totals.vat is ${totals.vat}.`,
      });
    }
  }
  if (Math.abs(round2(totals.net + totals.vat) - totals.gross) > tolerance(2)) {
    ctx.addIssue({
      code: 'custom',
      path: ['totals', 'gross'],
      message: `net + vat = ${round2(totals.net + totals.vat)}, but totals.gross is ${totals.gross}.`,
    });
  }
}
