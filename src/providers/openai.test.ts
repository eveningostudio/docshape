import * as z from 'zod';
import OpenAI from 'openai';
import PDFDocument from 'pdfkit';
import { describe, expect, test } from 'vitest';
import { extract } from '../extract.js';
import {
  ProviderError,
  RefusedError,
  UnsupportedInputError,
} from '../errors.js';
import { openaiCompatible } from './openai.js';

const schema = z.object({ number: z.string(), total: z.number().positive() });
const pdf = {
  data: new TextEncoder().encode('%PDF-1.7 test'),
  mediaType: 'application/pdf' as const,
  name: 'a.pdf',
};

const completion = (
  content: string | null,
  overrides: { finish_reason?: string; refusal?: string | null } = {},
) => ({
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-test',
  choices: [
    {
      index: 0,
      finish_reason: overrides.finish_reason ?? 'stop',
      logprobs: null,
      message: {
        role: 'assistant',
        content,
        refusal: overrides.refusal ?? null,
      },
    },
  ],
  usage: {
    prompt_tokens: 1500,
    completion_tokens: 100,
    total_tokens: 1600,
    prompt_tokens_details: { cached_tokens: 0 },
  },
});

function scriptedFetch(responses: Array<{ status?: number; body: unknown }>) {
  const requests: Array<Record<string, unknown>> = [];
  const fetch = async (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    const next = responses.shift();
    if (!next) throw new Error('no scripted response left');
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, requests };
}

const provider = (
  fetch: typeof globalThis.fetch,
  extra: Partial<Parameters<typeof openaiCompatible>[0]> = {},
) =>
  openaiCompatible({
    model: 'gpt-test',
    client: new OpenAI({
      apiKey: 'test',
      baseURL: 'http://localhost:11434/v1',
      fetch,
      maxRetries: 0,
    }),
    ...extra,
  });

type Message = { role: string; content: unknown };
const userParts = (body: Record<string, unknown>) =>
  (body['messages'] as Message[])[1]!.content as unknown[];

/** A one-page PDF, with `text` as its text layer (or no text at all). */
function makePdf(text?: string): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    if (text) doc.text(text);
    doc.end();
  });
}

describe('openaiCompatible provider', () => {
  test('sends a strict JSON schema response format and the PDF as a file part', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: completion('{"number":"A","total":5}') },
    ]);
    const result = await extract(pdf, schema, {
      provider: provider(fetch, {
        pricing: { inputPerMTok: 1, outputPerMTok: 10 },
      }),
      schemaName: 'invoice',
    });

    expect(result).toMatchObject({
      data: { number: 'A', total: 5 },
      provider: 'openai-compatible',
      model: 'gpt-test',
    });
    expect(result.costUsd).toBeCloseTo((1500 + 100 * 10) / 1e6, 8);
    const body = requests[0]!;
    expect(body).toMatchObject({
      model: 'gpt-test',
      max_completion_tokens: 16000,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'invoice', strict: true },
      },
    });
    expect((body['messages'] as Message[])[0]).toMatchObject({
      role: 'system',
    });
    expect(userParts(body)[0]).toEqual({
      type: 'file',
      file: {
        filename: 'a.pdf',
        file_data: `data:application/pdf;base64,${Buffer.from(pdf.data).toString('base64')}`,
      },
    });
  });

  test('sends the text layer of a PDF with pdf: "text"', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: completion('{"number":"A","total":5}') },
    ]);
    const data = await makePdf('Fattura n. 7 - Totale 5,00 EUR');
    await extract({ data, mediaType: 'application/pdf' }, schema, {
      provider: provider(fetch, { pdf: 'text' }),
    });
    expect(userParts(requests[0]!)[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Fattura n. 7'),
    });
  });

  test('rejects a PDF without a text layer in text mode', async () => {
    const { fetch } = scriptedFetch([]);
    const error = await extract(
      { data: await makePdf(), mediaType: 'application/pdf' },
      schema,
      {
        provider: provider(fetch, { pdf: 'text' }),
      },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnsupportedInputError);
  });

  test('sends images as data URLs and text inline', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: completion('{"number":"A","total":5}') },
      { body: completion('{"number":"A","total":5}') },
    ]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);
    await extract(jpeg, schema, { provider: provider(fetch) });
    await extract(
      { data: new TextEncoder().encode('Total 5'), mediaType: 'text/plain' },
      schema,
      { provider: provider(fetch) },
    );
    expect(userParts(requests[0]!)[0]).toEqual({
      type: 'image_url',
      image_url: {
        url: `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`,
      },
    });
    expect(userParts(requests[1]!)[0]).toEqual({
      type: 'text',
      text: '<document>\nTotal 5\n</document>',
    });
  });

  test('repairs with the previous answer and the feedback', async () => {
    const { fetch, requests } = scriptedFetch([
      { body: completion('{"number":"A","total":0}') },
      { body: completion('{"number":"A","total":5}') },
    ]);
    const result = await extract(pdf, schema, { provider: provider(fetch) });
    expect(result.attempts).toBe(2);
    const messages = requests[1]!['messages'] as Message[];
    expect(messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(messages[2]!.content).toBe('{"number":"A","total":0}');
  });

  test('maps refusals, content filter and length', async () => {
    const { fetch } = scriptedFetch([
      { body: completion(null, { refusal: 'I cannot help with that.' }) },
      { body: completion('', { finish_reason: 'content_filter' }) },
      { body: completion('{"num', { finish_reason: 'length' }) },
    ]);
    await expect(
      extract(pdf, schema, { provider: provider(fetch) }),
    ).rejects.toSatisfy(
      (e) =>
        e instanceof RefusedError &&
        e.explanation === 'I cannot help with that.',
    );
    await expect(
      extract(pdf, schema, { provider: provider(fetch) }),
    ).rejects.toMatchObject({ code: 'REFUSED', category: 'content_filter' });
    await expect(
      extract(pdf, schema, { provider: provider(fetch) }),
    ).rejects.toMatchObject({ code: 'TRUNCATED' });
  });

  test('maps HTTP and network errors, and empty choices', async () => {
    const { fetch } = scriptedFetch([
      { status: 503, body: { error: { message: 'overloaded' } } },
      { status: 404, body: { error: { message: 'model not found' } } },
      { body: { ...completion('x'), choices: [] } },
    ]);
    await expect(
      extract(pdf, schema, { provider: provider(fetch, { name: 'ollama' }) }),
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      provider: 'ollama',
      status: 503,
      retryable: true,
    });
    await expect(
      extract(pdf, schema, { provider: provider(fetch) }),
    ).rejects.toMatchObject({ status: 404, retryable: false });
    await expect(
      extract(pdf, schema, { provider: provider(fetch) }),
    ).rejects.toThrow(/no choices/);

    const failing = async (): Promise<Response> => {
      throw new TypeError('fetch failed');
    };
    await expect(
      extract(pdf, schema, { provider: provider(failing) }),
    ).rejects.toSatisfy((e) => e instanceof ProviderError && e.retryable);
  });

  test('aborts through the signal', async () => {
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
        provider: provider(hanging),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      code: 'ABORTED',
    });
  });

  test('reports no cost without a price list', async () => {
    const { fetch } = scriptedFetch([
      { body: completion('{"number":"A","total":5}') },
    ]);
    expect(
      (await extract(pdf, schema, { provider: provider(fetch) })).costUsd,
    ).toBeUndefined();
  });
});
