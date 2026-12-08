/**
 * Keep documents on your machine: a local vision model served by Ollama.
 *
 *   ollama pull qwen2.5vl:7b
 *   node examples/local-ollama.ts eval/documents/receipt-photo.jpg
 *
 * Needs the optional dependency `openai` (and `unpdf` for PDFs in text mode).
 */
import { extract, receiptSchema } from '@eveningostudio/docshape';
import { openaiCompatible } from '@eveningostudio/docshape/openai';

const local = openaiCompatible({
  name: 'ollama',
  baseURL: 'http://localhost:11434/v1',
  apiKey: 'ollama', // Ollama ignores it, the SDK requires one
  model: process.env['OLLAMA_MODEL'] ?? 'qwen2.5vl:7b',
  pdf: 'text', // local models don't read PDFs: send the text layer extracted locally
});

const { data, durationMs } = await extract(
  process.argv[2] ?? 'eval/documents/receipt-photo.jpg',
  receiptSchema,
  {
    provider: local,
    maxRepairs: 2, // small models benefit from a second repair; it costs nothing locally
  },
);

console.log(data);
console.log(`${(durationMs / 1000).toFixed(1)}s, nothing left this machine`);
