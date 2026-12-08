import type * as z from 'zod';
import type { Usage } from './types.js';

/** One failed attempt, kept so a `ValidationFailedError` can be debugged. */
export interface FailedAttempt {
  /** The raw text the model returned. */
  readonly output: string;
  /** Why it was rejected: Zod issues, or a single custom issue for invalid JSON. */
  readonly issues: readonly z.core.$ZodIssue[];
}

/** Base class: every error docshape throws is an `ExtractionError`. */
export abstract class ExtractionError extends Error {
  abstract readonly code: ExtractionErrorCode;
  /** Usage spent before the failure (tokens are billed even when extraction fails). */
  usage: Usage | undefined;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The model kept returning data the schema rejects, after every repair attempt. */
export class ValidationFailedError extends ExtractionError {
  readonly code = 'VALIDATION_FAILED' as const;
  readonly attempts: readonly FailedAttempt[];

  constructor(attempts: readonly FailedAttempt[], message: string) {
    super(message);
    this.attempts = attempts;
  }

  /** Issues of the last attempt. */
  get issues(): readonly z.core.$ZodIssue[] {
    return this.attempts.at(-1)?.issues ?? [];
  }

  /** The last output, parsed as JSON when possible: useful for manual review. */
  get lastOutput(): unknown {
    const text = this.attempts.at(-1)?.output;
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}

/** The model declined to process the document. */
export class RefusedError extends ExtractionError {
  readonly code = 'REFUSED' as const;
  readonly category: string | null;
  readonly explanation: string | null;

  constructor(category: string | null, explanation: string | null) {
    super(`The model declined the request${category ? ` (${category})` : ''}.`);
    this.category = category;
    this.explanation = explanation;
  }
}

/** The response hit the output token limit before the JSON was complete. */
export class TruncatedError extends ExtractionError {
  readonly code = 'TRUNCATED' as const;
  readonly partialOutput: string;

  constructor(partialOutput: string) {
    super(
      'The model output was cut off by the token limit. Raise maxTokens or split the document.',
    );
    this.partialOutput = partialOutput;
  }
}

/** The LLM API failed: network, rate limit, authentication, bad request... */
export class ProviderError extends ExtractionError {
  readonly code = 'PROVIDER_ERROR' as const;
  readonly provider: string;
  /** HTTP status, when the API answered. */
  readonly status: number | undefined;
  /** True for failures worth retrying later (429, 5xx, network). */
  readonly retryable: boolean;

  constructor(
    provider: string,
    message: string,
    details: {
      status?: number | undefined;
      retryable: boolean;
      cause?: unknown;
    },
  ) {
    super(message, { cause: details.cause });
    this.provider = provider;
    this.status = details.status;
    this.retryable = details.retryable;
  }
}

/** The input can't be read or isn't a supported document type. */
export class UnsupportedInputError extends ExtractionError {
  readonly code = 'UNSUPPORTED_INPUT' as const;
}

/** The caller aborted the extraction through its `AbortSignal`. */
export class AbortedError extends ExtractionError {
  readonly code = 'ABORTED' as const;
}

/** Union of every concrete error: `switch (error.code)` is exhaustive over it. */
export type AnyExtractionError =
  | ValidationFailedError
  | RefusedError
  | TruncatedError
  | ProviderError
  | UnsupportedInputError
  | AbortedError;

export type ExtractionErrorCode = AnyExtractionError['code'];

/** Type guard that narrows `unknown` (e.g. in a `catch`) to the error union. */
export function isExtractionError(error: unknown): error is AnyExtractionError {
  return error instanceof ExtractionError;
}
