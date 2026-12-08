import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnsupportedInputError } from './errors.js';
import type { DocumentInput, Input, MediaType } from './types.js';

/** Default size limit. The Claude API accepts requests up to 32 MB, and base64 adds a third. */
export const DEFAULT_MAX_BYTES: number = 20 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.eml']);

const startsWith = (
  data: Uint8Array,
  bytes: readonly number[],
  offset = 0,
): boolean => bytes.every((byte, i) => data[offset + i] === byte);

const ascii = (text: string): number[] =>
  Array.from(new TextEncoder().encode(text));

/** Detects the media type from the first bytes ("magic numbers"), not the extension. */
export function sniffMediaType(data: Uint8Array): MediaType | undefined {
  if (startsWith(data, ascii('%PDF-'))) return 'application/pdf';
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return 'image/png';
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(data, ascii('RIFF')) && startsWith(data, ascii('WEBP'), 8))
    return 'image/webp';
  if (startsWith(data, ascii('GIF87a')) || startsWith(data, ascii('GIF89a')))
    return 'image/gif';
  return undefined;
}

function isDocumentInput(input: Input): input is DocumentInput {
  return (
    typeof input === 'object' &&
    !(input instanceof Uint8Array) &&
    !(input instanceof URL)
  );
}

function fromBytes(
  data: Uint8Array,
  name: string | undefined,
  maxBytes: number,
): DocumentInput {
  if (data.byteLength === 0)
    throw new UnsupportedInputError(`${name ?? 'Input'} is empty.`);
  if (data.byteLength > maxBytes) {
    throw new UnsupportedInputError(
      `${name ?? 'Input'} is ${(data.byteLength / 1024 / 1024).toFixed(1)} MB, over the ${(maxBytes / 1024 / 1024).toFixed(0)} MB limit.`,
    );
  }
  const sniffed = sniffMediaType(data);
  const mediaType =
    sniffed ??
    (name !== undefined && TEXT_EXTENSIONS.has(extname(name).toLowerCase())
      ? 'text/plain'
      : undefined);
  if (mediaType === undefined) {
    throw new UnsupportedInputError(
      `${name ?? 'Input'} is not a supported document: expected PDF, PNG, JPEG, WebP, GIF or a text file.`,
    );
  }
  return name === undefined ? { data, mediaType } : { data, mediaType, name };
}

/** Normalises any accepted input into bytes plus a verified media type. */
export async function loadDocument(
  input: Input,
  maxBytes: number = DEFAULT_MAX_BYTES,
): Promise<DocumentInput> {
  if (input instanceof Uint8Array) return fromBytes(input, undefined, maxBytes);
  if (isDocumentInput(input)) {
    if (input.data.byteLength > maxBytes)
      return fromBytes(input.data, input.name, maxBytes);
    return input;
  }
  const path = input instanceof URL ? fileURLToPath(input) : input;
  let data: Uint8Array;
  try {
    data = await readFile(path);
  } catch (cause) {
    throw new UnsupportedInputError(`Cannot read ${path}.`, { cause });
  }
  return fromBytes(data, basename(path), maxBytes);
}
