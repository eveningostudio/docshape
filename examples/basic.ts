/**
 * Extract an Italian invoice with the default provider (Claude).
 *
 *   ANTHROPIC_API_KEY=... node examples/basic.ts eval/documents/invoice-it-basic.pdf
 */
import { extract, italianInvoiceSchema } from '@eveningostudio/docshape';

const file = process.argv[2] ?? 'eval/documents/invoice-it-basic.pdf';
const { data, attempts, usage, costUsd } = await extract(
  file,
  italianInvoiceSchema,
);

// `data` is fully typed: ItalianInvoice, inferred from the schema.
console.log(`${data.seller.name} -> ${data.buyer.name}`);
console.log(
  `Invoice ${data.number} of ${data.issueDate}: ${data.totals.gross} ${data.currency}`,
);
for (const line of data.lines)
  console.log(`  ${line.description}: ${line.amount}`);
if (data.withholdingTax) console.log(`Ritenuta: ${data.withholdingTax.amount}`);
console.log(
  `${attempts} call(s), ${usage.inputTokens} input tokens, ~$${costUsd?.toFixed(4) ?? '?'}`,
);
