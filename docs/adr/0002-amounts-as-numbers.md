# 2. Amounts are numbers, checked with a tolerance

Date: 2026-12-08 · Status: accepted

## Context

Money should not be stored in binary floating point. The options for the extracted data were:

1. Numbers in major units (`12.5` for €12.50).
2. Decimal strings (`"12.50"`).
3. Integers in minor units (`1250`).

The model reads printed values. Asking it to convert to cents (3) adds a step where it can make
mistakes, and the result depends on the currency's number of decimals. Decimal strings (2) are
exact but every consumer has to parse them, and the JSON Schema can't express "a decimal number"
beyond a pattern.

## Decision

Amounts are JSON numbers in major units, exactly as printed. Cross-field checks (line amounts add
up to the net total, net + VAT = gross, amount due after withholding tax) compare values after
rounding to cents, with a tolerance of one cent per summed value plus half a cent
(`tolerance()` in `src/schemas/common.ts`).

## Consequences

- The output is easy to use from any language and easy to compare in the eval.
- Rounding differences printed on real invoices (a total computed per line or per rate) don't
  fail validation; real errors (a misread digit) do.
- Code that stores or sums the amounts should convert them to a decimal type or to cents first.
  The README says so.
