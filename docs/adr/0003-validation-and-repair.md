# 3. Structured outputs for shape, Zod for rules, one repair turn

Date: 2026-12-08 · Status: accepted

## Context

An LLM can return JSON that doesn't parse, misses fields, or is well-formed but wrong (a misread
VAT number, a total that doesn't match the lines). The first two are format problems; the last is
the one that matters in accounting.

## Decision

Three layers:

1. **Structured outputs** constrain the response to the JSON Schema generated from the Zod schema,
   so the shape is right. Keywords the API doesn't enforce (lengths, patterns, numeric ranges) are
   moved into descriptions by the SDK helpers.
2. **Zod** then validates everything locally: those constraints plus business rules written as
   refinements (totals, partita IVA check digit, amount due after ritenuta, split payment and
   bollo). Rules have messages that tell the model what to look at again.
3. **Repair**: on failure, the issues (`z.prettifyError`) are sent back in the same conversation,
   once by default (`maxRepairs: 1`). The prompt says to report printed values as they are if the
   document itself is inconsistent, so the model doesn't "fix" a wrong invoice to pass validation.

If validation still fails, `ValidationFailedError` carries every attempt, the Zod issues and the
last output, for a person to review. Refusals and truncated outputs are typed errors and are never
parsed as data.

## Consequences

- A failing business rule costs one more call, with the document sent again. One repair recovers
  most misreadings; more tend to repeat the same answer at full cost.
- Invalid documents surface as errors with a reason instead of passing silently, which is what a
  bookkeeping workflow needs.
- Without structured outputs (some local models), the repair loop still applies: invalid JSON is
  treated as a repairable failure.
