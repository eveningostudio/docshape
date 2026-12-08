import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, test } from 'vitest';
import { extract } from '../extract.js';
import { bundledSchemas, type BundledSchemaName } from '../schemas/index.js';
import { anthropic } from './anthropic.js';

/**
 * Replays real Claude API responses recorded by scripts/record-fixtures.ts:
 * proves that docshape parses what the API actually returns, with no network.
 */
interface Recording {
  case: { id: string; file: string; schema: BundledSchemaName };
  recordedAt: string;
  exchanges: Array<{
    request: Record<string, unknown>;
    status: number;
    response: unknown;
  }>;
}

const dir = 'test/fixtures/recordings';
const recordings: Recording[] = existsSync(dir)
  ? readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .map(
        (file) =>
          JSON.parse(readFileSync(join(dir, file), 'utf8')) as Recording,
      )
  : [];

describe.skipIf(recordings.length === 0)('recorded Claude responses', () => {
  test.each(recordings.map((r) => [r.case.id, r] as const))(
    '%s replays to valid data',
    async (_id, recording) => {
      const responses = recording.exchanges.map((e) => e.response);
      const requests: Array<Record<string, unknown>> = [];
      const replay = async (
        _url: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        requests.push(
          JSON.parse(init?.body as string) as Record<string, unknown>,
        );
        return new Response(JSON.stringify(responses.shift()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      const provider = anthropic({
        client: new Anthropic({
          apiKey: 'replay',
          fetch: replay,
          maxRetries: 0,
        }),
      });
      const result = await extract(
        recording.case.file,
        bundledSchemas[recording.case.schema].schema,
        { provider },
      );

      expect(result.attempts).toBe(recording.exchanges.length);
      expect(requests[0]?.['model']).toBe(
        recording.exchanges[0]?.request['model'],
      );
      expect(requests[0]?.['output_config']).toEqual(
        recording.exchanges[0]?.request['output_config'],
      );
    },
  );
});
