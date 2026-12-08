# docshape

[![CI](https://github.com/eveningostudio/docshape/actions/workflows/ci.yml/badge.svg)](https://github.com/eveningostudio/docshape/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Turn invoices, delivery notes (DDT), receipts and quotes into typed objects.
You pass a PDF, a photo or a text file and a [Zod 4](https://zod.dev) schema;
an LLM reads the document and docshape returns data that has passed the
schema, business rules included (totals add up, VAT numbers have a valid
check digit). When the answer fails validation, the model gets the exact
errors back and one more try.

- TypeScript library and CLI, ESM, Node.js 22.12+
- Claude by default; any OpenAI-compatible API (OpenAI, Mistral, a local Ollama) as an option
- Bundled schemas for European invoices and Italian _fatture_ (ritenuta, bollo, split payment, codice destinatario SDI)
- Typed errors as a discriminated union, so failures are handled in a `switch`, not by parsing messages
- Token usage and an estimated cost on every result
- A synthetic eval set of 13 documents (PDFs, a scan, a phone photo) with hand-written expected values

![An eval invoice next to the typed object the italian-invoice schema describes](docs/images/input-output.png)

_Left: a synthetic invoice from the eval set. Right: its hand-written
expected values, abridged. This is the target docshape is measured against,
not a captured model answer; see [Accuracy](#accuracy)._

## Install

```bash
npm install docshape zod @anthropic-ai/sdk
```

`zod` is a peer dependency. The provider SDKs are optional peers: install
`@anthropic-ai/sdk` for Claude, or `openai` (and `unpdf` to send PDFs as
text) for OpenAI-compatible APIs.

Put your key in the environment or in a `.env` file (the CLI loads it):

```bash
ANTHROPIC_API_KEY=...
```

## Quick start

```ts
import { extract, italianInvoiceSchema } from 'docshape';

const { data, attempts, costUsd } = await extract(
  'fattura-17.pdf',
  italianInvoiceSchema,
);

data.seller.vatId; // string | null, check digit already verified
data.totals.amountDue; // gross − ritenuta − split-payment VAT ± bollo, verified
data.lines[0]?.amount; // number
```

`data` has the schema's output type. If the model's answer does not fit the
schema after the repair turn, `extract` throws; nothing unvalidated reaches
your code.

Input can be a file path, a `file:` URL, a `Uint8Array`, or
`{ data, mediaType, name? }`. Supported types: PDF, PNG, JPEG, WebP, GIF and
plain text (`.txt`, `.md`, `.csv`, `.eml`). The media type is detected from
the file's bytes, not its extension.

### Handle failures without try/catch

```ts
import { safeExtract, invoiceSchema } from 'docshape';

const result = await safeExtract(file, invoiceSchema);
if (result.ok) {
  save(result.value.data);
} else {
  switch (result.error.code) {
    case 'VALIDATION_FAILED': // the model's best answer is on error.lastOutput
      queueForReview(file, result.error.issues, result.error.lastOutput);
      break;
    case 'REFUSED':
    case 'TRUNCATED':
    case 'PROVIDER_ERROR': // error.retryable tells 429/5xx apart from a bad request
    case 'UNSUPPORTED_INPUT':
    case 'ABORTED':
      log(result.error);
  }
}
```

Every error extends `ExtractionError` and carries the `usage` spent before it
happened, so failed calls still show up in your cost tracking.

### Shared defaults

```ts
import { createExtractor } from 'docshape';
import { anthropic } from 'docshape/anthropic';

const extractor = createExtractor({
  provider: anthropic({ model: 'claude-haiku-5-5', effort: 'low' }),
  maxRepairs: 2,
});
await extractor.extract(file, receiptSchema);
```

## CLI

![docshape CLI: listing schemas and extracting two invoices](docs/images/cli.svg)

```bash
npx docshape schemas                       # list bundled schemas
npx docshape schemas italian-invoice       # print one as JSON Schema
npx docshape extract inbox/*.pdf -s italian-invoice -o invoices.json
npx docshape extract scan.jpg -s ./my-schema.ts   # your own Zod schema
npx docshape eval                          # run the eval set
```

The summary line goes to stderr and the JSON to stdout (or `--out`), so the
output can be piped. Exit codes: `0` all documents extracted, `1` at least
one failed, `2` usage error. `docshape --help` lists every option.

The screenshot is real CLI output, but the `extract` run used a local mock
server with canned replies (the second reply has a wrong total on purpose),
not a model.

## Providers

| Provider                                    | Import                             | Notes                                                                              |
| ------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| Claude API (default)                        | `docshape/anthropic`               | Native PDF and image input, structured outputs, server-side refusal fallback       |
| Claude on Amazon Bedrock / Google Vertex AI | `docshape/anthropic` with `client` | Pass an `AnthropicBedrockMantle` or `AnthropicVertex` client; EU regions available |
| OpenAI, Mistral, Groq, …                    | `docshape/openai`                  | Any API that speaks Chat Completions with `json_schema` response format            |
| Ollama, LM Studio, vLLM (local)             | `docshape/openai` with `baseURL`   | Documents never leave your machine                                                 |

```ts
import { anthropic } from 'docshape/anthropic';

anthropic(); // claude-opus-5-5, effort as the model default
anthropic({ model: 'claude-sonnet-5-5', effort: 'low', maxTokens: 8000 });
```

```ts
import { openaiCompatible } from 'docshape/openai';

const local = openaiCompatible({
  baseURL: 'http://localhost:11434/v1',
  apiKey: 'ollama',
  model: 'qwen2.5vl:7b',
  pdf: 'text', // send the PDF's text layer, extracted locally with unpdf
});
```

A provider is a small interface (`startSession` / `send`), so adding another
one is about a hundred lines. See
[ADR 0001](docs/adr/0001-provider-interface.md).

## Schemas

| Name              | Export                 | Business rules checked                                                                                             |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `invoice`         | `invoiceSchema`        | Lines sum to net, VAT breakdown sums to VAT, net + VAT = gross                                                     |
| `italian-invoice` | `italianInvoiceSchema` | The above, plus partita IVA check digit, codice fiscale format, amount due after ritenuta, split payment and bollo |
| `delivery-note`   | `deliveryNoteSchema`   | Positive quantities, carrier present when transport is by carrier                                                  |
| `receipt`         | `receiptSchema`        | Items sum to the total                                                                                             |
| `quote`           | `quoteSchema`          | Same totals checks as invoices                                                                                     |

Totals are compared with a tolerance of one cent per summed line, because
documents round per line.

Extend a bundled schema and keep its rules:

```ts
import * as z from 'zod';
import { checkTotals, invoiceObject } from 'docshape';

const purchaseInvoice = invoiceObject
  .extend({
    purchaseOrder: z
      .string()
      .nullable()
      .describe('Our PO number, if referenced'),
    costCenter: z.enum(['IT', 'MARKETING', 'OPERATIONS', 'OTHER']),
  })
  .superRefine(checkTotals);
```

Field descriptions (`.describe()`) go to the model as part of the JSON
Schema, so they are the place for hints. Fields that may be missing on a
document should be `.nullable()`: the prompt tells the model to return
`null` rather than guess.

## Examples

Runnable scripts in [`examples/`](examples), each against the eval documents:

- [`basic.ts`](examples/basic.ts): one Italian invoice with the default provider
- [`custom-schema.ts`](examples/custom-schema.ts): an extended schema and exhaustive error handling
- [`folder-to-csv.ts`](examples/folder-to-csv.ts): a folder of invoices to CSV, with a list of documents to review
- [`local-ollama.ts`](examples/local-ollama.ts): a local vision model through Ollama
- [`eu-bedrock.ts`](examples/eu-bedrock.ts): Claude on Amazon Bedrock in `eu-central-1`

```bash
node examples/basic.ts eval/documents/invoice-it-basic.pdf
```

## Design decisions

The longer reasoning is in [`docs/adr`](docs/adr).

- **Validation is the contract, not the prompt.** The model's answer is
  parsed with your Zod schema, refinements included. On failure, the model
  sees `z.prettifyError` output and the instruction to report values as
  printed, then gets one more turn in the same conversation. A document that
  is itself wrong (a total that doesn't add up) ends as `VALIDATION_FAILED`
  with the model's answer attached, instead of being "fixed" by the model.
  ([ADR 0003](docs/adr/0003-validation-and-repair.md))
- **Amounts are numbers.** Two decimals as `number` is safe for reading and
  checking documents; convert to cents or a decimal type before doing
  accounting with them. ([ADR 0002](docs/adr/0002-amounts-as-numbers.md))
- **Structured outputs where they fit.** With Claude, the schema is sent as
  `output_config.format`, so the answer is valid JSON in the right shape.
  The API allows at most 16 nullable or union fields in such a schema, and
  the invoice schemas have about 30, so in `auto` mode the provider falls
  back to putting the JSON Schema in the system prompt when the API rejects
  it, and remembers that for the schema. Either way Zod checks the answer,
  including what JSON Schema can't express (sums, check digits).
- **No prompt caching by default.** Each document is a different prompt, and
  most extractions finish in one call, so the cache-write premium would cost
  more than the repair turns it saves. ([ADR 0006](docs/adr/0006-no-prompt-caching-by-default.md))
- **Tests never call a paid API.** See [Testing](#testing).
  ([ADR 0004](docs/adr/0004-testing-without-api-credits.md))

## Accuracy

The eval set in [`eval/`](eval) has 13 synthetic documents with fictional
data: Italian invoices (basic, professional with ritenuta, split payment,
forfettario with bollo, a scanned page), German and English reverse-charge
invoices, a French credit note, two DDTs, a phone photo and a text version of
a till receipt, and a quote. Each has a hand-written expected JSON. The
documents are generated by [`scripts/generate-eval.ts`](scripts/generate-eval.ts)
and are byte-for-byte reproducible.

```bash
npm run eval                          # Claude, default model
npx docshape eval -m claude-haiku-5-5 # another model
npx docshape eval --only receipt-photo,invoice-it-scan
```

The report scores every leaf field (numbers within one cent, strings
compared after Unicode and whitespace normalisation) and lists each
mismatch.

### Results

Default effort, run on 2026-12-08 (full reports:
[Opus 5.5](eval/results/2026-12-08-claude-opus-5-5.json),
[Haiku 5.5](eval/results/2026-12-08-claude-haiku-5-5.json)):

| Model              | Valid | All fields correct | Field accuracy | Repairs | Cost (13 docs) | Median time |
| ------------------ | ----: | -----------------: | -------------: | ------: | -------------: | ----------: |
| `claude-opus-5-5`  | 13/13 |              13/13 | 100% (595/595) |       0 |          $0.47 |       6.3 s |
| `claude-haiku-5-5` | 13/13 |              13/13 | 100% (595/595) |       0 |         $0.015 |       4.9 s |

Haiku 5.5's first run
([report](eval/results/2026-12-08-claude-haiku-5-5-before-descriptions.json))
scored 98.7% (587/595). Every amount, date, VAT number and IBAN was right;
it left the codice fiscale empty where an invoice prints one number as
"P.IVA / C.F.", skipped a printed split-payment note, and wrote `0` for an
empty discount column. Three field descriptions were made more precise
(`taxCode`, `notes`, `discountPercent`) and the second run had no misses.
Opus 5.5 was run again with the new descriptions and stayed at 100%.

Read this as "the pipeline works end to end", not as a promise about your
documents:

- The documents are synthetic and clean. Even the scan and the photo are far
  easier than a crumpled receipt or a fax.
- Both the prompt and the field descriptions were adjusted after runs on
  these same documents (details above and below), so the scores are
  optimistic.
- The first Opus 5.5 run found six wrong fields. Three were mistakes in
  the expected values (a note that is printed on the invoice, an email that
  isn't). The other three came from the prompt, which told the model to
  remove spaces from identifiers; it also removed them from a document
  number and an Irish postal code, and filled in a quantity of 1 that wasn't
  printed. The prompt was fixed and the set was run again. A prompt tuned
  on the same 13 documents it is measured on will look better here than on
  new ones.
- Sonnet 5.5 and other providers have not been measured yet.

## Costs

Every `Extraction` has `usage` (input, output and cache tokens) and
`costUsd`, an estimate from the price table in
[`src/providers/anthropic.ts`](src/providers/anthropic.ts). Prices are from
Anthropic's pricing page as of December 2026, in USD per million tokens:

| Model                       | Input | Output |
| --------------------------- | ----: | -----: |
| `claude-fable-5-2`          |     8 |     40 |
| `claude-opus-5-5` (default) |     4 |     20 |
| `claude-sonnet-5-5`         |     2 |     10 |
| `claude-haiku-5-5`          |  0.10 |   0.50 |

Measured on the eval set with Opus 5.5: a one-page invoice uses about
5,500–7,500 input tokens (the page, the prompt and the schema) and 400–1,150
output tokens, and costs $0.03–0.05. A receipt costs about $0.015. The whole
13-document run cost $0.47. A repair turn roughly doubles the cost of that
document. On Haiku 5.5 an invoice cost about $0.0015 and a
receipt under a tenth of a cent; the whole run cost $0.015.

For OpenAI-compatible providers, pass `pricing` to `openaiCompatible` to get
`costUsd`; without it the field is `undefined`.

## Privacy

Documents like invoices contain personal data. What docshape does and
doesn't do ([ADR 0005](docs/adr/0005-privacy.md)):

- It sends the document only to the provider you configure, and stores
  nothing.
- The Claude API processes data in the US or globally; it has no EU-only
  option. For EU data residency use Claude on Bedrock or Vertex AI in an EU
  region, or a local model.
- With a local model through Ollama, nothing leaves the machine.
- You are the controller: a data processing agreement with your provider and
  a legal basis for processing are still your job.

## Limits

- **Accuracy is not guaranteed.** Validation catches answers that are
  inconsistent, not answers that are consistent and wrong (a misread VAT
  number with a valid check digit is rare, but possible). Keep a person in
  the loop for anything that pays money.
- **Scanned PDFs with OpenAI-compatible providers**: `pdf: 'text'` sends the
  text layer, which a scan doesn't have. Convert pages to images, or use a
  provider that reads PDFs natively.
- **One document per call.** Multi-page documents are fine; a PDF holding
  several invoices is not split. There is no batch mode yet.
- **20 MB per document** by default (`maxBytes`). Provider limits on pages
  and image size still apply.
- **No streaming.** Results arrive when the whole answer is ready.
- Numbers are JavaScript numbers; see the note under Design decisions.

## Testing

```bash
npm test
```

The suite runs offline, with no API key:

- A fake provider (`docshape/testing`) scripts replies, refusals, truncations
  and errors, for testing your own code that uses docshape.
- The real Anthropic and OpenAI SDK clients run against a scripted `fetch`,
  so request building and response mapping are tested through the actual
  SDKs.
- Recorded responses (`npm run record-fixtures`, needs a key and spends a few
  cents) replay real model output; the test skips when there are none.
- Every expected file in the eval set is validated against its schema, so the
  ground truth can't drift from the schemas.

## Roadmap

- Eval results for Sonnet 5.5, and a harder set (real scans, multi-page documents)
- Batch mode on the Message Batches API (half price, for nightly jobs)
- Use [zod-italia](https://github.com/eveningostudio/zod-italia) for Italian identifiers
- A recorded demo of a real extraction

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
