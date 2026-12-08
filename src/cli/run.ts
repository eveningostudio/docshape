import { writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import * as z from 'zod';
import {
  isExtractionError,
  ValidationFailedError,
  type AnyExtractionError,
} from '../errors.js';
import { formatReport, runEval } from '../eval/run.js';
import { extract, type Extraction } from '../extract.js';
import { bundledSchemas, type BundledSchemaName } from '../schemas/index.js';
import type { Effort, Provider } from '../types.js';
import packageJson from '../../package.json' with { type: 'json' };

/** Where the CLI writes; injectable for tests. */
export interface CliIO {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: string;
}

export interface ProviderFlags {
  readonly provider: string;
  readonly model: string | undefined;
  readonly effort: Effort | undefined;
  readonly baseUrl: string | undefined;
  readonly pdf: 'file' | 'text' | undefined;
}

/** Builds the provider from CLI flags; injectable so tests never touch an SDK. */
export type ProviderFactory = (flags: ProviderFlags) => Promise<Provider>;

export const VERSION: string = packageJson.version;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

const HELP = `docshape ${VERSION}: typed data from business documents, validated with Zod.

Usage:
  docshape extract <file...> --schema <name|module> [options]
  docshape schemas [name]          List bundled schemas, or print one as JSON Schema
  docshape eval [dir] [options]    Run the eval set (default dir: ./eval)

Options:
  -s, --schema <name|path>   Bundled schema (see "docshape schemas") or a module
                             exporting a Zod schema as default or \`schema\`
  -p, --provider <name>      anthropic (default) or openai (any OpenAI-compatible API)
  -m, --model <id>           Model id (default claude-opus-5-5 for anthropic)
  -e, --effort <level>       low | medium | high | xhigh | max (anthropic)
      --base-url <url>       API base URL (openai), e.g. http://localhost:11434/v1
      --pdf <file|text>      Send PDFs as files or as their text layer (openai)
      --max-repairs <n>      Repair turns after a validation failure (default 1)
  -i, --instructions <text>  Extra instructions for the model
  -o, --out <file>           Write the JSON result (or eval report) to a file
      --only <ids>           eval: comma-separated case ids
      --concurrency <n>      eval: documents in parallel (default 3)
  -h, --help                 Show this help
  -v, --version              Show the version

API keys are read from the environment or a .env file: ANTHROPIC_API_KEY, OPENAI_API_KEY.
`;

class UsageError extends Error {}

const defaultProviderFactory: ProviderFactory = async (flags) => {
  switch (flags.provider) {
    case 'anthropic': {
      const { anthropic } = await import('../providers/anthropic.js');
      return anthropic({
        ...(flags.model && { model: flags.model }),
        ...(flags.effort && { effort: flags.effort }),
      });
    }
    case 'openai': {
      if (!flags.model)
        throw new UsageError('--model is required with --provider openai.');
      const { openaiCompatible } = await import('../providers/openai.js');
      return openaiCompatible({
        model: flags.model,
        ...(flags.baseUrl && { baseURL: flags.baseUrl }),
        ...(flags.pdf && { pdf: flags.pdf }),
        name: flags.baseUrl
          ? `openai-compatible (${new URL(flags.baseUrl).host})`
          : 'openai',
      });
    }
    default:
      throw new UsageError(
        `Unknown provider "${flags.provider}". Use anthropic or openai.`,
      );
  }
};

const isBundledName = (name: string): name is BundledSchemaName =>
  Object.hasOwn(bundledSchemas, name);

async function loadSchema(spec: string, cwd: string): Promise<z.ZodType> {
  if (isBundledName(spec)) return bundledSchemas[spec].schema;
  if (!/[./\\]/.test(spec)) {
    throw new UsageError(
      `Unknown schema "${spec}". Bundled: ${Object.keys(bundledSchemas).join(', ')}.`,
    );
  }
  const module = (await import(
    pathToFileURL(resolve(cwd, spec)).href
  )) as Record<string, unknown>;
  const candidate = module['default'] ?? module['schema'];
  if (!(candidate instanceof z.ZodType)) {
    throw new UsageError(
      `${spec} must export a Zod schema as default export or as \`schema\`.`,
    );
  }
  return candidate;
}

function parseIntFlag(
  value: string | undefined,
  flag: string,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0)
    throw new UsageError(`${flag} must be a non-negative integer.`);
  return parsed;
}

function describeError(file: string, error: AnyExtractionError): string {
  const lines = [`✖ ${file}: ${error.code}: ${error.message}`];
  if (error instanceof ValidationFailedError) {
    lines.push('Last output:', JSON.stringify(error.lastOutput, null, 2));
  }
  if (error.code === 'REFUSED' && error.explanation)
    lines.push(error.explanation);
  return lines.join('\n');
}

function summary(file: string, result: Extraction<unknown>): string {
  const cost =
    result.costUsd === undefined ? '' : ` · ~$${result.costUsd.toFixed(4)}`;
  const tokens = `${result.usage.inputTokens.toLocaleString('en')} in / ${result.usage.outputTokens.toLocaleString('en')} out tokens`;
  const attempts = `${result.attempts} attempt${result.attempts === 1 ? '' : 's'}`;
  return `✔ ${file} · ${result.model} · ${attempts} · ${tokens}${cost} · ${(result.durationMs / 1000).toFixed(1)}s`;
}

/**
 * Runs the CLI and returns the exit code: 0 success, 1 extraction failure,
 * 2 usage error.
 */
export async function runCli(
  argv: readonly string[],
  io: CliIO,
  createProvider: ProviderFactory = defaultProviderFactory,
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        schema: { type: 'string', short: 's' },
        provider: { type: 'string', short: 'p', default: 'anthropic' },
        model: { type: 'string', short: 'm' },
        effort: { type: 'string', short: 'e' },
        'base-url': { type: 'string' },
        pdf: { type: 'string' },
        'max-repairs': { type: 'string' },
        instructions: { type: 'string', short: 'i' },
        out: { type: 'string', short: 'o' },
        only: { type: 'string' },
        concurrency: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });

    if (values.version) {
      io.stdout(`${VERSION}\n`);
      return 0;
    }
    const [command, ...args] = positionals;
    if (values.help || command === undefined) {
      io.stdout(HELP);
      return command === undefined && !values.help ? 2 : 0;
    }

    const effort = values.effort;
    if (effort !== undefined && !EFFORTS.some((level) => level === effort)) {
      throw new UsageError(`--effort must be one of ${EFFORTS.join(', ')}.`);
    }
    const pdf = values.pdf;
    if (pdf !== undefined && pdf !== 'file' && pdf !== 'text')
      throw new UsageError('--pdf must be file or text.');
    const flags: ProviderFlags = {
      provider: values.provider,
      model: values.model,
      effort: effort as Effort | undefined,
      baseUrl: values['base-url'],
      pdf,
    };

    switch (command) {
      case 'schemas': {
        const [name] = args;
        if (name === undefined) {
          const width = Math.max(
            ...Object.keys(bundledSchemas).map((n) => n.length),
          );
          for (const [schemaName, { description }] of Object.entries(
            bundledSchemas,
          )) {
            io.stdout(`${schemaName.padEnd(width)}  ${description}\n`);
          }
          return 0;
        }
        const schema = await loadSchema(name, io.cwd);
        io.stdout(
          `${JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), null, 2)}\n`,
        );
        return 0;
      }

      case 'extract': {
        if (args.length === 0)
          throw new UsageError('extract needs at least one file.');
        if (values.schema === undefined)
          throw new UsageError('extract needs --schema.');
        const schema = await loadSchema(values.schema, io.cwd);
        const provider = await createProvider(flags);
        const maxRepairs = parseIntFlag(
          values['max-repairs'],
          '--max-repairs',
          1,
        );

        const results: Array<{
          file: string;
          ok: boolean;
          data?: unknown;
          error?: { code: string; message: string };
        }> = [];
        for (const file of args) {
          try {
            const result = await extract(resolve(io.cwd, file), schema, {
              provider,
              maxRepairs,
              instructions: values.instructions,
            });
            io.stderr(`${summary(file, result)}\n`);
            results.push({ file: basename(file), ok: true, data: result.data });
          } catch (error) {
            if (!isExtractionError(error)) throw error;
            io.stderr(`${describeError(file, error)}\n`);
            results.push({
              file: basename(file),
              ok: false,
              error: { code: error.code, message: error.message },
            });
          }
        }

        const single = results.length === 1 ? results[0] : undefined;
        const output = single ? (single.ok ? single.data : undefined) : results;
        if (output !== undefined) {
          const json = `${JSON.stringify(output, null, 2)}\n`;
          if (values.out) await writeFile(resolve(io.cwd, values.out), json);
          else io.stdout(json);
        }
        return results.every((r) => r.ok) ? 0 : 1;
      }

      case 'eval': {
        const dir = resolve(io.cwd, args[0] ?? 'eval');
        const provider = await createProvider(flags);
        io.stderr(
          `Running the eval set in ${dir} with ${provider.name} / ${provider.model}...\n`,
        );
        const report = await runEval(dir, {
          provider,
          only: values.only?.split(',').map((id) => id.trim()),
          concurrency:
            parseIntFlag(values.concurrency, '--concurrency', 3) || 1,
          onCase: (r) => {
            const fields = r.score
              ? ` ${r.score.matched}/${r.score.total} fields`
              : '';
            io.stderr(
              `${r.ok ? '✔' : '✖'} ${r.id}${fields}${r.errorCode ? ` (${r.errorCode})` : ''}\n`,
            );
          },
        });
        io.stdout(formatReport(report));
        if (values.out)
          await writeFile(
            resolve(io.cwd, values.out),
            `${JSON.stringify(report, null, 2)}\n`,
          );
        return 0;
      }

      default:
        throw new UsageError(
          `Unknown command "${command}". Run docshape --help.`,
        );
    }
  } catch (error) {
    if (
      error instanceof UsageError ||
      (error instanceof TypeError && 'code' in error)
    ) {
      io.stderr(`${error.message}\n`);
      return 2;
    }
    if (isExtractionError(error)) {
      io.stderr(`${error.code}: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}
