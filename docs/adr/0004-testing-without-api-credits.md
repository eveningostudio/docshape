# 4. Testing without spending API credits

Date: 2026-12-08 · Status: accepted

## Context

Calling a real model in CI costs money on every push, needs a secret in CI, and gives
non-deterministic results. Mocking the SDK, on the other hand, can hide mistakes in the request
format or in how responses are read.

## Decision

Four levels, none of which calls a model in CI:

1. **Core logic** (repairs, errors, usage, CLI) is tested with `fakeProvider`, which replays
   scripted turns. It is exported as `@eveningostudio/docshape/testing` for users' own tests.
2. **Providers** are tested through the real SDK clients with an injected `fetch` that returns
   documented response bodies and records each request. The tests assert the exact request
   (document blocks, schema, effort, beta headers) and the mapping of every stop reason and HTTP
   error.
3. **Recorded responses**: `npm run record-fixtures` saves real Claude responses for a few eval
   documents (document bytes replaced by a hash). `recordings.test.ts` replays them, so CI checks
   real response shapes. Recording is run by hand, with a key, when the SDK or model changes.
4. **Eval set**: 13 synthetic documents with ground truth, run by hand with `npm run eval` to
   measure field accuracy, cost and latency. A unit test checks that every ground truth passes its
   own schema, so a correct answer can never be scored as wrong.

## Consequences

- CI is free, fast and deterministic, and needs no secrets.
- Model quality is measured by the eval, deliberately and with a known cost, not by tests.
- The eval documents are generated (pdfkit, sharp) from data in `scripts/eval-cases.ts`: no real
  customer document is ever needed, and anyone can add a case.
