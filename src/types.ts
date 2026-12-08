import type * as z from 'zod';

/** Media types docshape can send to a model. */
export type MediaType =
  | 'application/pdf'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif'
  | 'text/plain';

/** A document already loaded in memory. */
export interface DocumentInput {
  readonly data: Uint8Array;
  readonly mediaType: MediaType;
  /** File name, used in prompts and error messages. */
  readonly name?: string;
}

/** What `extract` accepts: a file path, raw bytes (type sniffed), or a loaded document. */
export type Input = string | URL | Uint8Array | DocumentInput;

/** Reasoning effort, for providers that support it. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Token usage, summed over every attempt of one extraction. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

/** One model response, normalised across providers. */
export type ProviderTurn =
  | {
      readonly status: 'complete';
      readonly text: string;
      readonly usage: Usage;
      readonly model: string;
    }
  | {
      readonly status: 'truncated';
      readonly text: string;
      readonly usage: Usage;
      readonly model: string;
    }
  | {
      readonly status: 'refused';
      readonly usage: Usage;
      readonly model: string;
      readonly category: string | null;
      readonly explanation: string | null;
    };

/** Everything a provider needs to start an extraction conversation. */
export interface SessionInit {
  readonly system: string;
  readonly instructions: string;
  readonly document: DocumentInput;
  readonly schema: z.ZodType;
  /** Identifier-safe schema name (some APIs require one). */
  readonly schemaName: string;
  readonly signal?: AbortSignal | undefined;
}

/**
 * A conversation about one document. The first `send()` asks for the data;
 * each later `send(feedback)` adds the previous answer and the feedback to the
 * history, so the model can repair its output.
 */
export interface ProviderSession {
  send(feedback?: string): Promise<ProviderTurn>;
}

/**
 * The only contract between docshape's core and an LLM. The core never imports
 * an SDK: providers live in their own entry points (`@eveningostudio/docshape/anthropic`,
 * `@eveningostudio/docshape/openai`) and can be written by users.
 *
 * Providers throw `ProviderError` (or `AbortedError`) for transport failures.
 */
export interface Provider {
  readonly name: string;
  readonly model: string;
  startSession(init: SessionInit): ProviderSession;
  /** Estimated cost in USD for the given usage, or `undefined` when unknown. */
  estimateCostUsd?(usage: Usage, model: string): number | undefined;
}

export const emptyUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
});

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
  cacheCreationInputTokens:
    a.cacheCreationInputTokens + b.cacheCreationInputTokens,
});
