import * as z from 'zod';
import { currency, isoDate, round2, sum, tolerance } from './common.js';

/** Till receipt (scontrino / documento commerciale) or simple sales receipt. */
export const receiptSchema = z
  .object({
    merchant: z.object({
      name: z.string(),
      vatId: z.string().nullable(),
      address: z.string().nullable().describe('Address as a single line'),
    }),
    date: isoDate('Purchase date'),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}(:\d{2})?$/)
      .nullable()
      .describe('Purchase time HH:MM'),
    receiptNumber: z.string().nullable(),
    currency,
    items: z.array(
      z.object({
        description: z.string(),
        quantity: z.number().nullable(),
        amount: z
          .number()
          .describe('Line total including VAT; negative for discounts'),
      }),
    ),
    total: z.number().describe('Total paid, including VAT'),
    vatTotal: z.number().nullable().describe('Total VAT if printed'),
    paymentMethod: z.enum(['cash', 'card', 'other']).nullable(),
  })
  .superRefine((receipt, ctx) => {
    if (receipt.items.length === 0) return;
    const itemsTotal = round2(sum(receipt.items.map((item) => item.amount)));
    if (
      Math.abs(itemsTotal - receipt.total) > tolerance(receipt.items.length)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['total'],
        message: `Items add up to ${itemsTotal}, but total is ${receipt.total}. Check for missed items or discounts.`,
      });
    }
  });

export type Receipt = z.infer<typeof receiptSchema>;
