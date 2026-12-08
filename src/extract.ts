import * as z from 'zod';
import {
  AbortedError,
  isExtractionError,
  ProviderError,
  RefusedError,
  TruncatedError,
  ValidationFailedError,
  type AnyExtractionError,
  type FailedAttempt,
} from './errors.js';
import { DEFAULT_MAX_BYTES, loadDocument } from './input.js';
import {
  buildInstructions,
  buildRepairFeedback,
  describeIssues,
  SYSTEM_PROMPT,
} from './prompt.js';
import {
  addUsage,
  emptyUsage,
  type Input,
  type Provider,
  type Usage,
} from './types.js';

export interface ExtractOptions {
  /** LLM provider. Defaults to `anthropic()` from `@eveningostudio/docshape/anthropic`. */
  provider?: Provider | undefined;
  /** Repair turns after a validation failure (0 disables repairs). Default 1. */
  maxRepairs?: number | undefined;
  /** Extra instructions appended to the prompt, e.g. "Amounts are in thousands". */
  instructions?: string | undefined;
  /** Name sent to APIs that need one for the schema. Default "extraction". */
  schemaName?: string | undefined;
  /** Largest accepted document, in bytes. Default 20 MB. */
  maxBytes?: number | undefined;
  signal?: AbortSignal | undefined;
}

/** A successful extraction: `data` has exactly the schema's output type. */
export interface Extraction<T> {
  readonly data: T;
  /** Model calls made: 1 when the first answer was valid. */
  readonly attempts: number;
  /** Model that produced the final answer (may differ from the requested one after a fallback). */
  readonly model: string;
  readonly provider: string;
  readonly usage: Usage;
  /** Estimated cost in USD, `undefined` when the provider has no price list for the model. */
  readonly costUsd: number | undefined;
  readonly durationMs: number;
}

/** Result of `safeExtract`: never throws for extraction failures. */
export type SafeExtraction<T> =
  | { readonly ok: true; readonly value: Extraction<T> }
  | { readonly ok: false; readonly error: AnyExtractionError };

const invalidJsonIssue = (message: string): z.core.$ZodIssue => ({
  code: 'custom',
  path: [],
  message: `Output is not valid JSON: ${message}`,
  input: undefined,
});

type Validation<T> =
  { ok: true; data: T } | { ok: false; attempt: FailedAttempt };

/**
 * Parses the model's answer. Without structured outputs a model may wrap the
 * JSON in a code fence or a sentence, so the fenced block, or the outermost
 * braces, are tried after the whole text.
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    const candidate =
      fenced ?? (start >= 0 && end > start ? text.slice(start, end + 1) : '');
    try {
      return JSON.parse(candidate);
    } catch {
      throw error;
    }
  }
}

async function validate<S extends z.ZodType>(
  schema: S,
  text: string,
): Promise<Validation<z.output<S>>> {
  let json: unknown;
  try {
    json = parseJson(text);
  } catch (error) {
    return {
      ok: false,
      attempt: {
        output: text,
        issues: [invalidJsonIssue((error as Error).message)],
      },
    };
  }
  const result = await schema.safeParseAsync(json);
  return result.success
    ? { ok: true, data: result.data }
    : { ok: false, attempt: { output: text, issues: result.error.issues } };
}

async function resolveProvider(
  provider: Provider | undefined,
): Promise<Provider> {
  if (provider) return provider;
  // Loaded lazily so code that passes its own provider never needs @anthropic-ai/sdk.
  try {
    const { anthropic } = await import('./providers/anthropic.js');
    return anthropic();
  } catch (cause) {
    throw new ProviderError(
      'anthropic',
      'No provider given and @anthropic-ai/sdk could not be loaded. Install it, or pass `provider`.',
      { retryable: false, cause },
    );
  }
}

/**
 * Extracts structured data from a document. The return type is inferred from
 * the schema: `extract(file, invoiceSchema)` resolves to `Extraction<Invoice>`.
 *
 * @throws {ExtractionError} one of the `AnyExtractionError` classes.
 */
export async function extract<S extends z.ZodType>(
  input: Input,
  schema: S,
  options: ExtractOptions = {},
): Promise<Extraction<z.output<S>>> {
  const started = performance.now();
  const maxRepairs = options.maxRepairs ?? 1;
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0) {
    throw new RangeError('maxRepairs must be a non-negative integer.');
  }
  const signal = options.signal;
  const document = await loadDocument(
    input,
    options.maxBytes ?? DEFAULT_MAX_BYTES,
  );
  const provider = await resolveProvider(options.provider);
  const session = provider.startSession({
    system: SYSTEM_PROMPT,
    instructions: buildInstructions(document.name, options.instructions),
    document,
    schema,
    schemaName: options.schemaName ?? 'extraction',
    signal,
  });

  let usage = emptyUsage();
  const failures: FailedAttempt[] = [];

  try {
    for (let attempt = 1; attempt <= maxRepairs + 1; attempt++) {
      if (signal?.aborted)
        throw new AbortedError('Extraction aborted.', { cause: signal.reason });
      const previous = failures.at(-1);
      const turn = await session.send(
        previous ? buildRepairFeedback(previous) : undefined,
      );
      usage = addUsage(usage, turn.usage);

      switch (turn.status) {
        case 'refused':
          throw new RefusedError(turn.category, turn.explanation);
        case 'truncated':
          throw new TruncatedError(turn.text);
        case 'complete': {
          const result = await validate(schema, turn.text);
          if (result.ok) {
            return {
              data: result.data,
              attempts: attempt,
              model: turn.model,
              provider: provider.name,
              usage,
              costUsd: provider.estimateCostUsd?.(usage, turn.model),
              durationMs: Math.round(performance.now() - started),
            };
          }
          failures.push(result.attempt);
          break;
        }
      }
    }
    throw new ValidationFailedError(
      failures,
      `The output did not match the schema after ${failures.length} attempt(s):\n${describeIssues(failures.at(-1)!)}`,
    );
  } catch (error) {
    const wrapped = isExtractionError(error)
      ? error
      : new ProviderError(
          provider.name,
          `Unexpected provider failure: ${String(error)}`,
          {
            retryable: false,
            cause: error,
          },
        );
    wrapped.usage = usage;
    throw wrapped;
  }
}

/** Like `extract`, but returns `{ ok: false, error }` instead of throwing an `ExtractionError`. */
export async function safeExtract<S extends z.ZodType>(
  input: Input,
  schema: S,
  options?: ExtractOptions,
): Promise<SafeExtraction<z.output<S>>> {
  try {
    return { ok: true, value: await extract(input, schema, options) };
  } catch (error) {
    if (isExtractionError(error)) return { ok: false, error };
    throw error;
  }
}

export interface Extractor {
  extract<S extends z.ZodType>(
    input: Input,
    schema: S,
    options?: ExtractOptions,
  ): Promise<Extraction<z.output<S>>>;
  safeExtract<S extends z.ZodType>(
    input: Input,
    schema: S,
    options?: ExtractOptions,
  ): Promise<SafeExtraction<z.output<S>>>;
}

/** Binds shared options (provider, repairs...) once; per-call options override them. */
export function createExtractor(defaults: ExtractOptions): Extractor {
  return {
    extract: (input, schema, options) =>
      extract(input, schema, { ...defaults, ...options }),
    safeExtract: (input, schema, options) =>
      safeExtract(input, schema, { ...defaults, ...options }),
  };
}
