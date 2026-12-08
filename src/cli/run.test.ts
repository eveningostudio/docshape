import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { fakeProvider, type FakeReply } from '../providers/fake.js';
import { runCli, VERSION, type ProviderFlags } from './run.js';

const receipt = JSON.parse(
  readFileSync('test/fixtures/eval/expected/receipt-a.json', 'utf8'),
) as Record<string, unknown>;

function cli(replies: FakeReply[] = [], cwd = process.cwd()) {
  const out: string[] = [];
  const err: string[] = [];
  const flags: ProviderFlags[] = [];
  const provider = fakeProvider(replies, { costPerCall: 0.0123 });
  const run = (...argv: string[]) =>
    runCli(
      argv,
      { stdout: (t) => out.push(t), stderr: (t) => err.push(t), cwd },
      (f) => {
        flags.push(f);
        return Promise.resolve(provider);
      },
    );
  return {
    run,
    provider,
    flags,
    stdout: () => out.join(''),
    stderr: () => err.join(''),
  };
}

describe('docshape CLI', () => {
  test('prints help and version', async () => {
    const c = cli();
    expect(await c.run('--help')).toBe(0);
    expect(c.stdout()).toContain('docshape extract <file...> --schema');
    expect(await c.run('--version')).toBe(0);
    expect(c.stdout()).toContain(VERSION);
    expect(await c.run()).toBe(2);
  });

  test('lists bundled schemas and prints one as JSON Schema', async () => {
    const c = cli();
    expect(await c.run('schemas')).toBe(0);
    expect(c.stdout()).toMatch(/^invoice +Generic European invoice/m);
    expect(c.stdout()).toMatch(/^delivery-note +Delivery note/m);

    const d = cli();
    expect(await d.run('schemas', 'receipt')).toBe(0);
    expect(JSON.parse(d.stdout())).toMatchObject({
      type: 'object',
      properties: { total: { type: 'number' } },
    });
  });

  test('extracts a document, prints JSON to stdout and a summary to stderr', async () => {
    const c = cli([{ json: receipt }]);
    const code = await c.run(
      'extract',
      'test/fixtures/receipt.txt',
      '-s',
      'receipt',
      '-m',
      'claude-haiku-5-5',
      '-e',
      'low',
    );
    expect(code).toBe(0);
    expect(JSON.parse(c.stdout())).toEqual(receipt);
    expect(c.stderr()).toMatch(
      /^✔ test\/fixtures\/receipt.txt · fake-model · 1 attempt · 1,000 in \/ 200 out tokens · ~\$0.0123 · \d+\.\ds\n$/,
    );
    expect(c.flags[0]).toEqual({
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      effort: 'low',
      baseUrl: undefined,
      pdf: undefined,
    });
    expect(c.provider.calls[0]?.init.document.name).toBe('receipt.txt');
  });

  test('writes to --out and passes instructions and max repairs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docshape-'));
    const c = cli([{ json: { ...receipt, total: 1 } }]);
    const code = await c.run(
      'extract',
      'test/fixtures/receipt.txt',
      '--schema',
      'receipt',
      '--max-repairs',
      '0',
      '-i',
      'Be careful.',
      '-o',
      join(dir, 'out.json'),
    );
    expect(code).toBe(1);
    expect(c.stderr()).toContain('VALIDATION_FAILED');
    expect(c.stderr()).toContain('Last output:');
    expect(c.provider.calls[0]?.init.instructions).toContain('Be careful.');

    const ok = cli([{ json: receipt }]);
    expect(
      await ok.run(
        'extract',
        'test/fixtures/receipt.txt',
        '-s',
        'receipt',
        '-o',
        join(dir, 'out.json'),
      ),
    ).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'))).toEqual(
      receipt,
    );
    expect(ok.stdout()).toBe('');
  });

  test('processes several files into a JSON array and fails if any fails', async () => {
    const c = cli([{ json: receipt }, { refuse: true }]);
    const code = await c.run(
      'extract',
      'test/fixtures/receipt.txt',
      'test/fixtures/tiny.pdf',
      '-s',
      'receipt',
    );
    expect(code).toBe(1);
    expect(JSON.parse(c.stdout())).toEqual([
      { file: 'receipt.txt', ok: true, data: receipt },
      {
        file: 'tiny.pdf',
        ok: false,
        error: { code: 'REFUSED', message: 'The model declined the request.' },
      },
    ]);
  });

  test('loads a custom schema module', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'docshape-'));
    const zodUrl = import.meta.resolve('zod');
    writeFileSync(
      join(dir, 'po.mjs'),
      `import * as z from '${zodUrl}';\nexport const schema = z.object({ po: z.string() });\n`,
    );
    writeFileSync(join(dir, 'bad.mjs'), 'export default 42;\n');
    const c = cli([{ json: { po: 'PO-1' } }], dir);
    expect(
      await c.run(
        'extract',
        join(process.cwd(), 'test/fixtures/receipt.txt'),
        '-s',
        './po.mjs',
      ),
    ).toBe(0);
    expect(JSON.parse(c.stdout())).toEqual({ po: 'PO-1' });
    expect(await c.run('schemas', './bad.mjs')).toBe(2);
    expect(c.stderr()).toContain('must export a Zod schema');
  });

  test('runs the eval set', async () => {
    const other = JSON.parse(
      readFileSync('test/fixtures/eval/expected/receipt-b.json', 'utf8'),
    ) as Record<string, unknown>;
    const dir = mkdtempSync(join(tmpdir(), 'docshape-'));
    const c = cli([{ json: receipt }, { json: other }]);
    const code = await c.run(
      'eval',
      'test/fixtures/eval',
      '--concurrency',
      '1',
      '-o',
      join(dir, 'report.json'),
    );
    expect(code).toBe(0);
    expect(c.stdout()).toContain(
      'field accuracy 100.0%, 2/2 documents perfect',
    );
    expect(c.stderr()).toContain('✔ receipt-a 16/16 fields');
    expect(
      JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')),
    ).toMatchObject({ summary: { documents: 2 } });

    const one = cli([{ refuse: true }]);
    await one.run('eval', 'test/fixtures/eval', '--only', 'receipt-b');
    expect(one.stderr()).toContain('✖ receipt-b 0/13 fields (REFUSED)');
  });

  test.each([
    [['extract', 'a.pdf'], 'extract needs --schema.'],
    [['extract', '-s', 'receipt'], 'extract needs at least one file.'],
    [['extract', 'a.pdf', '-s', 'nope'], 'Unknown schema "nope"'],
    [
      ['extract', 'a.pdf', '-s', 'receipt', '-e', 'extreme'],
      '--effort must be one of',
    ],
    [
      ['extract', 'a.pdf', '-s', 'receipt', '--pdf', 'image'],
      '--pdf must be file or text.',
    ],
    [
      ['extract', 'a.pdf', '-s', 'receipt', '--max-repairs', '1.5'],
      '--max-repairs must be a non-negative integer.',
    ],
    [['frobnicate'], 'Unknown command "frobnicate"'],
    [['schemas', '--nope'], "Unknown option '--nope'"],
  ])('usage error for %j', async (argv, message) => {
    const c = cli();
    expect(await c.run(...argv)).toBe(2);
    expect(c.stderr()).toContain(message);
  });

  test('reports input errors with exit code 1', async () => {
    const c = cli();
    expect(await c.run('extract', 'missing.pdf', '-s', 'receipt')).toBe(1);
    expect(c.stderr()).toContain('UNSUPPORTED_INPUT');
  });
});

describe('default provider factory', () => {
  const run = (...argv: string[]) => {
    const err: string[] = [];
    const io = {
      stdout: () => undefined,
      stderr: (t: string) => err.push(t),
      cwd: process.cwd(),
    };
    return runCli(argv, io).then((code) => ({ code, stderr: err.join('') }));
  };

  test('requires a model for openai and rejects unknown providers', async () => {
    expect(
      await run('extract', 'a.pdf', '-s', 'receipt', '-p', 'openai'),
    ).toEqual({
      code: 2,
      stderr: '--model is required with --provider openai.\n',
    });
    expect(
      (await run('extract', 'a.pdf', '-s', 'receipt', '-p', 'gemini')).stderr,
    ).toContain('Unknown provider "gemini"');
  });

  test('builds both real providers without calling them', async () => {
    // A missing file fails before any request, so no API key or network is needed.
    expect(
      (
        await run(
          'extract',
          'missing.pdf',
          '-s',
          'receipt',
          '-m',
          'claude-haiku-5-5',
          '-e',
          'low',
        )
      ).code,
    ).toBe(1);
    const openai = await run(
      'extract',
      'missing.pdf',
      '-s',
      'receipt',
      '-p',
      'openai',
      '-m',
      'llama',
      '--base-url',
      'http://localhost:11434/v1',
      '--pdf',
      'text',
    );
    expect(openai.code).toBe(1);
  });
});
