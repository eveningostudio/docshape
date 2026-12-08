import * as z from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { zodResponseFormat } from 'openai/helpers/zod';
import { describe, expect, expectTypeOf, test } from 'vitest';
import {
  bundledSchemas,
  deliveryNoteSchema,
  invoiceObject,
  checkTotals,
  isValidIban,
  italianInvoiceSchema,
  quoteSchema,
  receiptSchema,
  type Invoice,
  type ItalianInvoice,
} from './index.js';

const party = (name: string, vatId: string | null, country = 'IT') => ({
  name,
  vatId,
  address: {
    street: 'Via Roma 1',
    postalCode: '20121',
    city: 'Milano',
    province: 'MI',
    country,
  },
  email: null,
});

const invoice = (): ItalianInvoice => ({
  documentType: 'invoice',
  number: '2026/0042',
  issueDate: '2026-11-30',
  dueDate: '2026-12-31',
  currency: 'EUR',
  seller: {
    ...party('Rossi Consulting Srl', 'IT01234567897'),
    taxCode: '01234567897',
  },
  buyer: {
    ...party('Bianchi SpA', '12345678903'),
    taxCode: 'BNCMRA80A01F205D',
  },
  lines: [
    {
      description: 'Consulting',
      quantity: 10,
      unit: 'h',
      unitPrice: 80,
      discountPercent: null,
      vatRate: 22,
      amount: 800,
    },
    {
      description: 'Travel',
      quantity: null,
      unit: null,
      unitPrice: null,
      discountPercent: null,
      vatRate: 22,
      amount: 45.5,
    },
  ],
  vatBreakdown: [
    { rate: 22, taxableAmount: 845.5, vatAmount: 186.01, exemptionNote: null },
  ],
  totals: { net: 845.5, vat: 186.01, gross: 1031.51, amountDue: null },
  payment: {
    method: 'Bank transfer',
    iban: 'IT60X0542811101000000123456',
    terms: '30 days',
  },
  notes: null,
  documentTypeCode: 'TD01',
  sdiRecipientCode: 'M5UXCR1',
  pec: null,
  withholdingTax: null,
  stampDuty: null,
  splitPayment: false,
});

const messages = (result: z.ZodSafeParseResult<unknown>): string[] =>
  result.success
    ? []
    : result.error.issues.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      );

describe('italianInvoiceSchema', () => {
  test('accepts a consistent invoice', () => {
    expect(messages(italianInvoiceSchema.safeParse(invoice()))).toEqual([]);
  });

  test('infers a precise type', () => {
    expectTypeOf<ItalianInvoice['documentType']>().toEqualTypeOf<
      'invoice' | 'credit_note' | 'proforma'
    >();
    expectTypeOf<ItalianInvoice['withholdingTax']>().toEqualTypeOf<{
      rate: number;
      amount: number;
    } | null>();
    expectTypeOf<ItalianInvoice>().toExtend<Invoice>();
  });

  test('flags line amounts that do not add up to the net total', () => {
    const value = invoice();
    value.lines[1]!.amount = 54.5;
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'totals.net: Line amounts add up to 854.5, but totals.net is 845.5. Check line amounts, discount lines and totals.net.',
    ]);
  });

  test('flags VAT breakdown and gross inconsistencies', () => {
    const value = invoice();
    value.totals.vat = 168.01;
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'totals.vat: VAT breakdown adds up to 186.01, but totals.vat is 168.01.',
      'totals.gross: net + vat = 1013.51, but totals.gross is 1031.51.',
    ]);
  });

  test('tolerates cent rounding differences', () => {
    const value = invoice();
    value.totals.gross = 1031.52;
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
  });

  test('checks the partita IVA check digit for Italian parties only', () => {
    const value = invoice();
    value.seller.vatId = 'IT01234567890';
    value.buyer = {
      ...value.buyer,
      ...party('GmbH', 'DE123456789', 'DE'),
      taxCode: null,
    };
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'seller.vatId: IT01234567890 is not a valid partita IVA (wrong check digit or length). Re-read each digit.',
    ]);
  });

  test('checks the codice fiscale check letter', () => {
    const value = invoice();
    value.buyer.taxCode = 'BNCMRA80A01F205X';
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'buyer.taxCode: BNCMRA80A01F205X is not a valid codice fiscale (16 characters with a matching check letter, or 11 digits). Re-read each character.',
    ]);
    value.buyer.taxCode = 'BNCMRA80A01';
    expect(messages(italianInvoiceSchema.safeParse(value))).toHaveLength(1);
  });

  test('accepts a numeric codice fiscale only with a valid check digit', () => {
    const value = invoice();
    value.buyer.taxCode = '80012340750';
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
    value.buyer.taxCode = '80012340752';
    expect(messages(italianInvoiceSchema.safeParse(value))[0]).toMatch(
      /^buyer.taxCode: 80012340752 is not a valid codice fiscale/,
    );
  });

  test('tolerates spaces and lowercase in identifiers', () => {
    const value = invoice();
    value.seller.vatId = 'it 01234567897';
    value.buyer.taxCode = 'bncmra 80a01 f205d';
    value.payment!.iban = 'IT60 X054 2811 1010 0000 0123 456';
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([]);
  });

  test('checks the CIN letter of an Italian IBAN', () => {
    const value = invoice();
    // Check digits are right, the CIN letter is not: only the Italian check sees it.
    value.payment!.iban = 'IT42L1234512345123456789012';
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'payment.iban: IT42L1234512345123456789012 is not a valid Italian IBAN (27 characters, and the CIN letter after the check digits must match the rest). Re-read every character.',
    ]);
  });

  test('reports a wrong IBAN check digit once', () => {
    const value = invoice();
    value.payment!.iban = 'IT61X0542811101000000123456';
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'payment.iban: IBAN check digits do not match: re-read every character from the document.',
    ]);
  });

  test('leaves foreign IBANs to the generic check', () => {
    const value = invoice();
    value.payment!.iban = 'DE89370400440532013000';
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
  });

  test('checks the CAP of Italian addresses only', () => {
    const value = invoice();
    value.seller.address!.postalCode = '2012';
    expect(messages(italianInvoiceSchema.safeParse(value))).toEqual([
      'seller.address.postalCode: 2012 is not an Italian CAP: it must be 5 digits.',
    ]);
    value.seller.address!.postalCode = '20121';
    value.buyer = {
      ...value.buyer,
      ...party('Ltd', null, 'GB'),
      taxCode: null,
    };
    value.buyer.address!.postalCode = 'SW1A 1AA';
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
  });

  test('checks amount due against withholding tax, split payment and stamp duty', () => {
    const value = invoice();
    value.withholdingTax = { rate: 20, amount: 169.1 };
    value.stampDuty = 2;
    value.totals.amountDue = round(1031.51 - 169.1 + 2);
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
    value.totals.amountDue = round(1031.51 - 169.1);
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);

    value.withholdingTax = null;
    value.stampDuty = null;
    value.splitPayment = true;
    value.totals.amountDue = 845.5;
    expect(italianInvoiceSchema.safeParse(value).success).toBe(true);
    value.totals.amountDue = 1031.51;
    expect(messages(italianInvoiceSchema.safeParse(value))[0]).toMatch(
      /^totals.amountDue: .*split-payment VAT/,
    );
  });

  test('rejects a negative withholding amount', () => {
    const value = invoice();
    value.withholdingTax = { rate: 20, amount: -10 };
    expect(messages(italianInvoiceSchema.safeParse(value))).toContain(
      'withholdingTax.amount: Withholding amount must be positive.',
    );
  });
});

const round = (n: number): number => Math.round(n * 100) / 100;

describe('isValidIban', () => {
  test('accepts valid IBANs, with or without spaces', () => {
    for (const value of [
      'IT60X0542811101000000123456',
      'IT42 L123 4512 3451 2345 6789 012',
      'DE89370400440532013000',
      'GB82WEST12345698765432',
    ])
      expect(isValidIban(value)).toBe(true);
  });

  test('rejects a dropped, added or changed character', () => {
    for (const value of [
      'IT29P03069096061000000012345', // one digit too many, as Sonnet 5.5 once read it
      'IT60X054281110100000012345',
      'IT60X0542811101000000123457',
      'not an iban',
    ])
      expect(isValidIban(value)).toBe(false);
  });

  test('an invalid IBAN fails the invoice schema with a hint for the repair turn', () => {
    const result = invoiceObject.shape.payment.safeParse({
      method: null,
      iban: 'IT29P03069096061000000012345',
      terms: null,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('re-read');
  });
});

describe('extending schemas', () => {
  test('checkTotals works on any schema with the totals shape', () => {
    const custom = invoiceObject
      .extend({ purchaseOrder: z.string().nullable() })
      .superRefine(checkTotals);
    const base = invoiceObject.strip().parse(invoice());
    expect(custom.safeParse({ ...base, purchaseOrder: 'PO-7' }).success).toBe(
      true,
    );
    expect(
      custom.safeParse({
        ...base,
        purchaseOrder: 'PO-7',
        totals: { ...base.totals, net: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('other schemas', () => {
  test('delivery note requires a carrier name when transport is by carrier', () => {
    const note = {
      number: 'DDT 118',
      date: '2026-11-28',
      sender: party('Rossi Srl', '01234567897'),
      recipient: party('Bianchi SpA', '12345678903'),
      deliveryAddress: null,
      transportReason: 'Vendita',
      transportBy: 'carrier',
      carrier: null,
      transportStart: '2026-11-28T09:30',
      packages: 3,
      grossWeightKg: 42.5,
      goodsAppearance: 'Cartoni',
      items: [{ code: 'A-1', description: 'Viti', quantity: 0, unit: 'pz' }],
      orderReference: null,
    };
    expect(messages(deliveryNoteSchema.safeParse(note))).toEqual([
      'carrier: Transport is by carrier but no carrier name was extracted. Look for "vettore".',
      'items.0.quantity: Quantity must be positive.',
    ]);
  });

  test('receipt items must add up to the total', () => {
    const receipt = {
      merchant: { name: 'Bar Centrale', vatId: null, address: null },
      date: '2026-12-01',
      time: '08:15',
      receiptNumber: '0042-0007',
      currency: 'EUR',
      items: [
        { description: 'Caffè', quantity: 2, amount: 2.4 },
        { description: 'Cornetto', quantity: 1, amount: 1.5 },
      ],
      total: 3.9,
      vatTotal: 0.35,
      paymentMethod: 'card',
    };
    expect(receiptSchema.safeParse(receipt).success).toBe(true);
    expect(
      messages(receiptSchema.safeParse({ ...receipt, total: 4.9 }))[0],
    ).toMatch(/^total: Items add up to 3.9/);
    expect(
      receiptSchema.safeParse({ ...receipt, items: [], total: 4.9 }).success,
    ).toBe(true);
  });

  test('quote reuses the totals checks', () => {
    const { lines, vatBreakdown, totals, seller, buyer } = invoice();
    const quote = {
      number: 'P-12',
      date: '2026-10-01',
      validUntil: '2026-10-31',
      currency: 'EUR',
      seller,
      buyer,
      subject: null,
      lines,
      vatBreakdown,
      totals,
      conditions: null,
    };
    expect(quoteSchema.safeParse(quote).success).toBe(true);
    expect(
      quoteSchema.safeParse({ ...quote, totals: { ...totals, gross: 1 } })
        .success,
    ).toBe(false);
  });
});

describe('structured outputs compatibility', () => {
  test.each(Object.entries(bundledSchemas))(
    '%s converts for Claude and OpenAI',
    (name, { schema }) => {
      expect(zodOutputFormat(schema).schema).toMatchObject({ type: 'object' });
      expect(
        zodResponseFormat(schema, name.replace('-', '_')).json_schema.schema,
      ).toMatchObject({ type: 'object' });
    },
  );
});
