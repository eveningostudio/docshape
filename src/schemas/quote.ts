import * as z from 'zod';
import {
  checkTotals,
  currency,
  isoDate,
  lineItemSchema,
  partySchema,
  totalsSchema,
  vatSummarySchema,
} from './common.js';

/** Quote / estimate (preventivo, offerta, Angebot). */
export const quoteSchema = z
  .object({
    number: z.string().nullable(),
    date: isoDate('Quote date'),
    validUntil: isoDate(
      'Expiry date of the offer, computed only if printed as a date',
    ).nullable(),
    currency,
    seller: partySchema,
    buyer: partySchema,
    subject: z.string().nullable().describe('Subject or title of the quote'),
    lines: z.array(lineItemSchema),
    vatBreakdown: z.array(vatSummarySchema),
    totals: totalsSchema,
    conditions: z
      .string()
      .nullable()
      .describe('Payment, delivery and other terms, summarised verbatim'),
  })
  .superRefine(checkTotals);

export type Quote = z.infer<typeof quoteSchema>;
