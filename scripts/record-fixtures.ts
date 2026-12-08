/**
 * Records real Claude API responses for a few eval documents, so tests can
 * replay them in CI without an API key or network.
 *
 *   npm run build && node scripts/record-fixtures.ts
 *
 * Needs ANTHROPIC_API_KEY (environment or .env). Costs a few cents per run.
 * The recorded request keeps a hash of the document instead of its bytes.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
// Imports the build output: Node runs this script directly and cannot resolve src/*.js to .ts.
import { anthropic } from '../dist/anthropic.js';
import {
  bundledSchemas,
  extract,
  type BundledSchemaName,
} from '../dist/index.js';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'test', 'fixtures', 'recordings');

const CASES: Array<{ id: string; file: string; schema: BundledSchemaName }> = [
  {
    id: 'invoice-it-basic',
    file: 'eval/documents/invoice-it-basic.pdf',
    schema: 'italian-invoice',
  },
  {
    id: 'receipt-photo',
    file: 'eval/documents/receipt-photo.jpg',
    schema: 'receipt',
  },
  {
    id: 'ddt-carrier',
    file: 'eval/documents/ddt-carrier.pdf',
    schema: 'delivery-note',
  },
];

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** Replaces base64 document data with its hash, keeping the request readable and small. */
function redact(body: unknown): unknown {
  return JSON.parse(JSON.stringify(body), (key, value: unknown) =>
    key === 'data' && typeof value === 'string' && value.length > 200
      ? `<sha256:${sha256(value)} length:${value.length}>`
      : value,
  ) as unknown;
}

if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));
await mkdir(OUT, { recursive: true });

for (const c of CASES) {
  const exchanges: Array<{
    request: unknown;
    status: number;
    response: unknown;
  }> = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    const body: unknown = await response.clone().json();
    exchanges.push({
      request: redact(JSON.parse(init?.body as string)),
      status: response.status,
      response: body,
    });
    return response;
  };
  const provider = anthropic({
    client: new Anthropic({ fetch: recordingFetch, maxRetries: 0 }),
  });
  const result = await extract(
    join(ROOT, c.file),
    bundledSchemas[c.schema].schema,
    { provider },
  );
  await writeFile(
    join(OUT, `${c.id}.json`),
    `${JSON.stringify({ case: c, recordedAt: new Date().toISOString(), exchanges }, null, 2)}\n`,
  );
  console.log(
    `${c.id}: ${result.attempts} attempt(s), ${result.usage.inputTokens} in / ${result.usage.outputTokens} out, ~$${result.costUsd?.toFixed(4)}`,
  );
}
