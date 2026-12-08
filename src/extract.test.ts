import * as z from 'zod';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { createExtractor, extract, safeExtract } from './extract.js';
import {
  ProviderError,
  RefusedError,
  TruncatedError,
  UnsupportedInputError,
  ValidationFailedError,
  type AnyExtractionError,
} from './errors.js';
import { fakeProvider } from './providers/fake.js';

const pdf = new TextEncoder().encode('%PDF-1.7 fake');
const schema = z.object({
  number: z.string(),
  total: z.number().positive(),
});

describe('extract', () => {
  test('returns typed data on the first valid answer', async () => {
    const provider = fakeProvider([{ json: { number: 'A-1', total: 12.5 } }], {
      costPerCall: 0.01,
    });
    const result = await extract(pdf, schema, { provider });

    expectTypeOf(result.data).toEqualTypeOf<{
      number: string;
      total: number;
    }>();
    expect(result.data).toEqual({ number: 'A-1', total: 12.5 });
    expect(result).toMatchObject({
      attempts: 1,
      model: 'fake-model',
      provider: 'fake',
      costUsd: 0.01,
    });
    expect(result.usage.inputTokens).toBe(1000);
    expect(provider.calls[0]?.init.document.mediaType).toBe('application/pdf');
    expect(provider.calls[0]?.init.system).toMatch(/Never invent/);
  });

  test('returns the schema output type, after transforms', async () => {
    const withTransform = z
      .object({ total: z.number() })
      .transform((value) => value.total * 100);
    const provider = fakeProvider([{ json: { total: 1.5 } }]);
    const result = await extract(pdf, withTransform, { provider });
    expectTypeOf(result.data).toEqualTypeOf<number>();
    expect(result.data).toBe(150);
  });

  test('repairs a validation failure by sending the issues back', async () => {
    const provider = fakeProvider([
      { json: { number: 'A-1', total: -3 } },
      { json: { number: 'A-1', total: 3 } },
    ]);
    const result = await extract(pdf, schema, { provider });

    expect(result.data.total).toBe(3);
    expect(result.attempts).toBe(2);
    expect(result.usage.inputTokens).toBe(2000);
    const [first, second] = provider.calls[0]?.feedback ?? [];
    expect(first).toBeUndefined();
    expect(second).toMatch(/failed validation[\s\S]*total/);
  });

  test('treats invalid JSON as a repairable failure', async () => {
    const provider = fakeProvider([
      { text: '{"number": ' },
      { json: { number: 'B', total: 1 } },
    ]);
    const result = await extract(pdf, schema, { provider });
    expect(result.attempts).toBe(2);
    expect(provider.calls[0]?.feedback[1]).toMatch(/not valid JSON/);
  });

  test('accepts JSON wrapped in a code fence or a sentence', async () => {
    const provider = fakeProvider([
      { text: 'Here it is:\n```json\n{"number":"A","total":1}\n```' },
      { text: 'Result: {"number":"B","total":2} done.' },
    ]);
    expect((await extract(pdf, schema, { provider })).data.number).toBe('A');
    expect((await extract(pdf, schema, { provider })).data.number).toBe('B');
  });

  test('throws ValidationFailedError with every attempt after the last repair', async () => {
    const provider = fakeProvider([
      { json: { number: 'A', total: 0 } },
      { json: { number: 'A', total: -1 } },
    ]);
    const error = await extract(pdf, schema, { provider }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ValidationFailedError);
    const failed = error as ValidationFailedError;
    expect(failed.code).toBe('VALIDATION_FAILED');
    expect(failed.attempts).toHaveLength(2);
    expect(failed.issues[0]?.path).toEqual(['total']);
    expect(failed.lastOutput).toEqual({ number: 'A', total: -1 });
    expect(failed.usage?.inputTokens).toBe(2000);
    expect(failed.message).toMatch(/after 2 attempt\(s\):\n.*at total/s);
    expect(failed.message).not.toContain('corrected JSON');
  });

  test('lastOutput falls back to the raw text when it is not JSON', async () => {
    const provider = fakeProvider([{ text: 'not json' }]);
    const error = (await extract(pdf, schema, {
      provider,
      maxRepairs: 0,
    }).catch((e: unknown) => e)) as ValidationFailedError;
    expect(error.lastOutput).toBe('not json');
  });

  test('maps refusals and truncation to typed errors', async () => {
    await expect(
      extract(pdf, schema, {
        provider: fakeProvider([{ refuse: true, category: 'cyber' }]),
      }),
    ).rejects.toSatisfy(
      (e) => e instanceof RefusedError && e.category === 'cyber',
    );
    await expect(
      extract(pdf, schema, { provider: fakeProvider([{ truncate: '{"num' }]) }),
    ).rejects.toSatisfy(
      (e) => e instanceof TruncatedError && e.partialOutput === '{"num',
    );
  });

  test('wraps unexpected provider exceptions in ProviderError', async () => {
    const provider = fakeProvider([{ throw: new TypeError('boom') }]);
    await expect(extract(pdf, schema, { provider })).rejects.toSatisfy(
      (e) =>
        e instanceof ProviderError &&
        !e.retryable &&
        e.cause instanceof TypeError,
    );
  });

  test('keeps ExtractionErrors thrown by providers as they are', async () => {
    const original = new ProviderError('fake', 'rate limited', {
      status: 429,
      retryable: true,
    });
    await expect(
      extract(pdf, schema, { provider: fakeProvider([{ throw: original }]) }),
    ).rejects.toBe(original);
  });

  test('stops before calling the model when the signal is aborted', async () => {
    const provider = fakeProvider([{ json: {} }]);
    await expect(
      extract(pdf, schema, { provider, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(provider.calls[0]?.feedback).toEqual([]);
  });

  test('validates maxRepairs', async () => {
    await expect(
      extract(pdf, schema, { provider: fakeProvider([]), maxRepairs: -1 }),
    ).rejects.toThrow(RangeError);
  });

  test('passes custom instructions and schema name to the provider', async () => {
    const provider = fakeProvider([{ json: { number: 'A', total: 1 } }]);
    await extract(
      { data: pdf, mediaType: 'application/pdf', name: 'a.pdf' },
      schema,
      {
        provider,
        instructions: 'Amounts are in thousands.',
        schemaName: 'invoice',
      },
    );
    expect(provider.calls[0]?.init.instructions).toBe(
      'Extract the data from the attached document (a.pdf).\n\nAmounts are in thousands.',
    );
    expect(provider.calls[0]?.init.schemaName).toBe('invoice');
  });
});

describe('safeExtract', () => {
  test('returns ok: true with the extraction', async () => {
    const result = await safeExtract(pdf, schema, {
      provider: fakeProvider([{ json: { number: 'A', total: 1 } }]),
    });
    expect(result.ok && result.value.data.number).toBe('A');
  });

  test('returns ok: false with an error union that narrows on code', async () => {
    const result = await safeExtract(new Uint8Array([1, 2, 3]), schema, {
      provider: fakeProvider([]),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expectTypeOf(result.error).toEqualTypeOf<AnyExtractionError>();
    expect(result.error).toBeInstanceOf(UnsupportedInputError);
  });

  test('rethrows errors that are not ExtractionErrors', async () => {
    await expect(
      safeExtract(pdf, schema, { provider: fakeProvider([]), maxRepairs: 1.5 }),
    ).rejects.toThrow(RangeError);
  });
});

describe('createExtractor', () => {
  test('applies defaults and lets calls override them', async () => {
    const provider = fakeProvider([
      { json: { number: 'A', total: -1 } },
      { json: { number: 'A', total: -1 } },
    ]);
    const extractor = createExtractor({ provider, maxRepairs: 0 });
    await expect(extractor.extract(pdf, schema)).rejects.toBeInstanceOf(
      ValidationFailedError,
    );
    const safe = await extractor.safeExtract(pdf, schema);
    expect(safe.ok).toBe(false);
    expect(provider.calls).toHaveLength(2);
  });
});
