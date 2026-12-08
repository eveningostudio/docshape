import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { isExtractionError, ValidationFailedError } from '../errors.js';
import { extract } from '../extract.js';
import { bundledSchemas, type BundledSchemaName } from '../schemas/index.js';
import { addUsage, emptyUsage, type Provider, type Usage } from '../types.js';
import { scoreFields, type FieldScore } from './score.js';

const schemaNames = Object.keys(bundledSchemas) as [
  BundledSchemaName,
  ...BundledSchemaName[],
];

/** eval/manifest.json: validated with Zod, like everything else here. */
export const manifestSchema = z.object({
  cases: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        file: z.string().describe('Document path, relative to the manifest'),
        schema: z.enum(schemaNames),
        expected: z
          .string()
          .describe('Ground truth JSON path, relative to the manifest'),
        notes: z.string().optional(),
      }),
    )
    .min(1),
});

export type EvalManifest = z.infer<typeof manifestSchema>;

export interface EvalCaseResult {
  readonly id: string;
  readonly schema: BundledSchemaName;
  /** Extraction succeeded and passed validation. */
  readonly ok: boolean;
  /** Field comparison with the ground truth; also computed for the last output of a validation failure. */
  readonly score: FieldScore | undefined;
  readonly errorCode: string | undefined;
  /** The error message, for failed documents. */
  readonly errorMessage?: string | undefined;
  readonly attempts: number;
  readonly usage: Usage;
  readonly costUsd: number | undefined;
  readonly durationMs: number;
}

export interface EvalReport {
  readonly provider: string;
  readonly model: string;
  readonly startedAt: string;
  readonly cases: readonly EvalCaseResult[];
  readonly summary: {
    readonly documents: number;
    readonly validDocuments: number;
    readonly perfectDocuments: number;
    readonly fieldAccuracy: number;
    readonly totalCostUsd: number | undefined;
    readonly medianDurationMs: number;
    readonly usage: Usage;
  };
}

export interface RunEvalOptions {
  provider: Provider;
  /** Run only these case ids. */
  only?: readonly string[] | undefined;
  /** Documents processed in parallel. Default 3. */
  concurrency?: number | undefined;
  onCase?: ((result: EvalCaseResult) => void) | undefined;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

async function pool<T, R>(
  items: readonly T[],
  size: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, worker),
  );
  return results;
}

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

/** Runs every case of an eval directory against a provider and scores the results. */
export async function runEval(
  dir: string,
  options: RunEvalOptions,
): Promise<EvalReport> {
  const manifest = manifestSchema.parse(
    await readJson(join(dir, 'manifest.json')),
  );
  const only = options.only;
  const cases = only
    ? manifest.cases.filter((c) => only.includes(c.id))
    : manifest.cases;
  if (cases.length === 0)
    throw new Error(`No eval case matches: ${only?.join(', ') ?? ''}`);
  const startedAt = new Date().toISOString();

  const results = await pool(
    cases,
    options.concurrency ?? 3,
    async (testCase): Promise<EvalCaseResult> => {
      const expected = await readJson(join(dir, testCase.expected));
      const { schema } = bundledSchemas[testCase.schema];
      const started = performance.now();
      let result: EvalCaseResult;
      try {
        const extraction = await extract(join(dir, testCase.file), schema, {
          provider: options.provider,
        });
        result = {
          id: testCase.id,
          schema: testCase.schema,
          ok: true,
          score: scoreFields(expected, extraction.data),
          errorCode: undefined,
          attempts: extraction.attempts,
          usage: extraction.usage,
          costUsd: extraction.costUsd,
          durationMs: extraction.durationMs,
        };
      } catch (error) {
        if (!isExtractionError(error)) throw error;
        const usage = error.usage ?? emptyUsage();
        const validation =
          error instanceof ValidationFailedError ? error : undefined;
        result = {
          id: testCase.id,
          schema: testCase.schema,
          ok: false,
          // A document that failed without output still counts all its fields as missed.
          score: scoreFields(expected, validation?.lastOutput),
          errorCode: error.code,
          errorMessage: error.message,
          attempts: validation ? validation.attempts.length : 1,
          usage,
          costUsd: options.provider.estimateCostUsd?.(
            usage,
            options.provider.model,
          ),
          durationMs: Math.round(performance.now() - started),
        };
      }
      options.onCase?.(result);
      return result;
    },
  );

  const scored = results.flatMap((r) => (r.score ? [r.score] : []));
  const totalFields = scored.reduce((n, s) => n + s.total, 0);
  const matchedFields = scored.reduce((n, s) => n + s.matched, 0);
  const costs = results.map((r) => r.costUsd);
  const knownCosts = costs.filter((c): c is number => c !== undefined);
  return {
    provider: options.provider.name,
    model: options.provider.model,
    startedAt,
    cases: results,
    summary: {
      documents: results.length,
      validDocuments: results.filter((r) => r.ok).length,
      perfectDocuments: results.filter(
        (r) => r.ok && r.score?.mismatches.length === 0,
      ).length,
      fieldAccuracy: totalFields === 0 ? 0 : matchedFields / totalFields,
      totalCostUsd:
        knownCosts.length === costs.length
          ? knownCosts.reduce((a, c) => a + c, 0)
          : undefined,
      medianDurationMs: median(results.map((r) => r.durationMs)),
      usage: results.reduce((u, r) => addUsage(u, r.usage), emptyUsage()),
    },
  };
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const usd = (value: number | undefined): string =>
  value === undefined ? 'n/a' : `$${value.toFixed(4)}`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

function caseStatus(result: EvalCaseResult): string {
  if (!result.ok) return result.errorCode ?? 'error';
  return result.score?.mismatches.length === 0 ? 'perfect' : 'valid';
}

/** Markdown report: one summary line, then one row per document. */
export function formatReport(report: EvalReport): string {
  const { summary } = report;
  const rows = report.cases.map((r) => {
    const fields = r.score ? `${r.score.matched}/${r.score.total}` : '-';
    return `| ${r.id} | ${r.schema} | ${caseStatus(r)} | ${fields} | ${r.attempts} | ${usd(r.costUsd)} | ${seconds(r.durationMs)} |`;
  });
  const headline =
    `**${report.provider} / ${report.model}**: field accuracy ${pct(summary.fieldAccuracy)}, ` +
    `${summary.perfectDocuments}/${summary.documents} documents perfect, ` +
    `${summary.validDocuments}/${summary.documents} valid, total cost ${usd(summary.totalCostUsd)}, ` +
    `median ${seconds(summary.medianDurationMs)} per document.`;
  return [
    headline,
    '',
    '| Case | Schema | Result | Fields | Attempts | Cost | Time |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}
