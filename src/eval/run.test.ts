import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { fakeProvider } from '../providers/fake.js';
import { formatReport, runEval } from './run.js';

const dir = 'test/fixtures/eval';
const expectedA = JSON.parse(
  readFileSync(`${dir}/expected/receipt-a.json`, 'utf8'),
) as Record<string, unknown>;
const expectedB = JSON.parse(
  readFileSync(`${dir}/expected/receipt-b.json`, 'utf8'),
) as Record<string, unknown>;

describe('runEval', () => {
  test('scores every case and summarises accuracy and cost', async () => {
    const seen: string[] = [];
    const provider = fakeProvider(
      [{ json: expectedA }, { json: { ...expectedB, time: '09:00' } }],
      { costPerCall: 0.002 },
    );
    const report = await runEval(dir, {
      provider,
      concurrency: 1,
      onCase: (r) => seen.push(r.id),
    });

    expect(seen).toEqual(['receipt-a', 'receipt-b']);
    expect(
      report.cases.map((c) => [c.id, c.ok, c.score?.mismatches.length]),
    ).toEqual([
      ['receipt-a', true, 0],
      ['receipt-b', true, 1],
    ]);
    expect(report.summary).toMatchObject({
      documents: 2,
      validDocuments: 2,
      perfectDocuments: 1,
    });
    expect(report.summary.totalCostUsd).toBeCloseTo(0.004);
    expect(report.summary.fieldAccuracy).toBeCloseTo((16 + 12) / (16 + 13));

    const markdown = formatReport(report);
    expect(markdown).toContain(
      'field accuracy 96.6%, 1/2 documents perfect, 2/2 valid, total cost $0.0040',
    );
    expect(markdown).toContain(
      '| receipt-a | receipt | perfect | 16/16 | 1 | $0.0020 |',
    );
    expect(markdown).toContain(
      '| receipt-b | receipt | valid | 12/13 | 1 | $0.0020 |',
    );
  });

  test('scores the last output of a validation failure and reports errors', async () => {
    const wrongTotal = { ...expectedA, total: 9.9 };
    const provider = fakeProvider([
      { json: wrongTotal },
      { json: wrongTotal },
      { refuse: true },
    ]);
    const report = await runEval(dir, { provider, concurrency: 1 });

    expect(
      report.cases.map((c) => [
        c.ok,
        c.errorCode,
        c.attempts,
        c.score?.matched,
      ]),
    ).toEqual([
      [false, 'VALIDATION_FAILED', 2, 15],
      [false, 'REFUSED', 1, 0],
    ]);
    expect(report.cases[1]?.errorMessage).toMatch(/declined/);
    // The refused document's 13 fields count as missed: 15 of 16 + 13.
    expect(report.summary.fieldAccuracy).toBeCloseTo(15 / 29, 6);
    expect(report.summary.totalCostUsd).toBeUndefined();
    expect(formatReport(report)).toContain(
      '| receipt-b | receipt | REFUSED | 0/13 | 1 | n/a |',
    );
  });

  test('filters cases with only, and rejects an unknown id', async () => {
    const report = await runEval(dir, {
      provider: fakeProvider([{ json: expectedB }]),
      only: ['receipt-b'],
    });
    expect(report.cases.map((c) => c.id)).toEqual(['receipt-b']);
    await expect(
      runEval(dir, { provider: fakeProvider([]), only: ['nope'] }),
    ).rejects.toThrow(/No eval case/);
  });

  test('rethrows unexpected errors', async () => {
    await expect(
      runEval('test/fixtures/missing', { provider: fakeProvider([]) }),
    ).rejects.toThrow(/ENOENT/);
  });
});
