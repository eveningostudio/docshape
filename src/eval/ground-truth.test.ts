import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { sniffMediaType } from '../input.js';
import { bundledSchemas } from '../schemas/index.js';
import { manifestSchema } from './run.js';

// The committed eval set must be internally consistent: if the ground truth broke
// a schema rule, a correct model answer would be scored as a failure.
const dir = 'eval';
const manifest = manifestSchema.parse(
  JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')),
);

describe('eval set', () => {
  test('has documents of every supported kind', () => {
    const kinds = new Set(manifest.cases.map((c) => c.file.split('.').pop()));
    expect([...kinds].sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['jpg', 'pdf', 'png', 'txt']);
    expect(new Set(manifest.cases.map((c) => c.schema)).size).toBe(
      Object.keys(bundledSchemas).length,
    );
  });

  test.each(manifest.cases.map((c) => [c.id, c] as const))(
    '%s: expected data passes its schema',
    (_id, c) => {
      const expected: unknown = JSON.parse(
        readFileSync(join(dir, c.expected), 'utf8'),
      );
      const result = bundledSchemas[c.schema].schema.safeParse(expected);
      expect(result.success ? [] : result.error.issues).toEqual([]);
      // The strict schema must not drop anything the ground truth contains.
      expect(result.data).toEqual(expected);

      const byExtension: Record<string, string | undefined> = {
        pdf: 'application/pdf',
        png: 'image/png',
        jpg: 'image/jpeg',
        txt: undefined,
      };
      const extension = c.file.split('.').pop() ?? '';
      expect(sniffMediaType(readFileSync(join(dir, c.file)))).toBe(byExtension[extension]);
    },
  );
});
