import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type {
  BetaContentBlockParam,
  BetaMessageParam,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { AbortedError, ProviderError } from '../errors.js';
import type {
  DocumentInput,
  Effort,
  Provider,
  ProviderSession,
  ProviderTurn,
  SessionInit,
  Usage,
} from '../types.js';

/**
 * The only part of the SDK client docshape calls. Narrow on purpose, so the
 * Bedrock (`AnthropicBedrockMantle`) and Vertex (`AnthropicVertex`) clients fit too.
 */
export interface AnthropicClientLike {
  beta: { messages: Pick<Anthropic['beta']['messages'], 'create'> };
}

export interface AnthropicProviderOptions {
  /** Defaults to `claude-opus-5-5`. `claude-haiku-5-5` is far cheaper for simple documents. */
  model?: string;
  /** Reasoning effort; omitted = the model's default (`medium` on Claude Opus 5.5). */
  effort?: Effort;
  /** Output token limit per call. Default 16000. */
  maxTokens?: number;
  /**
   * Server-side refusal fallback (`fallbacks: "default"`), on by default for models
   * that support it on the Claude API. Set `false` with Bedrock, Vertex or Foundry clients.
   */
  fallbacks?: boolean;
  /** A ready client, e.g. with custom retries or a Bedrock/Vertex client for EU regions. */
  client?: AnthropicClientLike;
  /** Used only when `client` is not given; defaults to the `ANTHROPIC_API_KEY` env var. */
  apiKey?: string;
  /**
   * Constrain the answer to the schema with structured outputs.
   * - `auto` (default): use them, and when the API rejects the schema as too complex
   *   (it allows at most 16 nullable or union fields), send the JSON Schema in the
   *   prompt instead. The provider remembers this per schema.
   * - `always`: never fall back; a too-complex schema is a `PROVIDER_ERROR`.
   * - `never`: always send the schema in the prompt.
   *
   * Zod validation and the repair turn apply in every mode.
   */
  structuredOutputs?: 'auto' | 'always' | 'never';
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/** Models that accept server-side `fallbacks` (Claude API). */
const FALLBACK_MODELS = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
]);

/**
 * USD per million tokens [input, output, cache read, cache write 5m], from
 * https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-08).
 * Estimates only: your invoice is the source of truth. Claude Haiku 5.5 costs
 * 5x more for prompts over 100K tokens; business documents stay far below that,
 * so the lower tier is assumed.
 */
const PRICES: Record<string, readonly [number, number, number, number]> = {
  'claude-fable-5-2': [8, 40, 0.2, 10],
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-opus-5': [5, 25, 0.5, 6.25],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-sonnet-5': [2, 10, 0.2, 2.5],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
};

export function estimateAnthropicCostUsd(
  usage: Usage,
  model: string,
): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  const [input, output, cacheRead, cacheWrite] = price;
  const usd =
    (usage.inputTokens * input +
      usage.outputTokens * output +
      usage.cacheReadInputTokens * cacheRead +
      usage.cacheCreationInputTokens * cacheWrite) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

const base64 = (data: Uint8Array): string =>
  Buffer.from(data).toString('base64');

function documentBlock(document: DocumentInput): BetaContentBlockParam {
  switch (document.mediaType) {
    case 'application/pdf':
      return {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: base64(document.data),
        },
      };
    case 'text/plain':
      return {
        type: 'document',
        source: {
          type: 'text',
          media_type: 'text/plain',
          data: new TextDecoder().decode(document.data),
        },
      };
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: document.mediaType,
          data: base64(document.data),
        },
      };
  }
}

/** The API's 400 for schemas whose grammar is too costly to compile. */
function isSchemaTooComplex(error: unknown): boolean {
  if (!(error instanceof Error) || !('status' in error) || error.status !== 400)
    return false;
  return /grammar is too large|too many parameters with union types|schema is too complex/i.test(
    error.message,
  );
}

function schemaInPrompt(schema: Record<string, unknown>): string {
  return `Reply with only a JSON object that matches this JSON Schema, with no text before or after it.
Write every value as a JSON literal, already cleaned up: no code, expressions, function calls or comments.
<schema>
${JSON.stringify(schema)}
</schema>`;
}

function toProviderError(error: unknown): Error {
  if (error instanceof Anthropic.APIUserAbortError)
    return new AbortedError('Extraction aborted.', { cause: error });
  if (error instanceof Anthropic.CredentialsError) {
    return new ProviderError(
      'anthropic',
      'No Claude API credentials found. Set ANTHROPIC_API_KEY in the environment or in a .env file.',
      { retryable: false, cause: error },
    );
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError(
      'anthropic',
      `Cannot reach the Claude API: ${error.message}`,
      { retryable: true, cause: error },
    );
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status;
    const retryable =
      status === 408 ||
      status === 409 ||
      status === 429 ||
      (status !== undefined && status >= 500);
    return new ProviderError(
      'anthropic',
      `Claude API error ${status ?? ''}: ${error.message}`.trim(),
      {
        status,
        retryable,
        cause: error,
      },
    );
  }
  return new ProviderError(
    'anthropic',
    `Claude request failed: ${String(error)}`,
    { retryable: false, cause: error },
  );
}

/**
 * Claude provider. Sends PDFs as `document` blocks and images as `image` blocks,
 * and constrains the answer with structured outputs generated from the Zod schema.
 *
 * ```ts
 * import { anthropic } from '@eveningostudio/docshape/anthropic';
 * const provider = anthropic({ model: 'claude-haiku-5-5', effort: 'low' });
 * ```
 */
export function anthropic(options: AnthropicProviderOptions = {}): Provider {
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const useFallbacks =
    (options.fallbacks ?? true) && FALLBACK_MODELS.has(model);
  const mode = options.structuredOutputs ?? 'auto';
  // Schemas the API has rejected as too complex for structured outputs.
  const tooComplex = new WeakSet<object>();
  let client = options.client;
  const getClient = (): AnthropicClientLike => {
    client ??= new Anthropic(
      options.apiKey === undefined ? {} : { apiKey: options.apiKey },
    );
    return client;
  };

  return {
    name: 'anthropic',
    model,
    estimateCostUsd: estimateAnthropicCostUsd,
    startSession(init: SessionInit): ProviderSession {
      const format = zodOutputFormat(init.schema);
      const messages: BetaMessageParam[] = [
        {
          role: 'user',
          content: [
            documentBlock(init.document),
            { type: 'text', text: init.instructions },
          ],
        },
      ];
      let pendingAssistant: BetaMessageParam | undefined;
      let constrained =
        mode === 'always' || (mode === 'auto' && !tooComplex.has(init.schema));

      const create = () =>
        getClient().beta.messages.create(
          {
            model,
            max_tokens: options.maxTokens ?? 16_000,
            system: constrained
              ? init.system
              : `${init.system}\n\n${schemaInPrompt(format.schema)}`,
            messages,
            ...(constrained || options.effort
              ? {
                  output_config: {
                    ...(constrained
                      ? {
                          format: {
                            type: 'json_schema' as const,
                            schema: format.schema,
                          },
                        }
                      : {}),
                    ...(options.effort ? { effort: options.effort } : {}),
                  },
                }
              : {}),
            ...(useFallbacks
              ? {
                  betas: ['server-side-fallback-2026-07-01'],
                  fallbacks: 'default' as const,
                }
              : {}),
          },
          { signal: init.signal },
        );

      return {
        async send(feedback?: string): Promise<ProviderTurn> {
          if (feedback !== undefined) {
            // Echo the previous answer unchanged (thinking blocks included), then the feedback.
            if (pendingAssistant) messages.push(pendingAssistant);
            messages.push({ role: 'user', content: feedback });
          }
          let response;
          try {
            try {
              response = await create();
            } catch (error) {
              if (!(
                constrained &&
                mode === 'auto' &&
                isSchemaTooComplex(error)
              ))
                throw error;
              tooComplex.add(init.schema);
              constrained = false;
              response = await create();
            }
          } catch (error) {
            throw toProviderError(error);
          }

          pendingAssistant = { role: 'assistant', content: response.content };
          const usage: Usage = {
            inputTokens: response.usage.input_tokens,
            outputTokens: response.usage.output_tokens,
            cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
            cacheCreationInputTokens:
              response.usage.cache_creation_input_tokens ?? 0,
          };
          const text = response.content
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('');

          switch (response.stop_reason) {
            case 'end_turn':
            case 'stop_sequence':
              return { status: 'complete', text, usage, model: response.model };
            case 'max_tokens':
            case 'model_context_window_exceeded':
              return {
                status: 'truncated',
                text,
                usage,
                model: response.model,
              };
            case 'refusal':
              return {
                status: 'refused',
                usage,
                model: response.model,
                category: response.stop_details?.category ?? null,
                explanation: response.stop_details?.explanation ?? null,
              };
            case 'tool_use':
            case 'pause_turn':
            case 'compaction':
            case null:
              throw new ProviderError(
                'anthropic',
                `Unexpected stop reason: ${String(response.stop_reason)}`,
                {
                  retryable: false,
                },
              );
          }
        },
      };
    },
  };
}
