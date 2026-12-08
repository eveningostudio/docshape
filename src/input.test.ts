import { describe, expect, test } from 'vitest';
import { UnsupportedInputError } from './errors.js';
import { loadDocument, sniffMediaType } from './input.js';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('sniffMediaType', () => {
  test.each([
    ['application/pdf', text('%PDF-1.7')],
    ['image/png', bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)],
    ['image/jpeg', bytes(0xff, 0xd8, 0xff, 0xe0)],
    ['image/webp', text('RIFF\0\0\0\0WEBPVP8 ')],
    ['image/gif', text('GIF89a')],
  ])('detects %s', (mediaType, data) => {
    expect(sniffMediaType(data)).toBe(mediaType);
  });

  test('returns undefined for unknown bytes', () => {
    expect(sniffMediaType(text('hello'))).toBeUndefined();
  });
});

describe('loadDocument', () => {
  test('reads a file path and sniffs the type', async () => {
    const doc = await loadDocument('test/fixtures/tiny.pdf');
    expect(doc.mediaType).toBe('application/pdf');
    expect(doc.name).toBe('tiny.pdf');
  });

  test('accepts a file URL', async () => {
    const doc = await loadDocument(
      new URL('../test/fixtures/tiny.pdf', import.meta.url),
    );
    expect(doc.mediaType).toBe('application/pdf');
  });

  test('accepts raw bytes', async () => {
    const doc = await loadDocument(text('%PDF-1.4'));
    expect(doc).toEqual({
      data: text('%PDF-1.4'),
      mediaType: 'application/pdf',
    });
  });

  test('passes a DocumentInput through', async () => {
    const input = {
      data: text('Receipt total 3.50'),
      mediaType: 'text/plain' as const,
      name: 'r.txt',
    };
    await expect(loadDocument(input)).resolves.toBe(input);
  });

  test('treats known text extensions as plain text', async () => {
    const doc = await loadDocument('test/fixtures/receipt.txt');
    expect(doc.mediaType).toBe('text/plain');
  });

  test('rejects a missing file', async () => {
    await expect(loadDocument('does-not-exist.pdf')).rejects.toBeInstanceOf(
      UnsupportedInputError,
    );
  });

  test('rejects empty, oversized and unknown inputs', async () => {
    await expect(loadDocument(new Uint8Array())).rejects.toThrow(/empty/);
    await expect(loadDocument(text('%PDF-1.4'), 4)).rejects.toThrow(
      /over the 0 MB limit/,
    );
    await expect(loadDocument(text('hello'))).rejects.toThrow(
      /not a supported document/,
    );
  });
});
