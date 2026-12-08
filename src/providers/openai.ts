import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import type {
  ChatCompletionContentPart,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import {
  AbortedError,
  ProviderError,
  UnsupportedInputError,
} from '../errors.js';
import type {
  DocumentInput,
  Provider,
  ProviderSession,
  ProviderTurn,
  SessionInit,
  Usage,
} from '../types.js';

/** The part of the SDK client docshape uses. */
export type OpenAIClientLike = Pick<OpenAI, 'chat'>;

export interface OpenAICompatibleOptions {
  /** Model name, e.g. `gpt-5.1`, `mistral-medium-latest`, `qwen2.5vl:7b` (Ollama). */
  model: string;
  /** API base URL: `http://localhost:11434/v1` for Ollama, `https://api.mistral.ai/v1` for Mistral. */
  baseURL?: string;
  /** Defaults to the `OPENAI_API_KEY` env var; local servers accept any value. */
  apiKey?: string;
  client?: OpenAIClientLike;
  /**
   * How to send PDFs: `file` sends the PDF itself (OpenAI); `text` sends its text layer,
   * extracted locally with unpdf (works with any text model, not with scanned PDFs).
   * Default `file`.
   */
  pdf?: 'file' | 'text';
  /** Output token limit per call. Default 16000. */
  maxTokens?: number;
  /** Your price list in USD per million tokens, to get `costUsd` in results. */
  pricing?: { inputPerMTok: number; outputPerMTok: number };
  /** Provider name reported in results. Default `openai-compatible`. */
  name?: string;
}

const base64 = (data: Uint8Array): string =>
  Buffer.from(data).toString('base64');

async function pdfText(data: Uint8Array): Promise<string> {
  let unpdf: typeof import('unpdf');
  try {
    unpdf = await import('unpdf');
  } catch (cause) {
    throw new UnsupportedInputError(
      'pdf: "text" needs the optional dependency unpdf. Run `npm install unpdf`.',
      {
        cause,
      },
    );
  }
  const { text } = await unpdf.extractText(new Uint8Array(data), {
    mergePages: true,
  });
  if (text.trim() === '') {
    throw new UnsupportedInputError(
      'The PDF has no text layer (scanned?). Use a vision model with pdf: "file".',
    );
  }
  return text;
}

async function documentPart(
  document: DocumentInput,
  pdf: 'file' | 'text',
): Promise<ChatCompletionContentPart> {
  switch (document.mediaType) {
    case 'application/pdf':
      if (pdf === 'text')
        return {
          type: 'text',
          text: `<document>\n${await pdfText(document.data)}\n</document>`,
        };
      return {
        type: 'file',
        file: {
          filename: document.name ?? 'document.pdf',
          file_data: `data:application/pdf;base64,${base64(document.data)}`,
        },
      };
    case 'text/plain':
      return {
        type: 'text',
        text: `<document>\n${new TextDecoder().decode(document.data)}\n</document>`,
      };
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
      return {
        type: 'image_url',
        image_url: {
          url: `data:${document.mediaType};base64,${base64(document.data)}`,
        },
      };
  }
}

function toProviderError(name: string, error: unknown): Error {
  if (error instanceof OpenAI.APIUserAbortError)
    return new AbortedError('Extraction aborted.', { cause: error });
  if (error instanceof OpenAI.APIConnectionError) {
    return new ProviderError(name, `Cannot reach the API: ${error.message}`, {
      retryable: true,
      cause: error,
    });
  }
  if (error instanceof OpenAI.APIError) {
    const status = error.status;
    const retryable =
      status === 408 ||
      status === 409 ||
      status === 429 ||
      (status !== undefined && status >= 500);
    return new ProviderError(
      name,
      `API error ${status ?? ''}: ${error.message}`.replace('  ', ' '),
      {
        status,
        retryable,
        cause: error,
      },
    );
  }
  if (error instanceof Error && 'code' in error) return error;
  return new ProviderError(name, `Request failed: ${String(error)}`, {
    retryable: false,
    cause: error,
  });
}

/**
 * Provider for any OpenAI-compatible Chat Completions API: OpenAI, Mistral, or a
 * local server such as Ollama, so documents never leave your machine.
 *
 * ```ts
 * import { openaiCompatible } from '@eveningostudio/docshape/openai';
 * const local = openaiCompatible({ baseURL: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'qwen2.5vl:7b' });
 * ```
 */
export function openaiCompatible(options: OpenAICompatibleOptions): Provider {
  const name = options.name ?? 'openai-compatible';
  let client = options.client;
  const getClient = (): OpenAIClientLike => {
    client ??= new OpenAI({
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
      ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
    });
    return client;
  };
  const pricing = options.pricing;

  return {
    name,
    model: options.model,
    ...(pricing && {
      estimateCostUsd: (usage: Usage) =>
        Math.round(
          usage.inputTokens * pricing.inputPerMTok +
            usage.outputTokens * pricing.outputPerMTok,
        ) / 1_000_000,
    }),
    startSession(init: SessionInit): ProviderSession {
      const responseFormat = zodResponseFormat(init.schema, init.schemaName);
      const messages: ChatCompletionMessageParam[] = [
        { role: 'system', content: init.system },
      ];
      let firstTurn = true;
      let lastAnswer: string | undefined;

      return {
        async send(feedback?: string): Promise<ProviderTurn> {
          try {
            if (firstTurn) {
              messages.push({
                role: 'user',
                content: [
                  await documentPart(init.document, options.pdf ?? 'file'),
                  { type: 'text', text: init.instructions },
                ],
              });
              firstTurn = false;
            }
            if (feedback !== undefined) {
              if (lastAnswer !== undefined)
                messages.push({ role: 'assistant', content: lastAnswer });
              messages.push({ role: 'user', content: feedback });
            }
            const completion = await getClient().chat.completions.create(
              {
                model: options.model,
                messages,
                max_completion_tokens: options.maxTokens ?? 16_000,
                response_format: {
                  type: 'json_schema',
                  json_schema: responseFormat.json_schema,
                },
              },
              { signal: init.signal },
            );

            const usage: Usage = {
              inputTokens: completion.usage?.prompt_tokens ?? 0,
              outputTokens: completion.usage?.completion_tokens ?? 0,
              cacheReadInputTokens:
                completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
              cacheCreationInputTokens: 0,
            };
            const choice = completion.choices[0];
            const model = completion.model || options.model;
            if (!choice)
              throw new ProviderError(name, 'The API returned no choices.', {
                retryable: true,
              });
            if (choice.message.refusal) {
              return {
                status: 'refused',
                usage,
                model,
                category: null,
                explanation: choice.message.refusal,
              };
            }
            const text = choice.message.content ?? '';
            lastAnswer = text;
            switch (choice.finish_reason) {
              case 'length':
                return { status: 'truncated', text, usage, model };
              case 'content_filter':
                return {
                  status: 'refused',
                  usage,
                  model,
                  category: 'content_filter',
                  explanation: null,
                };
              case 'stop':
              case 'tool_calls':
              case 'function_call':
                return { status: 'complete', text, usage, model };
            }
          } catch (error) {
            throw toProviderError(name, error);
          }
        },
      };
    },
  };
}
