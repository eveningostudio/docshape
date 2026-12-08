/**
 * A small accounts-payable job: read every invoice in a folder, write one CSV
 * row per invoice, and list the ones a person must check.
 *
 *   node examples/folder-to-csv.ts ./inbox > invoices.csv
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createExtractor,
  italianInvoiceSchema,
} from '@eveningostudio/docshape';
import { anthropic } from '@eveningostudio/docshape/anthropic';

const folder = process.argv[2] ?? 'eval/documents';
const extractor = createExtractor({ provider: anthropic({ effort: 'low' }) });
const files = (await readdir(folder)).filter((name) =>
  /\.(pdf|png|jpe?g|webp)$/i.test(name),
);

const csv = (values: Array<string | number | null>): string =>
  values
    .map((v) => (v === null ? '' : `"${String(v).replaceAll('"', '""')}"`))
    .join(',');

console.log(
  csv([
    'file',
    'number',
    'date',
    'seller',
    'seller_vat',
    'net',
    'vat',
    'gross',
    'due',
  ]),
);
const toReview: string[] = [];
let totalCost = 0;

for (const file of files) {
  const result = await extractor.safeExtract(
    join(folder, file),
    italianInvoiceSchema,
  );
  if (!result.ok) {
    toReview.push(
      `${file}: ${result.error.code} ${result.error.message.split('\n')[0] ?? ''}`,
    );
    continue;
  }
  const { data: d, costUsd } = result.value;
  totalCost += costUsd ?? 0;
  console.log(
    csv([
      file,
      d.number,
      d.issueDate,
      d.seller.name,
      d.seller.vatId,
      d.totals.net,
      d.totals.vat,
      d.totals.gross,
      d.totals.amountDue ?? d.totals.gross,
    ]),
  );
}

console.error(
  `${files.length - toReview.length}/${files.length} extracted, ~$${totalCost.toFixed(4)}`,
);
if (toReview.length > 0)
  console.error(`To review:\n  ${toReview.join('\n  ')}`);
