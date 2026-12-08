import * as z from 'zod';
import { addressSchema, isoDate, partySchema } from './common.js';

/** Delivery note / transport document (DDT, documento di trasporto, Lieferschein). */
export const deliveryNoteSchema = z
  .object({
    number: z.string(),
    date: isoDate('Document date'),
    sender: partySchema.describe('Mittente / cedente'),
    recipient: partySchema.describe('Destinatario / cessionario'),
    deliveryAddress: addressSchema
      .nullable()
      .describe(
        'Luogo di destinazione, only if different from the recipient address',
      ),
    transportReason: z
      .string()
      .nullable()
      .describe(
        'Causale del trasporto as printed (vendita, conto visione, reso, conto lavorazione...)',
      ),
    transportBy: z
      .enum(['sender', 'recipient', 'carrier'])
      .nullable()
      .describe(
        'Trasporto a cura del: mittente = sender, destinatario = recipient, vettore = carrier',
      ),
    carrier: z
      .string()
      .nullable()
      .describe('Carrier (vettore) name, when transport is by carrier'),
    transportStart: z
      .string()
      .nullable()
      .describe(
        'Start of transport (data e ora inizio trasporto) as ISO 8601 date or date-time',
      ),
    packages: z
      .number()
      .int()
      .nullable()
      .describe('Number of packages (colli)'),
    grossWeightKg: z
      .number()
      .nullable()
      .describe('Gross weight in kg (peso lordo)'),
    goodsAppearance: z
      .string()
      .nullable()
      .describe('Aspetto esteriore dei beni (cartoni, pallet, sfuso...)'),
    items: z.array(
      z.object({
        code: z.string().nullable().describe('Item code / SKU'),
        description: z.string(),
        quantity: z.number(),
        unit: z.string().nullable(),
      }),
    ),
    orderReference: z
      .string()
      .nullable()
      .describe('Customer order number referenced on the document'),
  })
  .superRefine((note, ctx) => {
    if (note.transportBy === 'carrier' && note.carrier === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['carrier'],
        message:
          'Transport is by carrier but no carrier name was extracted. Look for "vettore".',
      });
    }
    note.items.forEach((item, index) => {
      if (item.quantity <= 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'quantity'],
          message: 'Quantity must be positive.',
        });
      }
    });
  });

export type DeliveryNote = z.infer<typeof deliveryNoteSchema>;
