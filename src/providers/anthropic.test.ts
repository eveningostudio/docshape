import * as z from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { AnthropicVertex } from '@anthropic-ai/vertex-sdk';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { extract } from '../extract.js';
import { AbortedError, ProviderError, RefusedError } from '../errors.js';
import {
  anthropic,
  estimateAnthropicCostUsd,
  type AnthropicClientLike,
} from './anthropic.js';

const schema = z.object({ number: z.string(), total: z.number().positive() });
const pdf = {
  data: new TextEncoder().encode('%PDF-1.7 test'),
  mediaType: 'application/pdf' as const,
  name: 'a.pdf',
};

/** A Messages API response body, in the documented shape. */
const message = (overrides: Record<string, unknown> = {}) => ({
  id: 'msg_test',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: '{"number":"F-1","total":10}' },
  ],
  stop_reason: 'end_turn',
  stop_sequence: null,
  stop_details: null,
  usage: {
    input_tokens: 2400,
    output_tokens: 300,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
  ...overrides,
});

interface Recorded {
  body: Record<string, unknown>;
  headers: Headers;
}

/** A fetch that returns scripted responses and records each request. */
function scriptedFetch(responses: Array<{ status?: number; body: unknown }>) {
  const requests: Recorded[] = [];
  const fetch = async (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push({
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    const next = responses.shift();
    if (!next) throw new Error('no scripted response left');
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, requests };
}

const clientWith = (fetch: typeof globalThis.fetch) =>
  new Anthropic({ apiKey: 'test-key', fetch, maxRetries: 0 });

describe('anthropic provider', () => {
  test('sends the document, system prompt and JSON schema; parses the answer', async () => {
    const { fetch, requests } = scriptedFetch([{ body: message() }]);
    const provider = anthropic({ client: clientWith(fetch), effort: 'low' });
    const result = await extract(pdf, schema, { provider });

    expect(result.data).toEqual({ number: 'F-1', total: 10 });
    expect(result.usage).toEqual({
      inputTokens: 2400,
      outputTokens: 300,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
    expect(result.costUsd).toBeCloseTo((2400 * 4 + 300 * 20) / 1e6, 6);

    const { body, headers } = requests[0]!;
    expect(body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: { type: 'object' } },
      },
    });
    expect(body).not.toHaveProperty('thinking');
    expect(headers.get('anthropic-beta')).toContain(
      'server-side-fallback-2026-07-01',
    );
    expect(body['system']).toMatch(/Never invent/);
    expect(body['messages']).toEqual([
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: {
              type: 'base64',
              media_type: 'application/pdf',
              data: Buffer.from(pdf.data).toString('base64'),
            },
          },
          {
            type: 'text',
            text: 'Extract the data from the attached document (a.pdf).',
          },
        ],
      },
    ]);
  });

  test('repair turn echoes the previous answer unchanged, thinking included', async () => {
    const invalid = message({
      content: [
        { type: 'thinking', thinking: '', signature: 's1' },
        { type: 'text', text: '{"number":"F-1","total":-1}' },
      ],
    });
    const { fetch, requests } = scriptedFetch([
      { body: invalid },
      { body: message() },
    ]);
    const result = await extract(pdf, schema, {
      provider: anthropic({ client: clientWith(fetch) }),
    });

    expect(result.attempts).toBe(2);
    const messages = requests[1]!.body['messages'] as Array<{
      role: string;
      content: unknown;
    }>;
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1]!.content).toEqual(invalid.content);
    expect(messages[2]!.content).toMatch(/failed validation/);
  });

  test('sends images as image blocks and text files as text documents', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: message() },
      { body: message() },
    ]);
    const provider = anthropic({ client: clientWith(fetch) });
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
    ]);
    await extract(png, schema, { provider });
    await extract(
      { data: new TextEncoder().encode('Total 10'), mediaType: 'text/plain' },
      schema,
      { provider },
    );

    const first = (
      requests[0]!.body['messages'] as Array<{ content: unknown[] }>
    )[0]!.content[0];
    const second = (
      requests[1]!.body['messages'] as Array<{ content: unknown[] }>
    )[0]!.content[0];
    expect(first).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png' },
    });
    expect(second).toEqual({
      type: 'document',
      source: { type: 'text', media_type: 'text/plain', data: 'Total 10' },
    });
  });

  test('omits fallbacks when disabled or unsupported by the model', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: message() },
      { body: message({ model: 'claude-haiku-5-5' }) },
    ]);
    await extract(pdf, schema, {
      provider: anthropic({ client: clientWith(fetch), fallbacks: false }),
    });
    await extract(pdf, schema, {
      provider: anthropic({
        client: clientWith(fetch),
        model: 'claude-haiku-5-5',
      }),
    });
    for (const { body, headers } of requests) {
      expect(body).not.toHaveProperty('fallbacks');
      expect(headers.get('anthropic-beta')).toBeNull();
    }
  });

  test('sends the schema in the prompt when the API finds it too complex, and remembers', async () => {
    const tooComplex = {
      status: 400,
      body: {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message:
            'The compiled grammar is too large, which would cause performance issues.',
        },
      },
    };
    const { fetch, requests } = scriptedFetch([
      tooComplex,
      { body: message() },
      { body: message() },
    ]);
    const provider = anthropic({ client: clientWith(fetch), effort: 'low' });
    const first = await extract(pdf, schema, { provider });
    await extract(pdf, schema, { provider });

    expect(first.data).toEqual({ number: 'F-1', total: 10 });
    expect(requests).toHaveLength(3);
    expect(requests[0]?.body['output_config']).toHaveProperty('format');
    for (const { body } of requests.slice(1)) {
      expect(body['output_config']).toEqual({ effort: 'low' });
      expect(body['system']).toContain('<schema>');
      expect(body['system']).toContain('"total"');
    }
  });

  test('structuredOutputs: never omits the format; always does not fall back', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: message() },
      {
        status: 400,
        body: {
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message:
              'Schemas contains too many parameters with union types (29 parameters).',
          },
        },
      },
    ]);
    await extract(pdf, schema, {
      provider: anthropic({
        client: clientWith(fetch),
        structuredOutputs: 'never',
      }),
    });
    expect(requests[0]?.body).not.toHaveProperty('output_config');
    expect(requests[0]?.body['system']).toContain('<schema>');

    const error = await extract(pdf, schema, {
      provider: anthropic({
        client: clientWith(fetch),
        structuredOutputs: 'always',
      }),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(requests).toHaveLength(2);
  });

  test('maps refusals with their category', async () => {
    const refused = message({
      content: [],
      stop_reason: 'refusal',
      stop_details: {
        type: 'refusal',
        category: 'general_harms',
        explanation: 'Declined.',
      },
    });
    const { fetch } = scriptedFetch([{ body: refused }]);
    const error = await extract(pdf, schema, {
      provider: anthropic({ client: clientWith(fetch) }),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RefusedError);
    expect(error).toMatchObject({
      category: 'general_harms',
      explanation: 'Declined.',
    });
  });

  test('maps max_tokens to a truncation error', async () => {
    const { fetch } = scriptedFetch([
      {
        body: message({
          stop_reason: 'max_tokens',
          content: [{ type: 'text', text: '{"num' }],
        }),
      },
    ]);
    await expect(
      extract(pdf, schema, {
        provider: anthropic({ client: clientWith(fetch) }),
      }),
    ).rejects.toMatchObject({
      code: 'TRUNCATED',
      partialOutput: '{"num',
    });
  });

  test('rejects unexpected stop reasons', async () => {
    const { fetch } = scriptedFetch([
      { body: message({ stop_reason: 'tool_use' }) },
    ]);
    await expect(
      extract(pdf, schema, {
        provider: anthropic({ client: clientWith(fetch) }),
      }),
    ).rejects.toThrow(/Unexpected stop reason: tool_use/);
  });

  test.each([
    [429, true],
    [529, true],
    [400, false],
    [401, false],
  ])(
    'maps HTTP %i to ProviderError (retryable: %s)',
    async (status, retryable) => {
      const { fetch } = scriptedFetch([
        {
          status,
          body: {
            type: 'error',
            error: { type: 'api_error', message: 'nope' },
          },
        },
      ]);
      const error = await extract(pdf, schema, {
        provider: anthropic({ client: clientWith(fetch) }),
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ status, retryable, provider: 'anthropic' });
    },
  );

  test('explains missing credentials', async () => {
    const saved = process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_API_KEY'];
    try {
      await expect(
        extract(pdf, schema, { provider: anthropic() }),
      ).rejects.toThrow(/Set ANTHROPIC_API_KEY/);
    } finally {
      if (saved !== undefined) process.env['ANTHROPIC_API_KEY'] = saved;
    }
  });

  test('maps network failures and aborts', async () => {
    const failing = async (): Promise<Response> => {
      throw new TypeError('fetch failed');
    };
    await expect(
      extract(pdf, schema, {
        provider: anthropic({ client: clientWith(failing) }),
      }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      retryable: true,
    });

    const controller = new AbortController();
    const hanging = (_url: unknown, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason as Error),
        );
        controller.abort();
      });
    await expect(
      extract(pdf, schema, {
        provider: anthropic({ client: clientWith(hanging) }),
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AbortedError);
  });
});

describe('estimateAnthropicCostUsd', () => {
  const usage = {
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
  test('uses the list price of the model', () => {
    expect(estimateAnthropicCostUsd(usage, 'claude-opus-5-5')).toBe(6);
    expect(estimateAnthropicCostUsd(usage, 'claude-haiku-5-5')).toBe(0.15);
  });
  test('returns undefined for unknown models', () => {
    expect(estimateAnthropicCostUsd(usage, 'claude-unknown')).toBeUndefined();
  });
});

describe('AnthropicClientLike', () => {
  test('accepts the Bedrock and Vertex clients (EU regions)', () => {
    expectTypeOf<AnthropicBedrockMantle>().toExtend<AnthropicClientLike>();
    expectTypeOf<AnthropicVertex>().toExtend<AnthropicClientLike>();
    expectTypeOf<Anthropic>().toExtend<AnthropicClientLike>();
  });
});
