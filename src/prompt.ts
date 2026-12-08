import * as z from 'zod';
import type { FailedAttempt } from './errors.js';

export const SYSTEM_PROMPT = `You extract data from business documents (invoices, credit notes, delivery notes, receipts, quotes) into JSON that matches the given schema.

Rules:
- Use only what is written in the document. Never invent, guess or look up values.
- If a field is missing, illegible or not applicable, use null. Use [] for an empty list.
- Copy document numbers, postal codes and other codes exactly as printed, spaces included.
- Write VAT IDs, tax codes and IBANs without spaces.
- Never fill a value in from context: a quantity that is not printed is null, not 1.
- Dates are ISO 8601 (YYYY-MM-DD). Read day/month order from the document's language and country.
- Amounts are plain numbers with a dot as decimal separator, no currency symbols or thousands separators.
- Follow the description of each field in the schema; it says what to do with discounts, signs and units.
- Documents can be in any language; keep text values in the document's language.`;

export function buildInstructions(
  fileName: string | undefined,
  extra: string | undefined,
): string {
  const subject = fileName
    ? `the attached document (${fileName})`
    : 'the attached document';
  return [`Extract the data from ${subject}.`, extra]
    .filter(Boolean)
    .join('\n\n');
}

/** Feedback sent back to the model when its output fails validation. */
/** The validation problems of one attempt, as readable lines. */
export function describeIssues(attempt: FailedAttempt): string {
  return attempt.issues.length > 0
    ? z.prettifyError(new z.ZodError([...attempt.issues]))
    : 'Unknown problem.';
}

export function buildRepairFeedback(attempt: FailedAttempt): string {
  return `Your output failed validation:

${describeIssues(attempt)}

Check these values against the document again and return the complete corrected JSON.
If the document itself is inconsistent, report the values exactly as printed.`;
}
